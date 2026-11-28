// Route tests for POST/GET /api/agent/payments with real signed transactions and a fake RPC.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {BN, Program} = require('@coral-xyz/anchor');
const {Connection, Keypair, PublicKey, SendTransactionError, SystemProgram, Transaction} = require('@solana/web3.js');
const idl = require('../src/idl/agentvault.json');
const {createPaymentApi, memoryRateLimiter} = require('../.api-build/payment-api.js');

const PROGRAM = new PublicKey(idl.address);
const MINT = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const program = new Program(idl, {connection: new Connection('http://127.0.0.1:1')});
const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM)[0];
const ata = owner => PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN.toBuffer(), MINT.toBuffer()], ATA)[0];
const BLOCKHASH = Keypair.generate().publicKey.toBase58();

async function submit(agentKey, vault, recipient, nonce, amount, expiresAt, label) {
  const agent = pda(Buffer.from('agent'), vault.toBuffer(), agentKey.toBuffer());
  const request = pda(Buffer.from('request'), agent.toBuffer(), nonce.toArrayLike(Buffer, 'le', 8));
  const instruction = await program.methods.submitPayment(nonce, amount, expiresAt, label).accountsStrict({
    agentSigner: agentKey, vault, agent, guard: pda(Buffer.from('guard'), vault.toBuffer()), request, mint: MINT,
    vaultToken: ata(vault), recipient, recipientToken: ata(recipient), tokenProgram: TOKEN,
    associatedTokenProgram: ATA, systemProgram: SystemProgram.programId,
  }).instruction();
  return {instruction, request};
}

function world() {
  const agent = Keypair.generate();
  const vault = Keypair.generate().publicKey;
  const recipient = Keypair.generate().publicKey;
  const state = {receipts: new Map(), sends: 0, sendError: null, statusValue: null, blockValid: true, inspectError: null, rejections: [], onSend: null};
  const connection = {
    async getSignaturesForAddress() { return [{signature: 'sig1', err: null}, {signature: 'bad', err: {}}]; },
    async sendRawTransaction() { state.sends++; if (state.sendError) throw state.sendError; state.onSend?.(); return 'ok'; },
    async getSignatureStatus() { return {value: state.statusValue}; },
    async isBlockhashValid() { return {value: state.blockValid}; },
  };
  const deps = {
    enabled: () => true,
    connection: () => connection,
    programId: () => PROGRAM,
    idl,
    inspect: async () => { if (state.inspectError) throw state.inspectError; },
    fetchReceipt: async (_c, request) => state.receipts.get(request.toBase58()) ?? null,
    expectedSubmit: submit,
    allow: () => true,
    recordRejection: entry => state.rejections.push(entry),
    explainRejection: detail => 'explained:' + detail.slice(0, 20),
  };
  return {agent, vault, recipient, state, deps};
}

async function signedTx(w, {nonce = 1, amount = 1_000_000, label = 'Demo mağaza', extra = [], signers = [], feePayer, mutate} = {}) {
  const expiresAt = new BN(Math.floor(Date.now() / 1000) + 300);
  const built = await submit(w.agent.publicKey, w.vault, w.recipient, new BN(nonce), new BN(amount), expiresAt, label);
  if (mutate) mutate(built.instruction);
  const tx = new Transaction({feePayer: feePayer ?? w.agent.publicKey, blockhash: BLOCKHASH, lastValidBlockHeight: 100}).add(built.instruction, ...extra);
  tx.sign(...(signers.length ? signers : [w.agent]));
  return {tx, request: built.request, expiresAt, amount: new BN(amount), label};
}

const post = (api, body, headers = {'content-type': 'application/json'}) => api.POST(new Request('http://x/api/agent/payments', {method: 'POST', headers, body}));
const postTx = (api, tx) => post(api, JSON.stringify({transaction: tx.serialize({requireAllSignatures: false, verifySignatures: false}).toString('base64')}));
const receiptFor = (built, w, status, reason = 0) => ({recipient: w.recipient, amount: built.amount, expiresAt: built.expiresAt, recipientLabel: built.label, status, reason});

test('disabled API answers 503 without touching the chain', async () => {
  const w = world();
  const api = createPaymentApi({...w.deps, enabled: () => false});
  const res = await post(api, '{}');
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, 'API_DISABLED');
  assert.equal(w.state.sends, 0);
});

test('rejects wrong media type, oversized and malformed bodies', async () => {
  const api = createPaymentApi(world().deps);
  assert.equal((await post(api, '{}', {'content-type': 'text/plain'})).status, 415);
  const big = await post(api, JSON.stringify({transaction: 'A'.repeat(4000)}));
  assert.equal(big.status, 413);
  assert.equal((await big.json()).code, 'BODY_TOO_LARGE');
  assert.equal((await post(api, 'not json')).status, 400);
  const bad = await post(api, JSON.stringify({transaction: 'AAAA'}));
  assert.equal(bad.status, 400);
  assert.equal(bad.headers.get('cache-control'), 'no-store');
});

test('a valid signed request is relayed once and reports the on-chain receipt', async () => {
  const w = world();
  const api = createPaymentApi(w.deps);
  const built = await signedTx(w);
  w.state.onSend = () => w.state.receipts.set(built.request.toBase58(), receiptFor(built, w, 1));
  const res = await postTx(api, built.tx);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.deepEqual([body.status, body.paid, body.reason, body.requestId], ['paid', true, 'none', built.request.toBase58()]);
  assert.equal(w.state.sends, 1);
  // Retrying the identical signed transaction is answered from chain: no second send, no double payment.
  const again = await postTx(api, built.tx);
  assert.equal(again.status, 200);
  assert.equal((await again.json()).status, 'paid');
  assert.equal(w.state.sends, 1);
});

