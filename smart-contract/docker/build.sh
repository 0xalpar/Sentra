#!/usr/bin/env bash
set -euo pipefail
cd /workspace
mkdir -p /root/.config/solana target/deploy
umask 077
if [[ ! -s /root/.config/solana/id.json ]]; then
  solana-keygen new --no-bip39-passphrase --silent -o /root/.config/solana/id.json
fi
if [[ ! -s target/deploy/agentvault-keypair.json ]]; then
  solana-keygen new --no-bip39-passphrase --silent -o target/deploy/agentvault-keypair.json
fi
umask 022
solana config set --url http://127.0.0.1:8899 --keypair /root/.config/solana/id.json
# Deterministic install from package-lock.json.
npm ci --no-audit --no-fund
anchor keys sync
# Solana 2.3.0 ships platform-tools v1.48 (Cargo 1.84), which cannot read crates that need
# edition 2024; Anchor 0.32.1's dependency tree has them (for example toml_parser 1.1.7).
# platform-tools v1.52 (Rust 1.89) builds the same lockfile. Override with SBF_TOOLS_VERSION.
# Anchor forwards arguments after -- to the IDL build too, so the two steps run separately.
anchor build --no-idl -- --tools-version "${SBF_TOOLS_VERSION:-v1.52}"
mkdir -p target/idl target/types
anchor idl build -o target/idl/agentvault.json -t target/types/agentvault.ts
node -e 'const fs=require("fs"); const idl=require("./target/idl/agentvault.json"); if (!idl.address || !fs.statSync("target/deploy/agentvault.so").size) throw new Error("Missing build outputs"); console.log("Program ID:",idl.address);'
anchor keys list
