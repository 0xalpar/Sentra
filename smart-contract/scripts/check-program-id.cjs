// Fails when the program ID or IDL drifts between the contract, Anchor.toml, the frontend IDL and
// frontend/.env.example. With --built <path>, also compares a freshly built IDL with the frontend copy.
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const problems = [];
const declared = read('smart-contract/programs/agentvault/src/lib.rs').match(/declare_id!\("([1-9A-HJ-NP-Za-km-z]{32,44})"\)/)?.[1];
const anchorIds = [...read('smart-contract/Anchor.toml').matchAll(/^\s*agentvault\s*=\s*"([^"]+)"/gm)].map(m => m[1]);
const frontendIdl = JSON.parse(read('frontend/src/idl/agentvault.json'));
const envId = read('frontend/.env.example').match(/^NEXT_PUBLIC_AGENTVAULT_PROGRAM_ID=(\S+)/m)?.[1];

if (!declared) problems.push('declare_id! not found in lib.rs');
if (!anchorIds.length) problems.push('No agentvault entry in Anchor.toml [programs.*]');
for (const id of anchorIds) if (id !== declared) problems.push(`Anchor.toml has ${id}, declare_id! has ${declared}`);
if (frontendIdl.address !== declared) problems.push(`frontend IDL address ${frontendIdl.address} != declare_id! ${declared}`);
if (envId !== declared) problems.push(`frontend/.env.example program ID ${envId} != declare_id! ${declared}`);

const builtFlag = process.argv.indexOf('--built');
if (process.argv.includes('--ignore-address')) problems.length = 0;
if (builtFlag !== -1) {
  const built = JSON.parse(fs.readFileSync(process.argv[builtFlag + 1], 'utf8'));
  // --ignore-address: CI builds with a throwaway program key, so only the interface is compared.
  const ignoreAddress = process.argv.includes('--ignore-address');
  const strip = idl => JSON.stringify({address: ignoreAddress ? null : idl.address, instructions: idl.instructions, accounts: idl.accounts, types: idl.types, errors: idl.errors, events: idl.events});
  if (strip(built) !== strip(frontendIdl)) problems.push('Built IDL differs from frontend/src/idl/agentvault.json. Copy target/idl/agentvault.json to the frontend.');
}

if (problems.length) {
  console.error('Program ID / IDL drift:\n- ' + problems.join('\n- '));
  process.exit(1);
}
console.log(process.argv.includes('--ignore-address')
  ? 'Built IDL interface matches frontend/src/idl/agentvault.json (address not compared).'
  : `Program ID ${declared} is consistent across lib.rs, Anchor.toml, the frontend IDL and .env.example.`);