test('receipt states map to stable statuses; HTTP 200 alone is not success', async () => {
  const w = world();
  const api = createPaymentApi(w.deps);
  for (const [status, reason, name, reasonCode] of [[0, 10, 'pending_owner', 'awaiting_owner_approval'], [2, 7, 'rejected', 'over_daily_limit'], [3, 1, 'expired', 'expired']]) {
    const built = await signedTx(w, {nonce: 10 + status});
    w.state.receipts.set(built.request.toBase58(), receiptFor(built, w, status, reason));
    const res = await postTx(api, built.tx);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual([body.status, body.paid, body.reason], [name, false, reasonCode]);
  }
});

test('same nonce for a different payment is a conflict', async () => {
  const w = world();
  const api = createPaymentApi(w.deps);
  const built = await signedTx(w, {amount: 2_000_000});
  w.state.receipts.set(built.request.toBase58(), {...receiptFor(built, w, 1), amount: new BN(1_000_000)});
  const res = await postTx(api, built.tx);
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'NONCE_CONFLICT');
  assert.equal(w.state.sends, 0);
});

test('rejects extra instructions, extra signers, other programs, tampered accounts and missing signatures', async () => {
  const w = world();
  const api = createPaymentApi(w.deps);
  const memo = SystemProgram.transfer({fromPubkey: w.agent.publicKey, toPubkey: w.recipient, lamports: 1});
  assert.equal((await (await postTx(api, (await signedTx(w, {extra: [memo]})).tx)).json()).code, 'INVALID_TRANSACTION');

  const payer = Keypair.generate();
  const twoSigners = await signedTx(w, {feePayer: payer.publicKey, signers: [payer, w.agent]});
  assert.equal((await (await postTx(api, twoSigners.tx)).json()).code, 'INVALID_TRANSACTION');

  const otherProgram = await signedTx(w, {mutate: ix => { ix.programId = Keypair.generate().publicKey; }});
  assert.equal((await (await postTx(api, otherProgram.tx)).json()).code, 'UNEXPECTED_INSTRUCTION');

  const swapped = await signedTx(w, {mutate: ix => { [ix.keys[4], ix.keys[5]] = [ix.keys[5], ix.keys[4]]; }});
  const res = await postTx(api, swapped.tx);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'ACCOUNT_MISMATCH');

  const unsigned = (await signedTx(w)).tx;
  unsigned.signatures[0].signature = Buffer.alloc(64);
  assert.equal((await postTx(api, unsigned)).status, 400);

  const longLabel = await signedTx(w, {label: 'ş'.repeat(33)});
  assert.equal((await (await postTx(api, longLabel.tx)).json()).code, 'INVALID_LABEL');
  assert.equal(w.state.sends, 0);
});

test('preflight failure is 422, records owner feedback and is never re-broadcast', async () => {
  const w = world();
  const api = createPaymentApi(w.deps);
  const built = await signedTx(w);
  w.state.sendError = new SendTransactionError({action: 'send', signature: 'x', transactionMessage: 'Transaction simulation failed: Error processing Instruction 0', logs: ['Program log: AnchorError caused by account: agent. Error Code: AccountNotInitialized.']});
  const res = await postTx(api, built.tx);
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.code, 'SIMULATION_FAILED');
  assert.match(body.detail, /AccountNotInitialized/);
  assert.equal(w.state.rejections.length, 1);
  assert.equal(w.state.rejections[0].vault, w.vault.toBase58());
});

test('expired blockhash is 409, unknown send outcome is 202 verifying, RPC outage is 503', async () => {
  const w = world();
  const api = createPaymentApi(w.deps);
  w.state.sendError = new Error('socket hang up');
  w.state.blockValid = false;
  assert.equal((await postTx(api, (await signedTx(w, {nonce: 2})).tx)).status, 409);
  w.state.blockValid = true;
  const verifying = await postTx(api, (await signedTx(w, {nonce: 3})).tx);
  assert.equal(verifying.status, 202);
  assert.equal((await verifying.json()).status, 'verifying');
  w.state.statusValue = {err: {InstructionError: [0, 'Custom']}};
  assert.equal((await postTx(api, (await signedTx(w, {nonce: 4})).tx)).status, 422);
  w.state.inspectError = new Error('wrong cluster');
  assert.equal((await postTx(api, (await signedTx(w, {nonce: 5})).tx)).status, 503);
});

test('GET reports receipts, 404 before one exists, 400 for bad input, 429 when limited', async () => {
  const w = world();
  const api = createPaymentApi(w.deps);
  const built = await signedTx(w);
  const get = id => api.GET(new Request('http://x/api/agent/payments?requestId=' + id));
  assert.equal((await get('nope')).status, 400);
  assert.equal((await get(built.request.toBase58())).status, 404);
  w.state.receipts.set(built.request.toBase58(), receiptFor(built, w, 0, 10));
  const res = await get(built.request.toBase58());
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual([body.status, body.signatures], ['pending_owner', ['sig1']]);
  const limited = createPaymentApi({...w.deps, allow: () => false});
  assert.equal((await limited.GET(new Request('http://x/?requestId=' + built.request.toBase58()))).status, 429);
});

test('memory rate limiter allows a burst per key, then blocks until the window passes', () => {
  let t = 0;
  const allow = memoryRateLimiter(2, 1000, () => t);
  assert.equal(allow(['a']), true);
  assert.equal(allow(['a']), true);
  assert.equal(allow(['a']), false);
  assert.equal(allow(['b']), true);
  t = 1001;
  assert.equal(allow(['a']), true);
});
