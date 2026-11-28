"use client";
import {PublicKey} from '@solana/web3.js';
import Link from 'next/link';
import {usePathname} from 'next/navigation';
import {useEffect, useRef, useState} from 'react';
import {useWalletConnection} from './WalletProvider';
import {chainAgents, chainPayments} from '../lib/chain-client';
import {chainConnection, readChainVaults} from '../lib/chain-network';
import {chainModeRequested} from '../lib/runtime-config';
import {collectAlerts, freshAlerts, summarize, NOTIFICATION_PREFERENCE_KEY, type AlertSource, type ChainAlert} from '../lib/chain-alerts';

const POLL_MS = 30_000;
const MAX_SYSTEM_NOTIFICATIONS = 3;

function systemNotificationsEnabled() {
  try {
    return typeof Notification !== 'undefined' && Notification.permission === 'granted'
      && localStorage.getItem(NOTIFICATION_PREFERENCE_KEY) !== 'false';
  } catch { return false; }
}

function notify(alerts: ChainAlert[]) {
  if (!alerts.length || !systemNotificationsEnabled()) return;
  const shown = alerts.length > MAX_SYSTEM_NOTIFICATIONS
    ? [{id:'summary', title:'VaultGuard', body:summarize(alerts)}]
    : alerts;
  for (const alert of shown) {
    try {
      // `tag` replaces an earlier notification for the same item instead of stacking.
      const notification = new Notification(alert.title, {body: alert.body, tag: `vaultguard:${alert.id}`});
      notification.onclick = () => { window.focus(); notification.close(); };
    } catch { /* Some browsers only allow notifications from a service worker. The in-app banner still shows. */ }
  }
}

/**
 * Chain mode only. Watches the connected owner's vaults and surfaces pending approvals
 * and suspended agents as an in-app banner plus optional browser notifications.
 * Nothing is sent to any server; this runs while the app is open in a tab.
 */
export default function ChainAlerts() {
  const enabled = chainModeRequested;
  const {connection} = useWalletConnection();
  const owner = enabled ? connection?.address : undefined;
  const pathname = usePathname();
  const [state, setState] = useState<{owner: string; alerts: ChainAlert[]}>();
  const seen = useRef<{owner: string; ids: Set<string>} | null>(null);

  useEffect(() => {
    if (!owner) return;
    let disposed = false;
    let loading = false;
    async function poll() {
      if (loading || !owner) return;
      loading = true;
      try {
        const c = chainConnection();
        const vaults = await readChainVaults(c, owner);
        const sources: AlertSource[] = await Promise.all(vaults.map(async vault => {
          const key = new PublicKey(vault.address);
          const [agents, payments] = await Promise.all([chainAgents(c, key), chainPayments(c, key)]);
          return {
            vault: vault.address,
            agents: agents.map(row => ({address: row.address.toBase58(), status: row.account.status})),
            payments: payments.map(row => ({
              address: row.address.toBase58(), status: row.account.status, amount: row.account.amount.toString(),
              recipient: row.account.recipient.toBase58(), label: row.account.recipientLabel,
              // i64 on chain; anything beyond the safe range is treated as "not expired" and re-checked by the program.
              expiresAt: row.account.expiresAt.bitLength() > 53 ? Number.MAX_SAFE_INTEGER : row.account.expiresAt.toNumber(),
            })),
          };
        }));
        if (disposed) return;
        const alerts = collectAlerts(sources, Math.floor(Date.now() / 1000));
        // The first snapshot for an owner is the baseline: existing items show in the banner without a burst of system notifications.
        if (seen.current?.owner === owner) notify(freshAlerts(seen.current.ids, alerts));
        seen.current = {owner, ids: new Set(alerts.map(alert => alert.id))};
        setState({owner, alerts});
      } catch {
        /* RPC hiccups are reported by the screens themselves; keep the last known alerts. */
      } finally { loading = false; }
    }
    void poll();
    const timer = setInterval(poll, POLL_MS);
    return () => { disposed = true; clearInterval(timer); };
  }, [owner]);

  const alerts = state && state.owner === owner ? state.alerts : [];
  if (!owner || !alerts.length || pathname === '/approvals') return null;
  return <div role="status" className="adaptive-status adaptive-status-warning" style={{marginBottom:'1rem'}}>
    <span>{summarize(alerts)}. <Link href="/approvals">Onaylarım ekranını aç</Link></span>
  </div>;
}
