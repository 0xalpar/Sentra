'use client';
import {BN} from '@coral-xyz/anchor';
import {PublicKey, SystemProgram, type TransactionInstruction} from '@solana/web3.js';
import Link from 'next/link';
import {useCallback, useEffect, useState, type FormEvent, type ReactNode} from 'react';
import {useWalletConnection} from './WalletProvider';
import WalletConnectionCard from './WalletConnectionCard';
import {useAdaptive} from './AdaptiveProvider';
import {usePendingTx} from './usePendingTx';
import ChainConfigGuard from './ChainConfigGuard';
import {
  accounts, AGENT, agentInstruction, chainAgents, chainPayments, chainProgram, currentGuard, displayTime, guardAddress,
  PAYMENT, paymentStatusText, reasonText, RejectedTransactionError, resolveInstruction, sendOwnerTransaction,
  statusInstruction, UnconfirmedTransactionError, units, type AgentAccount, type PaymentAccount,
} from '../lib/chain-client';
import {formatUnits} from '../lib/agentvault-localnet';
import {chainConnection, chainLabel, inspectChain, readChainVaults, rpcErrorText} from '../lib/chain-network';
import {clearPending, releaseMutation, savePending, tryAcquireMutation, type PendingAction, type PendingOutcome, type PendingTx} from '../lib/pending-tx';
import {chainConfig, explorerUrl} from '../lib/runtime-config';
import TestAgentPanel from './TestAgentPanel';
import type {Rejection} from '../lib/rejection-log';

type View = 'home' | 'agents' | 'policies' | 'approvals' | 'transactions';
type Row<T> = {address: PublicKey; account: T};
type Guard = {epoch: BN; frozen: boolean};
type Snapshot = {
  owner: string;
  requested: string;
  vaults: Awaited<ReturnType<typeof readChainVaults>>;
  vault: string;
  guard: Guard;
  agents: Row<AgentAccount>[];
  payments: Row<PaymentAccount>[];
  rejections: Rejection[];
};
type Notice = {kind: 'info' | 'success' | 'warning' | 'error'; text: string; signature?: string};

const headings = {home: 'Sentra', agents: 'My Agents', policies: 'Security', approvals: 'Approvals', transactions: 'Transactions'};
const button = 'adaptive-button adaptive-button-secondary';
const actionText: Record<PendingAction, string> = {
  initialize_vault: 'Vault creation', deposit: 'Deposit', withdraw: 'Withdrawal', register_agent: 'Agent registration',
  update_agent_policy: 'Rule update', set_agent_status: 'Agent status', resolve_payment: 'Payment decision', set_agent_emergency: 'Emergency stop', fund_test_agent: 'SOL to test agent',
};

type AgentState = 'active' | 'needs_reactivation' | 'paused' | 'suspended' | 'revoked';
const agentStateText: Record<AgentState, string> = {
  active: 'Active',
  needs_reactivation: 'Must be re-enabled after emergency stop',
  paused: 'Paused',
  suspended: 'Suspended (5 verified violations)',
  revoked: 'Revoked (permanent)',
};
function agentState(a: AgentAccount, guard: Guard): AgentState {
  if (a.status === AGENT.REVOKED) return 'revoked';
  if (a.status === AGENT.SUSPENDED) return 'suspended';
  if (a.status === AGENT.PAUSED) return 'paused';
  return guard.frozen || !a.epoch.eq(guard.epoch) ? 'needs_reactivation' : 'active';
}

type ReceiptState = 'paid' | 'rejected' | 'expired' | 'pending' | 'pending_expired' | 'pending_stale';
const receiptText: Record<ReceiptState, string> = {
  paid: 'Paid', rejected: 'Rejected', expired: 'Expired', pending: 'Awaiting owner approval',
  pending_expired: 'Expired, cannot be approved', pending_stale: 'Invalid due to emergency stop, cannot be approved',
};
function receiptState(r: PaymentAccount, guard: Guard, nowSeconds: bigint): ReceiptState {
  if (r.status === PAYMENT.PAID) return 'paid';
  if (r.status === PAYMENT.REJECTED) return 'rejected';
  if (r.status === PAYMENT.EXPIRED) return 'expired';
  if (BigInt(r.expiresAt.toString()) <= nowSeconds) return 'pending_expired';
  if (guard.frozen || !r.epoch.eq(guard.epoch)) return 'pending_stale';
  return 'pending';
}

