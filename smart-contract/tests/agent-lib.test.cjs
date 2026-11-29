// Offline checks for the agent-side scripts. No validator, RPC or API is contacted.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {BN, BorshInstructionCoder} = require('@coral-xyz/anchor');
const {Keypair, PublicKey} = require('@solana/web3.js');
const lib = require('../scripts/agent-lib.cjs');

const PROGRAM = '5LBuCjjptnCXq4SeQx9kovj9r12WZHs5GqsaELTzSyZB';
const BLOCKHASH = '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi';

test('settings default to localnet and never accept another cluster by accident', () => {
  const local = lib.settings({});
  assert.equal(local.network, 'localnet');
  assert.equal(local.rpcUrl, 'http://127.0.0.1:8899/');
  assert.equal(local.apiUrl, 'http://127.0.0.1:3000');
  assert.equal(local.programId.toBase58(), local.idl.address);
  assert.throws(() => lib.settings({VAULTGUARD_NETWORK:'mainnet-beta'}), /Mainnet desteklenmez/);
  assert.throws(() => lib.settings({VAULTGUARD_RPC_URL:'https://api.devnet.solana.com'}), /yalnızca yerel/);
  assert.throws(() => lib.settings({VAULTGUARD_NETWORK:'devnet'}), /VAULTGUARD_PROGRAM_ID/);
  assert.throws(() => lib.settings({VAULTGUARD_NETWORK:'devnet', VAULTGUARD_PROGRAM_ID:PROGRAM, VAULTGUARD_RPC_URL:'http://example.org'}), /https/);
  const devnet = lib.settings({VAULTGUARD_NETWORK:'devnet', VAULTGUARD_PROGRAM_ID:PROGRAM, VAULTGUARD_API_URL:'https://vaultguard.example/app/'});
  assert.equal(devnet.rpcUrl, 'https://api.devnet.solana.com/');
  assert.equal(devnet.apiUrl, 'https://vaultguard.example');
  assert.equal(devnet.programId.toBase58(), PROGRAM);
});

test('amounts and nonces must be positive u64 integers', () => {
  assert.equal(lib.u64('18446744073709551615', 'n').toString(), '18446744073709551615');
  for (const bad of ['0', '-1', '1.5', '1e6', '', undefined, '18446744073709551616']) assert.throws(() => lib.u64(bad, 'n'));
});

test('a payment is one agent-signed submitPayment instruction in the order the API checks', async () => {
  const config = lib.settings({VAULTGUARD_NETWORK:'devnet', VAULTGUARD_PROGRAM_ID:PROGRAM});
  const {program} = lib.openProgram(config);
  const signer = Keypair.generate();
  const vault = Keypair.generate().publicKey, recipient = Keypair.generate().publicKey;
  const nonce = new BN(7), amount = new BN(1_500_000), expiresAt = new BN(1_900_000_000);
  const {transaction, request, agent} = await lib.buildPayment(program, signer, {vault, recipient, amount, nonce, expiresAt, label:'Kira ödemesi', blockhash:BLOCKHASH});

  assert.equal(transaction.instructions.length, 1);
  assert.ok(transaction.feePayer.equals(signer.publicKey));
  assert.ok(transaction.verifySignatures());
  const [ix] = transaction.instructions;
  assert.equal(ix.programId.toBase58(), PROGRAM);
  const expected = lib.addresses(new PublicKey(PROGRAM), vault, signer.publicKey, nonce);
  assert.ok(expected.agent.equals(agent) && expected.request.equals(request));
  assert.deepEqual(ix.keys.slice(0, 8).map(key => key.pubkey.toBase58()), [
    signer.publicKey, vault, agent, request, expected.guard, lib.USDC_MINT, lib.tokenAddress(vault), recipient,
  ].map(String));
  assert.deepEqual(ix.keys.filter(key => key.isSigner).map(key => key.pubkey.toBase58()), [signer.publicKey.toBase58()]);

  // The API decodes with the Program's camel-cased IDL, exactly like this.
  const decoded = new BorshInstructionCoder(program.idl).decode(ix.data);
  assert.equal(decoded.name, 'submitPayment');
  assert.equal(decoded.data.nonce.toString(), '7');
  assert.equal(decoded.data.amount.toString(), '1500000');
  assert.equal(decoded.data.expiresAt.toString(), '1900000000');
  assert.equal(decoded.data.recipientLabel, 'Kira ödemesi');
  // The signed bytes survive the base64 round trip the API performs.
  const wire = transaction.serialize().toString('base64');
  assert.match(wire, /^[A-Za-z0-9+/]+={0,2}$/);
  assert.ok(Buffer.byteLength(JSON.stringify({transaction: wire})) <= 3000);

  await assert.rejects(lib.buildPayment(program, signer, {vault, recipient, amount, nonce, expiresAt, label:'  ', blockhash:BLOCKHASH}), /etiketi/);
  await assert.rejects(lib.buildPayment(program, signer, {vault, recipient, amount, nonce, expiresAt, label:'ş'.repeat(33), blockhash:BLOCKHASH}), /etiketi/);
});

