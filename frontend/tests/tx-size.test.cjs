// The largest allowed policy (10 allowlist + 6 denylist addresses) must fit in one Solana
// transaction after a wallet adds compute-budget instructions, with room left for other
// instructions some wallets insert. The previous limit (24 addresses) measured 1195 bytes with
// compute-budget instructions: only 37 bytes of headroom.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {BN, Program} = require('@coral-xyz/anchor');
const {ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction} = require('@solana/web3.js');
const idl = require('../src/idl/agentvault.json');

const PROGRAM = new PublicKey(idl.address);
const program = new Program(idl, {connection: new Connection('http://127.0.0.1:1')});
const keys = n => Array.from({length: n}, () => Keypair.generate().publicKey);
const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM)[0];

async function size(allow, deny, register) {
  const owner = Keypair.generate();
  const vault = Keypair.generate().publicKey;
  const agentKey = Keypair.generate().publicKey;
  const policy = {dailyLimit: new BN('18446744073709551615'), maxTransfer: new BN('18446744073709551615'), totalLimit: new BN('18446744073709551615'), allowlist: keys(allow), denylist: keys(deny)};
  const accounts = {owner: owner.publicKey, vault, agent: pda(Buffer.from('agent'), vault.toBuffer(), agentKey.toBuffer()), guard: pda(Buffer.from('guard'), vault.toBuffer())};
  const ix = register
    ? await program.methods.registerAgent(agentKey, policy).accountsStrict({...accounts, systemProgram: SystemProgram.programId}).instruction()
    : await program.methods.updateAgentPolicy(policy).accountsStrict(accounts).instruction();
  const tx = new Transaction({feePayer: owner.publicKey, blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1}).add(
    ComputeBudgetProgram.setComputeUnitLimit({units: 200_000}),
    ComputeBudgetProgram.setComputeUnitPrice({microLamports: 1000}),
    ix,
  );
  tx.sign(owner);
  return tx.serialize().length;
}

test('largest allowed policy fits with compute-budget instructions', async () => {
  assert.ok(await size(10, 6, true) <= 1232, 'register_agent');
  assert.ok(await size(6, 10, true) <= 1232, 'register_agent (deny-heavy)');
  assert.ok(await size(10, 6, false) <= 1232, 'update_agent_policy');
});

test('largest allowed policy leaves at least 250 bytes for wallet-added instructions', async () => {
  for (const [allow, deny, register] of [[10, 6, true], [6, 10, true], [10, 6, false]]) {
    assert.ok(await size(allow, deny, register) + 250 <= 1232, `${allow}+${deny} ${register ? 'register' : 'update'}`);
  }
});
