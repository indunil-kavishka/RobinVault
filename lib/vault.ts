import { KDF_ITERATIONS, b64, unb64, randomBytes, deriveKey, encrypt, decrypt } from './crypto';
import { storeGet, storeSet, storeRemove, CLOUD_KEY } from './storage';

export const MAX_ATTACH_BYTES = 200 * 1024;

export interface Attachment {
  name: string;
  size: number;
  content: string; // JSON text, stored inside the encrypted vault
}
export interface Item {
  id: string;
  title: string;
  username: string;
  secret: string; // password / key / anything sensitive
  attachments: Attachment[];
  updatedAt: number;
  deleted?: boolean; // "tombstone": lets a delete on one device reach the other devices
}
export interface Session {
  key: CryptoKey;
  salt: string;
  iterations: number;
}
// What is actually saved (locally and in the cloud): encrypted, useless without the PIN.
export interface Stored {
  v: 1;
  salt: string;
  iterations: number;
  iv: string;
  ct: string;
  updatedAt?: string;
}

const VAULT_KEY = 'vault';
const LOCK_KEY = 'lockstate';

export const newId = () => crypto.randomUUID();

// All vault writes/syncs run one after another, so they can never overwrite each other.
let chain: Promise<unknown> = Promise.resolve();
export function withVaultLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn);
  chain = run.catch(() => undefined);
  return run;
}

export async function hasVault(): Promise<boolean> {
  return !!(await storeGet<Stored>(VAULT_KEY));
}
export const getStored = () => storeGet<Stored>(VAULT_KEY);

export async function saveItems(s: Session, items: Item[]) {
  const { iv, ct } = await encrypt(s.key, JSON.stringify(items));
  const st: Stored = { v: 1, salt: s.salt, iterations: s.iterations, iv, ct, updatedAt: new Date().toISOString() };
  await storeSet(VAULT_KEY, st);
}

export async function decryptStored(key: CryptoKey, st: Stored): Promise<Item[]> {
  const items = JSON.parse(await decrypt(key, st.iv, st.ct));
  if (!Array.isArray(items)) throw new Error('Bad vault data');
  return items as Item[];
}

export async function createVault(pin: string): Promise<Session> {
  const salt = randomBytes(16);
  const key = await deriveKey(pin, salt, KDF_ITERATIONS);
  const s: Session = { key, salt: b64(salt), iterations: KDF_ITERATIONS };
  await saveItems(s, []);
  return s;
}

// ---- Merging two copies of the vault (this device + cloud) ----
const TOMBSTONE_MS = 30 * 24 * 3600 * 1000;
const byId = (a: Item, b: Item) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// For each item, the copy with the newer updatedAt wins. Old tombstones are dropped.
export function mergeItems(a: Item[], b: Item[]): Item[] {
  const map = new Map<string, Item>();
  for (const it of [...a, ...b]) {
    const cur = map.get(it.id);
    if (!cur || it.updatedAt > cur.updatedAt) map.set(it.id, it);
  }
  const now = Date.now();
  return [...map.values()]
    .filter((i) => !(i.deleted && now - i.updatedAt > TOMBSTONE_MS))
    .sort(byId);
}
export const sameItems = (a: Item[], b: Item[]) =>
  JSON.stringify([...a].sort(byId)) === JSON.stringify([...b].sort(byId));

// ---- Brute-force slowdown: after 3 wrong PINs, wait 5s, 10s, 20s ... up to 5 min ----
interface LockState { fails: number; until: number }

export async function lockoutRemaining(): Promise<number> {
  const s = await storeGet<LockState>(LOCK_KEY);
  return Math.max(0, Math.ceil(((s?.until ?? 0) - Date.now()) / 1000));
}
async function recordFailure() {
  const s = await storeGet<LockState>(LOCK_KEY);
  const fails = (s?.fails ?? 0) + 1;
  const delay = fails >= 3 ? Math.min(5 * 2 ** (fails - 3), 300) : 0;
  await storeSet(LOCK_KEY, { fails, until: Date.now() + delay * 1000 });
}
const clearFailures = () => storeRemove(LOCK_KEY);

export async function unlockVault(pin: string): Promise<{ session: Session; items: Item[] }> {
  if ((await lockoutRemaining()) > 0) throw new Error('Too many attempts. Please wait.');
  const st = await getStored();
  if (!st) throw new Error('No vault found.');
  const key = await deriveKey(pin, unb64(st.salt), st.iterations);
  try {
    const items = await decryptStored(key, st);
    await clearFailures();
    return { session: { key, salt: st.salt, iterations: st.iterations }, items };
  } catch {
    await recordFailure();
    throw new Error('Wrong PIN.');
  }
}

export async function eraseVault() {
  await storeRemove(VAULT_KEY, LOCK_KEY, CLOUD_KEY);
}

// Backup = the encrypted blob exactly as stored. Useless without the PIN.
export async function exportBackup() {
  const st = await getStored();
  const blob = new Blob([JSON.stringify(st, null, 2)], { type: 'application/json' });
  downloadBlob(blob, 'robinvault-backup.json');
}

// Restore: a backup/cloud blob (as text) + the PIN it was made with.
// Nothing is stored unless the PIN is correct.
export async function restoreBackup(text: string, pin: string): Promise<{ session: Session; items: Item[] }> {
  const invalid = new Error('This is not a valid RobinVault backup.');
  let st: Stored;
  try { st = JSON.parse(text); } catch { throw invalid; }
  if (!st || st.v !== 1 || !st.salt || !st.iv || !st.ct) throw invalid;
  if (!Number.isInteger(st.iterations) || st.iterations < 100_000 || st.iterations > 5_000_000) throw invalid;

  const key = await deriveKey(pin, unb64(st.salt), st.iterations);
  let items: Item[];
  try {
    items = await decryptStored(key, st);
  } catch {
    throw new Error('Wrong PIN for this backup, or the data is damaged.');
  }
  const clean: Stored = { v: 1, salt: st.salt, iterations: st.iterations, iv: st.iv, ct: st.ct, updatedAt: st.updatedAt };
  await storeSet(VAULT_KEY, clean);
  await clearFailures();
  return { session: { key, salt: st.salt, iterations: st.iterations }, items };
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
