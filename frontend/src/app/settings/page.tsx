"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useWalletConnection } from "../../components/WalletProvider";
import { Settings, Palette, Accessibility, EyeOff, Bell, Info, RotateCcw, Check, Sun, Moon, Monitor, SlidersHorizontal } from "lucide-react";
import { useAdaptive, ADAPTIVE_MODES, ADAPTIVE_ACCENTS, type AdaptiveAppearance, type AdaptiveTextSize } from "../../components/AdaptiveProvider";
import "./adaptive-settings.css";
import {useDemoVault} from "../../components/DemoVaultProvider";

const themes = [{id:"light",name:"Light theme",Icon:Sun},{id:"dark",name:"Dark theme",Icon:Moon},{id:"system",name:"System theme",Icon:Monitor}] as const;
const sizes = [{id:"normal",name:"Normal"},{id:"large",name:"Large"},{id:"extra-large",name:"Extra large"}] as const;
import {NOTIFICATION_PREFERENCE_KEY as notificationKey} from "../../lib/chain-alerts";
import {chainModeRequested, modeLabel} from "../../lib/runtime-config";

const chainMode = chainModeRequested;
type BrowserPermission = "unsupported" | NotificationPermission;
const subscribeNever = () => () => {};
const readPermission = (): BrowserPermission => typeof Notification === "undefined" ? "unsupported" : Notification.permission;
const serverPermission = (): BrowserPermission => "default";
const STORAGE_EVENT = "vaultguard:preferences";
function subscribeStorage(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(STORAGE_EVENT, listener);
  return () => { window.removeEventListener("storage", listener); window.removeEventListener(STORAGE_EVENT, listener); };
}
function readNotifications() {
  try { return localStorage.getItem(notificationKey) ?? "true"; }
  catch { return "true"; }
}
const permissionText: Record<BrowserPermission,string> = {unsupported:"This browser does not support notifications.", default:"Notification permission not granted yet.", granted:"Browser notifications are on.", denied:"Browser notifications are blocked. You can allow them in site settings."};

