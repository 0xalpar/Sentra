import {BN, BorshInstructionCoder, utils, type Idl} from '@coral-xyz/anchor';
import {PublicKey, SendTransactionError, Transaction, type TransactionInstruction} from '@solana/web3.js';
import type {Rejection} from './rejection-log';

/**
 * Agent payment API. The server never holds an agent key and never decides a payment: it checks
 * that the body is exactly one agent-signed submitPayment for the configured program, relays it,
 * and reports the program's on-chain receipt.
 *
 * Kept free of Next.js and environment reads so the routes can be tested with fakes.
 */

export type PaymentStatus = 'paid' | 'pending_owner' | 'rejected' | 'expired' | 'verifying';
export type ErrorCode =
  | 'API_DISABLED' | 'UNSUPPORTED_MEDIA_TYPE' | 'BODY_TOO_LARGE' | 'INVALID_JSON' | 'INVALID_TRANSACTION'
  | 'UNEXPECTED_INSTRUCTION' | 'INVALID_LABEL' | 'ACCOUNT_MISMATCH' | 'INVALID_ADDRESS' | 'RATE_LIMITED'
  | 'NONCE_CONFLICT' | 'BLOCKHASH_EXPIRED' | 'SIMULATION_FAILED' | 'CHAIN_REJECTED' | 'NOT_FOUND' | 'RPC_UNAVAILABLE';

export const MAX_BODY_BYTES = 3000;
const STATUS_NAMES: Exclude<PaymentStatus, 'verifying'>[] = ['pending_owner', 'paid', 'rejected', 'expired'];
export const REASON_CODES = ['none', 'expired', 'agent_inactive', 'agent_payments_stopped', 'zero_amount', 'denylisted_recipient', 'over_transfer_limit', 'over_daily_limit', 'over_total_limit', 'insufficient_vault_balance', 'awaiting_owner_approval', 'owner_rejected'] as const;

export type Receipt = {
  recipient: PublicKey; amount: BN; expiresAt: BN; recipientLabel: string; status: number; reason: number;
};

export type ConnectionLike = {
  getSignaturesForAddress(address: PublicKey, options: {limit: number}): Promise<{signature: string; err: unknown}[]>;
  sendRawTransaction(raw: Buffer | Uint8Array, options: {maxRetries: number}): Promise<string>;
  getSignatureStatus(signature: string, options: {searchTransactionHistory: boolean}): Promise<{value: {err: unknown} | null}>;
  isBlockhashValid(blockhash: string, options: {commitment: 'confirmed'}): Promise<{value: boolean}>;
};

export type PaymentApiDeps = {
  /** The configured network when the API is enabled for it, otherwise null. */
  enabled(): boolean;
  connection(): ConnectionLike;
  programId(): PublicKey;
  idl: Idl;
  /** Verifies the RPC cluster, program and mint. Throws when they do not match. */
  inspect(c: ConnectionLike): Promise<void>;
  fetchReceipt(c: ConnectionLike, request: PublicKey): Promise<Receipt | null>;
  /** Builds the submitPayment instruction the agent must have signed, and its receipt address. */
  expectedSubmit(agent: PublicKey, vault: PublicKey, recipient: PublicKey, nonce: BN, amount: BN, expiresAt: BN, label: string): Promise<{instruction: TransactionInstruction; request: PublicKey}>;
  /** Best-effort abuse limit. Returns false when the caller should back off. */
  allow(keys: string[]): boolean;
  recordRejection(entry: Rejection): void;
  explainRejection(detail: string): string;
};

const HEADERS = {'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8'};
function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {status, headers: HEADERS});
}
export function fail(code: ErrorCode, message: string, status: number, extra: Record<string, unknown> = {}) {
  return json({ok: false, code, error: message, ...extra}, status);
}

export function receiptBody(requestId: string, receipt: Receipt, signatures?: string[]) {
  const status = STATUS_NAMES[receipt.status];
  return {
    ok: true,
    requestId,
    status: status ?? 'rejected',
    paid: status === 'paid',
    reason: REASON_CODES[receipt.reason] ?? 'unknown',
    ...(signatures ? {signatures} : {}),
  };
}

class ClientError extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly status = 400) { super(message); }
}

