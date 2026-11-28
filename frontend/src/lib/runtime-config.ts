import idl from '../idl/agentvault.json';

/**
 * The one place that reads and validates VaultGuard's runtime configuration.
 *
 * Browser values (NEXT_PUBLIC_*) are inlined into the client bundle by Next.js, so they must never
 * hold credentials. A private RPC (for example a Helius URL with an api-key) goes in
 * VAULTGUARD_SERVER_RPC_URL, which only the API routes read.
 *
 * Invalid or incomplete chain settings throw instead of falling back to Localnet or demo data.
 */

export const DEVNET_USDC_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
export const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const DEVNET_PUBLIC_RPC = 'https://api.devnet.solana.com';
export const LOCALNET_RPC = 'http://127.0.0.1:8899';
export const LOCALNET_WS = 'ws://127.0.0.1:8900';
const LOCAL_SERVER_HOSTS = ['127.0.0.1', 'localhost', '[::1]', 'host.docker.internal'];
const BASE58_KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export type Network = 'localnet' | 'devnet';
export type DemoConfig = {mode: 'demo'; label: 'Demo'};
export type ChainConfig = {
  mode: 'chain';
  network: Network;
  label: 'Localnet' | 'Devnet';
  rpcUrl: string;
  wsUrl?: string;
  programId: string;
  mint: string;
};
export type RuntimeConfig = DemoConfig | ChainConfig;
export type ServerConfig = {agentApi: boolean; serverRpcUrl: string};

export type BrowserEnv = {
  mode?: string;
  network?: string;
  rpcUrl?: string;
  wsUrl?: string;
  programId?: string;
  mint?: string;
};
export type ServerEnv = {agentApi?: string; serverRpcUrl?: string};

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const clean = (value?: string) => value?.trim() || undefined;

function parseUrl(value: string, name: string) {
  try { return new URL(value); }
  catch { throw new ConfigError(`${name} geçerli bir adres değil.`); }
}

function credentialLike(url: URL) {
  return Boolean(url.username || url.password || [...url.searchParams.keys()].some(key => /key|token|secret|auth/i.test(key)));
}

export function parseRuntimeConfig(env: BrowserEnv, idlAddress: string = idl.address): RuntimeConfig {
  const mode = clean(env.mode) ?? 'demo';
  if (mode === 'demo') return {mode: 'demo', label: 'Demo'};
  if (mode !== 'chain') throw new ConfigError('NEXT_PUBLIC_VAULTGUARD_MODE "demo" veya "chain" olmalı.');

  const network = clean(env.network);
  if (network !== 'localnet' && network !== 'devnet') throw new ConfigError('Chain modunda NEXT_PUBLIC_SOLANA_NETWORK "localnet" veya "devnet" olmalı.');

  const programId = clean(env.programId);
  if (!programId || !BASE58_KEY.test(programId)) throw new ConfigError('NEXT_PUBLIC_AGENTVAULT_PROGRAM_ID geçerli bir program adresi olmalı.');
  if (programId !== idlAddress) throw new ConfigError('NEXT_PUBLIC_AGENTVAULT_PROGRAM_ID, frontend/src/idl/agentvault.json içindeki adresle aynı olmalı. IDL’yi dağıtılan programla eşitleyin.');

  const mint = clean(env.mint) ?? DEVNET_USDC_MINT;
  if (mint !== DEVNET_USDC_MINT) throw new ConfigError('Program yalnızca Circle Devnet USDC mint’ini kabul eder; NEXT_PUBLIC_USDC_MINT bu adres olmalı.');

  if (network === 'localnet') {
    const rpcUrl = clean(env.rpcUrl);
    const wsUrl = clean(env.wsUrl);
    if (rpcUrl !== LOCALNET_RPC || wsUrl !== LOCALNET_WS) throw new ConfigError(`Localnet için NEXT_PUBLIC_SOLANA_RPC_URL=${LOCALNET_RPC} ve NEXT_PUBLIC_SOLANA_WS_URL=${LOCALNET_WS} olmalı.`);
    return {mode: 'chain', network, label: 'Localnet', rpcUrl, wsUrl, programId, mint};
  }

  const rpc = parseUrl(clean(env.rpcUrl) ?? DEVNET_PUBLIC_RPC, 'NEXT_PUBLIC_SOLANA_RPC_URL');
  if (rpc.protocol !== 'https:') throw new ConfigError('Devnet tarayıcı RPC adresi https olmalı.');
  if (credentialLike(rpc)) throw new ConfigError('NEXT_PUBLIC_SOLANA_RPC_URL tarayıcıya gider; API anahtarı içeren RPC adresini VAULTGUARD_SERVER_RPC_URL’ye koyun.');
  let wsUrl: string | undefined;
  if (clean(env.wsUrl)) {
    const ws = parseUrl(clean(env.wsUrl)!, 'NEXT_PUBLIC_SOLANA_WS_URL');
    if (ws.protocol !== 'wss:' || credentialLike(ws)) throw new ConfigError('Devnet WebSocket adresi wss olmalı ve anahtar içermemeli.');
    wsUrl = ws.toString();
  }
  return {mode: 'chain', network, label: 'Devnet', rpcUrl: rpc.toString(), wsUrl, programId, mint};
}