test('one interpreter for API answers and chain receipts; only paid exits 0', () => {
  const body = (status, reason = 'none') => ({ok: true, status, reason});
  const cases = [
    [{http: 200, body: body('paid')}, 'paid', 0, true],
    [{http: 200, body: body('pending_owner', 'awaiting_owner_approval')}, 'pending_owner', 10, false],
    [{http: 202, body: {ok: true, status: 'verifying'}}, 'verifying', 11, false],
    [{http: 200, body: body('rejected', 'over_daily_limit')}, 'rejected', 20, true],
    [{http: 200, body: body('expired', 'expired')}, 'expired', 21, true],
    [{http: 400, body: {ok: false, code: 'ACCOUNT_MISMATCH', error: 'x'}}, 'invalid', 30, true],
    [{http: 422, body: {ok: false, code: 'SIMULATION_FAILED', error: 'x', detail: 'Replay'}}, 'invalid', 30, true],
    [{http: 503, body: {ok: false, error: 'down'}}, 'infrastructure', 40, false],
    [{http: 0, body: {error: 'API erişilemiyor'}}, 'infrastructure', 40, false],
    [{http: 404, body: {ok: false, code: 'NOT_FOUND'}}, 'verifying', 11, false],
  ];
  for (const [answer, outcome, exitCode, final] of cases) {
    const r = lib.interpret(answer);
    assert.deepEqual([r.outcome, r.exitCode, r.final], [outcome, exitCode, final], JSON.stringify(answer));
  }
  assert.match(lib.interpret({http: 200, body: body('rejected', 'over_daily_limit')}).text, /Günlük limit/);
  const request = Keypair.generate().publicKey;
  assert.deepEqual(lib.receiptToBody(request, {status: 0, reason: 10}), {ok: true, requestId: request.toBase58(), status: 'pending_owner', paid: false, reason: 'awaiting_owner_approval'});
  assert.equal(lib.interpret({http: 200, body: lib.receiptToBody(request, {status: 1, reason: 0})}).exitCode, 0);
});

function fakeWorld({existing = null, answers = [], polls = [], height = 0} = {}) {
  const config = lib.settings({VAULTGUARD_NETWORK: 'devnet', VAULTGUARD_PROGRAM_ID: PROGRAM});
  const {program} = lib.openProgram(config);
  program.account.paymentRequest.fetchNullable = async () => existing;
  const posted = [];
  const connection = {
    getLatestBlockhash: async () => ({blockhash: BLOCKHASH, lastValidBlockHeight: 100}),
    getBlockHeight: async () => height,
  };
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    if (init?.method === 'POST') {
      posted.push(JSON.parse(init.body).transaction);
      const next = answers.shift() ?? {http: 202, body: {ok: true, status: 'verifying'}};
      if (next.throw) throw next.throw;
      return {status: next.http, json: async () => next.body};
    }
    const next = polls.shift() ?? {http: 404, body: {ok: false, code: 'NOT_FOUND'}};
    return {status: next.http, json: async () => next.body};
  };
  return {config, program, connection, posted, restore: () => { global.fetch = realFetch; }};
}
const args = (w, extra = {}) => ({config: w.config, connection: w.connection, program: w.program, signer: SIGNER, vault: VAULT, recipient: RECIPIENT, amount: new BN(1_000_000), nonce: new BN(3), label: 'Kira', attempts: 4, delayMs: 0, sleep: async () => {}, ...extra});
const SIGNER = Keypair.generate(), VAULT = Keypair.generate().publicKey, RECIPIENT = Keypair.generate().publicKey;

test('an existing receipt is reported without signing or posting', async () => {
  const w = fakeWorld({existing: {recipient: RECIPIENT, amount: new BN(1_000_000), recipientLabel: 'Kira', status: 1, reason: 0}});
  try {
    const r = await lib.submitAndWait(args(w));
    assert.deepEqual([r.outcome, r.reused, w.posted.length], ['paid', true, 0]);
  } finally { w.restore(); }
  const conflict = fakeWorld({existing: {recipient: RECIPIENT, amount: new BN(2), recipientLabel: 'Kira', status: 1, reason: 0}});
  try { await assert.rejects(lib.submitAndWait(args(conflict)), /farklı bir ödemeye/); }
  finally { conflict.restore(); }
});

test('retries resend the same signed bytes and stop at the receipt', async () => {
  const w = fakeWorld({
    answers: [{throw: new Error('ECONNRESET')}, {http: 503, body: {ok: false, error: 'down'}}],
    polls: [{http: 404, body: {}}, {http: 200, body: {ok: true, status: 'paid', reason: 'none'}}],
  });
  try {
    const r = await lib.submitAndWait(args(w));
    assert.equal(r.outcome, 'paid');
    assert.equal(r.exitCode, 0);
    assert.ok(w.posted.length >= 2);
    assert.equal(new Set(w.posted).size, 1, 'every post carries the identical signed transaction');
  } finally { w.restore(); }
});

test('pending owner approval is not success, and an expired blockhash without receipt is reported as expired', async () => {
  const pending = fakeWorld({answers: [{http: 200, body: {ok: true, status: 'pending_owner', reason: 'awaiting_owner_approval'}}]});
  try {
    const r = await lib.submitAndWait(args(pending));
    assert.deepEqual([r.outcome, r.exitCode], ['pending_owner', 10]);
  } finally { pending.restore(); }
  const lost = fakeWorld({height: 1000});
  try {
    const r = await lib.submitAndWait(args(lost));
    assert.deepEqual([r.outcome, r.exitCode], ['expired', 21]);
  } finally { lost.restore(); }
});
