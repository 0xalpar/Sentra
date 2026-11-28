import {PublicKey} from '@solana/web3.js';
import {rejectionsFor} from '../../../../lib/rejection-log';
import {serverConfig} from '../../../../lib/runtime-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = {'cache-control': 'no-store'};

/** Requests for this vault that the program refused before opening an on-chain receipt. */
export async function GET(request: Request) {
  let enabled = false;
  try { enabled = serverConfig().agentApi; } catch { /* invalid config: disabled */ }
  if (!enabled) return Response.json({ok: false, code: 'API_DISABLED', error: 'Agent payment API disabled.'}, {status: 503, headers});
  const value = new URL(request.url).searchParams.get('vault');
  let vault: PublicKey;
  try { vault = new PublicKey(value ?? ''); }
  catch { return Response.json({ok: false, code: 'INVALID_ADDRESS', error: 'Invalid vault address.'}, {status: 400, headers}); }
  return Response.json({ok: true, rejections: rejectionsFor(vault.toBase58())}, {headers});
}
