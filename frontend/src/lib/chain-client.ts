import {BN, Program, type Idl, utils, type AccountClient} from '@coral-xyz/anchor';
import {Connection, PublicKey, SystemProgram, Transaction, type TransactionInstruction} from '@solana/web3.js';
import {Buffer} from 'buffer';
import idl from '../idl/agentvault.json';
import {walletEditError} from './wallet-edits';
import {chainConnection, configuredProgramId, inspectChain} from './chain-network';

export const TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const USDC_MINT = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
function associatedToken(owner: PublicKey) {
  return PublicKey.findProgramAddressSync([owner.toBuffer(),TOKEN_PROGRAM_ID.toBuffer(),USDC_MINT.toBuffer()],ASSOCIATED_TOKEN_PROGRAM_ID)[0];
}
export const reasonText = ['Tamamlandı','Talep süresi doldu','Agent yetkili değil','Agent ödemeleri durduruldu','Tutar pozitif olmalı','Yasaklı alıcı','İşlem başına limit','Günlük limit','Toplam limit','Yetersiz bakiye','Kullanıcı onayı bekleniyor','Kullanıcı reddetti'];
export const agentStatusText = ['Yetkili','Duraklatıldı','Askıya alındı','Yetki iptal edildi'];
export const AGENT = {ACTIVE:0, PAUSED:1, SUSPENDED:2, REVOKED:3} as const;
export const PAYMENT = {PENDING:0, PAID:1, REJECTED:2, EXPIRED:3} as const;
export const paymentStatusText = ['Onay bekliyor','Tamamlandı','Reddedildi','Süresi doldu'];
export type ChainPolicy = {dailyLimit: BN; maxTransfer: BN; totalLimit: BN; allowlist: PublicKey[]; denylist: PublicKey[]};
export type AgentAccount = {vault:PublicKey; key:PublicKey; status:number; epoch:BN; lastNonce:BN; day:BN; dailySpent:BN; totalSpent:BN; violations:BN; policy:ChainPolicy};
export type PaymentAccount = {agent:PublicKey; vault:PublicKey; recipient:PublicKey; recipientLabel:string; amount:BN; nonce:BN; expiresAt:BN; epoch:BN; createdAt:BN; resolvedAt:BN; status:number; reason:number};
export function accounts(c: Connection) {
  return chainProgram(c).account as unknown as {
    vaultGuard: AccountClient<Idl, never, never, {epoch: BN; frozen: boolean}>;
    agentRegistration: AccountClient<Idl, never, never, AgentAccount>;
    paymentRequest: AccountClient<Idl, never, never, PaymentAccount>;
  };
}
export function chainProgram(c:Connection) { return new Program({...idl,address:configuredProgramId().toBase58()} as Idl, {connection:c}); }
export function guardAddress(vault:PublicKey) {return PublicKey.findProgramAddressSync([Buffer.from('guard'),vault.toBuffer()],configuredProgramId())[0];}
export async function currentGuard(c: Connection, vault: PublicKey) {
  const guard = await accounts(c).vaultGuard.fetchNullable(guardAddress(vault));
  return guard ?? {epoch: new BN(0), frozen: false};
}
export function agentAddress(vault:PublicKey,key:PublicKey) {return PublicKey.findProgramAddressSync([Buffer.from('agent'),vault.toBuffer(),key.toBuffer()],configuredProgramId())[0];}
export function paymentAddress(agent:PublicKey,nonce:BN) {return PublicKey.findProgramAddressSync([Buffer.from('request'),agent.toBuffer(),nonce.toArrayLike(Buffer,'le',8)],configuredProgramId())[0];}
export function units(value:string):BN {
  if(!/^\d+(\.\d{1,6})?$/.test(value))throw Error('En fazla 6 ondalıklı pozitif USDC tutarı girin.');
  const [a,b='']=value.split('.');const n=BigInt(a)*BigInt(1_000_000)+BigInt(b.padEnd(6,'0'));
  if(n<=BigInt(0)||n>BigInt('18446744073709551615'))throw Error('Tutar u64 aralığında ve pozitif olmalı.');
  return new BN(n.toString());
}
export async function chainAgents(c:Connection,vault:PublicKey) {
  const rows=await accounts(c).agentRegistration.all([{memcmp:{offset:8,bytes:vault.toBase58()}}]);
  return rows.map(r=>({address:r.publicKey,account:r.account as unknown as AgentAccount}));
}
export async function chainPayments(c:Connection,vault:PublicKey) {
  const rows=await accounts(c).paymentRequest.all([{memcmp:{offset:40,bytes:vault.toBase58()}}]);
  return rows.map(r=>({address:r.publicKey,account:r.account as unknown as PaymentAccount})).sort((a,b)=>b.account.createdAt.cmp(a.account.createdAt));
}
export async function agentInstruction(c:Connection,owner:PublicKey,vault:PublicKey,key:PublicKey,policy:ChainPolicy,existing=false) {
  if(!PublicKey.isOnCurve(key.toBytes()))throw Error('Agent için imzalanabilir bir public key girin.');
  const p=chainProgram(c),agent=agentAddress(vault,key);
  return existing?p.methods.updateAgentPolicy(policy).accountsStrict({owner,vault,agent,guard:guardAddress(vault)}).instruction():p.methods.registerAgent(key,policy).accountsStrict({owner,vault,agent,guard:guardAddress(vault),systemProgram:SystemProgram.programId}).instruction();
}
export async function statusInstruction(c:Connection,owner:PublicKey,vault:PublicKey,agent:PublicKey,status:number) {
  return chainProgram(c).methods.setAgentStatus(status).accountsStrict({owner,vault,agent,guard:guardAddress(vault)}).instruction();
}
export async function resolveInstruction(c:Connection,owner:PublicKey,request:PublicKey,r:PaymentAccount,approved:boolean) {
  return chainProgram(c).methods.resolvePayment(approved).accountsStrict({owner,vault:r.vault,agent:r.agent,guard:guardAddress(r.vault),request,mint:USDC_MINT,vaultToken:associatedToken(r.vault),recipientToken:associatedToken(r.recipient),tokenProgram:TOKEN_PROGRAM_ID}).instruction();
}
export async function submitInstruction(c:Connection,key:PublicKey,vault:PublicKey,recipient:PublicKey,nonce:BN,amount:BN,expiresAt:BN,recipientLabel:string) {
  const agent=agentAddress(vault,key),request=paymentAddress(agent,nonce);
  const instruction=await chainProgram(c).methods.submitPayment(nonce,amount,expiresAt,recipientLabel).accountsStrict({agentSigner:key,vault,agent,guard:guardAddress(vault),request,mint:USDC_MINT,vaultToken:associatedToken(vault),recipient,recipientToken:associatedToken(recipient),tokenProgram:TOKEN_PROGRAM_ID,associatedTokenProgram:ASSOCIATED_TOKEN_PROGRAM_ID,systemProgram:SystemProgram.programId}).instruction();
  return {instruction,request};
}
/** The wallet signed and the transaction may still land: do not build a new one. */
export class UnconfirmedTransactionError extends Error {
  constructor(readonly signature: string, readonly lastValidBlockHeight: number, cause?: unknown) {
    super('İşlem sonucu henüz doğrulanamadı. Aynı işlemi yeniden oluşturmayın; sonucu kontrol edin.' + (cause instanceof Error ? ' ' + cause.message : ''));
    this.name = 'UnconfirmedTransactionError';
  }
}
/** The cluster executed the transaction and it failed; nothing changed on chain. */
export class RejectedTransactionError extends Error {
  constructor(readonly signature: string, readonly detail: unknown) {
    super('Zincir işlemi reddetti: ' + JSON.stringify(detail));
    this.name = 'RejectedTransactionError';
  }
}

