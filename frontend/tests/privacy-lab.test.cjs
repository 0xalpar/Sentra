const {test} = require('node:test');
const assert = require('node:assert/strict');
const lab = require('../.privacy-build/privacy-lab.js');

test('Privacy Lab is off by default and never claims an integration', async () => {
  const off = lab.parsePrivacyLab({});
  assert.deepEqual([off.mode, off.integrated, off.label, off.apiKeyConfigured], ['off', false, 'Kapalı', false]);
  const on = lab.parsePrivacyLab({flag: 'devnet', network: 'devnet', apiKey: 'secret'});
  assert.deepEqual([on.mode, on.integrated, on.apiKeyConfigured], ['devnet', false, true]);
  assert.ok(!JSON.stringify(on).includes('secret'), 'the key is never returned');
  assert.throws(() => lab.parsePrivacyLab({flag: 'devnet', network: 'localnet'}), /Devnet/);
  assert.throws(() => lab.parsePrivacyLab({flag: 'mainnet'}), /off/);
  for (const op of ['privateDeposit', 'privateBalance', 'privateTransfer', 'publicWithdraw']) {
    assert.deepEqual(await lab.unavailablePrivacyRing[op]({}), {status: 'not_integrated'});
  }
});
