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
const STATUS_TEXT: Record<string, string> = {paid: 'Paid', pending_owner: 'Waiting for your approval (Approvals screen)', rejected: 'Rejected', expired: 'Expired', verifying: 'Waiting for chain result'};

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
    if (!window.confirm('Delete the test agent key from this browser? The agent stays registered but this panel can no longer open requests. You can revoke it in My Agents.')) return;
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
      const label = kind === 'over' ? 'Test: over limit' : target === 'allowed' ? 'Test: allowed recipient (my wallet)' : 'Test: new recipient';
      const {instruction} = await submitInstruction(c, key.publicKey, new PublicKey(vault), recipient, nonce, value, new BN(Math.floor(Date.now() / 1000) + 600), label);
      const block = await c.getLatestBlockhash('confirmed');
      const tx = new Transaction({feePayer: key.publicKey, ...block}).add(instruction);
      tx.sign(key);
      const payload = JSON.stringify({transaction: Buffer.from(tx.serialize()).toString('base64')});
      const send = () => fetch('/api/agent/payments', {method: 'POST', headers: {'content-type': 'application/json'}, body: payload});
      const response = await send();
      let body = await response.json().catch(() => ({})) as {ok?: boolean; status?: string; reason?: string; error?: string; code?: string; signature?: string; requestId?: string};
      // "verifying" means sent but not readable yet: ask again until the receipt appears (about a minute).
      const requestId = body.requestId;
      for (let i = 0; requestId && (body.status === 'verifying' || response.status === 503) && i < 20; i++) {
        setResult({text: `${formatUnits(BigInt(value.toString()))} test USDC → ${STATUS_TEXT.verifying}… (${i + 1})`, signature: body.signature});
        await new Promise(r => setTimeout(r, 3000));
        const poll = await fetch('/api/agent/payments?requestId=' + encodeURIComponent(requestId), {cache: 'no-store'}).catch(() => null);
        if (poll?.ok) { body = {...body, ...(await poll.json().catch(() => ({})))}; break; }
        // The public RPC sometimes drops transactions. Re-sending the same signed bytes is safe
        // (the API answers from chain if the receipt exists) and helps it land before the blockhash expires.
        if (i % 3 === 2) {
          const again = await send().catch(() => null);
          const answer = again ? await again.json().catch(() => ({})) as typeof body : null;
          if (answer?.ok && answer.status && answer.status !== 'verifying') { body = {...body, ...answer}; break; }
          if (answer?.code && answer.code !== 'RPC_UNAVAILABLE' && answer.code !== 'RATE_LIMITED') { body = {...body, ...answer, ok: false}; break; }
        }
      }
      const reason = body.reason ? reasonText[REASON_CODES.indexOf(body.reason)] ?? body.reason : '';
      const signature = body.signature;
      if (body.ok && body.status === 'verifying') setResult({text: `${formatUnits(BigInt(value.toString()))} test USDC → not on chain yet. The Devnet RPC may have dropped it; press Open request again (a new nonce is used, nothing is paid twice).`, signature});
      else if (body.ok && body.status) setResult({text: `${formatUnits(BigInt(value.toString()))} test USDC → ${STATUS_TEXT[body.status] ?? body.status}${reason && body.status !== 'paid' ? ' · ' + reason : ''}`, signature});
      else setResult({text: `Request failed: ${body.code ?? response.status}${body.error ? ' · ' + body.error : ''}`, signature});
    } catch (e) {
      setResult({text: rpcErrorText(e, 'Request failed.')});
    } finally {
      setBusy(false); setTick(t => t + 1); props.onChanged();
    }
  }

  const disabled = props.locked || busy;
  return <section className="adaptive-card adaptive-stack" aria-label="Test agent">
    <h2 className="adaptive-section-heading">Test agent ({config.network === 'devnet' ? 'Devnet' : 'Localnet'})</h2>
    <p className="adaptive-small">Try it without a command line. The key is kept only in this browser and is for testing only; do not use it for real agents. Requests go through the same API and contract checks as real agents.</p>
    {!key && <button className="adaptive-button adaptive-button-primary" disabled={disabled} onClick={create}>Create public key</button>}
    {key && <>
      <p>Public key <code style={{overflowWrap: 'anywhere'}}>{address}</code></p>
      <div className="adaptive-row">
        <button className={button} onClick={() => { void navigator.clipboard?.writeText(address!).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {}); }}>{copied ? 'Copied' : 'Copy'}</button>
        <button className={button} disabled={disabled} onClick={forget}>Delete key from this browser</button>
      </div>

      <p><strong>1.</strong> Fees: {balance === undefined ? '…' : balance.toLocaleString('en-US', {maximumFractionDigits: 4}) + ' SOL'}</p>
      {balance !== undefined && balance < LOW_SOL && <button className={button} disabled={disabled} onClick={() => void owner('fund_test_agent', async (_c, user) => SystemProgram.transfer({fromPubkey: user, toPubkey: key.publicKey, lamports: Math.round(FUND_SOL * LAMPORTS_PER_SOL)}))}>Send {FUND_SOL.toLocaleString('en-US')} SOL to the agent (from your wallet)</button>}

      <p><strong>2.</strong> Vault registration: {registered ? 'registered' : 'not registered'}</p>
      {!registered && <>
        <p className="adaptive-small">Preset rules: per transfer {PRESET.max}, daily {PRESET.daily}, total {PRESET.total} test USDC. Allowed recipient: your own wallet. You can change them later on the Security screen.</p>
        <button className={button} disabled={disabled || props.frozen} onClick={() => void owner('register_agent', (c, user, v) => agentInstruction(c, user, v, key.publicKey, {maxTransfer: units(PRESET.max), dailyLimit: units(PRESET.daily), totalLimit: units(PRESET.total), allowlist: [user], denylist: []}))}>Register with preset rules</button>
      </>}

      {registered && <>
        <p><strong>3.</strong> Open request</p>
        <label>Recipient <select className="adaptive-input" value={target} disabled={disabled} onChange={e => setTarget(e.target.value === 'other' ? 'other' : 'allowed')}>
          <option value="allowed">My wallet</option>
          <option value="other">New recipient (test address)</option>
        </select></label>
        <label>Amount (test USDC) <input className="adaptive-input" inputMode="decimal" maxLength={27} disabled={disabled} value={amount} onChange={e => setAmount(e.target.value)}/></label>
        <div className="adaptive-row">
          <button className="adaptive-button adaptive-button-primary" disabled={disabled || (balance ?? 0) < 0.003} onClick={() => void request('normal')}>{busy ? 'Sending…' : 'Open request'}</button>
          <button className={button} disabled={disabled || (balance ?? 0) < 0.003} onClick={() => void request('over')}>Try an over-limit request</button>
        </div>
        <p className="adaptive-small">If your wallet is not on the allow list, or you pick the new recipient, the request goes to Approvals. An over-limit request is rejected and counted as a violation; 5 violations suspend the agent.</p>
      </>}
      {result && <p role="status">{result.text}{result.signature && <> · <a href={explorerUrl('tx', result.signature, config)} target="_blank" rel="noreferrer">explorer</a></>}</p>}
    </>}
  </section>;
}