export async function sendOwnerTransaction(owner:PublicKey,instructions:TransactionInstruction[],sign:(tx:Transaction)=>Promise<Transaction>,onSigned:(signature:string,lastValidBlockHeight:number)=>void) {
  const c=chainConnection();await inspectChain(c);
  const block=await c.getLatestBlockhash('confirmed');
  const tx=new Transaction({feePayer:owner,...block}).add(...instructions);
  const original=Transaction.populate(tx.compileMessage());
  const signed=await sign(tx);
  if(!signed.signature||!signed.verifySignatures()||!signed.feePayer?.equals(owner))throw Error('Cüzdan işlem imzası geçersiz.');
  const edit=walletEditError(original,signed);if(edit)throw Error(`${edit} İşlem gönderilmedi.`);
  const signature=utils.bytes.bs58.encode(signed.signature); onSigned(signature,block.lastValidBlockHeight);
  try {
    await c.sendRawTransaction(signed.serialize(),{skipPreflight:false,maxRetries:3});
    const result=await c.confirmTransaction({...block,signature},'confirmed');
    if(result.value.err)throw new RejectedTransactionError(signature,result.value.err);
    return signature;
  }catch(error){
    if(error instanceof RejectedTransactionError)throw error;
    const result=await c.getSignatureStatus(signature,{searchTransactionHistory:true}).catch(()=>null);
    if(result?.value?.err)throw new RejectedTransactionError(signature,result.value.err);
    if(result?.value?.confirmationStatus==='confirmed'||result?.value?.confirmationStatus==='finalized')return signature;
    if(!result?.value && isPreflightFailure(error))throw new RejectedTransactionError(signature,preflightDetail(error));
    throw new UnconfirmedTransactionError(signature,block.lastValidBlockHeight,error);
  }
}

function isPreflightFailure(error: unknown) {
  return error instanceof Error && /Transaction simulation failed/i.test(error.message);
}
function preflightDetail(error: unknown) {
  const logs = (error as {logs?: string[]}).logs ?? (error as {transactionError?: {logs?: string[]}}).transactionError?.logs;
  return logs?.find(line => line.includes('Error Code:'))?.replace(/^Program log: /, '') ?? (error as Error).message.slice(0, 200);
}

/** Unix seconds from an i64 field. Out-of-range values return null instead of a wrong date. */
export function chainTime(value: BN): Date | null {
  const seconds = BigInt(value.toString());
  if (seconds <= BigInt(0) || seconds > BigInt(8_640_000_000_000)) return null;
  return new Date(Number(seconds) * 1000);
}
export function displayTime(value: BN) {
  return chainTime(value)?.toLocaleString('tr-TR', {timeZone: 'Europe/Istanbul'}) ?? '—';
}