function parseAddresses(value: FormDataEntryValue | null) {
  const list = [...new Set(String(value ?? '').trim().split(/[\s,;]+/).filter(Boolean))];
  return list.map(x => {
    try { return new PublicKey(x); }
    catch { throw Error(`Invalid wallet address: ${x.slice(0, 12)}…`); }
  });
}
const istanbulDay = (nowSeconds: bigint) => (nowSeconds + BigInt(10_800)) / BigInt(86_400);

export default function ChainWorkspace({view}: {view: View}) {
  const {connection} = useWalletConnection();
  // A different wallet account starts from a clean slate: no snapshot, notice or form state carries over.
  return <ChainConfigGuard><Workspace key={connection?.address ?? 'disconnected'} view={view}/></ChainConfigGuard>;
}

function Workspace({view}: {view: View}) {
  const {connection, signTransaction} = useWalletConnection();
  const {preferences} = useAdaptive();
  const config = chainConfig();
  const owner = connection?.address;
  const [selected, setSelected] = useState('');
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [nowSeconds, setNowSeconds] = useState<bigint | null>(null);
  const [agentFilter, setAgentFilter] = useState('');
  const [receipts, setReceipts] = useState<{request: string; signatures: string[]}>();
  const refresh = () => setRevision(v => v + 1);

  const onSettled = useCallback((outcome: Exclude<PendingOutcome, 'unknown'>, item: PendingTx) => {
    const text = outcome === 'confirmed' ? 'Transaction confirmed on chain.' : outcome === 'failed' ? 'Transaction rejected on chain; nothing changed.' : 'Transaction expired; it was not processed.';
    setNotice({kind: outcome === 'confirmed' ? 'success' : 'warning', text: `${actionText[item.action]}: ${text}`, signature: item.signature});
    setRevision(v => v + 1);
  }, []);
  const {pending, scope, check} = usePendingTx(owner, onSettled);

  // A snapshot is shown only for the owner and vault it was loaded for.
  const latest = snapshot && snapshot.owner === owner && snapshot.requested === selected ? snapshot : null;
  const activeVault = latest?.vaults.find(v => v.address === latest.vault);
  const guard: Guard = latest?.guard ?? {epoch: new BN(0), frozen: false};

  useEffect(() => {
    const tick = () => setNowSeconds(BigInt(Math.floor(Date.now() / 1000)));
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 15_000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!owner) return;
    let disposed = false;
    let loading = false;
    async function load() {
      if (loading || !owner) return;
      loading = true;
      try {
        const c = chainConnection();
        await inspectChain(c);
        const vaults = await readChainVaults(c, owner);
        const address = vaults.find(v => v.address === selected)?.address ?? vaults[0]?.address ?? '';
        const key = address ? new PublicKey(address) : null;
        const [loadedGuard, agents, payments] = key
          ? await Promise.all([currentGuard(c, key), chainAgents(c, key), chainPayments(c, key)])
          : [{epoch: new BN(0), frozen: false}, [], []] as const;
        let rejections: Rejection[] = [];
        if (address) {
          try {
            const response = await fetch('/api/agent/rejections?vault=' + encodeURIComponent(address), {cache: 'no-store'});
            if (response.ok) rejections = ((await response.json()) as {rejections?: Rejection[]}).rejections ?? [];
          } catch { /* the payment API may be disabled */ }
        }
        if (!disposed) {
          setSnapshot({owner, requested: selected, vaults, vault: address, guard: loadedGuard, agents: [...agents], payments: [...payments], rejections});
          setError('');
        }
      } catch (e) {
        if (!disposed) {
          setSnapshot(null);
          setError(rpcErrorText(e, 'Could not read chain data.'));
        }
      } finally { loading = false; }
    }
    void load();
    const timer = setInterval(load, 15_000);
    return () => { disposed = true; clearInterval(timer); };
  }, [owner, selected, revision]);

  const locked = busy || Boolean(pending);

  async function execute(action: PendingAction, build: (c: ReturnType<typeof chainConnection>, user: PublicKey, vault: PublicKey) => Promise<TransactionInstruction>, after?: (c: ReturnType<typeof chainConnection>) => Promise<string>) {
    if (!owner || !activeVault || !scope || pending || !tryAcquireMutation()) return;
    setBusy(true);
    setNotice(null);
    const vault = activeVault.address;
    try {
      const c = chainConnection();
      const user = new PublicKey(owner);
      const ix = await build(c, user, new PublicKey(vault));
      const signature = await sendOwnerTransaction(user, [ix], signTransaction, (sig, lastValidBlockHeight) => {
        savePending({signature: sig, lastValidBlockHeight, action, network: config.network, programId: config.programId, owner, vault, createdAt: Date.now()});
      });
      clearPending(scope);
      const result = after ? await after(c).catch(() => 'Could not read the result; check the Transactions screen.') : '';
      setNotice({kind: 'success', text: 'Transaction confirmed on chain.' + (result ? ' ' + result : ''), signature});
    } catch (e) {
      if (e instanceof UnconfirmedTransactionError) {
        setNotice({kind: 'warning', text: e.message, signature: e.signature});
      } else {
        if (e instanceof RejectedTransactionError) clearPending(scope);
        setNotice({kind: 'error', text: rpcErrorText(e, 'Transaction could not be completed.'), signature: e instanceof RejectedTransactionError ? e.signature : undefined});
      }
    } finally {
      releaseMutation();
      setBusy(false);
      refresh();
    }
  }

  function save(event: FormEvent<HTMLFormElement>, existing?: PublicKey) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    let policy;
    let key: PublicKey;
    try {
      key = existing ?? new PublicKey(String(form.get('key')).trim());
      policy = {
        dailyLimit: units(String(form.get('daily')).replace(',', '.')),
        maxTransfer: units(String(form.get('max')).replace(',', '.')),
        totalLimit: units(String(form.get('total')).replace(',', '.')),
        allowlist: parseAddresses(form.get('allow')),
        denylist: parseAddresses(form.get('deny')),
      };
    } catch (e) {
      setNotice({kind: 'error', text: e instanceof Error ? e.message : 'Invalid form.'});
      return;
    }
    void execute(existing ? 'update_agent_policy' : 'register_agent', (c, user, vault) => agentInstruction(c, user, vault, key, policy, Boolean(existing)));
  }

  function policyForm(agent?: Row<AgentAccount>) {
    const policy = agent?.account.policy;
    return <form className="adaptive-card adaptive-stack" onSubmit={event => save(event, agent?.account.key)}>
      <h2 className="adaptive-section-heading">{agent ? 'Update spending rules' : 'Register an agent to the vault'}</h2>
      {!agent && <label>Agent public key <input required name="key" className="adaptive-input" autoComplete="off"/></label>}
      {([['daily', 'Daily limit (Istanbul time 00:00–00:00)', policy?.dailyLimit], ['max', 'Per-transfer limit', policy?.maxTransfer], ['total', 'Total spending limit', policy?.totalLimit]] as const).map(([name, label, value]) =>
        <label key={name}>{label} (test USDC) <input required name={name} inputMode="decimal" className="adaptive-input" defaultValue={value ? formatUnits(BigInt(value.toString())) : ''}/></label>
      )}
      <label>Allowed recipients <textarea name="allow" className="adaptive-input" defaultValue={policy?.allowlist.map(k => k.toBase58()).join('\n')}/></label>
      <label>Blocked recipients <textarea name="deny" className="adaptive-input" defaultValue={policy?.denylist.map(k => k.toBase58()).join('\n')}/></label>
      <p className="adaptive-small">One wallet address per line. Up to 10 per list, 16 in total. The block list always wins; valid payments outside the allow list wait for your approval.</p>
      <button className={button} disabled={locked || (!agent && guard.frozen)}>Sign with wallet</button>
    </form>;
  }

  const display = (value: BN | bigint | string) => preferences.hideBalance ? '••••' : formatUnits(BigInt(value.toString())) + ' test USDC';
  const agents = latest?.agents ?? [];
  const allPayments = latest?.payments ?? [];
  const payments = allPayments.filter(row => !agentFilter || row.account.agent.toBase58() === agentFilter);
  const now = nowSeconds ?? BigInt(0);
  const states = agents.map(row => ({row, state: agentState(row.account, guard)}));
  const receipt = (r: PaymentAccount) => nowSeconds === null ? (r.status === PAYMENT.PENDING ? 'pending' : receiptState(r, guard, BigInt(0))) : receiptState(r, guard, now);
  const approvable = allPayments.filter(p => receipt(p.account) === 'pending');
  const today = istanbulDay(now);
  const spentToday = agents.reduce((sum, a) => BigInt(a.account.day.toString()) === today ? sum + BigInt(a.account.dailySpent.toString()) : sum, BigInt(0));
  const count = (state: AgentState) => states.filter(s => s.state === state).length;

  const statusButtons = (row: Row<AgentAccount>, state: AgentState) => {
    if (state === 'revoked') return null;
    const set = (status: number) => () => void execute('set_agent_status', (c, user, vault) => statusInstruction(c, user, vault, row.address, status));
    return <div className="adaptive-row">
      {state === 'active' && <button disabled={locked} className={button} onClick={set(AGENT.PAUSED)}>Pause</button>}
      {state !== 'active' && <button disabled={locked || guard.frozen} className={button} onClick={set(AGENT.ACTIVE)}>{state === 'suspended' ? 'Re-enable (resets violation count)' : 'Enable'}</button>}
      <button disabled={locked} className={button} onClick={() => { if (window.confirm('Permanently revoke this agent? This cannot be undone.')) set(AGENT.REVOKED)(); }}>Revoke permanently</button>
    </div>;
  };

  const meter = (label: string, used: BN | bigint, limit: BN) => {
    const u = BigInt(used.toString()), l = BigInt(limit.toString());
    const pct = l > BigInt(0) ? Number((u * BigInt(100)) / l) : 0;
    return <div className="sx-meter"><span>{label}: {display(u)} / {display(limit)}</span><div><i style={{width: Math.min(100, pct) + '%'}}/></div></div>;
  };
  const tone = (state: AgentState) => state === 'active' ? 'sx-ok' : state === 'paused' || state === 'needs_reactivation' ? 'sx-warn' : 'sx-bad';
  const agentCard = (row: Row<AgentAccount>, state: AgentState, body?: ReactNode) => <section key={row.address.toBase58()} className="adaptive-card adaptive-stack">
    <div className="adaptive-row" style={{justifyContent: 'space-between'}}>
      <span className={'sx-badge ' + tone(state)}>{agentStateText[state]}</span>
      <span className="adaptive-small">Violations {row.account.violations.toString()}/5 · Per transfer {display(row.account.policy.maxTransfer)}</span>
    </div>
    {meter('Today', BigInt(row.account.day.toString()) === today ? row.account.dailySpent : BigInt(0), row.account.policy.dailyLimit)}
    {meter('Total', row.account.totalSpent, row.account.policy.totalLimit)}
    <p className="adaptive-small">Public key <code>{row.account.key.toBase58()}</code></p>
    <p className="adaptive-small">AgentID <code>{row.address.toBase58()}</code> · Last nonce {row.account.lastNonce.toString()}</p>
    {body}
  </section>;

  return <div className="adaptive-stack sx-chain">
    <header><p className="adaptive-small">Solana {chainLabel} · test USDC · zincir verisi</p><h1 className="adaptive-heading">{headings[view]}</h1></header>
    {!owner && <WalletConnectionCard/>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}{notice.signature && <> · <a href={explorerUrl('tx', notice.signature, config)} target="_blank" rel="noreferrer">Open in explorer</a></>}</p>}
    {pending && <section className="adaptive-card adaptive-stack" role="status">
      <strong>Transaction with unknown result: {actionText[pending.action]}</strong>
      <p>No new transaction can start until this one settles or expires. Checking continues after a page reload.</p>
      <a href={explorerUrl('tx', pending.signature, config)} target="_blank" rel="noreferrer"><code style={{overflowWrap: 'anywhere'}}>{pending.signature}</code></a>
      <button className={button} disabled={busy} onClick={async () => {
        try {
          const outcome = await check();
          if (outcome === 'unknown') setNotice({kind: 'info', text: 'The chain result is not final yet. The transaction may still land; do not create a new one.'});
        } catch { setNotice({kind: 'error', text: 'RPC unreachable; the transaction lock is kept.'}); }
      }}>Check result now</button>
    </section>}
    {owner && !latest && !error && <p role="status">Loading chain data…</p>}
    {latest && !latest.vaults.length && <div className="adaptive-stack"><p>No vault found for this wallet on this network.</p><Link href="/vault" className="adaptive-button adaptive-button-primary">Create vault</Link></div>}
    {activeVault && <>
      <label>Vault <select className="adaptive-input" value={activeVault.address} disabled={locked} onChange={e => { setSelected(e.target.value); setAgentFilter(''); setReceipts(undefined); setNotice(null); }}>
        {latest!.vaults.map(v => <option key={v.address} value={v.address}>Vault #{v.id}</option>)}
      </select></label>
      <button className={button} onClick={refresh}>Refresh chain data</button>

      {view === 'home' && <>
        <div className="sx-stats">
          <div className="sx-stat sx-hero"><span>Vault balance</span><strong>{display(activeVault.balanceUnits)}</strong>
            <span className={'sx-badge ' + (guard.frozen ? 'sx-bad' : 'sx-ok')}>{guard.frozen ? 'Agent payments stopped' : 'Agent payments on'}</span></div>
          <div className="sx-stat"><span>Spent today</span><strong>{display(spentToday)}</strong></div>
          <div className="sx-stat"><span>Active agents</span><strong>{count('active')}</strong></div>
          <div className="sx-stat"><span>Suspended</span><strong>{count('suspended') + count('needs_reactivation')}</strong></div>
          <div className="sx-stat"><span>Awaiting approval</span><strong>{approvable.length}</strong></div>
          <div className="sx-stat"><span>Paid</span><strong>{allPayments.filter(p => p.account.status === PAYMENT.PAID).length}</strong></div>
          <div className="sx-stat"><span>Rejected</span><strong>{allPayments.filter(p => p.account.status === PAYMENT.REJECTED).length}</strong></div>
        </div>
        <div className="sx-links">
          <Link href="/approvals" className={'adaptive-button ' + (approvable.length ? 'adaptive-button-primary' : 'adaptive-button-secondary')}>Approvals{approvable.length ? ` (${approvable.length})` : ''}</Link>
          <Link href="/vault" className={button}>My Money</Link>
          <Link href="/agents" className={button}>My Agents</Link>
          <Link href="/transactions" className={button}>Transactions</Link>
        </div>
      </>}

      {view === 'agents' && <>
        <TestAgentPanel key={activeVault.address} owner={owner!} vault={activeVault.address} agents={agents} locked={locked} frozen={guard.frozen} runOwner={(action, build) => execute(action, build)} onChanged={refresh}/>
        {states.map(({row, state}) => agentCard(row, state, statusButtons(row, state)))}
        {!agents.length && <p>No agents registered to this vault.</p>}
        <details className="adaptive-card sx-details"><summary>Register an agent manually (your own agent key)</summary>{policyForm()}</details>
      </>}

      {view === 'policies' && <>
        <section className="adaptive-card adaptive-stack">
          <h2 className="adaptive-section-heading">Emergency stop</h2>
          <p>{guard.frozen ? 'Agent payments are stopped. Deposits and withdrawals to your own wallet stay open.' : 'Agent payments are on.'}</p>
          <p className="adaptive-small">Stopping voids pending requests. After lifting it, each agent must be re-enabled one by one.</p>
          <button disabled={locked} className={button} onClick={() => void execute('set_agent_emergency', (c, user, vault) => chainProgram(c).methods.setAgentEmergency(!guard.frozen).accountsStrict({owner: user, vault, guard: guardAddress(vault), systemProgram: SystemProgram.programId}).instruction())}>{guard.frozen ? 'Lift the stop' : 'Stop agent payments'}</button>
        </section>
        {count('needs_reactivation') > 0 && <section className="adaptive-card adaptive-stack">
          <h2 className="adaptive-section-heading">Waiting to be re-enabled</h2>
          {states.filter(s => s.state === 'needs_reactivation').map(({row, state}) => agentCard(row, state, statusButtons(row, state)))}
        </section>}
        {states.filter(s => s.state !== 'revoked').map(({row, state}) => agentCard(row, state, <details className="sx-details"><summary>Edit spending rules</summary>{policyForm(row)}</details>))}
      </>}

      {view === 'approvals' && <>
        {approvable.map(({address, account: r}) => <section key={address.toBase58()} className="adaptive-card adaptive-stack">
          <strong>{receiptText.pending} · {display(r.amount)}</strong>
          <p>Recipient <code style={{overflowWrap: 'anywhere'}}>{r.recipient.toBase58()}</code></p>
          <p>Recipient label (agent’s claim only, not proof of identity or approval): “{r.recipientLabel}”</p>
          <p>AgentID <code style={{overflowWrap: 'anywhere'}}>{r.agent.toBase58()}</code></p>
          <p>Created {displayTime(r.createdAt)} · Expires {displayTime(r.expiresAt)}</p>
          <p className="adaptive-small">On approval the contract re-checks agent status, emergency stop, expiry, balance and every limit.</p>
          <div className="adaptive-row">
            <button className={button} disabled={locked} onClick={() => void execute('resolve_payment', (c, user) => resolveInstruction(c, user, address, r, true), c => readResult(c, address))}>Approve</button>
            <button className={button} disabled={locked} onClick={() => void execute('resolve_payment', (c, user) => resolveInstruction(c, user, address, r, false), c => readResult(c, address))}>Reject</button>
          </div>
        </section>)}
        {!approvable.length && <p>No payments waiting for approval.</p>}
        {states.filter(s => s.state === 'suspended').map(({row, state}) => agentCard(row, state, statusButtons(row, state)))}
      </>}

      {view === 'transactions' && <>
        <label>Agent filter <select className="adaptive-input" value={agentFilter} onChange={e => setAgentFilter(e.target.value)}><option value="">All</option>{agents.map(a => <option key={a.address.toBase58()} value={a.address.toBase58()}>{a.address.toBase58()}</option>)}</select></label>
        <p className="adaptive-small">A confirmed transaction does not mean the payment was made; the outcome is in each record’s status. The list holds every on-chain record of this vault.</p>
        {payments.map(({address, account: r}) => {
          const state = receipt(r);
          return <section key={address.toBase58()} className="adaptive-card adaptive-stack">
            <strong>{receiptText[state]} · {display(r.amount)}</strong>
            <p>Reason: {reasonText[r.reason] ?? 'Bilinmiyor'} · On-chain status: {paymentStatusText[r.status] ?? 'Bilinmiyor'}</p>
            <p>Recipient <code style={{overflowWrap: 'anywhere'}}>{r.recipient.toBase58()}</code></p>
            <p>Recipient label (agent’s claim) “{r.recipientLabel}”</p>
            <p>AgentID <code style={{overflowWrap: 'anywhere'}}>{r.agent.toBase58()}</code> · nonce {r.nonce.toString()}</p>
            <p>Created {displayTime(r.createdAt)}{r.status !== PAYMENT.PENDING && <> · Resolved {displayTime(r.resolvedAt)}</>}</p>
            <a href={explorerUrl('address', address.toBase58(), config)} target="_blank" rel="noreferrer">Open record in explorer</a>
            <button className={button} onClick={async () => {
              try {
                const rows = await chainConnection().getSignaturesForAddress(address, {limit: 20});
                setReceipts({request: address.toBase58(), signatures: rows.filter(x => !x.err).map(x => x.signature)});
              } catch { setNotice({kind: 'error', text: 'Could not fetch transaction signatures.'}); }
            }}>Show transaction signatures</button>
            {receipts?.request === address.toBase58() && receipts.signatures.map(s => <a key={s} href={explorerUrl('tx', s, config)} target="_blank" rel="noreferrer"><code style={{overflowWrap: 'anywhere'}}>{s}</code></a>)}
          </section>;
        })}
        {!payments.length && <p>No agent payment records on chain.</p>}
        <section className="adaptive-card adaptive-stack">
          <strong>Requests that never reached the chain</strong>
          <p className="adaptive-small">The contract rejected these without creating a record (unregistered agent, used nonce, expiry over 24 hours, agent wallet without SOL). The list lives in the payment API’s memory and is cleared on restart. It does not affect the violation count.</p>
          {latest!.rejections.length ? latest!.rejections.map(r => <div key={r.signature} className="adaptive-stack">
            <p><b>Rejected</b> · {r.reason} · {display(r.amount)}</p>
            <p className="adaptive-small">Agent key <code style={{overflowWrap: 'anywhere'}}>{r.agentKey}</code> · Recipient <code style={{overflowWrap: 'anywhere'}}>{r.recipient}</code> · nonce {r.nonce} · {new Date(r.at).toLocaleString('en-US', {timeZone: 'Europe/Istanbul'})}</p>
          </div>) : <p>No records.</p>}
        </section>
      </>}
    </>}
  </div>;
}

async function readResult(c: ReturnType<typeof chainConnection>, request: PublicKey) {
  const r = await accounts(c).paymentRequest.fetch(request) as unknown as PaymentAccount;
  if (r.status === PAYMENT.PAID) return 'Payment result: paid.';
  if (r.status === PAYMENT.PENDING) return 'Payment result: still pending.';
  return `Payment result: ${paymentStatusText[r.status] ?? 'unknown'} (${reasonText[r.reason] ?? 'unknown reason'}).`;
}
