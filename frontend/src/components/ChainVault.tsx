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
    setNotice(outcome==='confirmed'?'İşlem zincirde onaylandı.':outcome==='failed'?'İşlem zincirde reddedildi; değişiklik yapılmadı.':'İşlemin geçerlilik süresi doldu; zincire işlenmedi.');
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
        if(active) {setSnapshot(undefined);setError(rpcErrorText(e,'Kasalar okunamadı.'));}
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
        if(active) setHistory({vault:address,error:'Kasa hareketleri şu anda okunamadı.'});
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
      setNotice('İşlem zincirde onaylandı.');
    } catch(e) {
      if(e instanceof RejectedTransactionError) clearPending(scope);
      if(!(e instanceof UnconfirmedTransactionError) && !(e instanceof RejectedTransactionError)) setSignature('');
      setNotice(rpcErrorText(e,'İşlem tamamlanamadı.'));
    } finally {releaseMutation();setBusy(false);setRefresh(n=>n+1);}
  }

  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!address) return;
    void execute(kind,async(c,key)=>({instructions:await vaultTransfer(c,key,new PublicKey(address),kind,amount.trim().replace(',','.'))}));
  }

  return <div className="adaptive-stack sx-chain">
    <header><p className="adaptive-small">Solana {chainLabel} · test USDC</p><h1 className="adaptive-heading">Param</h1></header>
    {!owner && <WalletConnectionCard/>}
    {owner && <>
      <div className="adaptive-row">
        <button className={button} disabled={busy||!!pending||!vaults} onClick={()=>void execute('initialize_vault',initializeVault)}>Kasa oluştur</button>
        <button className={button} disabled={busy} onClick={()=>setRefresh(n=>n+1)}>Yenile</button>
      </div>
      {mine && <section className="adaptive-card adaptive-stack" aria-label="Cüzdanım">
        <h2 className="adaptive-section-heading">Cüzdanım</h2>
        <div className="sx-stats"><div className="sx-stat"><span>SOL</span><strong>{preferences.hideBalance?'••••':mine.sol.toLocaleString('tr-TR',{maximumFractionDigits:4})}</strong></div><div className="sx-stat"><span>Test USDC</span><strong>{preferences.hideBalance?'••••':mine.usdc ?? '0'}</strong></div></div>
        <p className="adaptive-small">İşlem ücretleri SOL ile ödenir; kasa test USDC tutar.</p>
        {testnet && (needsSol||needsUsdc) && <>
          <p className="adaptive-small">{needsSol&&needsUsdc?'Başlamak için önce test SOL, sonra test USDC alın.':needsSol?'İşlem ücreti için test SOL alın.':'Kasaya yatırmak için test USDC alın.'} Açılan sayfada ağ olarak <strong>Solana Devnet</strong> seçip cüzdan adresinizi yapıştırın, sonra burada Yenile’ye basın.</p>
          <div className="adaptive-row">
            <button type="button" className={button} onClick={()=>{void navigator.clipboard?.writeText(owner).then(()=>{setCopied(true);setTimeout(()=>setCopied(false),2000);}).catch(()=>{});}}>{copied?'Adres kopyalandı':'Cüzdan adresimi kopyala'}</button>
            {needsSol && <a className={primary} href={SOL_FAUCET} target="_blank" rel="noreferrer">Test SOL al</a>}
            {needsUsdc && <a className={needsSol?button:primary} href={USDC_FAUCET} target="_blank" rel="noreferrer">Test USDC al</a>}
          </div>
        </>}
      </section>}
      {error && <p role="alert">{error}</p>}
      {!vaults && !error && <p role="status">Kasalar yükleniyor…</p>}
      {vaults?.length===0 && <p>Bu cüzdan için henüz kasa bulunamadı.</p>}
      {notice && <p role="status">{notice}</p>}
      {signature && <p style={{overflowWrap:'anywhere'}}>İşlem imzası <a href={explorerUrl('tx',signature,config)} target="_blank" rel="noreferrer">{signature}</a></p>}
      {pending && <section className="adaptive-card adaptive-stack" role="status">
        <strong>Sonucu bilinmeyen işlem var</strong>
        <p>Sonuçlanana veya geçerlilik süresi dolana kadar yeni işlem başlatılamaz. Sayfa yenilense de kontrol sürer.</p>
        <a href={explorerUrl('tx',pending.signature,config)} target="_blank" rel="noreferrer"><code style={{overflowWrap:'anywhere'}}>{pending.signature}</code></a>
        <button className={button} disabled={busy||checking} onClick={async()=>{
          setChecking(true);
          try { if(await check()==='unknown') setNotice('Zincir sonucu henüz kesinleşmedi; yeni işlem oluşturmayın.'); }
          catch {setNotice('RPC erişilemiyor; işlem kilidi korunuyor.');}
          finally {setChecking(false);}
        }}>İşlem sonucunu kontrol et</button>
      </section>}
      {vault && <>
        <div className="adaptive-card adaptive-stack">
          <label>Kasa <select className="adaptive-input" value={vault.address} disabled={busy||!!pending} onChange={e=>{setSelected(e.target.value);setAmount('');}}>
            {vaults!.map(v=><option value={v.address} key={v.address}>Kasa #{v.id}</option>)}
          </select></label>
          <div className="sx-stat sx-hero"><span>Kasa bakiyesi</span><strong>{preferences.hideBalance?'••••':vault.balance+' test USDC'}</strong></div>
          <span className={'sx-badge '+(vault.agentStop?'sx-bad':'sx-ok')}>{vault.agentStop?'Agent ödemeleri durduruldu (yatırma ve çekme açık)':'Agent ödemeleri açık'}</span>
          <code style={{overflowWrap:'anywhere'}}>{vault.address}</code>
          <Link href="/policies" className={button}>Agent ödemelerini yönet</Link>
        </div>
        <form className="adaptive-card adaptive-stack" onSubmit={submit}>
          <label>İşlem <select className="adaptive-input" value={kind} disabled={busy} onChange={e=>setKind(e.target.value==='withdraw'?'withdraw':'deposit')}>
            <option value="deposit">Para yatır</option><option value="withdraw">Kendi cüzdanıma çek</option>
          </select></label>
          <label>Tutar (test USDC) <input className="adaptive-input" required inputMode="decimal" maxLength={27} disabled={busy} value={amount} onChange={e=>setAmount(e.target.value)}/></label>
          <button className={button} disabled={busy||!!pending}>Cüzdanla imzala</button>
        </form>
        <section className="adaptive-card adaptive-stack">
          <h2 className="adaptive-section-heading">Son kasa hareketleri</h2>
          {!history || history.vault!==address ? <p>Hareketler yükleniyor…</p> : history.error ? <p role="alert">{history.error}</p> : <>
            <p className="adaptive-small">Yalnızca kasa adresinin son 15 zincir işlemi taranır; daha eski hareketler için kasayı explorer’da açın: <a href={explorerUrl('address',vault.address,config)} target="_blank" rel="noreferrer">explorer</a>.</p>
            {history.rows?.length===0 && <p>Son 15 zincir işlemi içinde kasa hareketi bulunamadı.</p>}
            {history.rows?.map((row,i)=><article key={row.signature+i} className="adaptive-card-soft adaptive-stack">
              <strong>{row.label}{row.amount!==undefined && !preferences.hideBalance?' · '+formatUnits(BigInt(row.amount))+' test USDC':''}</strong>
              {row.time && <p>{new Date(row.time*1000).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul'})}</p>}
              <a href={explorerUrl('tx',row.signature,config)} target="_blank" rel="noreferrer"><code style={{overflowWrap:'anywhere'}}>{row.signature}</code></a>
            </article>)}
          </>}
        </section>
      </>}
    </>}
  </div>;
}
