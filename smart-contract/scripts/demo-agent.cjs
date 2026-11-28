// A short, scripted agent run for demos. It reads the agent's on-chain policy and sends three requests:
//   1. a small payment to an allowlisted recipient   -> paid immediately
//   2. the same amount to a recipient not on the list -> waits for the owner on the approvals screen
//   3. one micro-USDC above the per-transfer limit    -> rejected by the program and counted as a violation
// Every request is signed by the agent key and costs it a little SOL for fees and rent.
const {BN} = require('@coral-xyz/anchor');
const {PublicKey, LAMPORTS_PER_SOL} = require('@solana/web3.js');
const lib = require('./agent-lib.cjs');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const usdc = value => { const text = value.toString().padStart(7, '0'); return `${text.slice(0, -6)}.${text.slice(-6)}`; };

async function main() {
  const [keyFile, vaultAddress, allowedAddress, otherAddress] = process.argv.slice(2);
  if (!keyFile || !vaultAddress || !allowedAddress || !otherAddress) {
    throw Error('Usage: node scripts/demo-agent.cjs <agent keypair file> <vault> <allowlisted recipient> <other recipient>');
  }
  const signer = lib.readKeypair(keyFile);
  const vault = new PublicKey(vaultAddress);
  const allowed = new PublicKey(allowedAddress);
  const other = new PublicKey(otherAddress);
  if (allowed.equals(other)) throw Error('İki farklı alıcı adresi verin.');
  const config = lib.settings();
  const {connection, program} = lib.openProgram(config);
  await lib.assertCluster(connection, config);

  const {agent} = lib.addresses(program.programId, vault, signer.publicKey);
  const read = () => program.account.agentRegistration.fetchNullable(agent);
  const start = await read();
  if (!start) throw Error('Bu anahtar bu kasada kayıtlı değil. Kasa sahibi önce Asistanlarım ekranından kaydetmeli.');
  const policy = start.policy;
  console.log(`Ağ ${config.network} · AgentID ${agent.toBase58()}`);
  console.log(`Durum ${lib.AGENT_STATUS[start.status]} · işlem başına ${usdc(policy.maxTransfer)} · günlük ${usdc(policy.dailyLimit)} · toplam ${usdc(policy.totalLimit)} test USDC · ihlal ${start.violations.toString()}/5`);
  if (!policy.allowlist.some(key => key.equals(allowed))) console.log('Uyarı: ilk alıcı izin listesinde değil; 1. adım da onaya düşecek.');
  if (policy.allowlist.some(key => key.equals(other))) console.log('Uyarı: ikinci alıcı izin listesinde; 2. adım onay beklemeden ödenecek.');
  const balance = await connection.getBalance(signer.publicKey);
  if (balance < 0.02 * LAMPORTS_PER_SOL) console.log(`Uyarı: agent anahtarında ${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL var. Üç talep için yaklaşık 0.02 SOL bulundurun.`);

  const one = new BN(1_000_000);
  const small = BN.min(one, policy.maxTransfer);
  let nonce = start.lastNonce;
  async function send(title, recipient, amount, label) {
    nonce = nonce.addn(1);
    const result = await lib.submitAndWait({config, connection, program, signer, vault, recipient, amount, nonce, label, expiresInSeconds: 600});
    console.log(`\n${title}\n  ${usdc(amount)} test USDC → ${recipient.toBase58()} (nonce ${nonce.toString()})\n  ${result.text}\n  Talep ${result.request.toBase58()}`);
    return result;
  }

  await send('1) İzin listesindeki alıcıya ödeme', allowed, small, 'Demo: izinli alıcı');
  const waiting = await send('2) Liste dışı alıcıya ödeme', other, small, 'Demo: yeni alıcı');
  await send('3) İşlem başına limiti aşan ödeme', allowed, policy.maxTransfer.addn(1), 'Demo: limit üstü');

  if (waiting.outcome === 'pending_owner') {
    console.log('\n2. talep kasa sahibini bekliyor. Onaylarım ekranından onaylayın veya reddedin (2 dakika izlenecek)…');
    for (let attempt = 0; attempt < 24; attempt++) {
      await sleep(5_000);
      const decision = lib.interpret(await lib.getPayment(config, waiting.request).catch(() => ({http: 0, body: {}})));
      if (decision.final) { console.log(`  Karar: ${decision.text}`); break; }
      if (attempt === 23) console.log('  Henüz karar verilmedi. Talep süresi dolana kadar ekranda kalır.');
    }
  }
  const end = await read();
  console.log(`\nSon durum: ${lib.AGENT_STATUS[end.status]} · bugün ${usdc(end.dailySpent)} · toplam ${usdc(end.totalSpent)} test USDC · ihlal ${end.violations.toString()}/5`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