async function readBody(request: Request) {
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/json(\s*;|$)/i.test(type)) throw new ClientError('UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.', 415);
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) throw new ClientError('BODY_TOO_LARGE', 'Request too large.', 413);
  const stream = request.body?.getReader();
  if (!stream) throw new ClientError('INVALID_JSON', 'Missing body.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const {value, done} = await stream.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY_BYTES) {
      await stream.cancel();
      throw new ClientError('BODY_TOO_LARGE', 'Request too large.', 413);
    }
    chunks.push(value);
  }
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new ClientError('INVALID_JSON', 'Body must be JSON.'); }
  const transaction = (body as {transaction?: unknown})?.transaction;
  if (typeof transaction !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(transaction)) throw new ClientError('INVALID_TRANSACTION', 'Expected {"transaction": "<base64>"}.');
  try { return Transaction.from(Buffer.from(transaction, 'base64')); }
  catch { throw new ClientError('INVALID_TRANSACTION', 'Transaction could not be decoded.'); }
}

function preflightFailure(error: unknown): string | null {
  if (!(error instanceof SendTransactionError)) return null;
  const {message, logs} = error.transactionError;
  if (!/^Transaction simulation failed/i.test(message)) return null;
  const line = logs?.find(entry => entry.includes('Error Code:'));
  return (line ? line.replace(/^Program log: /, '') : message).slice(0, 300);
}

function clientIp(request: Request) {
  return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'unknown';
}