export default function SettingsPage() {
  const { preferences, resolvedAppearance, motionEnabled, storageAvailable, setMode, setAppearance, setAccent, setTextSize, setMotion, setHideBalance, resetPreferences } = useAdaptive();
  const {data}=useDemoVault();
  const {connection}=useWalletConnection();
  const storedNotifications = useSyncExternalStore(subscribeStorage, readNotifications, () => "true");
  const notifications = storedNotifications !== "false";
  const [notificationStorage, setNotificationStorage] = useState(true);
  const [notice, setNotice] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const detectedPermission = useSyncExternalStore(subscribeNever, readPermission, serverPermission);
  const [askedPermission, setAskedPermission] = useState<BrowserPermission>();
  const permission = askedPermission ?? detectedPermission;
  async function askPermission() {
    if (typeof Notification === "undefined") { setAskedPermission("unsupported"); return; }
    try { setAskedPermission(await Notification.requestPermission()); }
    catch { setAskedPermission(Notification.permission); }
  }
  function changeNotifications(value: boolean) {
    try { localStorage.setItem(notificationKey, String(value)); setNotificationStorage(true); }
    catch { setNotificationStorage(false); }
    window.dispatchEvent(new Event(STORAGE_EVENT));
  }
  function reset() {
    resetPreferences(); changeNotifications(true); setConfirmReset(false); setNotice("Preferences were reset to defaults.");
  }
  return <div className="adaptive-settings adaptive-stack">
    <header className="adaptive-row"><span className="adaptive-icon-box"><Settings/></span><div className="adaptive-grow"><p className="adaptive-small">PERSONALIZATION</p><h1 className="adaptive-heading">Settings</h1><p className="adaptive-description">Make Sentra your own.</p></div></header>
    <div role="status" className={'adaptive-status '+(storageAvailable&&notificationStorage?'adaptive-status-success':'adaptive-status-warning')}><Check aria-hidden="true"/><span>{storageAvailable&&notificationStorage?'Your preferences are saved in this browser automatically.':'Browser storage is unavailable. Preferences may be lost on reload.'}</span></div>
    <section className="adaptive-card adaptive-stack" aria-labelledby="settings-mode"><h2 id="settings-mode" className="adaptive-section-heading adaptive-row"><SlidersHorizontal/> My view mode</h2><p className="adaptive-description">Choose the level of detail and control that suits you.</p><div className="settings-options">{ADAPTIVE_MODES.map(m=><button type="button" key={m.id} className="settings-option" aria-pressed={preferences.mode===m.id} onClick={()=>setMode(m.id)}><span><strong>{m.name}</strong><span className="adaptive-small">{m.description}</span></span>{preferences.mode===m.id&&<Check aria-hidden="true"/>}</button>)}</div></section>
    <section className="adaptive-card adaptive-stack" aria-labelledby="settings-theme"><h2 id="settings-theme" className="adaptive-section-heading adaptive-row"><Palette/> Appearance</h2><p className="adaptive-label">Tema</p><div className="settings-grid">{themes.map(({id,name,Icon})=><button type="button" key={id} className="settings-option settings-theme" aria-pressed={preferences.appearance===id} onClick={()=>setAppearance(id as AdaptiveAppearance)}><span className="settings-theme-preview" data-preview={id}><Icon aria-hidden="true"/><span/><span/></span><strong>{name}</strong>{preferences.appearance===id&&<Check aria-hidden="true"/>}</button>)}</div><p className="adaptive-small">Etkin tema: {resolvedAppearance==='dark'?'Koyu':'On'}</p><div className="adaptive-divider"/><p className="adaptive-label">Vurgu rengi</p><div className="settings-grid">{ADAPTIVE_ACCENTS.map(a=><button type="button" key={a.id} className="settings-option settings-color" aria-pressed={preferences.accent===a.id} onClick={()=>setAccent(a.id)}><span className="settings-swatch" style={{background:a.light}}>{preferences.accent===a.id&&<Check color="white" aria-hidden="true"/>}</span><strong>{a.name}</strong></button>)}</div></section>
    <section className="adaptive-card adaptive-stack" aria-labelledby="settings-access"><h2 id="settings-access" className="adaptive-section-heading adaptive-row"><Accessibility/> Accessibility</h2><p className="adaptive-label">Text size</p><div className="settings-grid">{sizes.map(s=><button type="button" key={s.id} className="settings-option settings-color" aria-pressed={preferences.textSize===s.id} onClick={()=>setTextSize(s.id as AdaptiveTextSize)}><span style={{fontSize:s.id==='normal'?'1em':s.id==='large'?'1.25em':'1.375em'}}>Aa</span><strong>{s.name}</strong>{preferences.textSize===s.id&&<Check aria-hidden="true"/>}</button>)}</div><div className="adaptive-card-soft">Sample text: Track your money with ease.</div><label className="settings-toggle"><span><strong>Motion ve animasyonlar</strong><span className="adaptive-small">Allow motion in screen transitions.</span></span><input type="checkbox" checked={preferences.motion} onChange={e=>setMotion(e.target.checked)}/></label><p className="adaptive-small">Etkin hareket durumu: {motionEnabled?'On':'Off'}. Your system reduce-motion setting takes priority.</p></section>
    <section className="adaptive-card adaptive-stack" aria-labelledby="settings-privacy"><h2 id="settings-privacy" className="adaptive-section-heading adaptive-row"><EyeOff/> Gizlilik</h2><label className="settings-toggle"><span><strong>Hide amounts</strong><span className="adaptive-small">Mask amounts on supported screens.</span></span><input type="checkbox" checked={preferences.hideBalance} onChange={e=>setHideBalance(e.target.checked)}/></label>{!chainMode&&<div className="adaptive-card-soft"><p className="adaptive-label">Shared demo vault balance</p><strong className="adaptive-balance">{preferences.hideBalance?'••••••':(data.vault.balance/1e6).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+' demo USDC'}</strong></div>}<p className="adaptive-small">This hides amounts on screen only; it is not encryption or access control.</p></section>
    <section className="adaptive-card adaptive-stack" aria-labelledby="settings-wallet"><h2 id="settings-wallet" className="adaptive-section-heading">Wallet connection</h2><p className="adaptive-description">{connection ? `${connection.name} · Signature verified in this browser.` : "No wallet connected yet."}</p><p className="adaptive-small">{chainMode ? `Solana ${modeLabel()} · every vault action is signed separately in your wallet.` : "Demo mode: screens use demo data in the browser and do not connect to on-chain vaults."}</p><Link href="/vault#wallet-connection" className="adaptive-button adaptive-button-secondary">Manage wallet</Link></section>
    <section className="adaptive-card adaptive-stack" aria-labelledby="settings-bell"><h2 id="settings-bell" className="adaptive-section-heading adaptive-row"><Bell/> Bildirimler</h2><label className="settings-toggle"><span><strong>Security alerts</strong><span className="adaptive-small">{chainMode ? "Alerts for payments awaiting approval and suspended agents. Works while the app is open in a tab; no alerts when the tab is closed." : "Demo notification setting. No real notifications are sent in demo mode."}</span></span><input type="checkbox" checked={notifications} onChange={e=>changeNotifications(e.target.checked)}/></label>{chainMode && <><p className="adaptive-small" role="status">{permissionText[permission]}</p>{permission==="default" && <button type="button" className="adaptive-button adaptive-button-secondary" disabled={!notifications} onClick={()=>void askPermission()}>Allow browser notifications</button>}<p className="adaptive-small">In-app alerts always show. The recipient label in an alert is the agent’s claim; decide based on the address and amount on the Approvals screen.</p></>}</section>
    <section className="adaptive-card adaptive-stack"><h2 className="adaptive-section-heading adaptive-row"><Info/> About</h2><strong>Sentra — Adaptive One 2.0</strong><p className="adaptive-description">{chainMode ? `Development build · Solana ${modeLabel()} · test USDC only. Not independently audited; do not use real money.` : "Development build · Demo mode. Data is simulated in the browser; no chain security in this mode."}</p>{preferences.mode==='professional'&&<p className="adaptive-small">Preference storage: localStorage · View mode: {preferences.mode}</p>}</section>
    <section className="adaptive-card adaptive-stack"><h2 className="adaptive-section-heading adaptive-row"><RotateCcw/> Default settings</h2><p className="adaptive-description">Reset display preferences. Onboarding state and financial data are not changed.</p>{confirmReset?<div className="adaptive-stack"><p>Are you sure you want to reset your preferences?</p><div className="adaptive-row"><button type="button" className="adaptive-button adaptive-button-primary" onClick={reset}>Yes, reset</button><button type="button" className="adaptive-button adaptive-button-secondary" onClick={()=>setConfirmReset(false)}>Cancel</button></div></div>:<button type="button" className="adaptive-button adaptive-button-secondary" onClick={()=>{setNotice('');setConfirmReset(true);}}>Restore defaults</button>}{notice&&<p role="status" className="adaptive-status adaptive-status-success">{notice}</p>}</section>
  </div>;
}
