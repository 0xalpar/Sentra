// Shared helpers for the agent-side example scripts. Localnet and Devnet only.
//
// Environment:
//   VAULTGUARD_NETWORK     localnet (default) | devnet
//   VAULTGUARD_RPC_URL     default http://127.0.0.1:8899 (localnet) or https://api.devnet.solana.com (devnet)
//   VAULTGUARD_API_URL     VaultGuard frontend origin, default http://127.0.0.1:3000
//   VAULTGUARD_PROGRAM_ID  required on devnet; defaults to the IDL address on localnet
const fs = require('node:fs');
const path = require('node:path');
const {BN, Program} = require('@coral-xyz/anchor');
const {Connection, Keypair, PublicKey, SystemProgram, Transaction} = require('@solana/web3.js');

const TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const USDC_MINT = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]', 'host.docker.internal'];
const PAYMENT_STATUS = ['Onay bekliyor', 'Tamamlandı', 'Reddedildi', 'Süresi doldu'];
const REASON = ['Tamamlandı', 'Talep süresi doldu', 'Agent yetkili değil', 'Agent ödemeleri durduruldu', 'Tutar pozitif olmalı', 'Yasaklı alıcı', 'İşlem başına limit', 'Günlük limit', 'Toplam limit', 'Yetersiz bakiye', 'Kullanıcı onayı bekleniyor', 'Kullanıcı reddetti'];
const AGENT_STATUS = ['Yetkili', 'Duraklatıldı', 'Askıya alındı', 'Yetki iptal edildi'];
// Same names as the API (frontend/src/lib/payment-api.ts).
const STATUS_NAMES = ['pending_owner', 'paid', 'rejected', 'expired'];
const REASON_CODES = ['none', 'expired', 'agent_inactive', 'agent_payments_stopped', 'zero_amount', 'denylisted_recipient', 'over_transfer_limit', 'over_daily_limit', 'over_total_limit', 'insufficient_vault_balance', 'awaiting_owner_approval', 'owner_rejected'];
/** Process exit codes. Only a paid receipt is success. */
const EXIT = {paid: 0, pending_owner: 10, verifying: 11, rejected: 20, expired: 21, invalid: 30, config: 31, infrastructure: 40};

class LibError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

