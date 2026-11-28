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

const headings = {home: 'Sentra', agents: 'Asistanlarım', policies: 'Güvenliğim', approvals: 'Onaylarım', transactions: 'İşlemlerim'};
const button = 'adaptive-button adaptive-button-secondary';
const actionText: Record<PendingAction, string> = {
  initialize_vault: 'Kasa oluşturma', deposit: 'Para yatırma', withdraw: 'Para çekme', register_agent: 'Agent kaydı',
  update_agent_policy: 'Kural güncelleme', set_agent_status: 'Agent durumu', resolve_payment: 'Ödeme kararı', set_agent_emergency: 'Acil durdurma', fund_test_agent: 'Test agent’a SOL',
};

type AgentState = 'active' | 'needs_reactivation' | 'paused' | 'suspended' | 'revoked';
const agentStateText: Record<AgentState, string> = {
  active: 'Yetkili',
  needs_reactivation: 'Acil durdurma sonrası yeniden etkinleştirilmeli',
  paused: 'Duraklatıldı',
  suspended: 'Askıya alındı (5 doğrulanmış ihlal)',
  revoked: 'Yetki iptal edildi (kalıcı)',
};
function agentState(a: AgentAccount, guard: Guard): AgentState {
  if (a.status === AGENT.REVOKED) return 'revoked';
  if (a.status === AGENT.SUSPENDED) return 'suspended';
  if (a.status === AGENT.PAUSED) return 'paused';
  return guard.frozen || !a.epoch.eq(guard.epoch) ? 'needs_reactivation' : 'active';
}

