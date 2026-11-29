// Talks to Firebase over plain REST (no Firebase SDK = small, easy to audit).
// Only two things ever leave the device: the account email/password (to Firebase Auth)
// and the ENCRYPTED vault blob (to Firestore). The PIN never leaves the device.
import { FIREBASE } from './firebase-config';
import type { Stored } from './vault';

const AUTH = 'https://identitytoolkit.googleapis.com/v1';
const TOKEN = 'https://securetoken.googleapis.com/v1/token';
const FS = 'https://firestore.googleapis.com/v1';

export interface AuthSession {
  uid: string;
  email: string;
  refreshToken: string;
  idToken: string; // kept in memory only
  expiresAt: number;
}
export interface RemoteVault {
  st: Stored;
  updateTime: string;
}
export class ConflictError extends Error {}

function friendly(code: string): string {
  const c = code.split(' ')[0];
  const map: Record<string, string> = {
    EMAIL_EXISTS: 'An account with this email already exists. Sign in instead.',
    INVALID_LOGIN_CREDENTIALS: 'Wrong email or password.',
    INVALID_PASSWORD: 'Wrong email or password.',
    EMAIL_NOT_FOUND: 'Wrong email or password.',
    INVALID_EMAIL: 'That email address is not valid.',
    MISSING_PASSWORD: 'Enter your password.',
    WEAK_PASSWORD: 'That password is too weak. Use at least 10 characters.',
    TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many attempts. Try again later.',
    OPERATION_NOT_ALLOWED: 'Email/password sign-in is not enabled in your Firebase project.',
    USER_DISABLED: 'This account has been disabled.',
    TOKEN_EXPIRED: 'Session expired. Please sign in again.',
    INVALID_REFRESH_TOKEN: 'Session expired. Please sign in again.',
    USER_NOT_FOUND: 'Session expired. Please sign in again.',
    API_KEY_INVALID: 'The Firebase API key is wrong. Check lib/firebase-config.ts.',
  };
  return map[c] ?? `Something went wrong (${c}).`;
}

async function http(url: string, init: RequestInit = {}): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } catch {
    throw new Error('Cannot reach the server. Check your internet connection.');
  } finally {
    clearTimeout(timer);
  }
}

async function authPost(path: string, body: unknown) {
  const r = await http(`${AUTH}/${path}?key=${encodeURIComponent(FIREBASE.apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(friendly(String(j?.error?.message ?? 'UNKNOWN')));
  return j;
}

const toSession = (j: any): AuthSession => ({
  uid: j.localId,
  email: j.email,
  refreshToken: j.refreshToken,
  idToken: j.idToken,
  expiresAt: Date.now() + Number(j.expiresIn) * 1000,
});

export const signUp = async (email: string, password: string) =>
  toSession(await authPost('accounts:signUp', { email, password, returnSecureToken: true }));

export const signIn = async (email: string, password: string) =>
  toSession(await authPost('accounts:signInWithPassword', { email, password, returnSecureToken: true }));

export async function sendPasswordReset(email: string) {
  await authPost('accounts:sendOobCode', { requestType: 'PASSWORD_RESET', email });
}

export async function refreshSession(refreshToken: string, email: string): Promise<AuthSession> {
  const r = await http(`${TOKEN}?key=${encodeURIComponent(FIREBASE.apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(friendly(String(j?.error?.message ?? 'TOKEN_EXPIRED')));
  return {
    uid: j.user_id,
    email,
    refreshToken: j.refresh_token,
    idToken: j.id_token,
    expiresAt: Date.now() + Number(j.expires_in) * 1000,
  };
}

// ---------- Firestore: one document per user, vaults/{uid} ----------
const docUrl = (uid: string) =>
  `${FS}/projects/${encodeURIComponent(FIREBASE.projectId)}/databases/(default)/documents/vaults/${encodeURIComponent(uid)}`;
const bearer = (s: AuthSession) => ({ Authorization: `Bearer ${s.idToken}` });

async function fsError(r: Response): Promise<Error> {
  const j = await r.json().catch(() => ({}));
  const status = String(j?.error?.status ?? '');
  const msg = String(j?.error?.message ?? '');
  if (r.status === 409 || r.status === 412 || ['ABORTED', 'ALREADY_EXISTS', 'FAILED_PRECONDITION'].includes(status)) {
    return new ConflictError('The cloud copy changed.');
  }
  if (r.status === 401) return new Error('Session expired. Please sign in again.');
  if (r.status === 403) return new Error('Permission denied. Check your Firestore rules.');
  if (r.status === 404) return new Error('Firestore database not found. Create it in the Firebase console.');
  return new Error(`Cloud error (${status || r.status}).`);
}

export async function fetchVault(s: AuthSession): Promise<RemoteVault | null> {
  const r = await http(docUrl(s.uid), { headers: bearer(s) });
  if (r.status === 404) {
    const j = await r.clone().json().catch(() => ({}));
    const msg = String(j?.error?.message ?? '');
    // A missing DOCUMENT is normal (no vault uploaded yet). A missing DATABASE is a setup error.
    if (/database/i.test(msg) && !/document/i.test(msg)) throw await fsError(r);
    return null;
  }
  if (!r.ok) throw await fsError(r);
  const d = await r.json();
  const f = d.fields ?? {};
  const st: Stored = {
    v: 1,
    salt: f.salt?.stringValue,
    iterations: Number(f.iterations?.integerValue),
    iv: f.iv?.stringValue,
    ct: f.ct?.stringValue,
    updatedAt: f.updatedAt?.timestampValue,
  };
  if (!st.salt || !st.iv || !st.ct || !Number.isFinite(st.iterations)) {
    throw new Error('The cloud vault data is damaged.');
  }
  return { st, updateTime: String(d.updateTime) };
}

export type Precondition = { updateTime: string } | { exists: false } | null;

// Writes the encrypted blob. With a precondition, Firestore refuses the write if someone
// else changed the document meanwhile (ConflictError) so one device cannot silently overwrite another.
export async function pushVault(s: AuthSession, st: Stored, pre: Precondition): Promise<string> {
  const params = new URLSearchParams();
  if (pre && 'updateTime' in pre) params.set('currentDocument.updateTime', pre.updateTime);
  if (pre && 'exists' in pre) params.set('currentDocument.exists', 'false');
  const qs = params.toString();
  const body = {
    fields: {
      v: { integerValue: '1' },
      salt: { stringValue: st.salt },
      iterations: { integerValue: String(st.iterations) },
      iv: { stringValue: st.iv },
      ct: { stringValue: st.ct },
      updatedAt: { timestampValue: st.updatedAt ?? new Date().toISOString() },
    },
  };
  const r = await http(docUrl(s.uid) + (qs ? `?${qs}` : ''), {
    method: 'PATCH',
    headers: { ...bearer(s), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw await fsError(r);
  const d = await r.json();
  return String(d.updateTime);
}