export function createPaymentApi(deps: PaymentApiDeps) {
  const disabled = () => fail('API_DISABLED', 'Agent payment API disabled.', 503);

  async function GET(request: Request) {
    if (!deps.enabled()) return disabled();
    const value = new URL(request.url).searchParams.get('requestId');
    let address: PublicKey;
    try { address = new PublicKey(value ?? ''); }
    catch { return fail('INVALID_ADDRESS', 'Invalid request address.', 400); }
    if (!deps.allow(['ip:' + clientIp(request)])) return fail('RATE_LIMITED', 'Too many requests.', 429);
    let c: ConnectionLike;
    let state: Receipt | null;
    try {
      c = deps.connection();
      state = await deps.fetchReceipt(c, address);
    } catch { return fail('RPC_UNAVAILABLE', 'RPC or program unavailable.', 503); }
    if (!state) return fail('NOT_FOUND', 'No confirmed receipt yet.', 404);
    const signatures = await c.getSignaturesForAddress(address, {limit: 20}).then(rows => rows.filter(r => !r.err).map(r => r.signature)).catch(() => undefined);
    return json(receiptBody(address.toBase58(), state, signatures), 200);
  }

  async function POST(request: Request) {
    if (!deps.enabled()) return disabled();
    let tx: Transaction;
    try { tx = await readBody(request); }
    catch (error) {
      if (error instanceof ClientError) return fail(error.code, error.message, error.status);
      return fail('INVALID_TRANSACTION', 'Valid agent-signed transaction required.', 400);
    }
    // Exactly one signer (the agent, who is also the fee payer), one instruction, valid signature.
    if (!tx.feePayer || !tx.recentBlockhash || tx.signatures.length !== 1 || !tx.signature || !tx.signatures[0].publicKey.equals(tx.feePayer) || tx.instructions.length !== 1 || !tx.verifySignatures()) {
      return fail('INVALID_TRANSACTION', 'Expected one instruction signed only by the agent fee payer.', 400);
    }
    const signature = utils.bytes.bs58.encode(tx.signature);
    const [ix] = tx.instructions;
    const decoded = ix.programId.equals(deps.programId()) ? (() => { try { return new BorshInstructionCoder(deps.idl).decode(ix.data); } catch { return null; } })() : null;
    if (!decoded || (decoded.name !== 'submitPayment' && decoded.name !== 'submit_payment') || ix.keys.length < 8) return fail('UNEXPECTED_INSTRUCTION', 'Only a submitPayment instruction for the configured program is accepted.', 400);
    const data = decoded.data as {nonce: BN; amount: BN; expiresAt?: BN; expires_at?: BN; recipientLabel?: string; recipient_label?: string};
    const expiresAt = data.expiresAt ?? data.expires_at!;
    const label = data.recipientLabel ?? data.recipient_label;
    if (typeof label !== 'string' || !label.trim() || Buffer.byteLength(label) > 64) return fail('INVALID_LABEL', 'Recipient label must have 1 to 64 UTF-8 bytes.', 400);
    const vault = ix.keys[1].pubkey;
    const recipient = ix.keys[7].pubkey;
    let expected: {instruction: TransactionInstruction; request: PublicKey};
    try { expected = await deps.expectedSubmit(tx.feePayer, vault, recipient, data.nonce, data.amount, expiresAt, label); }
    catch { return fail('ACCOUNT_MISMATCH', 'Payment accounts could not be derived.', 400); }
    const original = new Transaction({feePayer: tx.feePayer, blockhash: tx.recentBlockhash, lastValidBlockHeight: 0}).add(expected.instruction);
    if (!original.serializeMessage().equals(tx.serializeMessage())) return fail('ACCOUNT_MISMATCH', 'Payment accounts do not match the signed request.', 400);

    if (!deps.allow(['agent:' + tx.feePayer.toBase58(), 'ip:' + clientIp(request)])) return fail('RATE_LIMITED', 'Too many requests.', 429);

    let c: ConnectionLike;
    try {
      c = deps.connection();
      await deps.inspect(c);
    } catch { return fail('RPC_UNAVAILABLE', 'RPC or program unavailable.', 503, {signature}); }

    const requestId = expected.request.toBase58();
    const existing = async () => {
      const state = await deps.fetchReceipt(c, expected.request);
      if (!state) return null;
      if (!state.recipient.equals(recipient) || !state.amount.eq(data.amount) || !state.expiresAt.eq(expiresAt) || state.recipientLabel !== label) {
        return fail('NONCE_CONFLICT', 'Nonce already belongs to a different request.', 409, {requestId});
      }
      return json(receiptBody(requestId, state), 200);
    };

    try {
      // A retry of a request that already has a receipt is answered from chain and never re-sent.
      const previous = await existing();
      if (previous) return previous;
      try {
        await c.sendRawTransaction(tx.serialize(), {maxRetries: 2});
      } catch (error) {
        const settled = await existing();
        if (settled) return settled;
        const status = await c.getSignatureStatus(signature, {searchTransactionHistory: true});
        if (status.value?.err) return fail('CHAIN_REJECTED', 'Chain rejected transaction.', 422, {signature, requestId});
        const block = await c.isBlockhashValid(tx.recentBlockhash, {commitment: 'confirmed'});
        if (!block.value && !status.value) return fail('BLOCKHASH_EXPIRED', 'Blockhash expired or belongs to another network. Sign a new request with a new nonce.', 409, {signature, requestId});
        const detail = status.value ? null : preflightFailure(error);
        if (detail) {
          // No receipt exists, so the owner would otherwise never hear of it (requirement 8.1.1).
          deps.recordRejection({at: Date.now(), vault: vault.toBase58(), agentKey: tx.feePayer.toBase58(), recipient: recipient.toBase58(), amount: data.amount.toString(), nonce: data.nonce.toString(), reason: deps.explainRejection(detail), signature});
          return fail('SIMULATION_FAILED', 'Transaction simulation failed and was not broadcast.', 422, {detail, signature, requestId});
        }
      }
      return await existing() ?? json({ok: true, requestId, signature, status: 'verifying' satisfies PaymentStatus, paid: false}, 202);
    } catch {
      return fail('RPC_UNAVAILABLE', 'RPC unavailable. Poll GET with requestId or resend the same signed transaction; do not sign a new one.', 503, {signature, requestId});
    }
  }

  return {GET, POST};
}

/** In-memory sliding-window limiter. Per server instance only: not a production abuse control. */
export function memoryRateLimiter(limit: number, windowMs: number, now: () => number = Date.now) {
  const hits = new Map<string, number[]>();
  return (keys: string[]) => {
    const t = now();
    if (hits.size > 10_000) hits.clear();
    for (const key of keys) {
      const recent = (hits.get(key) ?? []).filter(at => t - at < windowMs);
      if (recent.length >= limit) { hits.set(key, recent); return false; }
      recent.push(t);
      hits.set(key, recent);
    }
    return true;
  };
}
