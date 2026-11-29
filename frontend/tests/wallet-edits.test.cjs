const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, ComputeBudgetProgram} = require('@solana/web3.js');
const {walletEditError} = require('../.edits-build/wallet-edits.js');

const owner = Keypair.generate().publicKey;
const program = Keypair.generate().publicKey;
const vault = Keypair.generate().publicKey;
const blockhash = '11111111111111111111111111111111';
const LIGHTHOUSE = new PublicKey('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95');
const ix = () => new TransactionInstruction({programId: program, keys: [{pubkey: owner, isSigner: true, isWritable: true}, {pubkey: vault, isSigner: false, isWritable: true}], data: Buffer.from([1, 2, 3])});
const base = () => new Transaction({feePayer: owner, blockhash, lastValidBlockHeight: 1}).add(ix());
const copy = tx => Transaction.populate(tx.compileMessage());

test('an unchanged transaction passes', () => { const t = base(); assert.equal(walletEditError(copy(t), t), null); });
test('Solflare/Phantom priority fee and Lighthouse assertions are accepted', () => {
  const t = base(), o = copy(t);
  const s = new Transaction({feePayer: owner, blockhash, lastValidBlockHeight: 1}).add(
    ComputeBudgetProgram.setComputeUnitLimit({units: 200000}), ComputeBudgetProgram.setComputeUnitPrice({microLamports: 5000}), ix(),
    new TransactionInstruction({programId: LIGHTHOUSE, keys: [{pubkey: vault, isSigner: false, isWritable: false}], data: Buffer.from([9])}));
  assert.equal(walletEditError(o, s), null);
});
test('changed instruction data is refused', () => {
  const t = base(), o = copy(t); t.instructions[0].data = Buffer.from([1, 2, 4]);
  assert.match(walletEditError(o, t), /instructions/);
});
test('an extra transfer is refused', () => {
  const t = base(), o = copy(t); t.add(SystemProgram.transfer({fromPubkey: owner, toPubkey: Keypair.generate().publicKey, lamports: 1}));
  assert.match(walletEditError(o, t), /instructions/);
});
test('Lighthouse cannot add a new writable account', () => {
  const t = base(), o = copy(t); t.add(new TransactionInstruction({programId: LIGHTHOUSE, keys: [{pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true}], data: Buffer.from([9])}));
  assert.match(walletEditError(o, t), /writable/);
});
test('Lighthouse cannot add a new signer', () => {
  const t = base(), o = copy(t); t.add(new TransactionInstruction({programId: LIGHTHOUSE, keys: [{pubkey: Keypair.generate().publicKey, isSigner: true, isWritable: false}], data: Buffer.from([9])}));
  assert.match(walletEditError(o, t), /signer/);
});
test('another fee payer or blockhash is refused', () => {
  const t = base(), o = copy(t);
  const p = base(); p.feePayer = Keypair.generate().publicKey; assert.match(walletEditError(o, p), /fee payer/);
  const b = base(); b.recentBlockhash = 'GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi'; assert.match(walletEditError(o, b), /blockhash/);
});
