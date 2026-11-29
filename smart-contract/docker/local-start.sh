#!/usr/bin/env bash
set -euo pipefail
cd /workspace
rpc=http://127.0.0.1:8899
wallet=/root/.config/solana/id.json
program_key=target/deploy/agentvault-keypair.json
ledger=${LEDGER_DIR:-/ledger/frontend}
[[ "$ledger" == /ledger/frontend* ]] || { echo 'LEDGER_DIR /ledger/frontend ile başlamalı.'; exit 1; }
if solana cluster-version --url "$rpc" >/dev/null 2>&1; then
  echo 'RPC already running. Do not start a second validator.'; exit 1
fi
for f in "$wallet" "$program_key" target/deploy/agentvault.so target/idl/agentvault.json; do
  [[ -s "$f" ]] || { echo "Missing required file: $f"; exit 1; }
done
owner=$(solana-keygen pubkey "$wallet")
program=$(solana-keygen pubkey "$program_key")
node -e 'if(require("./target/idl/agentvault.json").address!==process.argv[1]) throw new Error("Program ID mismatch")' "$program"
if [[ -f "$ledger/genesis.bin" ]]; then
  # The persistent ledger keeps the program it was created with. Refuse to serve it silently
  # when the current build differs; nothing is deleted automatically.
  echo 'Resuming persistent frontend ledger; checking that its program matches this build.'
  solana-test-validator --ledger "$ledger" --bind-address 0.0.0.0 --rpc-port 8899 > /ledger/frontend-validator.log 2>&1 &
  validator_pid=$!
  trap 'kill "$validator_pid" 2>/dev/null || true' INT TERM
  for ((i=0;i<90;i++)); do
    if ! kill -0 "$validator_pid" 2>/dev/null; then tail -40 /ledger/frontend-validator.log; exit 1; fi
    solana cluster-version --url "$rpc" >/dev/null 2>&1 && break
    sleep 2
  done
  deployed=$(mktemp)
  if ! solana program dump "$program" "$deployed" --url "$rpc" >/dev/null 2>&1 || ! node -e '
    const fs=require("fs");
    const [a,b]=[fs.readFileSync(process.argv[1]),fs.readFileSync(process.argv[2])];
    process.exit(b.length>=a.length && b.subarray(0,a.length).equals(a) && b.subarray(a.length).every(x=>x===0) ? 0 : 1);
  ' target/deploy/agentvault.so "$deployed"; then
    kill "$validator_pid" 2>/dev/null || true
    wait "$validator_pid" 2>/dev/null || true
    rm -f "$deployed"
    cat >&2 <<EOF
HATA: Kalıcı frontend ledger'ındaki program ($program) bu derlemeyle aynı değil.
Eski ikiliyle devam edilmedi. Seçenekler:
  - Yeni bir ledger için LEDGER_DIR değiştirin: docker compose exec -e LEDGER_DIR=/ledger/frontend-2 chain bash docker/local-start.sh
  - Veya eski ledger'ı kendiniz yedekleyip kaldırın (bu betik hiçbir ledger'ı silmez).
EOF
    exit 1
  fi
  rm -f "$deployed"
  echo 'Program matches the current build.'
  wait "$validator_pid"
  exit $?
fi
npm run fixture -- "$owner"
exec solana-test-validator --ledger "$ledger" --bind-address 0.0.0.0 --rpc-port 8899 \
  --account 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU fixtures/devnet-usdc.json \
  --bpf-program "$program" target/deploy/agentvault.so
