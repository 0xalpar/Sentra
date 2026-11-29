/**
 * Agent requests that the program refused before writing an on-chain receipt: an unregistered agent,
 * a reused nonce, an expiry over 24 hours, an unfunded agent key. Policy violations are not here;
 * they are recorded on chain as rejected payment requests.
 *
 * The log lives in the API server's memory. It is bounded, keeps only the latest entries per vault and
 * is lost on restart, so it is user feedback (requirement 8.1.1), not an audit record.
 */
export type Rejection = {
  at: number;
  vault: string;
  agentKey: string;
  recipient: string;
  amount: string;
  nonce: string;
  reason: string;
  signature: string;
};

export const MAX_PER_VAULT = 50;
export const MAX_VAULTS = 500;

type Store = Map<string, Rejection[]>;
const holder = globalThis as typeof globalThis & {__agentvaultRejections?: Store};
const store: Store = holder.__agentvaultRejections ??= new Map();

export function recordRejection(entry: Rejection) {
  let list = store.get(entry.vault);
  if (!list) {
    if (store.size >= MAX_VAULTS) {
      const oldest = store.keys().next().value;
      if (oldest !== undefined) store.delete(oldest);
    }
    list = [];
    store.set(entry.vault, list);
  }
  if (list.some(item => item.signature === entry.signature)) return;
  list.unshift(entry);
  if (list.length > MAX_PER_VAULT) list.length = MAX_PER_VAULT;
}

export function rejectionsFor(vault: string): Rejection[] {
  return [...(store.get(vault) ?? [])];
}

export function clearRejections() {
  store.clear();
}

/** Turns the program or runtime error line into a short Turkish reason for the vault owner. */
export function explainRejection(detail: string): string {
  const text = detail.toLowerCase();
  if (text.includes('accountnotinitialized') || text.includes('account does not exist') || text.includes('accountnotfound')) return 'Agent bu kasada kayıtlı değil';
  if (text.includes('wrongagent')) return 'İmza kayıtlı agent anahtarıyla eşleşmiyor';
  if (text.includes('replay') || text.includes('already in use')) return 'Nonce daha önce kullanılmış (tekrar oynatma)';
  if (text.includes('invalidexpiry')) return 'Son geçerlilik 24 saati aşıyor';
  if (text.includes('invalidrecipientlabel')) return 'Alıcı etiketi geçersiz';
  if (text.includes('wrongrecipient')) return 'Alıcı geçersiz';
  if ((text.includes('insufficient') && text.includes('lamports')) || text.includes('insufficient funds for fee') || text.includes('attempt to debit')) return 'Agent cüzdanında işlem ücreti için SOL yok';
  return 'Kontrat talebi kayıt açmadan reddetti';
}
