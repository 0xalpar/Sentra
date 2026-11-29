import {BN, EventParser} from '@coral-xyz/anchor';
import {type Connection, PublicKey, SystemProgram, TransactionInstruction} from '@solana/web3.js';
import {Buffer} from 'buffer';
import {vaultAddress} from './agentvault-localnet';
import {chainProgram, TOKEN_PROGRAM_ID, units, USDC_MINT} from './chain-client';
import {configuredProgramId} from './chain-network';

const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const meta = (pubkey: PublicKey, isSigner = false, isWritable = false) => ({pubkey,isSigner,isWritable});

export function tokenAddress(owner: PublicKey) {
  return PublicKey.findProgramAddressSync([owner.toBuffer(),TOKEN_PROGRAM_ID.toBuffer(),USDC_MINT.toBuffer()],ATA_PROGRAM)[0];
}

export async function initializeVault(c: Connection, owner: PublicKey) {
  const random = crypto.getRandomValues(new Uint8Array(8));
  const id = new BN(random,'le');
  const [vault] = vaultAddress(owner,BigInt(id.toString()),configuredProgramId());
  const instruction = await chainProgram(c).methods.initializeVault(id).accountsStrict({
    owner,mint:USDC_MINT,vault,vaultToken:tokenAddress(vault),
    tokenProgram:TOKEN_PROGRAM_ID,associatedTokenProgram:ATA_PROGRAM,systemProgram:SystemProgram.programId,
  }).instruction();
  return {vault,instructions:[instruction]};
}

export async function vaultTransfer(c: Connection, owner: PublicKey, vault: PublicKey, kind:'deposit'|'withdraw', amount:string) {
  const ownerToken = tokenAddress(owner);
  const quantity = units(amount);
  if (kind==='deposit' && !await c.getAccountInfo(ownerToken)) throw Error('The connected wallet has no test USDC. Get Solana Devnet USDC at faucet.circle.com, then press Refresh.');
  const transfer = await chainProgram(c).methods[kind](quantity).accountsStrict({
    owner,vault,mint:USDC_MINT,vaultToken:tokenAddress(vault),ownerToken,tokenProgram:TOKEN_PROGRAM_ID,
  }).instruction();
  if (kind==='deposit') return [transfer];

  // An owner who closed their ATA can still withdraw to the same wallet.
  const createOwnerToken = new TransactionInstruction({
    programId:ATA_PROGRAM,data:Buffer.from([1]),
    keys:[meta(owner,true,true),meta(ownerToken,false,true),meta(owner),meta(USDC_MINT),meta(SystemProgram.programId),meta(TOKEN_PROGRAM_ID)],
  });
  return [createOwnerToken,transfer];
}

export async function vaultMovements(c: Connection, owner: PublicKey, vault: PublicKey) {
  const parser = new EventParser(configuredProgramId(),chainProgram(c).coder);
  const signatures = await c.getSignaturesForAddress(vault,{limit:15},'confirmed');
  const successful = signatures.filter(row=>!row.err).slice(0,10);
  if (!successful.length) return [];
  // One request at a time: the public Devnet RPC rejects a 15-transaction batch with 429.
  // A transaction that still cannot be read is skipped instead of failing the whole list.
  const transactions = [];
  for (const row of successful) {
    transactions.push(await c.getTransaction(row.signature,{commitment:'confirmed',maxSupportedTransactionVersion:0}).catch(()=>null));
  }
  return transactions.flatMap((tx,index)=>{
    if (!tx?.meta?.logMessages || tx.meta.err) return [];
    const movements = [];
    for (const event of parser.parseLogs(tx.meta.logMessages)) {
      if (event.name!=='vaultMovement' && event.name!=='vaultCreated') continue;
      const data = event.data as {vault:PublicKey;owner:PublicKey;amount?:BN;withdrawal?:boolean};
      if (!data.vault.equals(vault) || !data.owner.equals(owner)) continue;
      movements.push({
        signature:successful[index].signature, time:successful[index].blockTime,
        label:event.name==='vaultCreated'?'Vault created':data.withdrawal?'Withdrawn':'Deposited',
        amount:data.amount?.toString(),
      });
    }
    return movements;
  });
}

/** The connected wallet's own SOL and test USDC. usdc is null when the wallet has no USDC account yet. */
export async function walletBalances(c: Connection, owner: PublicKey): Promise<{sol: number; usdc: string | null}> {
  const [lamports, token] = await Promise.all([
    c.getBalance(owner, 'confirmed'),
    c.getTokenAccountBalance(tokenAddress(owner), 'confirmed').catch(() => null),
  ]);
  return {sol: lamports / 1_000_000_000, usdc: token ? token.value.uiAmountString ?? '0' : null};
}
