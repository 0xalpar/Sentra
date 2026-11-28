import {PublicKey, Transaction, type TransactionInstruction} from '@solana/web3.js';

/**
 * Wallets such as Solflare and Phantom may add instructions before signing:
 * a priority fee (Compute Budget) or Lighthouse balance assertions that make
 * the transaction fail if more is taken than the preview showed. Those edits
 * are safe. Anything else (a changed, removed or extra instruction, a new
 * signer, a new writable account, another fee payer or blockhash) is refused.
 */
export const WALLET_ADDED_PROGRAMS: readonly string[] = [
  'ComputeBudget111111111111111111111111111111',
  'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95', // Lighthouse (assertions only)
];

const allowed = (ix: TransactionInstruction) => WALLET_ADDED_PROGRAMS.includes(ix.programId.toBase58());
const own = (tx: Transaction) => tx.instructions.filter(ix => !allowed(ix));

function sameInstruction(a: TransactionInstruction, b: TransactionInstruction) {
  return a.programId.equals(b.programId)
    && a.data.length === b.data.length && a.data.every((byte, i) => byte === b.data[i])
    && a.keys.length === b.keys.length
    && a.keys.every((k, i) => k.pubkey.equals(b.keys[i].pubkey));
}

function accountFlags(tx: Transaction) {
  const m = tx.compileMessage();
  const signers = new Set<string>(), writable = new Set<string>();
  m.accountKeys.forEach((key: PublicKey, i: number) => {
    if (m.isAccountSigner(i)) signers.add(key.toBase58());
    if (m.isAccountWritable(i)) writable.add(key.toBase58());
  });
  return {signers, writable};
}

/** Returns null when the signed transaction is the original plus allowed wallet additions. */
export function walletEditError(original: Transaction, signed: Transaction): string | null {
  if (!original.feePayer || !signed.feePayer?.equals(original.feePayer)) return 'Cüzdan ödeyici hesabı değiştirdi.';
  if (signed.recentBlockhash !== original.recentBlockhash) return 'Cüzdan işlem zamanlayıcısını (blockhash) değiştirdi.';
  const mine = own(original), theirs = own(signed);
  if (mine.length !== theirs.length || !mine.every((ix, i) => sameInstruction(ix, theirs[i]))) return 'Cüzdan işlemin talimatlarını değiştirdi.';
  const before = accountFlags(original), after = accountFlags(signed);
  if (after.signers.size !== before.signers.size || [...after.signers].some(s => !before.signers.has(s))) return 'Cüzdan işleme yeni imzacı ekledi.';
  if ([...after.writable].some(w => !before.writable.has(w))) return 'Cüzdan işleme yazılabilir yeni hesap ekledi.';
  return null;
}
