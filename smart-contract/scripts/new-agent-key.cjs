// Creates a signing key for an agent and prints only its public key.
// The secret stays in .keys/<name>.json, which git ignores. Use a separate key per agent and per network.
const fs = require('node:fs');
const path = require('node:path');
const {Keypair} = require('@solana/web3.js');

const name = process.argv[2];
if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name ?? '')) {
  console.error('Usage: node scripts/new-agent-key.cjs <name>   (küçük harf, rakam ve tire; örn. odeme-agent)');
  process.exit(1);
}
const directory = path.join(__dirname, '../.keys');
const file = path.join(directory, `${name}.json`);
fs.mkdirSync(directory, {recursive: true, mode: 0o700});
const keypair = Keypair.generate();
try {
  // 'wx' never overwrites: an existing key may already be registered and funded.
  fs.writeFileSync(file, JSON.stringify(Array.from(keypair.secretKey)), {flag: 'wx', mode: 0o600});
} catch (error) {
  console.error(error.code === 'EEXIST' ? `${file} zaten var. Başka bir ad seçin; mevcut anahtarın üzerine yazılmaz.` : error.message);
  process.exit(1);
}
console.log(`Agent public key: ${keypair.publicKey.toBase58()}`);
console.log(`Anahtar dosyası:  ${path.relative(process.cwd(), file)}`);
console.log('Bu dosyanın içeriğini kimseyle paylaşmayın. Kaydetmek için yalnızca public key gerekir.');
