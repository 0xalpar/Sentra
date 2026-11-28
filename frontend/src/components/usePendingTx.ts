'use client';
import {useCallback, useEffect, useMemo, useSyncExternalStore} from 'react';
import {chainConnection} from '../lib/chain-network';
import {classifyPending, clearPending, onPendingChange, parsePending, readPendingRaw, type PendingOutcome, type PendingScope, type PendingTx} from '../lib/pending-tx';
import {chainConfig} from '../lib/runtime-config';

/**
 * Shared lock for owner transactions with an unknown result. Every chain screen of the same owner,
 * network and program sees the same record, including after a reload.
 */
export function usePendingTx(owner: string | undefined, onSettled?: (outcome: Exclude<PendingOutcome, 'unknown'>, item: PendingTx) => void) {
  const config = chainConfig();
  const scope = useMemo<PendingScope | null>(() => owner ? {network: config.network, programId: config.programId, owner} : null, [owner, config.network, config.programId]);
  const raw = useSyncExternalStore(onPendingChange, () => scope ? readPendingRaw(scope) : null, () => null);
  const pending = useMemo(() => scope ? parsePending(raw, scope) : undefined, [raw, scope]);

  const check = useCallback(async (): Promise<PendingOutcome | 'none'> => {
    if (!pending || !scope) return 'none';
    const c = chainConnection();
    const [height, status] = await Promise.all([
      c.getBlockHeight('finalized'),
      c.getSignatureStatus(pending.signature, {searchTransactionHistory: true}),
    ]);
    const outcome = classifyPending(status.value, height, pending);
    if (outcome !== 'unknown') {
      clearPending(scope);
      onSettled?.(outcome, pending);
    }
    return outcome;
  }, [pending, scope, onSettled]);

  // Checks right after a reload and then every 10 seconds while something is pending.
  useEffect(() => {
    if (!pending) return;
    const run = () => { void check().catch(() => undefined); };
    const first = setTimeout(run, 0);
    const timer = setInterval(run, 10_000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [pending, check]);

  return {pending, scope, check};
}
