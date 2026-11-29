// Signs one payment request with the agent's own key and sends it through the VaultGuard API.
// Network, RPC, API URL and program ID come from the environment; see scripts/agent-lib.cjs.
//
// Exit codes: 0 paid · 10 waiting for the owner · 11 result not known yet · 20 rejected ·
// 21 expired · 30 invalid request · 31 configuration · 40 RPC/API unavailable.
// Only the request address, outcome and reason are printed; never the key or the transaction.
const {PublicKey} = require('@solana/web3.js');
const lib = require('./agent-lib.cjs');

async function main() {
  const [keyFile, vaultAddress, recipientAddress, amountText, nonceText, recipientLabel] = process.argv.slice(2);
  if (!keyFile || !vaultAddress || !recipientAddress || !recipientLabel?.trim() || Buffer.byteLength(recipientLabel) > 64) {
    throw new lib.LibError('invalid', 'Kullanım: node scripts/submit-agent-payment.cjs <agent keypair dosyası> <kasa> <alıcı cüzdan> <micro-USDC> <nonce> <alıcı etiketi>');
  }
  let amount, nonce, vault, recipient, signer, config;
  try {
    amount = lib.u64(amountText, 'Tutar (micro-USDC)');
    nonce = lib.u64(nonceText, 'Nonce');
    vault = new PublicKey(vaultAddress);
    recipient = new PublicKey(recipientAddress);
  } catch (error) { throw new lib.LibError('invalid', error.message); }
  try { signer = lib.readKeypair(keyFile); } catch (error) { throw new lib.LibError('config', 'Agent anahtar dosyası okunamadı: ' + error.message); }
  try { config = lib.settings(); } catch (error) { throw new lib.LibError('config', error.message); }

  const {connection, program} = lib.openProgram(config);
  await lib.assertCluster(connection, config);
  const {agent, request} = lib.addresses(program.programId, vault, signer.publicKey, nonce);
  const account = await program.account.agentRegistration.fetchNullable(agent);
  if (!account) throw new lib.LibError('invalid', 'Bu anahtar bu kasada kayıtlı değil. Kasa sahibi önce Asistanlarım ekranından kaydetmeli.');
  const existing = await program.account.paymentRequest.fetchNullable(request);
  if (!existing && !nonce.gt(account.lastNonce)) throw new lib.LibError('invalid', `Nonce, son kullanılan değerden (${account.lastNonce.toString()}) büyük olmalı.`);

  const result = await lib.submitAndWait({config, connection, program, signer, vault, recipient, amount, nonce, label: recipientLabel});
  console.log(JSON.stringify({requestId: result.request.toBase58(), outcome: result.outcome, reused: Boolean(result.reused), exitCode: result.exitCode}));
  console.error(result.text);
  process.exitCode = result.exitCode;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = error instanceof lib.LibError ? lib.EXIT[error.kind] ?? lib.EXIT.invalid : lib.EXIT.infrastructure;
});
