# Sentra

**Sentra is an on-chain spending firewall that lets people give AI agents a budget on Solana without ever handing over their wallet key.**

The owner deposits USDC into a vault controlled by a Solana program, registers each agent with its own key and sets limits. Every agent payment is a signed request that the program checks against those rules: it pays, waits for the owner's approval, or rejects and counts a violation.

> **Status: hackathon MVP on Solana Devnet with test USDC only.** Not audited and not deployed to Mainnet.
>
> - Live app: https://sentra-lime-pi.vercel.app
> - Program ID: [`2s4hxmZ21o4dcFS2Ly2WEQzqPgUb8n8RDTazY7PuHDz9`](https://explorer.solana.com/address/2s4hxmZ21o4dcFS2Ly2WEQzqPgUb8n8RDTazY7PuHDz9?cluster=devnet) · [deploy transaction](https://explorer.solana.com/tx/2ZLVFQM5EqE1xwro5poMHgQfpLgQWLQpxLSC282RyBJeUJtQg9czKwFz5GFho67YVWzHwvUuzar34ytu4vhkzXo9?cluster=devnet) · upgrade authority `3ecGiBakokqTS177ER7hnARaWaetTeCACxzvxBaruyU2` (team wallet)
> - Demo video: _link added at submission_

## Problem

An AI agent that pays for things usually gets the wallet's private key or a custodial API key. If that key leaks, or the agent is tricked by prompt injection or a fake invoice, everything in the wallet is exposed. There is no per-agent limit, no allow list and no off switch that the owner controls and that the agent cannot bypass.

**User:** a person or small team running AI agents (trading, subscriptions, procurement bots) who wants each agent to spend only within rules they set.

## How it works

1. The owner connects Phantom or Solflare, creates a **vault** (a program-derived account) and deposits test USDC.
2. The owner registers an agent by its public key and sets a per-transfer limit, a daily limit, a total limit, an allow list and a block list.
3. The agent signs a `submit_payment` request with its own key. It never holds the owner's key.
4. The program decides: **paid** (rules met and recipient allowed), **pending owner approval** (rules met, recipient not on the allow list) or **rejected** (limit, block list, stop or expiry). Rule breaks by a verified agent are counted; five suspend the agent.
5. The owner can approve or reject pending requests, pause or revoke an agent, trigger an **emergency stop** for all agent payments, and always withdraw to their own wallet.

## Why Solana

- **The rules live in a program, not a server.** Limits, counters and the emergency stop are enforced by the Solana program, so neither our API nor a compromised frontend can move funds outside the rules.
- **Program-derived accounts** give each vault, agent registration (AgentID) and payment request its own address derived from the owner, agent key and nonce. Replays and cross-vault use fail by construction.
- **Fast, cheap transactions** make per-payment checks practical: every agent payment is its own on-chain decision with a public receipt.
- **SPL USDC** is the unit of account, so limits mean dollars.

## Architecture

```mermaid
flowchart LR
  A["AI agent<br/>(own key)"] -- "signed submit_payment" --> API["Payment API<br/>(Next.js route, relays only)"]
  API -- "same signed bytes" --> P["Sentra program<br/>(Anchor, Devnet)"]
  O["Owner wallet<br/>(Phantom / Solflare)"] -- "create vault, deposit, rules,<br/>approve, stop, withdraw" --> P
  P --> V["Vault PDA<br/>+ USDC token account"]
  V -- "USDC" --> R["Recipient"]
  P --> PR["PaymentRequest PDA<br/>(public receipt)"]
  UI["Web app"] -. "reads chain state" .-> P
```

| Component | Path | Role |
| --- | --- | --- |
| Solana program | `smart-contract/programs/agentvault` | The only decision maker: identity (signature + PDA), rules, counters, payouts |
| Payment API | `frontend/src/app/api/agent/payments` | Validates shape, relays the agent-signed transaction, reports the receipt. Holds no keys, signs nothing |
| Web app | `frontend` (Next.js) | Owner screens; every change is signed in the owner's wallet |
| Agent CLI | `smart-contract/scripts` | Reference agent: key generation, payment submit, scripted demo |

Program rules in short: evaluation order is expiry → agent status → emergency stop epoch → block list → per-transfer → daily (Istanbul day) → total → balance → allow list. Nonces strictly increase and each nonce maps to one request account. Revocation is permanent. The emergency stop invalidates pending requests; each agent must then be re-enabled. Lists hold up to 10 addresses each, 16 in total, so a registration always fits one transaction.

## What works today (Devnet)

- Program deployed on Devnet; source, tests and IDL in this repo.
- Owner flow in the live app: connect wallet (signed ownership proof), create vault, deposit, withdraw, register agent, edit rules, pause/enable/revoke, emergency stop, approve/reject, on-chain payment history with explorer links. Vault creation, deposit and agent registration were done by the team with Solflare on Devnet.
- Agent flow through the payment API with a real agent key: the CLI (`smart-contract/scripts`) and the in-browser **Test agent** panel on *My Agents*.
- Wallet-added Compute Budget and Lighthouse instructions are accepted; any other change by the wallet is refused before sending.

## Honest notes: mocks, test-only and hardcoded parts

- **Test USDC only.** The program accepts only Circle's Devnet USDC mint `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (hardcoded) with 6 decimals.
- **Test agent panel** keeps a throwaway agent key in the browser's localStorage. It exists so judges can try agent payments without a terminal; it is not how real agents should hold keys.
- **Demo mode** (`NEXT_PUBLIC_VAULTGUARD_MODE=demo`) simulates data in the browser and is labelled as such. The live app runs in chain mode.
- **RPC:** the app uses the public Devnet RPC, which can rate-limit; a private RPC can be set server-side.
- **In-memory only:** API rate limiting and the log of requests rejected before reaching the chain.
- The daily limit window is fixed to Istanbul time (UTC+3). The onboarding guide is still in Turkish.
- No model-driven agent ships in this repo, so prompt-injection resistance is tested at the contract level (labels and API text never affect the decision), not against an LLM.

## Roadmap (not built)

- **Private agent positions with Helius Privacy Rings:** keep vault rules public and move the agent's trading balance into a confidential balance so amounts are hidden. Today only a disabled status page exists (`/privacy-lab`); every call returns `not_integrated`. No Sentra payment is private.
- Independent audit, multisig upgrade authority, Mainnet deployment with production USDC.
- Persistent rate limiting and audit logs, email/push alerts, SDK for agent frameworks.

## Run it

Requirements: Node 22 and Docker Desktop. Rust 1.89, Solana 2.3.0 and Anchor 0.32.1 come in the Docker image.

```bash
git clone https://github.com/0xalpar/sentra && cd sentra
cd frontend && npm ci && cp .env.example .env.local && npm run dev   # demo mode at http://localhost:3000
```

Devnet mode: set `NEXT_PUBLIC_VAULTGUARD_MODE=chain`, `NEXT_PUBLIC_SOLANA_NETWORK=devnet`, `NEXT_PUBLIC_AGENTVAULT_PROGRAM_ID=2s4hxmZ21o4dcFS2Ly2WEQzqPgUb8n8RDTazY7PuHDz9`, `NEXT_PUBLIC_USDC_MINT=4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` and `VAULTGUARD_AGENT_API=devnet` (see `frontend/.env.example`).

Program build and local validator tests:

```bash
cd smart-contract
docker compose up -d --build
docker compose exec chain bash docker/build.sh        # SBF build (platform-tools v1.52) + IDL
docker compose exec chain bash docker/local-test.sh   # fresh validator: vault, firewall and edge-case tests
docker compose exec chain bash docker/devnet.sh status
```

Run the reference agent against Devnet:

```bash
docker compose exec chain node scripts/new-agent-key.cjs my-agent   # prints the public key only
docker compose exec -e VAULTGUARD_NETWORK=devnet -e VAULTGUARD_PROGRAM_ID=2s4hxmZ21o4dcFS2Ly2WEQzqPgUb8n8RDTazY7PuHDz9 \
  -e VAULTGUARD_API_URL=https://sentra-lime-pi.vercel.app chain \
  node scripts/demo-agent.cjs .keys/my-agent.json <vault> <allowed recipient> <other recipient>
```

## Try it as a judge (about 10 minutes)

1. Install Phantom or Solflare and switch it to **Devnet**.
2. Open the live app and connect the wallet.
3. On **My Money**, use *Get test SOL* and *Get test USDC* (choose Solana Devnet on the faucet page), then *Create vault* and *Deposit*.
4. On **My Agents**, scroll to **Test agent**: *Create public key* → send SOL → *Register with preset rules* → *Open request* (to your own wallet: paid instantly; to the new recipient: goes to **Approvals**) → *Try an over-limit request* (rejected, counted as a violation).
5. On **Security**, press *Stop agent payments* and try another request; it is rejected. Then withdraw on **My Money**.

Every step shows its transaction in Solana Explorer.

## Agent API

`POST /api/agent/payments` with `{"transaction": "<base64 agent-signed transaction with one submit_payment instruction>"}`. Responses: `paid`, `pending_owner`, `rejected` + `reason`, `expired`, or `verifying` (202, poll `GET /api/agent/payments?requestId=<request address>`). Retrying with the same signed transaction is safe. Error codes include `INVALID_TRANSACTION`, `ACCOUNT_MISMATCH`, `NONCE_CONFLICT`, `SIMULATION_FAILED`, `RATE_LIMITED`, `RPC_UNAVAILABLE`. An HTTP 200 alone is not success; read `status`.

## Tests

| Command | Covers |
| --- | --- |
| `cd frontend && npm run typecheck && npx eslint src && npm test` | Types, lint and 70 unit tests: payment API, wallet proof, wallet-edit checks, config, pending-transaction recovery, transaction size, alerts |
| `cd smart-contract && npm run test:unit` | Agent CLI (7 tests) |
| `cargo test -p agentvault` | Program logic unit tests |
| `docker/local-test.sh` | Local validator integration tests (17 subtests, passed on the team machine) |
| `node smart-contract/scripts/check-program-id.cjs` | Program ID / IDL consistency |

GitHub Actions (`.github/workflows`) runs the frontend checks and the Docker SBF build with validator tests.

## Team

- **Alpar** — Product Lead & Developer
- **Burak Yıldırım** — Developer
- **Nisanur Coşkun** — Developer
- **Beyza Alay** — Analyst & Tester

Built for Dev3pack Türkiye Demo Day, İstanbul.

**Pre-hackathon code:** part of this project was written before the hackathon and pushed to GitHub only on 28–29 November 2026, so commit dates do not show when that code was first written. The work completed during the hackathon includes the Devnet deployment, the hardened payment firewall (single emergency stop, edge-case tests), the payment API, wallet-edit checks, the in-browser test agent, the RPC fixes, the Sentra rename, the English UI and this README.

## License

MIT, see [LICENSE](LICENSE).
