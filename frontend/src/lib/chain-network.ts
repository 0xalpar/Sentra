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

/** Browser connection: the public RPC from NEXT_PUBLIC_* settings. */
export function chainConnection(config: ChainConfig = chainConfig()) {
  return new Connection(config.rpcUrl, {commitment: 'confirmed', wsEndpoint: config.wsUrl, disableRetryOnRateLimit: true});
}

/** Server connection for API routes. May use a private RPC that never reaches the browser. */
export function serverConnection(config: ChainConfig = chainConfig()) {
  return new Connection(serverConfig().serverRpcUrl, {commitment: 'confirmed', disableRetryOnRateLimit: true});
}

/** Confirms the RPC serves the expected cluster, the program is deployed and the USDC mint has 6 decimals. */
export async function inspectChain(c: Connection, config: ChainConfig = chainConfig()) {
  if (config.network === 'devnet' && await c.getGenesisHash() !== DEVNET_GENESIS) {
    throw new ChainMismatchError('RPC, beklenen Solana Devnet zincirine bağlı değil.');
  }
  return inspectLocalnet(c, configuredProgramId(config));
}

export function readChainVaults(c: Connection, owner: string) {
  return readVaults(c, owner, configuredProgramId());
}

/** Visible network label; 'Yapılandırma hatası' when the chain settings are invalid. */
export const chainLabel = modeLabel();
