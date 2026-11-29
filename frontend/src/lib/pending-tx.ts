/**
 * Recovery record for an owner transaction whose result is not known yet. It is kept in
 * sessionStorage so a reload cannot start a second, conflicting mutation, and it is shared by every
 * chain screen of the same owner, network and program.
 */
export type PendingAction =
  | 'initialize_vault' | 'deposit' | 'withdraw'
  | 'register_agent' | 'update_agent_policy' | 'set_agent_status'
  | 'resolve_payment' | 'set_agent_emergency' | 'fund_test_agent';

export type PendingTx = {
  signature: string;
  lastValidBlockHeight: number;
  action: PendingAction;
  network: 'localnet' | 'devnet';
  programId: string;
  owner: string;
  vault: string | null;
  createdAt: number;
};

export type PendingScope = {network: 'localnet' | 'devnet'; programId: string; owner: string};
export type SignatureState = {err: unknown; confirmationStatus?: string | null} | null;
export type PendingOutcome = 'confirmed' | 'failed' | 'expired' | 'unknown';

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ACTIONS: PendingAction[] = ['initialize_vault','deposit','withdraw','register_agent','update_agent_policy','set_agent_status','resolve_payment','set_agent_emergency','fund_test_agent'];

export function pendingKey(scope: PendingScope) {
  return `vaultguard:pending:v2:${scope.network}:${scope.programId}:${scope.owner}`;
}

/** Accepts only a well-formed record for exactly this owner, network and program. */
export function parsePending(raw: string | null, scope: PendingScope): PendingTx | undefined {
  if (!raw) return undefined;
  let item: Partial<PendingTx>;
  try { item = JSON.parse(raw); } catch { return undefined; }
  if (!item || typeof item !== 'object') return undefined;
  if (typeof item.signature !== 'string' || !SIGNATURE.test(item.signature)) return undefined;
  if (!Number.isSafeInteger(item.lastValidBlockHeight) || (item.lastValidBlockHeight as number) <= 0) return undefined;
  if (!ACTIONS.includes(item.action as PendingAction)) return undefined;
  if (item.network !== scope.network || item.programId !== scope.programId || item.owner !== scope.owner) return undefined;
  if (item.vault !== null && (typeof item.vault !== 'string' || !KEY.test(item.vault))) return undefined;
  if (!Number.isSafeInteger(item.createdAt)) return undefined;
  return item as PendingTx;
}

/**
 * Decides whether the lock can be released. A transaction whose blockhash expired can no longer
 * land only once the finalized block height has passed lastValidBlockHeight; before that it may
 * still be processed, so the lock stays.
 */
export function classifyPending(state: SignatureState, finalizedHeight: number, pending: Pick<PendingTx, 'lastValidBlockHeight'>): PendingOutcome {
  if (state?.err) return 'failed';
  if (state?.confirmationStatus === 'confirmed' || state?.confirmationStatus === 'finalized') return 'confirmed';
  if (!state && finalizedHeight > pending.lastValidBlockHeight) return 'expired';
  return 'unknown';
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Used when sessionStorage is blocked, so the lock still holds within this page. */
const memory = new Map<string, string>();
const memoryStore: StorageLike = {
  getItem: key => memory.get(key) ?? null,
  setItem: (key, value) => { memory.set(key, value); },
  removeItem: key => { memory.delete(key); },
};

function storage(): StorageLike | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const store = window.sessionStorage;
    const probe = 'vaultguard:probe';
    store.setItem(probe, '1');
    store.removeItem(probe);
    return store;
  } catch { return memoryStore; }
}

/** Raw stored value; a string is stable between renders, which useSyncExternalStore needs. */
export function readPendingRaw(scope: PendingScope, store: StorageLike | undefined = storage()) {
  try { return store?.getItem(pendingKey(scope)) ?? null; }
  catch { return null; }
}

export function loadPending(scope: PendingScope, store: StorageLike | undefined = storage()) {
  try { return parsePending(store?.getItem(pendingKey(scope)) ?? null, scope); }
  catch { return undefined; }
}

export function savePending(item: PendingTx, store: StorageLike | undefined = storage()) {
  try { store?.setItem(pendingKey(item), JSON.stringify(item)); }
  catch { /* storage unavailable: the in-memory lock still applies for this page */ }
  notify();
}

export function clearPending(scope: PendingScope, store: StorageLike | undefined = storage()) {
  try { store?.removeItem(pendingKey(scope)); }
  catch { /* nothing stored */ }
  notify();
}

const EVENT = 'vaultguard:pending-changed';
function notify() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
}
export function onPendingChange(listener: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(EVENT, listener);
  window.addEventListener('storage', listener);
  return () => { window.removeEventListener(EVENT, listener); window.removeEventListener('storage', listener); };
}

/**
 * Process-wide guard against a second owner mutation starting before the first one has been
 * signed and recorded (double clicks, two chain screens). Released in a finally block.
 */
let mutationInFlight = false;
export function tryAcquireMutation() {
  if (mutationInFlight) return false;
  mutationInFlight = true;
  return true;
}
export function releaseMutation() {
  mutationInFlight = false;
}
