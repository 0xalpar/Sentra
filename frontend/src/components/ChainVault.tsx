import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {PublicKey, type TransactionInstruction} from '@solana/web3.js';
import Link from 'next/link';
import {useWalletConnection} from './WalletProvider';
import WalletConnectionCard from './WalletConnectionCard';
import {useAdaptive} from './AdaptiveProvider';
import {chainConnection, chainLabel, inspectChain, readChainVaults, rpcErrorText} from '../lib/chain-network';
import {RejectedTransactionError, sendOwnerTransaction, UnconfirmedTransactionError} from '../lib/chain-client';
import {clearPending, releaseMutation, savePending, tryAcquireMutation, type PendingOutcome, type PendingTx} from '../lib/pending-tx';
import {chainConfig, explorerUrl} from '../lib/runtime-config';
import {usePendingTx} from './usePendingTx';
import ChainConfigGuard from './ChainConfigGuard';
import {formatUnits} from '../lib/agentvault-localnet';
import {initializeVault, vaultMovements, vaultTransfer, walletBalances} from '../lib/chain-vault';

type Vault = Awaited<ReturnType<typeof readChainVaults>>[number];
type Movement = Awaited<ReturnType<typeof vaultMovements>>[number];
const button = 'adaptive-button adaptive-button-secondary';
const primary = 'adaptive-button adaptive-button-primary';
const SOL_FAUCET = 'https://faucet.solana.com/';
const USDC_FAUCET = 'https://faucet.circle.com/';
const LOW_SOL = 0.01;

export default function ChainVault() {
  const {connection} = useWalletConnection();
  return <ChainConfigGuard><OwnerVault key={connection?.address ?? 'disconnected'}/></ChainConfigGuard>;
}

