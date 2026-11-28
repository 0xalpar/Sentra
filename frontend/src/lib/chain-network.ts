import {Connection, PublicKey} from '@solana/web3.js';
import {inspectLocalnet, readVaults} from './agentvault-localnet';
import {chainConfig, DEVNET_GENESIS, modeLabel, serverConfig, type ChainConfig} from './runtime-config';

export class ChainMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChainMismatchError';
  }
}

export function configuredProgramId(config: ChainConfig = chainConfig()) {
  return new PublicKey(config.programId);
}

// One connection per RPC URL. A new Connection per call opened new sockets every
// refresh, and the public Devnet RPC answers that with 429 "Connection rate limits exceeded".
// Rate-limit retries stay on: web3.js backs off and retries a 429 a few times.
const connections = new Map<string, Connection>();
function shared(url: string, wsEndpoint?: string) {
  const key = `${url}|${wsEndpoint ?? ''}`;
  let c = connections.get(key);
  if (!c) { c = new Connection(url, {commitment: 'confirmed', wsEndpoint}); connections.set(key, c); }
  return c;
}

/** Browser connection: the public RPC from NEXT_PUBLIC_* settings. */
export function chainConnection(config: ChainConfig = chainConfig()) {
  return shared(config.rpcUrl, config.wsUrl);
}

/** Server connection for API routes. May use a private RPC that never reaches the browser. */
export function serverConnection() {
  return shared(serverConfig().serverRpcUrl);
}

// The cluster, program and mint do not change while a page is open: check once per
// connection and program, and again only after a failure or five minutes.
const INSPECT_TTL_MS = 5 * 60_000;
const inspected = new WeakMap<Connection, {key: string; at: number; result: Promise<unknown>}>();

/** Confirms the RPC serves the expected cluster, the program is deployed and the USDC mint has 6 decimals. */
export async function inspectChain(c: Connection, config: ChainConfig = chainConfig()) {
  const key = `${config.network}|${config.programId}`;
  const cached = inspected.get(c);
  if (cached && cached.key === key && Date.now() - cached.at < INSPECT_TTL_MS) return cached.result as ReturnType<typeof inspectLocalnet>;
  const result = (async () => {
    if (config.network === 'devnet' && await c.getGenesisHash() !== DEVNET_GENESIS) {
      throw new ChainMismatchError('The RPC is not connected to the expected Solana Devnet.');
    }
    return inspectLocalnet(c, configuredProgramId(config));
  })();
  inspected.set(c, {key, at: Date.now(), result});
  result.catch(() => { if (inspected.get(c)?.result === result) inspected.delete(c); });
  return result;
}

export function readChainVaults(c: Connection, owner: string) {
  return readVaults(c, owner, configuredProgramId());
}

/** Visible network label; 'Configuration error' when the chain settings are invalid. */
export const chainLabel = modeLabel();

/** User-facing text for an error; replaces raw RPC rate-limit JSON with a short Turkish hint. */
export function rpcErrorText(error: unknown, fallback: string) {
  const text = error instanceof Error ? error.message : '';
  if (/\b429\b|rate limit|Too many requests/i.test(text)) return 'The Solana network server is busy (rate limit). Wait a few seconds and press Refresh.';
  return text || fallback;
}
