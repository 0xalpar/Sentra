const {test} = require('node:test');
const assert = require('node:assert/strict');
const {parseRuntimeConfig, parseServerConfig, ConfigError, DEVNET_USDC_MINT, LOCALNET_RPC, LOCALNET_WS} = require('../.config-build/lib/runtime-config.js');

const PROGRAM = '5LBuCjjptnCXq4SeQx9kovj9r12WZHs5GqsaELTzSyZB';
const devnet = extra => ({mode: 'chain', network: 'devnet', programId: PROGRAM, mint: DEVNET_USDC_MINT, ...extra});
const parse = env => parseRuntimeConfig(env, PROGRAM);

test('missing or demo mode is demo; unknown mode fails', () => {
  assert.deepEqual(parse({}), {mode: 'demo', label: 'Demo'});
  assert.deepEqual(parse({mode: 'demo'}), {mode: 'demo', label: 'Demo'});
  assert.throws(() => parse({mode: 'prod'}), ConfigError);
});

test('chain mode never falls back to Localnet', () => {
  assert.throws(() => parse({mode: 'chain'}), /localnet" veya "devnet/);
  assert.throws(() => parse({mode: 'chain', network: 'mainnet'}), ConfigError);
  assert.throws(() => parse({mode: 'chain', network: 'devnet', mint: DEVNET_USDC_MINT}), /PROGRAM_ID/);
});

test('program ID must match the IDL and the mint must be Devnet USDC', () => {
  assert.throws(() => parse(devnet({programId: '11111111111111111111111111111111'})), /IDL/);
  assert.throws(() => parse(devnet({mint: '11111111111111111111111111111111'})), /mint/);
});

test('devnet defaults to the public RPC and refuses credentials in browser URLs', () => {
  const config = parse(devnet());
  assert.equal(config.label, 'Devnet');
  assert.equal(config.rpcUrl, 'https://api.devnet.solana.com/');
  assert.throws(() => parse(devnet({rpcUrl: 'http://api.devnet.solana.com'})), /https/);
  assert.throws(() => parse(devnet({rpcUrl: 'https://devnet.helius-rpc.com/?api-key=abc'})), /VAULTGUARD_SERVER_RPC_URL/);
  assert.throws(() => parse(devnet({wsUrl: 'ws://x'})), /wss/);
});

test('localnet requires the fixed local endpoints', () => {
  assert.throws(() => parse({mode: 'chain', network: 'localnet', programId: PROGRAM, mint: DEVNET_USDC_MINT}), /Localnet/);
  const config = parse({mode: 'chain', network: 'localnet', programId: PROGRAM, mint: DEVNET_USDC_MINT, rpcUrl: LOCALNET_RPC, wsUrl: LOCALNET_WS});
  assert.equal(config.label, 'Localnet');
});

test('server RPC stays server-side and must match the network', () => {
  const chain = parse(devnet());
  assert.deepEqual(parseServerConfig({}, chain), {agentApi: false, serverRpcUrl: chain.rpcUrl});
  const server = parseServerConfig({agentApi: 'devnet', serverRpcUrl: 'https://devnet.helius-rpc.com/?api-key=secret'}, chain);
  assert.equal(server.agentApi, true);
  assert.match(server.serverRpcUrl, /api-key/);
  assert.throws(() => parseServerConfig({agentApi: 'localnet'}, chain), /aynı ağ/);
  assert.throws(() => parseServerConfig({serverRpcUrl: 'http://rpc'}, chain), /https/);
});