function OwnerVault() {
  const {connection,signTransaction} = useWalletConnection();
  const {preferences} = useAdaptive();
  const owner = connection?.address;
  const [snapshot,setSnapshot] = useState<{owner:string;vaults:Vault[]}>();
  const [selected,setSelected] = useState('');
  const [refresh,setRefresh] = useState(0);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const [history,setHistory] = useState<{vault:string;rows?:Movement[];error?:string}>();
  const [kind,setKind] = useState<'deposit'|'withdraw'>('deposit');
  const [amount,setAmount] = useState('');
  const [busy,setBusy] = useState(false);
  const config = chainConfig();
  const [signature,setSignature] = useState('');
  const onSettled = useCallback((outcome: Exclude<PendingOutcome,'unknown'>, item: PendingTx)=>{
    setSignature(item.signature);
    setNotice(outcome==='confirmed'?'Transaction confirmed on chain.':outcome==='failed'?'Transaction rejected on chain; nothing changed.':'Transaction expired; it was not processed.');
    setRefresh(n=>n+1);
  },[]);
  const {pending,scope,check} = usePendingTx(owner,onSettled);
  const [checking,setChecking] = useState(false);
  const [wallet,setWallet] = useState<{owner:string;sol:number;usdc:string|null}>();
  const [copied,setCopied] = useState(false);
  const vaults = snapshot?.owner===owner ? snapshot?.vaults : undefined;
  const vault = vaults?.find(v=>v.address===selected) ?? vaults?.[0];
  const address = vault?.address;

  useEffect(()=>{
    if(!owner) return;
    let active=true;
    void (async()=>{
      try {
        const c=chainConnection();
        await inspectChain(c);
        const rows=await readChainVaults(c,owner);
        if(active) {setSnapshot({owner,vaults:rows});setError('');}
      } catch(e) {
        if(active) {setSnapshot(undefined);setError(rpcErrorText(e,'Could not read vaults.'));}
      }
    })();
    return ()=>{active=false;};
  },[owner,refresh]);

  useEffect(()=>{
    if(!owner || !address) return;
    let active=true;
    void (async()=>{
      try {
        const rows=await vaultMovements(chainConnection(),new PublicKey(owner),new PublicKey(address));
        if(active) setHistory({vault:address,rows});
      } catch {
        if(active) setHistory({vault:address,error:'Vault activity could not be read right now.'});
      }
    })();
    return ()=>{active=false;};
  },[owner,address,refresh]);

  useEffect(()=>{
    if(!owner) return;
    let active=true;
    void walletBalances(chainConnection(),new PublicKey(owner)).then(b=>{if(active) setWallet({owner,...b});}).catch(()=>{if(active) setWallet(undefined);});
    return ()=>{active=false;};
  },[owner,refresh]);
  const mine = wallet?.owner===owner ? wallet : undefined;
  const needsSol = !!mine && mine.sol<LOW_SOL;
  const needsUsdc = !!mine && (mine.usdc===null || Number(mine.usdc)===0);
  const testnet = config.network==='devnet';

  async function execute(action:'initialize_vault'|'deposit'|'withdraw',build:(c:ReturnType<typeof chainConnection>,owner:PublicKey)=>Promise<{instructions:TransactionInstruction[];vault?:PublicKey}>) {
    if(!owner || !scope || pending || !tryAcquireMutation()) return;
    setBusy(true);setNotice('');setSignature('');
    try {
      const c=chainConnection();
      const key=new PublicKey(owner);
      const result=await build(c,key);
      const target=result.vault?.toBase58() ?? address ?? null;
      const sig=await sendOwnerTransaction(key,result.instructions,signTransaction,(signature,lastValidBlockHeight)=>{
        setSignature(signature);
        savePending({signature,lastValidBlockHeight,action,network:config.network,programId:config.programId,owner,vault:target,createdAt:Date.now()});
      });
      clearPending(scope);
      setSignature(sig);
      if(result.vault) setSelected(result.vault.toBase58());
      setAmount('');
      setNotice('Transaction confirmed on chain.');
    } catch(e) {
      if(e instanceof RejectedTransactionError) clearPending(scope);
      if(!(e instanceof UnconfirmedTransactionError) && !(e instanceof RejectedTransactionError)) setSignature('');
      setNotice(rpcErrorText(e,'Transaction could not be completed.'));
    } finally {releaseMutation();setBusy(false);setRefresh(n=>n+1);}
  }

  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!address) return;
    void execute(kind,async(c,key)=>({instructions:await vaultTransfer(c,key,new PublicKey(address),kind,amount.trim().replace(',','.'))}));
  }

  return <div className="adaptive-stack sx-chain">
    <header><p className="adaptive-small">Solana {chainLabel} · test USDC</p><h1 className="adaptive-heading">My Money</h1></header>
    {!owner && <WalletConnectionCard/>}
    {owner && <>
      <div className="adaptive-row">
        <button className={button} disabled={busy||!!pending||!vaults} onClick={()=>void execute('initialize_vault',initializeVault)}>Create vault</button>
        <button className={button} disabled={busy} onClick={()=>setRefresh(n=>n+1)}>Refresh</button>
      </div>
      {mine && <section className="adaptive-card adaptive-stack" aria-label="My wallet">
        <h2 className="adaptive-section-heading">My wallet</h2>
        <div className="sx-stats"><div className="sx-stat"><span>SOL</span><strong>{preferences.hideBalance?'••••':mine.sol.toLocaleString('en-US',{maximumFractionDigits:4})}</strong></div><div className="sx-stat"><span>Test USDC</span><strong>{preferences.hideBalance?'••••':mine.usdc ?? '0'}</strong></div></div>
        <p className="adaptive-small">Fees are paid in SOL; the vault holds test USDC.</p>
        {testnet && (needsSol||needsUsdc) && <>
          <p className="adaptive-small">{needsSol&&needsUsdc?'To start, get test SOL first, then test USDC.':needsSol?'Get test SOL for fees.':'Get test USDC to deposit.'} On the page that opens choose <strong>Solana Devnet</strong> as the network, paste your wallet address, then press Refresh here.</p>
          <div className="adaptive-row">
            <button type="button" className={button} onClick={()=>{void navigator.clipboard?.writeText(owner).then(()=>{setCopied(true);setTimeout(()=>setCopied(false),2000);}).catch(()=>{});}}>{copied?'Address copied':'Copy my wallet address'}</button>
            {needsSol && <a className={primary} href={SOL_FAUCET} target="_blank" rel="noreferrer">Get test SOL</a>}
            {needsUsdc && <a className={needsSol?button:primary} href={USDC_FAUCET} target="_blank" rel="noreferrer">Get test USDC</a>}
          </div>
        </>}
      </section>}
      {error && <p role="alert">{error}</p>}
      {!vaults && !error && <p role="status">Loading vaults…</p>}
      {vaults?.length===0 && <p>No vault for this wallet yet.</p>}
      {notice && <p role="status">{notice}</p>}
      {signature && <p style={{overflowWrap:'anywhere'}}>Transaction signature <a href={explorerUrl('tx',signature,config)} target="_blank" rel="noreferrer">{signature}</a></p>}
      {pending && <section className="adaptive-card adaptive-stack" role="status">
        <strong>A transaction has an unknown result</strong>
        <p>No new transaction can start until it settles or expires. Checking continues after a reload.</p>
        <a href={explorerUrl('tx',pending.signature,config)} target="_blank" rel="noreferrer"><code style={{overflowWrap:'anywhere'}}>{pending.signature}</code></a>
        <button className={button} disabled={busy||checking} onClick={async()=>{
          setChecking(true);
          try { if(await check()==='unknown') setNotice('The chain result is not final yet; do not create a new transaction.'); }
          catch {setNotice('RPC unreachable; the transaction lock is kept.');}
          finally {setChecking(false);}
        }}>Check transaction result</button>
      </section>}
      {vault && <>
        <div className="adaptive-card adaptive-stack">
          <label>Vault <select className="adaptive-input" value={vault.address} disabled={busy||!!pending} onChange={e=>{setSelected(e.target.value);setAmount('');}}>
            {vaults!.map(v=><option value={v.address} key={v.address}>Vault #{v.id}</option>)}
          </select></label>
          <div className="sx-stat sx-hero"><span>Vault balance</span><strong>{preferences.hideBalance?'••••':vault.balance+' test USDC'}</strong></div>
          <span className={'sx-badge '+(vault.agentStop?'sx-bad':'sx-ok')}>{vault.agentStop?'Agent payments stopped (deposit and withdraw open)':'Agent payments on'}</span>
          <code style={{overflowWrap:'anywhere'}}>{vault.address}</code>
          <Link href="/policies" className={button}>Manage agent payments</Link>
        </div>
        <form className="adaptive-card adaptive-stack" onSubmit={submit}>
          <label>Action <select className="adaptive-input" value={kind} disabled={busy} onChange={e=>setKind(e.target.value==='withdraw'?'withdraw':'deposit')}>
            <option value="deposit">Deposit</option><option value="withdraw">Withdraw to my wallet</option>
          </select></label>
          <label>Amount (test USDC) <input className="adaptive-input" required inputMode="decimal" maxLength={27} disabled={busy} value={amount} onChange={e=>setAmount(e.target.value)}/></label>
          <button className={button} disabled={busy||!!pending}>Sign with wallet</button>
        </form>
        <section className="adaptive-card adaptive-stack">
          <h2 className="adaptive-section-heading">Recent vault activity</h2>
          {!history || history.vault!==address ? <p>Loading activity…</p> : history.error ? <p role="alert">{history.error}</p> : <>
            <p className="adaptive-small">Only the vault’s last 15 transactions are scanned; for older activity open the vault in the explorer: <a href={explorerUrl('address',vault.address,config)} target="_blank" rel="noreferrer">explorer</a>.</p>
            {history.rows?.length===0 && <p>No vault activity in the last 15 transactions.</p>}
            {history.rows?.map((row,i)=><article key={row.signature+i} className="adaptive-card-soft adaptive-stack">
              <strong>{row.label}{row.amount!==undefined && !preferences.hideBalance?' · '+formatUnits(BigInt(row.amount))+' test USDC':''}</strong>
              {row.time && <p>{new Date(row.time*1000).toLocaleString('en-US',{timeZone:'Europe/Istanbul'})}</p>}
              <a href={explorerUrl('tx',row.signature,config)} target="_blank" rel="noreferrer"><code style={{overflowWrap:'anywhere'}}>{row.signature}</code></a>
            </article>)}
          </>}
        </section>
      </>}
    </>}
  </div>;
}
