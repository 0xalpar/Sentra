"use client";
// Devnet-only test agent for people who cannot run the Docker agent. The key is created in this
// browser and kept only in its localStorage, so it is a throwaway test key, never a real agent key:
// nobody types, pastes or sees a secret. Requests go through the same /api/agent/payments route and
// the same on-chain checks as a real agent.
import {useEffect, useState} from 'react';
import {BN} from '@coral-xyz/anchor';
import {Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, type TransactionInstruction} from '@solana/web3.js';
import {Buffer} from 'buffer';
import {agentInstruction, reasonText, submitInstruction, units, type AgentAccount} from '../lib/chain-client';
import {chainConnection, rpcErrorText} from '../lib/chain-network';
import {chainConfig, explorerUrl} from '../lib/runtime-config';
import {formatUnits} from '../lib/agentvault-localnet';
import type {PendingAction} from '../lib/pending-tx';

type Row = {address: PublicKey; account: AgentAccount};
type Build = (c: ReturnType<typeof chainConnection>, user: PublicKey, vault: PublicKey) => Promise<TransactionInstruction>;
type Props = {owner: string; vault: string; agents: Row[]; locked: boolean; frozen: boolean; runOwner: (action: PendingAction, build: Build) => Promise<void>; onChanged: () => void};
type Stored = {secret: number[]; otherRecipient: string; sentNonce?: string};

const button = 'adaptive-button adaptive-button-secondary';
const FUND_SOL = 0.05;
const LOW_SOL = 0.01;
const PRESET = {max: '1', daily: '5', total: '10'};
const REASON_CODES = ['none', 'expired', 'agent_inactive', 'agent_payments_stopped', 'zero_amount', 'denylisted_recipient', 'over_transfer_limit', 'over_daily_limit', 'over_total_limit', 'insufficient_vault_balance', 'awaiting_owner_approval', 'owner_rejected'];
const STATUS_TEXT: Record<string, string> = {paid: 'Ödendi', pending_owner: 'Onayınızı bekliyor (Onaylarım ekranı)', rejected: 'Reddedildi', expired: 'Süresi doldu', verifying: 'Zincir sonucu bekleniyor'};

function storageKey(vault: string) { const c = chainConfig(); return `vaultguard:test-agent:${c.network}:${c.programId}:${vault}`; }
function load(vault: string): Stored | null {
  try {
    const raw = localStorage.getItem(storageKey(vault));
    const value = raw ? JSON.parse(raw) as Stored : null;
    return value && Array.isArray(value.secret) && value.secret.length === 64 && typeof value.otherRecipient === 'string' ? value : null;
  } catch { return null; }
}
function store(vault: string, value: Stored | null) {
  try { if (value) localStorage.setItem(storageKey(vault), JSON.stringify(value)); else localStorage.removeItem(storageKey(vault)); } catch { /* storage may be blocked; the key then lives only in this tab */ }
}