function loadIdl() {
  // A fresh local build wins; the copy tracked with the frontend is the fallback outside the build container.
  for (const file of [path.join(__dirname, '../target/idl/agentvault.json'), path.join(__dirname, '../../frontend/src/idl/agentvault.json')]) {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  throw Error('IDL bulunamadı. Programı derleyin veya frontend/src/idl/agentvault.json dosyasını koruyun.');
}

function settings(env = process.env) {
  const network = env.VAULTGUARD_NETWORK || 'localnet';
  if (network !== 'localnet' && network !== 'devnet') throw Error('VAULTGUARD_NETWORK localnet veya devnet olmalı. Mainnet desteklenmez.');
  const rpc = new URL(env.VAULTGUARD_RPC_URL || (network === 'devnet' ? 'https://api.devnet.solana.com' : 'http://127.0.0.1:8899'));
  if (network === 'devnet' && rpc.protocol !== 'https:') throw Error('Devnet RPC adresi https olmalı.');
  if (network === 'localnet' && !LOCAL_HOSTS.includes(rpc.hostname)) throw Error('Localnet RPC yalnızca yerel makinede olabilir.');
  const api = new URL(env.VAULTGUARD_API_URL || 'http://127.0.0.1:3000');
  if (!['http:', 'https:'].includes(api.protocol)) throw Error('VAULTGUARD_API_URL http veya https olmalı.');
  const idl = loadIdl();
  if (network === 'devnet' && !env.VAULTGUARD_PROGRAM_ID) throw Error('Devnet için VAULTGUARD_PROGRAM_ID gerekli.');
  const programId = new PublicKey(env.VAULTGUARD_PROGRAM_ID || idl.address);
  return {network, rpcUrl: rpc.toString(), apiUrl: api.origin, programId, idl};
}

function openProgram(config) {
  const connection = new Connection(config.rpcUrl, 'confirmed');
  const program = new Program({...config.idl, address: config.programId.toBase58()}, {connection});
  return {connection, program};
}

/** Refuses to sign anything unless the RPC is the expected cluster, the program is deployed and the mint is 6-decimal USDC. */
async function assertCluster(connection, config) {
  const genesis = await connection.getGenesisHash();
  if (config.network === 'devnet' && genesis !== DEVNET_GENESIS) throw new LibError('config', 'RPC beklenen Solana Devnet zincirine bağlı değil.');
  if (config.network === 'localnet' && genesis === DEVNET_GENESIS) throw new LibError('config', 'Localnet ayarı Devnet RPC adresine işaret ediyor.');
  const [program, mint] = await Promise.all([connection.getAccountInfo(config.programId), connection.getAccountInfo(USDC_MINT)]);
  if (!program?.executable) throw new LibError('config', `Program ${config.programId.toBase58()} bu ağda çalıştırılabilir değil.`);
  if (!mint || !mint.owner.equals(TOKEN_PROGRAM_ID) || mint.data.length !== 82 || mint.data[44] !== 6) throw new LibError('config', 'USDC mint hesabı bu ağda yok veya 6 ondalıklı değil.');
}

function readKeypair(file) {
  const secret = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(secret) || secret.length !== 64) throw Error('Keypair dosyası 64 baytlık bir JSON dizisi olmalı.');
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

function u64(text, name) {
  if (!/^[1-9]\d{0,19}$/.test(String(text ?? ''))) throw Error(`${name} pozitif bir tam sayı olmalı.`);
  const value = new BN(String(text));
  if (value.bitLength() > 64) throw Error(`${name} u64 aralığında olmalı.`);
  return value;
}

function addresses(programId, vault, agentKey, nonce) {
  const derive = (...seeds) => PublicKey.findProgramAddressSync(seeds, programId)[0];
  const agent = derive(Buffer.from('agent'), vault.toBuffer(), agentKey.toBuffer());
  return {
    agent,
    guard: derive(Buffer.from('guard'), vault.toBuffer()),
    request: nonce ? derive(Buffer.from('request'), agent.toBuffer(), nonce.toArrayLike(Buffer, 'le', 8)) : undefined,
  };
}

const tokenAddress = owner => PublicKey.findProgramAddressSync(
  [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), USDC_MINT.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID)[0];

/**
 * Builds and signs the single submitPayment transaction the API accepts. No network access:
 * the caller supplies the blockhash. The agent key pays the fee and the request-account rent.
 */
async function buildPayment(program, signer, {vault, recipient, amount, nonce, expiresAt, label, blockhash, lastValidBlockHeight = 0}) {
  if (typeof label !== 'string' || !label.trim() || Buffer.byteLength(label) > 64) throw Error('Alıcı etiketi 1–64 bayt olmalı.');
  const {agent, guard, request} = addresses(program.programId, vault, signer.publicKey, nonce);
  const instruction = await program.methods.submitPayment(nonce, amount, expiresAt, label).accountsStrict({
    agentSigner: signer.publicKey, vault, agent, request, guard, mint: USDC_MINT,
    vaultToken: tokenAddress(vault), recipient, recipientToken: tokenAddress(recipient),
    tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
  }).instruction();
  const transaction = new Transaction({feePayer: signer.publicKey, blockhash, lastValidBlockHeight}).add(instruction);
  transaction.sign(signer);
  return {transaction, request, agent};
}

async function postPayment(config, transaction) {
  const response = await fetch(`${config.apiUrl}/api/agent/payments`, {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({transaction: transaction.serialize().toString('base64')}),
    signal: AbortSignal.timeout(20_000),
  });
  let body;
  try { body = await response.json(); } catch { body = {error: 'API JSON yanıtı vermedi.'}; }
  return {http: response.status, body};
}

async function getPayment(config, request) {
  const response = await fetch(`${config.apiUrl}/api/agent/payments?requestId=${request.toBase58()}`, {signal: AbortSignal.timeout(20_000)});
  let body;
  try { body = await response.json(); } catch { body = {error: 'API JSON yanıtı vermedi.'}; }
  return {http: response.status, body};
}

/** Converts an on-chain receipt into the API's body shape, so both paths share one interpreter. */
function receiptToBody(requestId, receipt) {
  return {ok: true, requestId: requestId.toBase58(), status: STATUS_NAMES[receipt.status] ?? 'rejected', paid: receipt.status === 1, reason: REASON_CODES[receipt.reason] ?? 'unknown'};
}

/** One interpreter for API answers and chain receipts. */
function interpret({http, body}) {
  const reason = body?.reason ? REASON[REASON_CODES.indexOf(body.reason)] ?? body.reason : undefined;
  if (body?.ok && ['paid', 'pending_owner', 'rejected', 'expired'].includes(body.status)) {
    const labels = {paid: 'Ödendi', pending_owner: 'Kasa sahibinin onayını bekliyor', rejected: 'Reddedildi', expired: 'Süresi doldu'};
    return {outcome: body.status, exitCode: EXIT[body.status], final: body.status !== 'pending_owner', text: labels[body.status] + (body.status !== 'paid' && reason ? ` — ${reason}` : '')};
  }
  if (http === 202 || body?.status === 'verifying') return {outcome: 'verifying', exitCode: EXIT.verifying, final: false, text: 'Zincir sonucu bekleniyor'};
  const detail = body?.error ? body.error + (body.detail ? ' · ' + body.detail : '') : 'Bilinmeyen yanıt';
  if (http === 404) return {outcome: 'verifying', exitCode: EXIT.verifying, final: false, text: 'Zincirde henüz kayıt yok'};
  if (http === 0 || http === 429 || http >= 500) return {outcome: 'infrastructure', exitCode: EXIT.infrastructure, final: false, text: detail};
  return {outcome: 'invalid', exitCode: EXIT.invalid, final: true, text: detail};
}

/** Backwards-compatible one-line description. */
function describe(body, http = 200) {
  return interpret({http, body}).text;
}

async function safely(call) {
  try { return await call(); }
  catch (error) { return {http: 0, body: {error: 'API erişilemiyor: ' + (error?.name === 'TimeoutError' ? 'zaman aşımı' : error?.message ?? 'bilinmeyen hata')}}; }
}

/**
 * Idempotent submit. If the nonce already has a receipt it is reported and nothing is signed.
 * Otherwise one transaction is signed and the same bytes are re-posted on 202/5xx/network errors;
 * the receipt is polled until it exists or the blockhash can no longer land. The request account
 * is derived from the nonce, so a nonce can never produce two payments.
 */
async function submitAndWait({config, connection, program, signer, vault, recipient, amount, nonce, label, expiresInSeconds = 300, attempts = 15, delayMs = 2000, sleep = ms => new Promise(r => setTimeout(r, ms))}) {
  const {request} = addresses(program.programId, vault, signer.publicKey, nonce);
  const existing = await program.account.paymentRequest.fetchNullable(request);
  if (existing) {
    if (!existing.recipient.equals(recipient) || !existing.amount.eq(amount) || existing.recipientLabel !== label) throw new LibError('invalid', 'Bu nonce farklı bir ödemeye ait. Yeni bir nonce kullanın.');
    return {request, reused: true, ...interpret({http: 200, body: receiptToBody(request, existing)})};
  }
  const block = await connection.getLatestBlockhash('confirmed');
  const {transaction} = await buildPayment(program, signer, {vault, recipient, amount, nonce, label, expiresAt: new BN(Math.floor(Date.now() / 1000) + expiresInSeconds), ...block});
  let result = interpret(await safely(() => postPayment(config, transaction)));
  for (let i = 0; i < attempts && !result.final; i++) {
    if (result.outcome === 'pending_owner') break;
    await sleep(delayMs);
    const polled = interpret(await safely(() => getPayment(config, request)));
    if (polled.final || polled.outcome === 'pending_owner') { result = polled; break; }
    const height = await connection.getBlockHeight('finalized').catch(() => 0);
    if (height > block.lastValidBlockHeight) {
      const last = interpret(await safely(() => getPayment(config, request)));
      return {request, ...(last.final || last.outcome === 'pending_owner' ? last : {outcome: 'expired', exitCode: EXIT.expired, final: true, text: 'İşlem zincire ulaşmadan geçerlilik süresi doldu; ödeme yapılmadı. Aynı nonce ile yeniden deneyebilirsiniz.'})};
    }
    // Re-post the same signed bytes; the cluster deduplicates by signature.
    const again = interpret(await safely(() => postPayment(config, transaction)));
    result = again.final || again.outcome === 'pending_owner' ? again : polled.outcome === 'infrastructure' ? polled : again;
  }
  return {request, ...result};
}

module.exports = {
  AGENT_STATUS, PAYMENT_STATUS, REASON, REASON_CODES, STATUS_NAMES, EXIT, USDC_MINT, DEVNET_GENESIS, LibError,
  addresses, assertCluster, buildPayment, describe, getPayment, interpret, loadIdl, openProgram, postPayment, readKeypair, receiptToBody, settings, submitAndWait, tokenAddress, u64,
};
