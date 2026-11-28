const {test} = require('node:test');
const assert = require('node:assert/strict');
const {parsePending, classifyPending, pendingKey, loadPending, savePending, clearPending} = require('../.pending-build/pending-tx.js');

const scope = {network: 'devnet', programId: '5LBuCjjptnCXq4SeQx9kovj9r12WZHs5GqsaELTzSyZB', owner: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin'};
const item = {signature: '5'.repeat(88), lastValidBlockHeight: 1000, action: 'deposit', ...scope, vault: '11111111111111111111111111111111', createdAt: 1};
const memory = () => { const m = new Map(); return {getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k), m}; };

test('records are scoped to owner, network and program and must be well formed', () => {
  assert.deepEqual(parsePending(JSON.stringify(item), scope), item);
  assert.equal(parsePending(JSON.stringify({...item, network: 'localnet'}), scope), undefined);
  assert.equal(parsePending(JSON.stringify({...item, owner: '11111111111111111111111111111111'}), scope), undefined);
  assert.equal(parsePending(JSON.stringify({...item, action: 'transfer'}), scope), undefined);
  assert.equal(parsePending(JSON.stringify({...item, lastValidBlockHeight: 0}), scope), undefined);
  assert.equal(parsePending('{', scope), undefined);
  assert.match(pendingKey(scope), /devnet/);
});

test('the lock is released only on a final answer or after finalized expiry', () => {
  assert.equal(classifyPending({err: {x: 1}}, 0, item), 'failed');
  assert.equal(classifyPending({err: null, confirmationStatus: 'confirmed'}, 0, item), 'confirmed');
  assert.equal(classifyPending({err: null, confirmationStatus: 'processed'}, 5000, item), 'unknown');
  assert.equal(classifyPending(null, 1000, item), 'unknown');
  assert.equal(classifyPending(null, 1001, item), 'expired');
});

test('save, load and clear survive a reload of the same tab storage', () => {
  const store = memory();
  savePending(item, store);
  assert.deepEqual(loadPending(scope, store), item);
  clearPending(scope, store);
  assert.equal(loadPending(scope, store), undefined);
});
