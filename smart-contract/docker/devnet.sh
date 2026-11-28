#!/usr/bin/env bash
# Solana Devnet yardımcısı. Zincir konteynerinin içinde çalışır:
#
#   docker compose exec chain bash docker/devnet.sh prepare   # dağıtım cüzdanı + program anahtarı yedeği + bakiye kontrolü
#   docker compose exec chain bash docker/devnet.sh deploy    # ilk dağıtım veya yükseltme
#   docker compose exec chain bash docker/devnet.sh status    # zincirdeki programın durumu
#
# Mainnet'e asla dokunmaz: imzalanan her işlemden önce kümenin genesis hash'i Devnet ile karşılaştırılır.
# Anahtarlar smart-contract/.keys altında tutulur; bu klasör git'e ve Docker imajına girmez.
set -euo pipefail
cd /workspace

rpc=${DEVNET_RPC_URL:-https://api.devnet.solana.com}
devnet_genesis=EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG
keys=/workspace/.keys
deployer=${DEVNET_DEPLOYER:-$keys/devnet-deployer.json}
program_key=target/deploy/agentvault-keypair.json
program_backup=$keys/agentvault-program-keypair.json
so=target/deploy/agentvault.so
idl=target/idl/agentvault.json
# İşlem ücretleri ve geçici hesaplar için kira bedelinin üstünde tutulan pay (lamport).
margin=200000000

die() { echo "HATA: $*" >&2; exit 1; }
sol() { awk -v n="$1" 'BEGIN { printf "%.4f", n / 1000000000 }'; }

check_cluster() {
  [[ "$rpc" == https://* ]] || die 'DEVNET_RPC_URL https ile başlamalı.'
  local actual
  actual=$(solana genesis-hash --url "$rpc") || die 'Devnet RPC adresine ulaşılamadı.'
  [[ "$actual" == "$devnet_genesis" ]] || die "RPC Solana Devnet değil (genesis: $actual). Hiçbir işlem yapılmadı."
}

# Bir komutun çıktısındaki ilk tam sayıyı döndürür; biçim beklenenden farklıysa boş döner.
first_integer() { grep -oE '[0-9]+' | head -n 1 || true; }

balance_lamports() { solana balance "$1" --url "$rpc" --lamports 2>/dev/null | first_integer; }
rent_lamports() { solana rent "$1" --url "$rpc" --lamports 2>/dev/null | grep -i 'minimum' | first_integer; }

report_funds() {
  local owner=$1 have need=''
  have=$(balance_lamports "$owner")
  [[ -n "$have" ]] || die 'Dağıtım cüzdanının bakiyesi okunamadı.'
  echo "Dağıtım cüzdanı : $owner"
  echo "Bakiye          : $(sol "$have") SOL (Devnet)"
  if [[ -s "$so" ]]; then
    local rent
    rent=$(rent_lamports "$(stat -c %s "$so")")
    if [[ -n "$rent" ]]; then
      need=$((rent + margin))
      echo "Gereken (yaklaşık): $(sol "$need") SOL = program kirası $(sol "$rent") + pay $(sol "$margin")"
    else
      echo 'Uyarı: kira bedeli hesaplanamadı; bakiyeyi elle doğrulayın (solana rent <bayt>).'
    fi
  else
    echo 'Not: program henüz derlenmemiş; gereken tutar derlemeden sonra hesaplanır.'
  fi
  if [[ -n "$need" && "$have" -lt "$need" ]]; then
    echo
    echo "Bakiye yetersiz. Devnet SOL almak için:"
    echo "  solana airdrop 2 $owner --url $rpc      (sınırlıdır; birkaç kez gerekebilir)"
    echo "  veya https://faucet.solana.com adresinden $owner adresine gönderin."
    return 1
  fi
}

prepare() {
  mkdir -p "$keys"
  chmod 700 "$keys" 2>/dev/null || true
  if [[ ! -s "$program_key" && -s "$program_backup" ]]; then
    mkdir -p target/deploy
    (umask 077; cp "$program_backup" "$program_key")
    echo 'Program anahtarı .keys içindeki yedekten geri yüklendi. Şimdi yeniden derleyin: bash docker/build.sh'
  fi
  [[ -s "$program_key" ]] || die 'Program anahtarı yok. Önce derleyin: bash docker/build.sh'
  if [[ ! -s "$program_backup" ]]; then
    (umask 077; cp "$program_key" "$program_backup")
    echo 'Program anahtarı yedeklendi: smart-contract/.keys/agentvault-program-keypair.json'
  elif ! cmp -s "$program_key" "$program_backup"; then
    die 'target/deploy içindeki program anahtarı .keys içindeki yedekten farklı. Devnet programına ait olanı doğrulamadan devam etmeyin.'
  fi
  if [[ ! -s "$deployer" ]]; then
    (umask 077; solana-keygen new --no-bip39-passphrase --silent -o "$deployer")
    echo "Devnet dağıtım cüzdanı oluşturuldu: ${deployer#/workspace/}"
    echo 'Bu cüzdan programın yükseltme yetkisidir. Dosyayı yedekleyin, paylaşmayın ve Mainnet için kullanmayın.'
  fi
  check_cluster
  echo "Program ID      : $(solana-keygen pubkey "$program_key")"
  report_funds "$(solana-keygen pubkey "$deployer")" || exit 1
  echo
  echo 'Hazır. Dağıtım için: bash docker/devnet.sh deploy'
}

status() {
  check_cluster
  [[ -s "$program_key" ]] || die 'Program anahtarı yok.'
  local program
  program=$(solana-keygen pubkey "$program_key")
  if ! solana program show "$program" --url "$rpc"; then
    echo "Program $program Devnet'te bulunamadı."
    return 1
  fi
}

deploy() {
  local f
  for f in "$deployer" "$program_key" "$so" "$idl"; do
    [[ -s "$f" ]] || die "Eksik dosya: $f. Önce 'bash docker/build.sh' ve 'bash docker/devnet.sh prepare' çalıştırın."
  done
  check_cluster
  local program owner authority kind
  program=$(solana-keygen pubkey "$program_key")
  owner=$(solana-keygen pubkey "$deployer")
  node -e 'if (require("./target/idl/agentvault.json").address !== process.argv[1]) { console.error("HATA: IDL adresi program anahtarıyla eşleşmiyor. Yeniden derleyin: bash docker/build.sh"); process.exit(1); }' "$program"
  grep -q "declare_id!(\"$program\")" programs/agentvault/src/lib.rs \
    || die 'Kaynaktaki declare_id! program anahtarıyla eşleşmiyor. Yeniden derleyin: bash docker/build.sh'
  [[ -s "$program_backup" ]] && cmp -s "$program_key" "$program_backup" \
    || die "Program anahtarının yedeği yok veya farklı. Önce: bash docker/devnet.sh prepare"

  kind='İlk dağıtım'
  if authority=$(solana program show "$program" --url "$rpc" 2>/dev/null | awk '/^Authority:/ {print $2}') && [[ -n "$authority" ]]; then
    kind='Yükseltme'
    [[ "$authority" == "$owner" ]] || die "Zincirdeki programın yükseltme yetkisi başka bir cüzdanda ($authority)."
  fi

  echo "İşlem           : $kind"
  echo "Ağ              : Solana Devnet ($rpc)"
  echo "Program ID      : $program"
  echo "Program dosyası : $so ($(stat -c %s "$so") bayt)"
  report_funds "$owner" || exit 1
  echo
  if [[ "${DEVNET_CONFIRM:-}" != evet ]]; then
    local answer
    read -r -p "Devnet'e gönderilsin mi? Onaylamak için 'evet' yazın: " answer
    [[ "$answer" == evet ]] || die 'İptal edildi.'
  fi

  solana program deploy "$so" --url "$rpc" --keypair "$deployer" \
    --program-id "$program_key" --upgrade-authority "$deployer"

  echo
  solana program show "$program" --url "$rpc"
  cat <<EOF

Dağıtım tamamlandı. Frontend ortam değerleri (frontend/.env.local veya barındırma paneli):

NEXT_PUBLIC_VAULTGUARD_MODE=chain
NEXT_PUBLIC_SOLANA_NETWORK=devnet
NEXT_PUBLIC_AGENTVAULT_PROGRAM_ID=$program
VAULTGUARD_AGENT_API=devnet

Arayüzün kullandığı IDL'yi bu derlemeyle eşitleyin (Windows PowerShell, smart-contract klasöründe):
  docker compose cp chain:/workspace/target/idl/agentvault.json ..\\frontend\\src\\idl\\agentvault.json
EOF
}

case "${1:-}" in
  prepare) prepare ;;
  deploy) deploy ;;
  status) status ;;
  *) echo "Kullanım: bash docker/devnet.sh prepare|deploy|status" >&2; exit 1 ;;
esac