type ReceiptState = 'paid' | 'rejected' | 'expired' | 'pending' | 'pending_expired' | 'pending_stale';
const receiptText: Record<ReceiptState, string> = {
  paid: 'Ödendi', rejected: 'Reddedildi', expired: 'Süresi doldu', pending: 'Kullanıcı onayı bekliyor',
  pending_expired: 'Süresi geçti, onaylanamaz', pending_stale: 'Acil durdurma nedeniyle geçersiz, onaylanamaz',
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
    catch { throw Error(`Geçersiz cüzdan adresi: ${x.slice(0, 12)}…`); }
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
    const text = outcome === 'confirmed' ? 'İşlem zincirde onaylandı.' : outcome === 'failed' ? 'İşlem zincirde reddedildi; hiçbir değişiklik yapılmadı.' : 'İşlemin geçerlilik süresi doldu; zincire işlenmedi.';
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
          setError(rpcErrorText(e, 'Zincir bilgisi okunamadı.'));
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
      const result = after ? await after(c).catch(() => 'Sonuç kaydı okunamadı; İşlemlerim ekranından kontrol edin.') : '';
      setNotice({kind: 'success', text: 'İşlem zincirde onaylandı.' + (result ? ' ' + result : ''), signature});
    } catch (e) {
      if (e instanceof UnconfirmedTransactionError) {
        setNotice({kind: 'warning', text: e.message, signature: e.signature});
      } else {
        if (e instanceof RejectedTransactionError) clearPending(scope);
        setNotice({kind: 'error', text: rpcErrorText(e, 'İşlem tamamlanamadı.'), signature: e instanceof RejectedTransactionError ? e.signature : undefined});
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
      setNotice({kind: 'error', text: e instanceof Error ? e.message : 'Form geçersiz.'});
      return;
    }
    void execute(existing ? 'update_agent_policy' : 'register_agent', (c, user, vault) => agentInstruction(c, user, vault, key, policy, Boolean(existing)));
  }

  function policyForm(agent?: Row<AgentAccount>) {
    const policy = agent?.account.policy;
    return <form className="adaptive-card adaptive-stack" onSubmit={event => save(event, agent?.account.key)}>
      <h2 className="adaptive-section-heading">{agent ? 'Harcama kurallarını güncelle' : 'Kasaya agent kaydet'}</h2>
      {!agent && <label>Agent public key <input required name="key" className="adaptive-input" autoComplete="off"/></label>}
      {([['daily', 'Günlük limit (Türkiye saatiyle 00:00–00:00)', policy?.dailyLimit], ['max', 'İşlem başına limit', policy?.maxTransfer], ['total', 'Toplam harcama limiti', policy?.totalLimit]] as const).map(([name, label, value]) =>
        <label key={name}>{label} (test USDC) <input required name={name} inputMode="decimal" className="adaptive-input" defaultValue={value ? formatUnits(BigInt(value.toString())) : ''}/></label>
      )}
      <label>İzinli alıcılar <textarea name="allow" className="adaptive-input" defaultValue={policy?.allowlist.map(k => k.toBase58()).join('\n')}/></label>
      <label>Yasaklı alıcılar <textarea name="deny" className="adaptive-input" defaultValue={policy?.denylist.map(k => k.toBase58()).join('\n')}/></label>
      <p className="adaptive-small">Her satıra bir cüzdan adresi. Her listede en fazla 10, toplam 16 adres. Yasaklı liste her zaman önce gelir; izinli liste dışındaki uygun ödemeler onayınıza düşer.</p>
      <button className={button} disabled={locked || (!agent && guard.frozen)}>Cüzdanla imzala</button>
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
      {state === 'active' && <button disabled={locked} className={button} onClick={set(AGENT.PAUSED)}>Duraklat</button>}
      {state !== 'active' && <button disabled={locked || guard.frozen} className={button} onClick={set(AGENT.ACTIVE)}>{state === 'suspended' ? 'Yeniden etkinleştir (ihlal sayacı sıfırlanır)' : 'Etkinleştir'}</button>}
      <button disabled={locked} className={button} onClick={() => { if (window.confirm('Agent yetkisi kalıcı olarak iptal edilsin mi? Bu işlem geri alınamaz.')) set(AGENT.REVOKED)(); }}>Yetkiyi kalıcı iptal et</button>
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
      <span className="adaptive-small">İhlal {row.account.violations.toString()}/5 · İşlem başı {display(row.account.policy.maxTransfer)}</span>
    </div>
    {meter('Bugün', BigInt(row.account.day.toString()) === today ? row.account.dailySpent : BigInt(0), row.account.policy.dailyLimit)}
    {meter('Toplam', row.account.totalSpent, row.account.policy.totalLimit)}
    <p className="adaptive-small">Public key <code>{row.account.key.toBase58()}</code></p>
    <p className="adaptive-small">AgentID <code>{row.address.toBase58()}</code> · Son nonce {row.account.lastNonce.toString()}</p>
    {body}
  </section>;

  return <div className="adaptive-stack sx-chain">
    <header><p className="adaptive-small">Solana {chainLabel} · test USDC · zincir verisi</p><h1 className="adaptive-heading">{headings[view]}</h1></header>
    {!owner && <WalletConnectionCard/>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}{notice.signature && <> · <a href={explorerUrl('tx', notice.signature, config)} target="_blank" rel="noreferrer">İşlemi explorer’da aç</a></>}</p>}
    {pending && <section className="adaptive-card adaptive-stack" role="status">
      <strong>Sonucu bilinmeyen işlem: {actionText[pending.action]}</strong>
      <p>Bu işlem sonuçlanana veya geçerlilik süresi dolana kadar yeni işlem başlatılamaz. Sayfa yenilense de kontrol sürer.</p>
      <a href={explorerUrl('tx', pending.signature, config)} target="_blank" rel="noreferrer"><code style={{overflowWrap: 'anywhere'}}>{pending.signature}</code></a>
      <button className={button} disabled={busy} onClick={async () => {
        try {
          const outcome = await check();
          if (outcome === 'unknown') setNotice({kind: 'info', text: 'Zincir sonucu henüz kesinleşmedi. İşlem hâlâ işlenebilir; yeni işlem oluşturmayın.'});
        } catch { setNotice({kind: 'error', text: 'RPC erişilemiyor; işlem kilidi korunuyor.'}); }
      }}>Sonucu şimdi kontrol et</button>
    </section>}
    {owner && !latest && !error && <p role="status">Zincir verisi yükleniyor…</p>}
    {latest && !latest.vaults.length && <div className="adaptive-stack"><p>Bu ağda bağlı cüzdana ait kasa bulunamadı.</p><Link href="/vault" className="adaptive-button adaptive-button-primary">Kasa oluştur</Link></div>}
    {activeVault && <>
      <label>Kasa <select className="adaptive-input" value={activeVault.address} disabled={locked} onChange={e => { setSelected(e.target.value); setAgentFilter(''); setReceipts(undefined); setNotice(null); }}>
        {latest!.vaults.map(v => <option key={v.address} value={v.address}>Kasa #{v.id}</option>)}
      </select></label>
      <button className={button} onClick={refresh}>Zincir verilerini yenile</button>

      {view === 'home' && <>
        <div className="sx-stats">
          <div className="sx-stat sx-hero"><span>Kasa bakiyesi</span><strong>{display(activeVault.balanceUnits)}</strong>
            <span className={'sx-badge ' + (guard.frozen ? 'sx-bad' : 'sx-ok')}>{guard.frozen ? 'Agent ödemeleri durduruldu' : 'Agent ödemeleri açık'}</span></div>
          <div className="sx-stat"><span>Bugünkü harcama</span><strong>{display(spentToday)}</strong></div>
          <div className="sx-stat"><span>Yetkili agent</span><strong>{count('active')}</strong></div>
          <div className="sx-stat"><span>Askıda</span><strong>{count('suspended') + count('needs_reactivation')}</strong></div>
          <div className="sx-stat"><span>Onay bekleyen</span><strong>{approvable.length}</strong></div>
          <div className="sx-stat"><span>Ödenen</span><strong>{allPayments.filter(p => p.account.status === PAYMENT.PAID).length}</strong></div>
          <div className="sx-stat"><span>Reddedilen</span><strong>{allPayments.filter(p => p.account.status === PAYMENT.REJECTED).length}</strong></div>
        </div>
        <div className="sx-links">
          <Link href="/approvals" className={'adaptive-button ' + (approvable.length ? 'adaptive-button-primary' : 'adaptive-button-secondary')}>Onaylarım{approvable.length ? ` (${approvable.length})` : ''}</Link>
          <Link href="/vault" className={button}>Param</Link>
          <Link href="/agents" className={button}>Asistanlarım</Link>
          <Link href="/transactions" className={button}>İşlemlerim</Link>
        </div>
      </>}

      {view === 'agents' && <>
        {policyForm()}
        {states.map(({row, state}) => agentCard(row, state, statusButtons(row, state)))}
        {!agents.length && <p>Bu kasada kayıtlı agent yok.</p>}
        <TestAgentPanel key={activeVault.address} owner={owner!} vault={activeVault.address} agents={agents} locked={locked} frozen={guard.frozen} runOwner={(action, build) => execute(action, build)} onChanged={refresh}/>
      </>}

      {view === 'policies' && <>
        <section className="adaptive-card adaptive-stack">
          <h2 className="adaptive-section-heading">Acil durdurma</h2>
          <p>{guard.frozen ? 'Agent ödemeleri durduruldu. Para yatırma ve kendi cüzdanınıza çekme açık.' : 'Agent ödemeleri açık.'}</p>
          <p className="adaptive-small">Durdurma bekleyen talepleri geçersiz kılar. Kaldırıldıktan sonra her agent ayrı ayrı yeniden etkinleştirilmelidir.</p>
          <button disabled={locked} className={button} onClick={() => void execute('set_agent_emergency', (c, user, vault) => chainProgram(c).methods.setAgentEmergency(!guard.frozen).accountsStrict({owner: user, vault, guard: guardAddress(vault), systemProgram: SystemProgram.programId}).instruction())}>{guard.frozen ? 'Durdurmayı kaldır' : 'Agent ödemelerini durdur'}</button>
        </section>
        {count('needs_reactivation') > 0 && <section className="adaptive-card adaptive-stack">
          <h2 className="adaptive-section-heading">Yeniden etkinleştirme bekleyenler</h2>
          {states.filter(s => s.state === 'needs_reactivation').map(({row, state}) => agentCard(row, state, statusButtons(row, state)))}
        </section>}
        {states.filter(s => s.state !== 'revoked').map(({row, state}) => agentCard(row, state, policyForm(row)))}
      </>}

      {view === 'approvals' && <>
        {approvable.map(({address, account: r}) => <section key={address.toBase58()} className="adaptive-card adaptive-stack">
          <strong>{receiptText.pending} · {display(r.amount)}</strong>
          <p>Alıcı <code style={{overflowWrap: 'anywhere'}}>{r.recipient.toBase58()}</code></p>
          <p>Alıcı etiketi (yalnız agent beyanı, kimlik veya onay kanıtı değildir): “{r.recipientLabel}”</p>
          <p>AgentID <code style={{overflowWrap: 'anywhere'}}>{r.agent.toBase58()}</code></p>
          <p>Oluşturma {displayTime(r.createdAt)} · Son geçerlilik {displayTime(r.expiresAt)}</p>
          <p className="adaptive-small">Onay sırasında agent durumu, acil durdurma, süre, bakiye ve tüm limitler kontratta yeniden kontrol edilir.</p>
          <div className="adaptive-row">
            <button className={button} disabled={locked} onClick={() => void execute('resolve_payment', (c, user) => resolveInstruction(c, user, address, r, true), c => readResult(c, address))}>Onayla</button>
            <button className={button} disabled={locked} onClick={() => void execute('resolve_payment', (c, user) => resolveInstruction(c, user, address, r, false), c => readResult(c, address))}>Reddet</button>
          </div>
        </section>)}
        {!approvable.length && <p>Onaylanabilir bekleyen ödeme yok.</p>}
        {states.filter(s => s.state === 'suspended').map(({row, state}) => agentCard(row, state, statusButtons(row, state)))}
      </>}

      {view === 'transactions' && <>
        <label>Agent filtresi <select className="adaptive-input" value={agentFilter} onChange={e => setAgentFilter(e.target.value)}><option value="">Tümü</option>{agents.map(a => <option key={a.address.toBase58()} value={a.address.toBase58()}>{a.address.toBase58()}</option>)}</select></label>
        <p className="adaptive-small">Bir işlemin zincirde onaylanması ödemenin yapıldığı anlamına gelmez; sonuç her kaydın durum alanındadır. Liste bu kasanın tüm zincir kayıtlarını içerir.</p>
        {payments.map(({address, account: r}) => {
          const state = receipt(r);
          return <section key={address.toBase58()} className="adaptive-card adaptive-stack">
            <strong>{receiptText[state]} · {display(r.amount)}</strong>
            <p>Gerekçe: {reasonText[r.reason] ?? 'Bilinmiyor'} · Zincirdeki durum: {paymentStatusText[r.status] ?? 'Bilinmiyor'}</p>
            <p>Alıcı <code style={{overflowWrap: 'anywhere'}}>{r.recipient.toBase58()}</code></p>
            <p>Alıcı etiketi (agent beyanı) “{r.recipientLabel}”</p>
            <p>AgentID <code style={{overflowWrap: 'anywhere'}}>{r.agent.toBase58()}</code> · nonce {r.nonce.toString()}</p>
            <p>Oluşturma {displayTime(r.createdAt)}{r.status !== PAYMENT.PENDING && <> · Sonuç {displayTime(r.resolvedAt)}</>}</p>
            <a href={explorerUrl('address', address.toBase58(), config)} target="_blank" rel="noreferrer">Kaydı explorer’da aç</a>
            <button className={button} onClick={async () => {
              try {
                const rows = await chainConnection().getSignaturesForAddress(address, {limit: 20});
                setReceipts({request: address.toBase58(), signatures: rows.filter(x => !x.err).map(x => x.signature)});
              } catch { setNotice({kind: 'error', text: 'İşlem imzaları alınamadı.'}); }
            }}>İşlem imzalarını göster</button>
            {receipts?.request === address.toBase58() && receipts.signatures.map(s => <a key={s} href={explorerUrl('tx', s, config)} target="_blank" rel="noreferrer"><code style={{overflowWrap: 'anywhere'}}>{s}</code></a>)}
          </section>;
        })}
        {!payments.length && <p>Zincirde agent ödeme kaydı yok.</p>}
        <section className="adaptive-card adaptive-stack">
          <strong>Zincire ulaşmayan talepler</strong>
          <p className="adaptive-small">Kontrat bu talepleri kayıt açmadan reddetti (kayıtsız agent, kullanılmış nonce, 24 saati aşan geçerlilik, ücretsiz agent cüzdanı). Liste ödeme API’sinin belleğindedir ve sunucu yeniden başlayınca silinir. İhlal sayacını etkilemez.</p>
          {latest!.rejections.length ? latest!.rejections.map(r => <div key={r.signature} className="adaptive-stack">
            <p><b>Reddedildi</b> · {r.reason} · {display(r.amount)}</p>
            <p className="adaptive-small">Agent anahtarı <code style={{overflowWrap: 'anywhere'}}>{r.agentKey}</code> · Alıcı <code style={{overflowWrap: 'anywhere'}}>{r.recipient}</code> · nonce {r.nonce} · {new Date(r.at).toLocaleString('tr-TR', {timeZone: 'Europe/Istanbul'})}</p>
          </div>) : <p>Kayıt yok.</p>}
        </section>
      </>}
    </>}
  </div>;
}

async function readResult(c: ReturnType<typeof chainConnection>, request: PublicKey) {
  const r = await accounts(c).paymentRequest.fetch(request) as unknown as PaymentAccount;
  if (r.status === PAYMENT.PAID) return 'Ödeme sonucu: ödendi.';
  if (r.status === PAYMENT.PENDING) return 'Ödeme sonucu: hâlâ bekliyor.';
  return `Ödeme sonucu: ${paymentStatusText[r.status] ?? 'bilinmiyor'} (${reasonText[r.reason] ?? 'neden bilinmiyor'}).`;
}