export function parseServerConfig(env: ServerEnv, chain: ChainConfig): ServerConfig {
  const api = clean(env.agentApi);
  if (api && api !== 'localnet' && api !== 'devnet') throw new ConfigError('VAULTGUARD_AGENT_API "localnet" veya "devnet" olmalı.');
  if (api && api !== chain.network) throw new ConfigError('VAULTGUARD_AGENT_API, NEXT_PUBLIC_SOLANA_NETWORK ile aynı ağ olmalı.');
  const raw = clean(env.serverRpcUrl);
  if (!raw) return {agentApi: api === chain.network, serverRpcUrl: chain.rpcUrl};
  const url = parseUrl(raw, 'VAULTGUARD_SERVER_RPC_URL');
  if (chain.network === 'devnet' && url.protocol !== 'https:') throw new ConfigError('Devnet sunucu RPC adresi https olmalı.');
  if (chain.network === 'localnet' && !LOCAL_SERVER_HOSTS.includes(url.hostname)) throw new ConfigError('Localnet sunucu RPC adresi yerel makinede olmalı.');
  return {agentApi: api === chain.network, serverRpcUrl: url.toString()};
}

/** Next.js only inlines NEXT_PUBLIC_* values that are read as literal property accesses. */
function browserEnv(): BrowserEnv {
  return {
    mode: process.env.NEXT_PUBLIC_VAULTGUARD_MODE,
    network: process.env.NEXT_PUBLIC_SOLANA_NETWORK,
    rpcUrl: process.env.NEXT_PUBLIC_SOLANA_RPC_URL,
    wsUrl: process.env.NEXT_PUBLIC_SOLANA_WS_URL,
    programId: process.env.NEXT_PUBLIC_AGENTVAULT_PROGRAM_ID,
    mint: process.env.NEXT_PUBLIC_USDC_MINT,
  };
}

let cached: RuntimeConfig | ConfigError | undefined;
export function runtimeConfig(): RuntimeConfig {
  if (cached === undefined) {
    try { cached = parseRuntimeConfig(browserEnv()); }
    catch (error) { cached = error instanceof ConfigError ? error : new ConfigError(String(error)); }
  }
  if (cached instanceof ConfigError) throw cached;
  return cached;
}

/** True when the build asked for chain mode, even if the rest of the chain settings are invalid. */
export const chainModeRequested = process.env.NEXT_PUBLIC_VAULTGUARD_MODE === 'chain';

export function chainConfig(): ChainConfig {
  const config = runtimeConfig();
  if (config.mode !== 'chain') throw new ConfigError('Bu ekran yalnızca chain modunda çalışır.');
  return config;
}

/** Server-only. Never import from a client component. */
export function serverConfig(): ServerConfig {
  return parseServerConfig({agentApi: process.env.VAULTGUARD_AGENT_API, serverRpcUrl: process.env.VAULTGUARD_SERVER_RPC_URL}, chainConfig());
}

export function modeLabel(): 'Demo' | 'Localnet' | 'Devnet' | 'Yapılandırma hatası' {
  try { return runtimeConfig().label; }
  catch { return 'Yapılandırma hatası'; }
}

export function explorerUrl(kind: 'tx' | 'address', value: string, config: ChainConfig = chainConfig()) {
  const cluster = config.network === 'devnet' ? 'cluster=devnet' : 'cluster=custom&customUrl=' + encodeURIComponent(LOCALNET_RPC);
  return `https://explorer.solana.com/${kind}/${value}?${cluster}`;
}
