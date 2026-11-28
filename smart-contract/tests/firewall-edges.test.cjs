// Edge cases on the isolated local validator, complementing firewall.test.cjs.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const anchor=require('@coral-xyz/anchor');
const {Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL}=require('@solana/web3.js');
const spl=require('./local-token-fixtures.cjs');
const mint=new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
const n=x=>new anchor.BN(x);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('firewall edge cases on the isolated local validator', async t => {
  const provider=anchor.AnchorProvider.env();
  const c=provider.connection;
  assert.equal(new URL(c.rpcEndpoint).hostname,'127.0.0.1');
  const owner=provider.wallet.publicKey, payer=provider.wallet.payer;
  const p=new anchor.Program(require('../target/idl/agentvault.json'),provider);
  const pda=(...seeds)=>PublicKey.findProgramAddressSync(seeds,p.programId)[0];
  const le=x=>n(x).toArrayLike(Buffer,'le',8);
  const ata=k=>spl.getAssociatedTokenAddressSync(mint,k,true);
  const sys=SystemProgram.programId, tokenProgram=spl.TOKEN_PROGRAM_ID, associatedTokenProgram=spl.ASSOCIATED_TOKEN_PROGRAM_ID;
  const fund=async key=>{const sig=await c.requestAirdrop(key,LAMPORTS_PER_SOL);const b=await c.getLatestBlockhash();await c.confirmTransaction({...b,signature:sig},'confirmed');};

  async function newVault(id, deposit) {
    const vault=pda(Buffer.from('vault'),owner.toBuffer(),le(id));
    const guard=pda(Buffer.from('guard'),vault.toBuffer());
    await p.methods.initializeVault(n(id)).accountsStrict({owner,mint,vault,vaultToken:ata(vault),tokenProgram,associatedTokenProgram,systemProgram:sys}).rpc();
    const ownerToken=(await spl.getOrCreateAssociatedTokenAccount(c,payer,mint,owner)).address;
    await spl.mintTo(c,payer,mint,ownerToken,payer,BigInt(deposit));
    await p.methods.deposit(n(deposit)).accountsStrict({owner,mint,vault,vaultToken:ata(vault),ownerToken,tokenProgram}).rpc();
    return {vault,guard};
  }
  async function newAgent({vault,guard}, policy) {
    const signer=Keypair.generate();
    await fund(signer.publicKey);
    const agent=pda(Buffer.from('agent'),vault.toBuffer(),signer.publicKey.toBuffer());
    await p.methods.registerAgent(signer.publicKey,policy).accountsStrict({owner,vault,agent,guard,systemProgram:sys}).rpc();
    return {signer,agent,vault,guard};
  }
  const expiry=(seconds=600)=>n(Math.floor(Date.now()/1000)+seconds);
  function submitBuilder(a,nonce,amount,recipient,{label='Test alıcısı',expiresAt=expiry(),signerKey=a.signer.publicKey,agent=a.agent,vault=a.vault,guard=a.guard,mintKey=mint}={}) {
    const request=pda(Buffer.from('request'),agent.toBuffer(),le(nonce));
    const builder=p.methods.submitPayment(n(nonce),n(amount),expiresAt,label).accountsStrict({agentSigner:signerKey,vault,agent,request,guard,mint:mintKey,vaultToken:spl.getAssociatedTokenAddressSync(mintKey,vault,true),recipient,recipientToken:spl.getAssociatedTokenAddressSync(mintKey,recipient,true),tokenProgram,associatedTokenProgram,systemProgram:sys});
    return {request,builder};
  }
  async function send(a,nonce,amount,recipient,options) {
    const {request,builder}=submitBuilder(a,nonce,amount,recipient,options);
    await builder.signers([a.signer]).rpc();
    return {request,...await p.account.paymentRequest.fetch(request)};
  }
  const resolve=(a,request,recipient,approved)=>p.methods.resolvePayment(approved).accountsStrict({owner,vault:a.vault,agent:a.agent,request,guard:a.guard,mint,vaultToken:ata(a.vault),recipientToken:ata(recipient),tokenProgram}).rpc().then(()=>p.account.paymentRequest.fetch(request));
  const state=a=>p.account.agentRegistration.fetch(a.agent);
  const balance=async key=>{try{return (await spl.getAccount(c,ata(key))).amount;}catch{return 0n;}};

  const first=await newVault(911,50_000_000);
  const second=await newVault(912,10_000_000);
  const r1=Keypair.generate().publicKey, r2=Keypair.generate().publicKey;

  await t.test('empty allowlist sends every compliant payment to the owner; owner reject pays nothing',async()=>{
    const a=await newAgent(first,{dailyLimit:n(10_000_000),maxTransfer:n(5_000_000),totalLimit:n(20_000_000),allowlist:[],denylist:[]});
    const pending=await send(a,1,1_000_000,r1);
    assert.deepEqual([pending.status,pending.reason],[0,10]);
    const rejected=await resolve(a,pending.request,r1,false);
    assert.deepEqual([rejected.status,rejected.reason],[2,11]);
    assert.equal(await balance(r1),0n);
    assert.equal((await state(a)).violations.toNumber(),0);
  });

  await t.test('total limit holds and zero amount counts as a violation',async()=>{
    const a=await newAgent(first,{dailyLimit:n(100_000_000),maxTransfer:n(5_000_000),totalLimit:n(12_000_000),allowlist:[r2],denylist:[]});
    assert.equal((await send(a,1,5_000_000,r2)).status,1);
    assert.equal((await send(a,2,5_000_000,r2)).status,1);
    const over=await send(a,3,5_000_000,r2);
    assert.deepEqual([over.status,over.reason],[2,8]);
    const zero=await send(a,4,0,r2);
    assert.deepEqual([zero.status,zero.reason],[2,4]);
    const s=await state(a);
    assert.equal(s.totalSpent.toNumber(),10_000_000);
    assert.equal(s.violations.toNumber(),2);
  });

  await t.test('insufficient vault balance is rejected without a violation',async()=>{
    const a=await newAgent(second,{dailyLimit:n(100_000_000),maxTransfer:n(50_000_000),totalLimit:n(100_000_000),allowlist:[r1],denylist:[]});
    const r=await send(a,1,20_000_000,r1);
    assert.deepEqual([r.status,r.reason],[2,9]);
    assert.equal((await state(a)).violations.toNumber(),0);
  });

  await t.test('expired pending request cannot be paid; expiry over 24 hours is refused',async()=>{
    const a=await newAgent(first,{dailyLimit:n(10_000_000),maxTransfer:n(5_000_000),totalLimit:n(20_000_000),allowlist:[],denylist:[]});
    const short=await send(a,1,1_000_000,r1,{expiresAt:expiry(8)});
    assert.equal(short.status,0);
    await sleep(12_000);
    const late=await resolve(a,short.request,r1,true);
    assert.deepEqual([late.status,late.reason],[3,1]);
    await assert.rejects(submitBuilder(a,2,1,r1,{expiresAt:expiry(86_500)}).builder.signers([a.signer]).rpc(),/InvalidExpiry/);
    await assert.rejects(submitBuilder(a,3,1,r1,{label:'ş'.repeat(33)}).builder.signers([a.signer]).rpc(),/InvalidRecipientLabel/);
  });

  await t.test('impersonation, wrong mint and cross-vault requests fail without touching counters',async()=>{
    const a=await newAgent(first,{dailyLimit:n(10_000_000),maxTransfer:n(5_000_000),totalLimit:n(20_000_000),allowlist:[r1],denylist:[]});
    const impostor=Keypair.generate();
    await fund(impostor.publicKey);
    // The impostor signs for the real agent's record: the PDA seeds use the signer, so this fails.
    await assert.rejects(submitBuilder(a,1,1_000_000,r1,{signerKey:impostor.publicKey}).builder.signers([impostor]).rpc());
    const otherMint=await spl.createMint(c,payer,owner,null,6);
    await assert.rejects(submitBuilder(a,2,1_000_000,r1,{mintKey:otherMint}).builder.signers([a.signer]).rpc());
    // Registered on the first vault only: the second vault has no record for this key.
    const foreign=pda(Buffer.from('agent'),second.vault.toBuffer(),a.signer.publicKey.toBuffer());
    const before=await balance(second.vault);
    await assert.rejects(submitBuilder(a,3,1_000_000,r1,{agent:foreign,vault:second.vault,guard:second.guard}).builder.signers([a.signer]).rpc());
    assert.equal(await balance(second.vault),before);
    const s=await state(a);
    assert.equal(s.violations.toNumber(),0);
    assert.equal(s.lastNonce.toNumber(),0);
  });

  await t.test('revoke is terminal and policy lists are capped',async()=>{
    const a=await newAgent(first,{dailyLimit:n(10_000_000),maxTransfer:n(5_000_000),totalLimit:n(20_000_000),allowlist:[r1],denylist:[]});
    const status=s=>p.methods.setAgentStatus(s).accountsStrict({owner,vault:a.vault,agent:a.agent,guard:a.guard}).rpc();
    await status(3);
    await assert.rejects(status(0),/Revoked/);
    await assert.rejects(status(1),/Revoked/);
    assert.equal((await state(a)).status,3);
    const keys=k=>Array.from({length:k},()=>Keypair.generate().publicKey);
    await assert.rejects(newAgent(first,{dailyLimit:n(10),maxTransfer:n(5),totalLimit:n(20),allowlist:keys(11),denylist:[]}),/InvalidPolicy/);
    await assert.rejects(newAgent(first,{dailyLimit:n(10),maxTransfer:n(5),totalLimit:n(20),allowlist:keys(10),denylist:keys(7)}),/InvalidPolicy/);
    await newAgent(first,{dailyLimit:n(10),maxTransfer:n(5),totalLimit:n(20),allowlist:keys(10),denylist:keys(6)});
  });
});
