const {test} = require('node:test');
const assert = require('node:assert/strict');
const {collectAlerts, freshAlerts, summarize, formatMicroUsdc} = require('../.chain-build/chain-alerts.js');

const VAULT = 'Vau1t11111111111111111111111111111111111111';
const AGENT = 'Agent1111111111111111111111111111111111111A';
const RECIPIENT = 'Rcpt11111111111111111111111111111111111111Z';
const payment = (address, status, expiresAt = 2_000, extra = {}) => ({address, status, amount:'5000000', recipient:RECIPIENT, label:'Kira', expiresAt, ...extra});

test('micro-USDC is formatted without floating point', () => {
  assert.equal(formatMicroUsdc('5000000'), '5.00');
  assert.equal(formatMicroUsdc('1'), '0.000001');
  assert.equal(formatMicroUsdc('7125001'), '7.125001');
  assert.equal(formatMicroUsdc('18446744073709551615'), '18446744073709.551615');
  assert.equal(formatMicroUsdc('1e6'), '?');
});

test('only unexpired pending payments and suspended agents raise alerts', () => {
  const alerts = collectAlerts([{
    vault:VAULT,
    agents:[{address:AGENT,status:2},{address:'active',status:0},{address:'revoked',status:3}],
    payments:[payment('p-pending',0),payment('p-paid',1),payment('p-rejected',2),payment('p-expired',0,1_000)],
  }], 1_000);
  assert.deepEqual(alerts.map(a => a.id), ['payment:p-pending','agent:'+AGENT]);
  assert.match(alerts[0].body, /^5\.00 test USDC → Rcpt…111Z\./);
  assert.equal(summarize(alerts), '1 payments await your approval · 1 agents suspended');
  assert.equal(summarize([]), '');
});

test('the agent-supplied label is quoted and cannot inject control characters', () => {
  const [alert] = collectAlerts([{vault:VAULT,agents:[],payments:[payment('p',0,2_000,{label:'Onaylandı‮\n\u0007 kasa sahibi'})]}], 1_000);
  assert.ok(alert.body.endsWith("Agent's note: “Onaylandı    kasa sahibi”."));
  assert.ok(!/[\u0000-\u001f‮]/.test(alert.body));
  assert.equal(alert.title, 'A payment is waiting for your approval');
});

test('an alert fires once and again only for a new item', () => {
  const first = collectAlerts([{vault:VAULT,agents:[],payments:[payment('a',0)]}], 1_000);
  const second = collectAlerts([{vault:VAULT,agents:[{address:AGENT,status:2}],payments:[payment('a',0),payment('b',0)]}], 1_000);
  const seen = new Set(first.map(a => a.id));
  assert.deepEqual(freshAlerts(seen, first), []);
  assert.deepEqual(freshAlerts(seen, second).map(a => a.id), ['payment:b','agent:'+AGENT]);
});
