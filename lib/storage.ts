// One tiny storage layer so the SAME code runs in the Chrome extension
// (chrome.storage.local) and in the phone PWA (localStorage).

interface ChromeArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}
const g = globalThis as any;
const area: ChromeArea | undefined = g.chrome?.storage?.local;

export const isExtension = !!area;
export const CLOUD_KEY = 'cloud';
const PREFIX = 'robinvault:';

export async function storeGet<T>(key: string): Promise<T | undefined> {
  if (area) return (await area.get(key))[key] as T | undefined;
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw === null ? undefined : (JSON.parse(raw) as T);
  } catch {
    return undefined;
  }
}

export async function storeSet(key: string, value: unknown): Promise<void> {
  if (area) return area.set({ [key]: value });
  localStorage.setItem(PREFIX + key, JSON.stringify(value));
}

export async function storeRemove(...keys: string[]): Promise<void> {
  if (area) return area.remove(keys);
  keys.forEach((k) => localStorage.removeItem(PREFIX + k));
}

// Extension only: open this same page in a full browser tab (file pickers close popups).
export function openInTab() {
  if (!isExtension) return;
  g.chrome.tabs.create({ url: g.chrome.runtime.getURL('/popup.html?tab=1') });
}
