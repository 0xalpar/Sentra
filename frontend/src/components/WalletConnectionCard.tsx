"use client";
import { Wallet, ShieldCheck, ExternalLink, LogOut, LoaderCircle, Link2 } from 'lucide-react';
import Link from 'next/link';
import { useWalletConnection } from './WalletProvider';
import {chainModeRequested} from '../lib/runtime-config';
import { chainLabel } from '../lib/chain-network';

const chainMode = chainModeRequested;

export default function WalletConnectionCard(){
  const {connection,busy,error,connect,disconnect}=useWalletConnection();
  return <section id="wallet-connection" className="adaptive-card adaptive-stack av-wallet-card" aria-labelledby="wallet-heading" aria-busy={busy}>
    <div className="adaptive-row"><span className="adaptive-icon-box"><Wallet aria-hidden="true" size={24}/></span><div className="adaptive-grow"><h2 id="wallet-heading" className="adaptive-section-heading">My wallet</h2><p className="adaptive-description">Connect your Solana wallet and sign a message to prove ownership.</p></div></div>
    {connection ? <>
      <div className="adaptive-status adaptive-status-success" role="status"><ShieldCheck aria-hidden="true" size={24}/><div><strong>{connection.name} · Signature verified</strong><p className="adaptive-small">Wallet address verified in this browser</p><code className="av-wallet-address">{connection.address}</code></div></div>
      <button type="button" className="adaptive-button adaptive-button-secondary" disabled={busy} onClick={()=>void disconnect()}><LogOut aria-hidden="true" size={20}/> Disconnect</button>
    </> : <>
      <div className="av-wallet-options">
        <button type="button" className="adaptive-button adaptive-button-secondary" disabled={busy} onClick={()=>void connect('Phantom')}><span className="av-wallet-mark av-wallet-phantom" aria-hidden="true">P</span> Connect with Phantom</button>
        <button type="button" className="adaptive-button adaptive-button-secondary" disabled={busy} onClick={()=>void connect('Solflare')}><span className="av-wallet-mark av-wallet-solflare" aria-hidden="true">S</span> Connect with Solflare</button>
      </div>
      <p className="adaptive-small">No extension? Install it from the official site: <a href="https://phantom.com/" target="_blank" rel="noreferrer">Phantom <ExternalLink size={13} aria-hidden="true"/></a> · <a href="https://solflare.com/" target="_blank" rel="noreferrer">Solflare <ExternalLink size={13} aria-hidden="true"/></a>.</p>
    </>}
    {busy&&<div className="adaptive-row" role="status"><LoaderCircle aria-hidden="true" size={20}/> Waiting for wallet approval...</div>}
    {error&&<div className="adaptive-status adaptive-status-danger" role="alert">{error}</div>}
    {chainMode
      ? <div className="adaptive-card-soft adaptive-stack"><div className="adaptive-row"><Link2 aria-hidden="true" size={20}/><strong>Solana {chainLabel} · test USDC</strong></div><p className="adaptive-small">The connection signature only proves ownership; it does not move money or grant spending rights. Every vault creation, deposit, withdrawal and agent rule change is shown in your wallet and sent to the chain with your signature. Make sure your wallet is set to {chainLabel}. You will never be asked for a private key or recovery phrase.</p>{connection && <Link className="adaptive-button adaptive-button-secondary" href="/vault">Go to my vaults</Link>}</div>
      : <div className="adaptive-card-soft adaptive-stack"><div className="adaptive-row"><Link2 aria-hidden="true" size={20}/><strong>Demo mode: real vault connection is off</strong></div><p className="adaptive-small">Cüzdan imzası yalnızca sahiplik kanıtıdır. Bu modda ekranlar tarayıcıdaki demo veriyle çalışır ve gerçek cüzdanınızdan tamamen ayrıdır. Zincirdeki kasalar için uygulama zincir modunda çalıştırılmalıdır. Private key veya kurtarma kelimeleri istenmez.</p></div>}
  </section>;
}
