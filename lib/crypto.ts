// All crypto uses the browser's built-in WebCrypto. No third-party crypto code.
const te = new TextEncoder();
const td = new TextDecoder();
const AAD = te.encode('securevault:v1'); // binds ciphertext to this format/version

export const KDF_ITERATIONS = 600_000; // PBKDF2-SHA256 (OWASP 2023 recommendation)

export function b64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s);
}
export function unb64(s: string) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
export function randomBytes(n: number) {
  return crypto.getRandomValues(new Uint8Array(n));
}

// PIN -> AES-256 key. The key is non-extractable: JS can use it but never read it back out.
export async function deriveKey(pin: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const base = await crypto.subtle.importKey('raw', te.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

// A fresh random IV for every single encryption.
export async function encrypt(key: CryptoKey, plaintext: string) {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: AAD },
    key,
    te.encode(plaintext),
  );
  return { iv: b64(iv), ct: b64(ct) };
}

// AES-GCM is authenticated: a wrong PIN or tampered data makes this throw.
export async function decrypt(key: CryptoKey, iv: string, ct: string) {
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: unb64(iv), additionalData: AAD },
    key,
    unb64(ct),
  );
  return td.decode(pt);
}
