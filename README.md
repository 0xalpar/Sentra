# VaultGuard

AI agent’ları ile kullanıcının Solana cüzdanı arasında duran, kurallarla korunan bir kasa. Hackathon MVP’sidir; yalnızca Localnet ve Devnet üzerinde test USDC ile çalışır. Bağımsız güvenlik denetimi yapılmamıştır ve Mainnet’e dağıtılmamıştır.

> **Kanıtlanan seviye:** Devnet’e dağıtıldı. SBF derlemesi ve tüm Localnet validator testleri GitHub Actions’ta ve ekip makinesinde geçiyor.
>
> - Program: [`2s4hxmZ21o4dcFS2Ly2WEQzqPgUb8n8RDTazY7PuHDz9`](https://explorer.solana.com/address/2s4hxmZ21o4dcFS2Ly2WEQzqPgUb8n8RDTazY7PuHDz9?cluster=devnet) · yükseltme yetkisi `3ecGiBakokqTS177ER7hnARaWaetTeCACxzvxBaruyU2` (ekip cüzdanı) · [dağıtım işlemi](https://explorer.solana.com/tx/2ZLVFQM5EqE1xwro5poMHgQfpLgQWLQpxLSC282RyBJeUJtQg9czKwFz5GFho67YVWzHwvUuzar34ytu4vhkzXo9?cluster=devnet)
> - Uygulama: https://sentra-lime-pi.vercel.app (Vercel)
> - Phantom/Solflare ile uçtan uca duman testi henüz yapılmadı; bağımsız güvenlik denetimi yok.

## Problem ve çözüm

Ödeme yetkisi verilen bir agent bugün genellikle cüzdanın anahtarına erişir. Anahtar çalınır, agent taklit edilir, manipüle edilir veya prompt injection ile yönlendirilirse cüzdandaki her şey risk altındadır.

VaultGuard’da agent cüzdana dokunmaz. Kasa sahibi parayı cüzdanına bağlı bir **Vault PDA**’ya yatırır, agent’ı kaydeder ve kurallarını belirler. Agent her ödeme için kendi anahtarıyla imzalı bir talep gönderir. Kararı **akıllı kontrat** verir; sunucu ve arayüz yalnızca iletir ve gösterir.

## Mimari ve güven sınırları

```
Agent (kendi anahtarı) ──imzalı submitPayment──▶ VaultGuard API ──aynı baytlar──▶ Solana programı ──▶ Vault PDA ──▶ alıcı
Kasa sahibi (Phantom/Solflare) ──kasa, kurallar, onay, acil durdurma (cüzdan imzası)──▶ Solana programı
```

| Bileşen | Güvenilen | Güvenilmeyen |
| --- | --- | --- |
| Solana programı (`smart-contract/programs/agentvault`) | Tek karar verici: kimlik (imza + PDA), kurallar, sayaçlar, ödeme | — |
| Ödeme API’si (`frontend/src/app/api/agent/payments`) | Biçim kontrolü ve iletme | Ödeme kararı vermez, agent anahtarı tutmaz, imza atmaz |
| Arayüz | Kasa sahibinin cüzdanıyla imzaladığı işlemler | Zincirdeki veriyi yalnızca gösterir |
| Agent | Kendi anahtarını korur | Etiket (`recipient_label`) yalnızca beyandır; kimlik veya onay kanıtı değildir |

Program kuralları:

- AgentID, kasa adresi ile agent public key’inden türeyen PDA’dır; her kayıt tek bir kasaya bağlıdır.
- Nonce kesin artar; talep hesabı nonce’tan türediği için bir nonce en fazla bir ödeme üretir. Son geçerlilik en fazla 24 saattir.
- Değerlendirme sırası: süre → agent durumu → acil durdurma dönemi → yasaklı liste → işlem başı limit → günlük limit (Türkiye saatiyle 00:00–00:00) → toplam limit → bakiye → izinli liste. Yasaklı liste izinli listeden ve sahip onayından önce gelir.
- İzinli liste dışındaki, diğer kurallara uyan talep reddedilmez; sahip onayına düşer. Onay sırasında durum, dönem, süre, bakiye ve tüm limitler yeniden kontrol edilir.
- Yalnızca kimliği doğrulanmış agent’ın sıfır tutar, yasaklı alıcı ve limit aşımları ihlal sayılır. Sahte imza, yanlış hesap veya yanlış program işlemi baştan düşürür ve kimsenin sayacını artıramaz. Beşinci ihlal agent’ı askıya alır; yeniden etkinleştirme yalnızca ihlal sayacını sıfırlar.
- `revoked` kalıcıdır. Bu MVP’de agent silme, yeniden kayıt ve anahtar rotasyonu yoktur.
- Acil durdurma (`set_agent_emergency`) yalnızca agent ödemelerini durdurur ve dönemi ilerletir: bekleyen talepler geçersizleşir, durdurma kalktıktan sonra her agent ayrı ayrı yeniden etkinleştirilmelidir. Sahip her zaman para yatırır ve kendi cüzdanına çeker. Eski `set_frozen` kaldırıldı; `Vault.frozen` alanı yalnızca hesap düzeni için duruyor ve okunmuyor.
- Kural listeleri liste başına en fazla 10, toplam 16 adrestir; bu, cüzdanın eklediği talimatlarla birlikte bile kaydın tek işleme sığmasını sağlar.

## Modlar

| Mod | Ne gösterir | Nasıl açılır |
| --- | --- | --- |
| Demo | Tarayıcıda simüle edilmiş veri. Zincir güvenliği yoktur. | Varsayılan (`NEXT_PUBLIC_VAULTGUARD_MODE=demo` veya boş) |
| Localnet | Docker’daki yerel validator | `chain` + `localnet` |
| Devnet | Solana Devnet, Circle Devnet USDC | `chain` + `devnet` + dağıtılmış program ID |

Arayüzün üst çubuğunda her zaman `Demo`, `Localnet` veya `Devnet` etiketi görünür. Chain modunda demo verisi gösterilmez; yapılandırma geçersizse ekranlar demo’ya veya Localnet’e düşmek yerine nedenini yazar.

## Ortam değişkenleri

`frontend/.env.example` dosyasını `.env.local` olarak kopyalayın.

| Değişken | Taraf | Açıklama |
| --- | --- | --- |
| `NEXT_PUBLIC_VAULTGUARD_MODE` | tarayıcı | `demo` veya `chain` |
| `NEXT_PUBLIC_SOLANA_NETWORK` | tarayıcı | `localnet` veya `devnet` (chain modunda zorunlu) |
| `NEXT_PUBLIC_SOLANA_RPC_URL`, `NEXT_PUBLIC_SOLANA_WS_URL` | tarayıcı | Localnet’te `http://127.0.0.1:8899` / `ws://127.0.0.1:8900`. Devnet’te varsayılan resmî RPC; https olmalı ve anahtar içeremez |
| `NEXT_PUBLIC_AGENTVAULT_PROGRAM_ID` | tarayıcı | `declare_id!`, `Anchor.toml` ve `frontend/src/idl/agentvault.json` ile aynı olmalı |
| `NEXT_PUBLIC_USDC_MINT` | tarayıcı | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (Circle Devnet USDC; program yalnızca bunu kabul eder) |
| `VAULTGUARD_AGENT_API` | sunucu | Ağ adıyla aynıysa ödeme API’si açılır |
| `VAULTGUARD_SERVER_RPC_URL` | sunucu | İsteğe bağlı özel RPC (ör. Helius anahtarlı adres). Tarayıcıya gitmez |
| `VAULTGUARD_PRIVACY_LAB`, `HELIUS_API_KEY` | sunucu | Deneysel Privacy Lab bayrağı (varsayılan `off`); anahtar asla döndürülmez |

Agent CLI’ı için: `VAULTGUARD_NETWORK` (`localnet`/`devnet`), `VAULTGUARD_RPC_URL`, `VAULTGUARD_API_URL`, `VAULTGUARD_PROGRAM_ID` (Devnet’te zorunlu).

## Temiz kurulum

Gereken: Node 22, Docker Desktop (Linux konteyner). Kontrat araçları (Rust 1.89, Solana 2.3.0, Anchor 0.32.1) Docker imajında gelir.

```bash
git clone https://github.com/0xalpar/VaultGuard && cd VaultGuard
cd frontend && npm ci && cp .env.example .env.local && npm run dev   # demo modu: http://localhost:3000
```

## Localnet

```bash
cd smart-contract
docker compose up -d --build
docker compose exec chain bash docker/build.sh        # SBF (platform-tools v1.52) + IDL; ilk seferde yerel program anahtarı üretir ve anchor keys sync çalıştırır
docker compose exec chain bash docker/local-test.sh   # tek kullanımlık ledger: vault, firewall ve uç durum testleri
docker compose exec chain bash docker/local-start.sh  # arayüz için kalıcı ledger (RPC 127.0.0.1:8899)
```

`local-start.sh` kalıcı ledger’daki program bu derlemeyle aynı değilse durur; hiçbir ledger’ı silmez. Yeni ledger için `-e LEDGER_DIR=/ledger/frontend-2`. `build.sh` program ID’yi değiştirdiyse `target/idl/agentvault.json`’u `frontend/src/idl/`’e kopyalayın ve `.env.local`’daki ID’yi güncelleyin; `node smart-contract/scripts/check-program-id.cjs` uyuşmazlığı gösterir.

## Devnet’e çıkış

Bütün Localnet testleri geçmeden başlamayın. Yeni bir dağıtım anahtarı ekip tarafından üretilir ve saklanır; yerel test cüzdanları dağıtım yetkisi olarak kullanılmaz.

1. `docker compose exec chain bash docker/devnet.sh prepare` — dağıtım cüzdanı ve program anahtarı yedeği `smart-contract/.keys/` altında (git’e ve imaja girmez). Çıktı gereken SOL miktarını yazar.
2. Dağıtım cüzdanına https://faucet.solana.com üzerinden Devnet SOL gönderin, `prepare`’i tekrar çalıştırın.
3. `docker compose exec chain bash docker/devnet.sh deploy` (`evet` onayı ister) ve `... devnet.sh status`. Beklenen: `Program Id`, `Authority: <dağıtım cüzdanı>`.
4. Program ID’yi `lib.rs`, `Anchor.toml`, `frontend/src/idl/agentvault.json` (`docker compose cp chain:/workspace/target/idl/agentvault.json ../frontend/src/idl/agentvault.json`) ve `.env.example` içinde eşitleyip commitleyin; `check-program-id.cjs` geçmeli.
5. Frontend’i Devnet değerleriyle derleyin (`npm run build && npm start`) veya Node destekli bir barındırmaya (ör. Vercel) aynı değişkenlerle yükleyin. Ödeme API’si sunucu tarafında çalıştığı için statik barındırma yetmez.
6. Duman testi: Phantom/Solflare’i Devnet’e alın, https://faucet.circle.com’dan Devnet USDC alın; kasa oluşturun, yatırın, agent kaydedin (`node scripts/new-agent-key.cjs odeme-agent`, agent anahtarına biraz Devnet SOL), `demo-agent.cjs` ile izinli ödeme / onay talebi / limit reddi, onay ve ret, beş ihlalle askıya alma ve yeniden etkinleştirme, acil durdurma, durdurmadayken sahibin çekmesi ve geçmiş. En az iki kullanıcı, iki kasa ve iki agent ile tekrarlayın; program ve işlem explorer bağlantılarını kaydedin.

## Agent API

`POST /api/agent/payments` — `Content-Type: application/json`, gövde en fazla 3000 bayt:

```json
{"transaction": "<base64, agent anahtarıyla imzalı, tek submitPayment talimatı içeren Solana işlemi>"}
```

Kabul koşulları: tek imzacı agent’ın kendisi (ücret ödeyen), tek talimat, yapılandırılmış programın `submitPayment`’ı, hesaplar beklenen sırada, etiket 1–64 bayt.

| HTTP | `status` / `code` | Anlam |
| --- | --- | --- |
| 200 | `paid` (`paid: true`) | Ödendi |
| 200 | `pending_owner` | Kasa sahibinin onayını bekliyor |
| 200 | `rejected` + `reason` | Kural nedeniyle reddedildi (ör. `over_daily_limit`, `denylisted_recipient`) |
| 200 | `expired` | Süresi doldu |
| 202 | `verifying` | Gönderildi, zincir sonucu henüz okunamadı; `GET` ile sorgulayın |
| 400/413/415 | `INVALID_TRANSACTION`, `UNEXPECTED_INSTRUCTION`, `ACCOUNT_MISMATCH`, `INVALID_LABEL`, `BODY_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE` | İstek hatalı |
| 409 | `NONCE_CONFLICT`, `BLOCKHASH_EXPIRED` | Nonce başka ödemeye ait / işlem artık işlenemez |
| 422 | `SIMULATION_FAILED`, `CHAIN_REJECTED` | Program kayıt açmadan reddetti (kayıtsız agent, nonce, süre…) |
| 429 | `RATE_LIMITED` | Sunucu örneği başına bellek içi sınır (en iyi çaba; üretim koruması değildir) |
| 503 | `API_DISABLED`, `RPC_UNAVAILABLE` | API kapalı veya RPC erişilemiyor |

HTTP 200 tek başına başarı değildir; `status` alanına bakın. Yeniden denemede **aynı imzalı işlemi** gönderin: talep zaten kayıtlıysa zincirden yanıtlanır ve tekrar gönderilmez. `GET /api/agent/payments?requestId=<talep adresi>` aynı gövdeyi ve işlem imzalarını döndürür. Kayıt açılmadan reddedilen talepler kasa sahibine İşlemlerim ekranında gösterilir (`GET /api/agent/rejections?vault=`; bellek içi, sunucu yeniden başlayınca silinir).

### Receipt durumları ve nedenleri

`status`: `pending_owner` (0), `paid` (1), `rejected` (2), `expired` (3). `reason`: `none`, `expired`, `agent_inactive`, `agent_payments_stopped`, `zero_amount`, `denylisted_recipient`, `over_transfer_limit`, `over_daily_limit`, `over_total_limit`, `insufficient_vault_balance`, `awaiting_owner_approval`, `owner_rejected`. Bir işlemin zincirde onaylanması ödemenin yapıldığı anlamına gelmez.

## Agent CLI

```bash
cd smart-contract
VAULTGUARD_NETWORK=devnet VAULTGUARD_PROGRAM_ID=<id> VAULTGUARD_API_URL=https://<app> \
  node scripts/submit-agent-payment.cjs .keys/odeme-agent.json <kasa> <alıcı> <micro-USDC> <nonce> "<etiket>"
```

Çıkış kodları: `0` ödendi · `10` sahip onayı bekliyor · `11` sonuç henüz bilinmiyor · `20` reddedildi · `21` süresi doldu · `30` geçersiz istek · `31` yapılandırma · `40` RPC/API erişilemiyor. Aynı nonce ile yeniden çalıştırmak güvenlidir: kayıt varsa yalnızca raporlanır. Anahtar ve işlem içeriği hiçbir zaman yazdırılmaz. `scripts/demo-agent.cjs` üç adımlı bir demo çalıştırır.

## Testler

| Komut | Kapsam | Sonuç (CI, `validator.yml` ve `checks.yml`) |
| --- | --- | --- |
| `cd frontend && npm run typecheck && npx eslint src && npm test` | Tip, lint; demo politika, uyarılar, cüzdan imzası, API rotaları, yapılandırma, bekleyen işlem kurtarma, işlem boyutu, ret günlüğü, Privacy Lab | 63/63 geçti, lint temiz |
| `npx next build` (demo ve Devnet ayarlarıyla) | Production build | İkisi de geçti |
| `npm audit --audit-level=high` (frontend, smart-contract) | Bağımlılık açıkları | 0 açık |
| `cargo fmt --check`, `cargo test --locked -p agentvault`, clippy | Rust biçim, 12 birim testi, doğruluk/şüpheli lint’ler | Geçti |
| `cargo audit` | RustSec | 0 açık; 3 bilinen uyarı (`bincode`, `libsecp256k1`, `rand`) |
| `cd smart-contract && npm run test:unit` | Agent CLI (çevrimdışı) | 7/7 geçti |
| `docker/build.sh` | SBF derlemesi (platform-tools v1.52) + IDL | Geçti; derlenen IDL frontend IDL’iyle aynı |
| `docker/local-test.sh` | Tek kullanımlık validator: vault, firewall, uç durumlar | 17/17 alt test geçti |
| `node smart-contract/scripts/check-program-id.cjs` | Program ID / IDL tutarlılığı | Geçti |

Gerçek API → receipt → GET zinciri ve Phantom/Solflare akışları Devnet duman testinde elle doğrulanacak; API rota testleri gerçek imzalı işlemlerle sahte RPC üzerinde çalışır.

Model içeren bir agent çalıştırıcısı bu repoda olmadığı için model düzeyinde prompt injection testi yapılmamıştır; etiketin ve API metninin kontrat kararına katılmadığı test edilmiştir.

## Bilinen sınırlamalar

- Bağımsız güvenlik denetimi yok; Mainnet’e dağıtılmadı.
- Günlük dönem Türkiye saatine (UTC+3) sabittir.
- Bildirimler uygulama içi ve uygulama bir sekmede açıkken tarayıcı bildirimidir; e-posta/push yok.
- Kasa hareketleri geçmişi kasa adresinin son 15 işlemini tarar; daha eskisi için explorer bağlantısı verilir. Agent ödeme kayıtlarının tamamı zincirden okunur.
- İstek sınırlama ve ret günlüğü sunucu örneğinin belleğindedir.
- RustSec: `bincode`, `libsecp256k1`, `rand` uyarıları Anchor/Solana bağımlılık zinciriyle birlikte yükseltilmelidir; rastgele pin yapılmadı.

## Mainnet ön koşulları

Bağımsız sözleşme denetimi, ekip çoklu imza yükseltme yetkisi, üretim mint ve program yapılandırması, kalıcı ve dağıtık istek sınırlama, kalıcı ret/denetim kayıtları, yük testi ve olay müdahale planı.

## Helius Privacy

Gerçek durum: **entegre edilmedi, varsayılan olarak kapalı.** `VAULTGUARD_PRIVACY_LAB=devnet` yalnızca bir durum sayfası (`/privacy-lab`) ve test edilebilir bir uyarlayıcı arayüzü açar; tüm işlemler `not_integrated` döner. Helius belgelerine göre Privacy Rings tutar ve varlığı gizler, gönderen ve alıcı açık kalır; SDK (`@heliuslabs/spr`) alfa sürümdedir ve `@solana/kit` 8 üzerine kuruludur. VaultGuard ödeme kayıtları alıcı, tutar ve etiketi açık saklar; bu yüzden hiçbir VaultGuard ödemesi gizli değildir.

## Hackathon demo akışı

1. Kasa oluştur (Param). 2. Test USDC yatır. 3. Agent kaydet (Asistanlarım). 4. Kuralları belirle (Güvenliğim). 5. `demo-agent.cjs` ile izinli ödeme. 6. Liste dışı talep Onaylarım’a düşer. 7. Yasaklı alıcı veya limit ihlali. 8. Beş ihlalle askıya alma. 9. Yeniden etkinleştirme. 10. Acil durdurma. 11. Durdurmadayken sahibin kendi cüzdanına çekmesi. 12. İşlemlerim’de kayıtlar, nedenler ve explorer bağlantıları.

Demo modu bu akışı tarayıcıda simüle eder ve öyle etiketlenir; zincir verisiyle karıştırılmaz.
