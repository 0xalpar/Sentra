const {test} = require('node:test');
const assert = require('node:assert/strict');
const log = require('../.rejection-build/rejection-log.js');

const entry = (vault, signature, extra = {}) => ({at: 1, vault, agentKey: 'A', recipient: 'R', amount: '1000000', nonce: '1', reason: 'x', signature, ...extra});

test('keeps newest first, ignores repeats and caps per vault', () => {
  log.clearRejections();
  log.recordRejection(entry('V', 's1'));
  log.recordRejection(entry('V', 's2'));
  log.recordRejection(entry('V', 's1'));
  assert.deepEqual(log.rejectionsFor('V').map(r => r.signature), ['s2', 's1']);
  for (let i = 0; i < log.MAX_PER_VAULT + 10; i++) log.recordRejection(entry('V', 'n' + i));
  assert.equal(log.rejectionsFor('V').length, log.MAX_PER_VAULT);
  assert.deepEqual(log.rejectionsFor('other'), []);
});

test('evicts the oldest vault when full', () => {
  log.clearRejections();
  for (let i = 0; i < log.MAX_VAULTS + 1; i++) log.recordRejection(entry('V' + i, 's'));
  assert.deepEqual(log.rejectionsFor('V0'), []);
  assert.equal(log.rejectionsFor('V' + log.MAX_VAULTS).length, 1);
});

test('explains program errors in Turkish', () => {
  assert.match(log.explainRejection('AnchorError caused by account: agent. Error Code: AccountNotInitialized.'), /kayıtlı değil/);
  assert.match(log.explainRejection('Error Code: Replay. Error Message: Nonce must increase.'), /Nonce/);
  assert.match(log.explainRejection('Error Code: InvalidExpiry.'), /24 saati/);
  assert.match(log.explainRejection('Error Code: WrongAgent.'), /eşleşmiyor/);
  assert.match(log.explainRejection('Transfer: insufficient lamports 0, need 2039280'), /SOL yok/);
  assert.match(log.explainRejection('something else'), /reddetti/);
});
