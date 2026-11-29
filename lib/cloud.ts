// Cloud sync logic: sign in, merge this device's vault with the cloud copy, upload.
import { storeGet, storeSet, storeRemove, CLOUD_KEY } from './storage';
import {
  AuthSession, ConflictError, signIn, signUp, refreshSession, fetchVault, pushVault,
} from './firebase';
import {
  Session, Item, getStored, saveItems, decryptStored, mergeItems, sameItems, withVaultLock,
} from './vault';

// Saved on this device. The refresh token only lets this device ask Firebase for access;
// the vault in the cloud is still encrypted with your PIN.
export interface CloudSaved {
  uid: string;
  email: string;
  refreshToken: string;
  lastUpdateTime?: string; // cloud document version we last synced with
  lastSync?: string;
}

let live: AuthSession | null = null; // short-lived access token, memory only

export const loadCloud = () => storeGet<CloudSaved>(CLOUD_KEY);

export async function cloudSignIn(email: string, password: string, create: boolean): Promise<CloudSaved> {
  const addr = email.trim().toLowerCase();
  if (!addr || !password) throw new Error('Enter your email and password.');
  if (create && password.length < 10) throw new Error('Use at least 10 characters for the account password.');
  live = create ? await signUp(addr, password) : await signIn(addr, password);
  const saved: CloudSaved = { uid: live.uid, email: live.email, refreshToken: live.refreshToken };
  await storeSet(CLOUD_KEY, saved);
  return saved;
}

export async function cloudSignOut() {
  live = null;
  await storeRemove(CLOUD_KEY);
}

async function liveSession(saved: CloudSaved): Promise<AuthSession> {
  if (live && live.uid === saved.uid && live.expiresAt - Date.now() > 60_000) return live;
  live = await refreshSession(saved.refreshToken, saved.email);
  if (live.refreshToken !== saved.refreshToken) {
    saved.refreshToken = live.refreshToken;
    await storeSet(CLOUD_KEY, saved);
  }
  return live;
}

const DIFFERENT_VAULT =
  'The cloud already holds a different vault (made with a different PIN or on another device). ' +
  'On a new device use "Restore from cloud". Or replace the cloud copy with this device (Advanced).';

// Pull -> merge -> push. Returns the merged items.
// `overwrite` = replace the cloud copy with this device's vault (ignores what is in the cloud).
export function syncNow(session: Session, overwrite = false): Promise<Item[]> {
  return withVaultLock(async () => {
    const saved = await loadCloud();
    if (!saved) throw new Error('Not signed in.');
    const auth = await liveSession(saved);

    const st0 = await getStored();
    if (!st0) throw new Error('No local vault.');
    let local = await decryptStored(session.key, st0);

    for (let attempt = 0; attempt < 3; attempt++) {
      const remote = await fetchVault(auth);
      let merged = local;
      let remoteItems: Item[] | null = null;

      if (remote && !overwrite) {
        if (remote.st.salt !== session.salt) throw new Error(DIFFERENT_VAULT);
        try {
          remoteItems = await decryptStored(session.key, remote.st);
        } catch {
          throw new Error(DIFFERENT_VAULT);
        }
        merged = mergeItems(local, remoteItems);
      }

      // New things came from the cloud: save them on this device too.
      if (!sameItems(merged, local)) await saveItems(session, merged);

      const needPush = !remote || overwrite || !remoteItems || !sameItems(merged, remoteItems);
      if (needPush) {
        const st = await getStored();
        if (!st) throw new Error('No local vault.');
        try {
          saved.lastUpdateTime = await pushVault(
            auth, st, overwrite ? null : remote ? { updateTime: remote.updateTime } : { exists: false },
          );
        } catch (e) {
          if (e instanceof ConflictError) { local = merged; continue; } // someone wrote meanwhile: retry
          throw e;
        }
      } else if (remote) {
        saved.lastUpdateTime = remote.updateTime;
      }

      saved.lastSync = new Date().toISOString();
      await storeSet(CLOUD_KEY, saved);
      return merged;
    }
    throw new Error('Could not sync: the cloud copy kept changing. Try again.');
  });
}

// ---- New device: sign in, download the encrypted vault, then the caller asks for the PIN ----
export interface PendingRestore {
  text: string; // the encrypted blob as JSON text
  updateTime: string;
  saved: CloudSaved;
}

export async function cloudRestoreStart(email: string, password: string): Promise<PendingRestore> {
  const saved = await cloudSignIn(email, password, false);
  await storeRemove(CLOUD_KEY); // only keep the sign-in once the restore really succeeds
  const auth = await liveSession(saved);
  const remote = await fetchVault(auth);
  if (!remote) {
    live = null;
    throw new Error('This account has no cloud vault yet. On your main device: open RobinVault, tap the cloud button and sign in to upload it.');
  }
  return { text: JSON.stringify(remote.st), updateTime: remote.updateTime, saved };
}

export async function cloudRestoreFinish(p: PendingRestore): Promise<CloudSaved> {
  const saved: CloudSaved = { ...p.saved, lastUpdateTime: p.updateTime, lastSync: new Date().toISOString() };
  await storeSet(CLOUD_KEY, saved);
  return saved;
}
