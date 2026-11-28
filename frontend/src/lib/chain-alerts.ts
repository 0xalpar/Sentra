/**
 * Owner-facing alerts derived from chain state. Pure data helpers, so they can be
 * unit-tested without a browser or an RPC connection.
 *
 * Alerts are a convenience, never an authority: every decision is still taken and
 * re-checked by the program when the owner signs.
 */
export const NOTIFICATION_PREFERENCE_KEY = 'agentvault-demo-notifications';
export const PAYMENT_PENDING = 0;
export const AGENT_SUSPENDED = 2;

export type AlertKind = 'pending-payment' | 'suspended-agent';
export type ChainAlert = {id: string; kind: AlertKind; title: string; body: string};
export type AlertSource = {
  vault: string;
  agents: {address: string; status: number}[];
  payments: {address: string; status: number; amount: string; recipient: string; label: string; expiresAt: number}[];
};

const short = (address: string) => address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;

/** Formats integer micro-USDC without floating point. Trailing zeros are trimmed to two decimals at least. */
export function formatMicroUsdc(amount: string): string {
  if (!/^\d+$/.test(amount)) return '?';
  const padded = amount.padStart(7, '0');
  const whole = padded.slice(0, -6).replace(/^0+(?=\d)/, '');
  const fraction = padded.slice(-6).replace(/0{1,4}$/, '');
  return `${whole}.${fraction}`;
}

/** The label is the agent's own claim. It is shown as quoted data and never as a verified identity. */
function quotedLabel(label: string) {
  const clean = label.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, ' ').trim().slice(0, 64);
  return clean ? ` Agent's note: “${clean}”.` : '';
}

/** Open items that need the owner. Expired pending requests are skipped because they can no longer be paid. */
export function collectAlerts(sources: AlertSource[], nowSeconds: number): ChainAlert[] {
  const alerts: ChainAlert[] = [];
  for (const source of sources) {
    for (const payment of source.payments) {
      if (payment.status !== PAYMENT_PENDING || payment.expiresAt <= nowSeconds) continue;
      alerts.push({
        id: `payment:${payment.address}`,
        kind: 'pending-payment',
        title: 'A payment is waiting for your approval',
        body: `${formatMicroUsdc(payment.amount)} test USDC → ${short(payment.recipient)}.${quotedLabel(payment.label)}`,
      });
    }
    for (const agent of source.agents) {
      if (agent.status !== AGENT_SUSPENDED) continue;
      alerts.push({
        id: `agent:${agent.address}`,
        kind: 'suspended-agent',
        title: 'Agent suspended',
        body: `AgentID ${short(agent.address)} was stopped after five verified rule violations.`,
      });
    }
  }
  return alerts;
}

/** Alerts that were not present in the previous snapshot. */
export function freshAlerts(seen: ReadonlySet<string>, current: ChainAlert[]): ChainAlert[] {
  return current.filter(alert => !seen.has(alert.id));
}

export function summarize(alerts: ChainAlert[]): string {
  const payments = alerts.filter(alert => alert.kind === 'pending-payment').length;
  const agents = alerts.filter(alert => alert.kind === 'suspended-agent').length;
  const parts: string[] = [];
  if (payments) parts.push(`${payments} payments await your approval`);
  if (agents) parts.push(`${agents} agents suspended`);
  return parts.join(' · ');
}