export default function TestAgentPanel(props: Props) {
  const {vault} = props;
  const [saved, setSaved] = useState<Stored | null>(() => load(vault));
  const [sol, setSol] = useState<{key: string; value: number}>();
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{text: string; signature?: string}>();
  const [copied, setCopied] = useState(false);
  const [target, setTarget] = useState<'allowed' | 'other'>('allowed');
  const [amount, setAmount] = useState('1');

  const key = saved ? Keypair.fromSecretKey(Uint8Array.from(saved.secret)) : null;
  const address = key?.publicKey.toBase58();
  const registered = key ? props.agents.find(a => a.account.key.equals(key.publicKey)) : undefined;
  const balance = sol && sol.key === address ? sol.value : undefined;
  const config = chainConfig();

  useEffect(() => {
    if (!address) return;
    let active = true;
    chainConnection().getBalance(new PublicKey(address), 'confirmed').then(v => { if (active) setSol({key: address, value: v / LAMPORTS_PER_SOL}); }).catch(() => {});
    return () => { active = false; };
  }, [address, tick]);

  if (config.network !== 'devnet' && config.network !== 'localnet') return null;

  function create() {
    const value = {secret: Array.from(Keypair.generate().secretKey), otherRecipient: Keypair.generate().publicKey.toBase58()};
    store(vault, value); setSaved(value); setResult(undefined);
  }
  function forget() {
    if (!window.confirm('Test agent anahtarı bu tarayıcıdan silinsin mi? Agent kasada kayıtlı kalır ama bu panelden talep açamazsınız. Kaydı Asistanlarım’dan iptal edebilirsiniz.')) return;
    store(vault, null); setSaved(null); setResult(undefined);
  }
  async function owner(action: PendingAction, build: Build) { await props.runOwner(action, build); setTick(t => t + 1); }

  async function request(kind: 'normal' | 'over') {
    if (!key || !registered || !saved) return;
    setBusy(true); setResult(undefined);
    try {
      const recipient = new PublicKey(target === 'allowed' ? props.owner : saved.otherRecipient);
      const policy = registered.account.policy;
      const value = kind === 'over' ? policy.maxTransfer.addn(1) : units(amount.trim().replace(',', '.'));
      // Never reuse a nonce that this panel already signed, even if its result is not on chain yet.
      const last = BN.max(registered.account.lastNonce, new BN(saved.sentNonce ?? '0'));
      const nonce = last.addn(1);
      const next = {...saved, sentNonce: nonce.toString()};
      store(vault, next); setSaved(next);
      const c = chainConnection();
      const label = kind === 'over' ? 'Test: limit üstü' : target === 'allowed' ? 'Test: izinli alıcı (kendi cüzdanım)' : 'Test: yeni alıcı';
      const {instruction} = await submitInstruction(c, key.publicKey, new PublicKey(vault), recipient, nonce, value, new BN(Math.floor(Date.now() / 1000) + 600), label);
      const block = await c.getLatestBlockhash('confirmed');
      const tx = new Transaction({feePayer: key.publicKey, ...block}).add(instruction);
      tx.sign(key);
      const response = await fetch('/api/agent/payments', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({transaction: Buffer.from(tx.serialize()).toString('base64')})});
      const body = await response.json().catch(() => ({})) as {ok?: boolean; status?: string; reason?: string; error?: string; code?: string; signature?: string};
      const reason = body.reason ? reasonText[REASON_CODES.indexOf(body.reason)] ?? body.reason : '';
      const signature = body.signature;
      if (body.ok && body.status) setResult({text: `${formatUnits(BigInt(value.toString()))} test USDC → ${STATUS_TEXT[body.status] ?? body.status}${reason && body.status !== 'paid' ? ' · ' + reason : ''}`, signature});
      else setResult({text: `Talep gönderilemedi: ${body.code ?? response.status}${body.error ? ' · ' + body.error : ''}`, signature});
    } catch (e) {
      setResult({text: rpcErrorText(e, 'Talep gönderilemedi.')});
    } finally {
      setBusy(false); setTick(t => t + 1); props.onChanged();
    }
  }

  const disabled = props.locked || busy;
  return <section className="adaptive-card adaptive-stack" aria-label="Test agent">
    <h2 className="adaptive-section-heading">Test agent ({config.network === 'devnet' ? 'Devnet' : 'Localnet'})</h2>
    <p className="adaptive-small">Komut satırı olmadan denemek için. Anahtar yalnızca bu tarayıcıda saklanır ve sadece test içindir; gerçek agent’larınız için kullanmayın. Talepler gerçek agent’larla aynı API’den ve aynı kontrat kontrollerinden geçer.</p>
    {!key && <button className="adaptive-button adaptive-button-primary" disabled={disabled} onClick={create}>Public key oluştur</button>}
    {key && <>
      <p>Public key <code style={{overflowWrap: 'anywhere'}}>{address}</code></p>
      <div className="adaptive-row">
        <button className={button} onClick={() => { void navigator.clipboard?.writeText(address!).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {}); }}>{copied ? 'Kopyalandı' : 'Kopyala'}</button>
        <button className={button} disabled={disabled} onClick={forget}>Anahtarı bu tarayıcıdan sil</button>
      </div>

      <p><strong>1.</strong> İşlem ücreti: {balance === undefined ? '…' : balance.toLocaleString('tr-TR', {maximumFractionDigits: 4}) + ' SOL'}</p>
      {balance !== undefined && balance < LOW_SOL && <button className={button} disabled={disabled} onClick={() => void owner('fund_test_agent', async (_c, user) => SystemProgram.transfer({fromPubkey: user, toPubkey: key.publicKey, lamports: Math.round(FUND_SOL * LAMPORTS_PER_SOL)}))}>Agent’a {FUND_SOL.toLocaleString('tr-TR')} SOL gönder (cüzdanınızdan)</button>}

      <p><strong>2.</strong> Kasa kaydı: {registered ? 'kayıtlı' : 'kayıtlı değil'}</p>
      {!registered && <>
        <p className="adaptive-small">Hazır kurallar: işlem başı {PRESET.max}, günlük {PRESET.daily}, toplam {PRESET.total} test USDC. İzinli alıcı: kendi cüzdanınız. Sonradan Güvenliğim ekranından değiştirebilirsiniz.</p>
        <button className={button} disabled={disabled || props.frozen} onClick={() => void owner('register_agent', (c, user, v) => agentInstruction(c, user, v, key.publicKey, {maxTransfer: units(PRESET.max), dailyLimit: units(PRESET.daily), totalLimit: units(PRESET.total), allowlist: [user], denylist: []}))}>Hazır kurallarla kaydet</button>
      </>}

      {registered && <>
        <p><strong>3.</strong> Talep aç</p>
        <label>Alıcı <select className="adaptive-input" value={target} disabled={disabled} onChange={e => setTarget(e.target.value === 'other' ? 'other' : 'allowed')}>
          <option value="allowed">Kendi cüzdanım</option>
          <option value="other">Yeni alıcı (test adresi)</option>
        </select></label>
        <label>Tutar (test USDC) <input className="adaptive-input" inputMode="decimal" maxLength={27} disabled={disabled} value={amount} onChange={e => setAmount(e.target.value)}/></label>
        <div className="adaptive-row">
          <button className="adaptive-button adaptive-button-primary" disabled={disabled || (balance ?? 0) < 0.003} onClick={() => void request('normal')}>{busy ? 'Gönderiliyor…' : 'Talep aç'}</button>
          <button className={button} disabled={disabled || (balance ?? 0) < 0.003} onClick={() => void request('over')}>Limit üstü talep dene</button>
        </div>
        <p className="adaptive-small">Kendi cüzdanınız izin listesinde değilse veya yeni alıcı seçerseniz talep Onaylarım ekranına düşer. Limit üstü talep reddedilir ve ihlal sayılır; 5 ihlalde agent askıya alınır.</p>
      </>}
      {result && <p role="status">{result.text}{result.signature && <> · <a href={explorerUrl('tx', result.signature, config)} target="_blank" rel="noreferrer">explorer</a></>}</p>}
    </>}
  </section>;
}
