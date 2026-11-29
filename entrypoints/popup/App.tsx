import { useEffect, useMemo, useState } from 'react';
import type { FormEvent, ChangeEvent } from 'react';
import {
  Item, Session, Attachment, MAX_ATTACH_BYTES,
  createVault, hasVault, unlockVault, saveItems, lockoutRemaining, withVaultLock, mergeItems,
  exportBackup, eraseVault, downloadBlob, newId, restoreBackup,
} from '../../lib/vault';
import {
  CloudSaved, PendingRestore, loadCloud, cloudSignIn, cloudSignOut, syncNow,
  cloudRestoreStart, cloudRestoreFinish,
} from '../../lib/cloud';
import { sendPasswordReset } from '../../lib/firebase';
import { firebaseConfigured } from '../../lib/firebase-config';
import { isExtension, openInTab } from '../../lib/storage';

const IDLE_MS = 60_000; // auto-lock after 60s without interaction
const CLIP_CLEAR_MS = 20_000; // try to wipe the clipboard 20s after a copy

async function copy(text: string) {
  await navigator.clipboard.writeText(text);
  setTimeout(() => navigator.clipboard.writeText('').catch(() => {}), CLIP_CLEAR_MS);
}

function generate(len = 20) {
  const cs = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%^&*-_=+';
  const max = 256 - (256 % cs.length); // rejection sampling, no modulo bias
  const out: string[] = [];
  while (out.length < len) {
    for (const x of crypto.getRandomValues(new Uint8Array(len))) {
      if (x < max && out.length < len) out.push(cs[x % cs.length]);
    }
  }
  return out.join('');
}

type Phase = 'loading' | 'setup' | 'locked' | 'open';
type Screen =
  | { name: 'list' }
  | { name: 'view'; id: string }
  | { name: 'edit'; item?: Item }
  | { name: 'cloud' };

export default function App() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [session, setSession] = useState<Session | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [screen, setScreen] = useState<Screen>({ name: 'list' });
  const [cloud, setCloud] = useState<CloudSaved | undefined>();
  const [syncMsg, setSyncMsg] = useState('');
  // Phone/PWA always uses the roomy layout; the extension popup is compact.
  const inTab = !isExtension || new URLSearchParams(location.search).has('tab');

  useEffect(() => {
    hasVault().then((e) => setPhase(e ? 'locked' : 'setup'));
    loadCloud().then(setCloud);
  }, []);

  const lock = () => {
    setSession(null); // the key only ever lives in this component's memory
    setItems([]);
    setScreen({ name: 'list' });
    setSyncMsg('');
    setPhase('locked');
  };

  // Idle auto-lock
  useEffect(() => {
    if (phase !== 'open') return;
    let t = setTimeout(lock, IDLE_MS);
    const reset = () => { clearTimeout(t); t = setTimeout(lock, IDLE_MS); };
    const evs = ['mousemove', 'keydown', 'click', 'touchstart'];
    evs.forEach((e) => window.addEventListener(e, reset));
    return () => { clearTimeout(t); evs.forEach((e) => window.removeEventListener(e, reset)); };
  }, [phase]);

  async function runSync(sess: Session, overwrite = false) {
    setSyncMsg('Syncing…');
    try {
      const merged = await syncNow(sess, overwrite);
      // merge (never replace) so an edit made while syncing is not lost
      setItems((prev) => mergeItems(prev, merged));
      setCloud(await loadCloud());
      setSyncMsg('Synced ' + new Date().toLocaleTimeString());
    } catch (e) {
      setSyncMsg((e as Error).message);
    }
  }

  async function persist(next: Item[]) {
    await withVaultLock(() => saveItems(session!, next));
    setItems(next);
    if (cloud) void runSync(session!);
  }

  const visible = useMemo(() => items.filter((i) => !i.deleted), [items]);
  const viewItem = screen.name === 'view' ? items.find((i) => i.id === screen.id && !i.deleted) : undefined;

  if (phase === 'loading') return <div className={inTab ? 'wrap tab' : 'wrap'} />;

  return (
    <div className={inTab ? 'wrap tab' : 'wrap'}>
      {phase === 'setup' && (
        <Setup
          inTab={inTab}
          onCreate={async (pin) => { setSession(await createVault(pin)); setItems([]); setPhase('open'); }}
          onRestore={async (text, pin) => {
            const r = await restoreBackup(text, pin);
            setSession(r.session); setItems(r.items); setPhase('open');
          }}
          onCloudLinked={(saved) => setCloud(saved)}
        />
      )}
      {phase === 'locked' && (
        <Lock
          onUnlock={async (pin) => {
            const r = await unlockVault(pin);
            setSession(r.session); setItems(r.items); setPhase('open');
            if (await loadCloud()) void runSync(r.session);
          }}
          onErase={async () => { await eraseVault(); setCloud(undefined); setPhase('setup'); }}
        />
      )}
      {phase === 'open' && (screen.name === 'list' || (screen.name === 'view' && !viewItem)) && (
        <List items={visible} inTab={inTab} cloudEmail={cloud?.email} syncMsg={syncMsg} onLock={lock}
          onAdd={() => setScreen({ name: 'edit' })}
          onCloud={() => setScreen({ name: 'cloud' })}
          onOpen={(id) => setScreen({ name: 'view', id })} />
      )}
      {phase === 'open' && screen.name === 'view' && viewItem && (
        <View item={viewItem}
          onBack={() => setScreen({ name: 'list' })}
          onEdit={(item) => setScreen({ name: 'edit', item })}
          onDelete={async (id) => {
            // Mark as deleted (and wipe its contents) so the delete also reaches your other devices.
            await persist(items.map((i) => i.id === id
              ? { ...i, deleted: true, title: '', username: '', secret: '', attachments: [], updatedAt: Date.now() }
              : i));
            setScreen({ name: 'list' });
          }} />
      )}
      {phase === 'open' && screen.name === 'edit' && (
        <Edit item={screen.item}
          onCancel={() => setScreen(screen.item ? { name: 'view', id: screen.item.id } : { name: 'list' })}
          onSave={async (it) => {
            const next = items.some((i) => i.id === it.id) ? items.map((i) => (i.id === it.id ? it : i)) : [...items, it];
            await persist(next);
            setScreen({ name: 'view', id: it.id });
          }} />
      )}
      {phase === 'open' && screen.name === 'cloud' && session && (
        <Cloud cloud={cloud} syncMsg={syncMsg}
          onBack={() => setScreen({ name: 'list' })}
          onSignedIn={async (saved) => { setCloud(saved); await runSync(session); }}
          onSignOut={async () => { await cloudSignOut(); setCloud(undefined); setSyncMsg(''); }}
          onSync={() => runSync(session)}
          onOverwrite={() => runSync(session, true)} />
      )}
    </div>
  );
}

function Setup({ inTab, onCreate, onRestore, onCloudLinked }: {
  inTab: boolean;
  onCreate: (pin: string) => Promise<void>;
  onRestore: (text: string, pin: string) => Promise<void>;
  onCloudLinked: (saved: CloudSaved) => void;
}) {
  const [mode, setMode] = useState<'create' | 'restore' | 'cloud'>('create');
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pending, setPending] = useState<PendingRestore | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const weak = /^\d+$/.test(a) && a.length < 8;

  const go = (m: 'create' | 'restore' | 'cloud') => {
    setMode(m); setErr(''); setA(''); setB(''); setPw(''); setPending(null);
  };

  async function create(e: FormEvent) {
    e.preventDefault();
    if (a.length < 6) return setErr('Use at least 6 characters.');
    if (a !== b) return setErr("The two entries don't match.");
    setBusy(true);
    await onCreate(a);
  }

  async function restore(e: FormEvent) {
    e.preventDefault();
    if (!file) return setErr('Choose your backup file first.');
    if (file.size > 10 * 1024 * 1024) return setErr('That file is too large to be a backup.');
    if (!a) return setErr('Enter the PIN that backup was made with.');
    setBusy(true);
    setErr('');
    try {
      await onRestore(await file.text(), a);
    } catch (x) {
      setErr((x as Error).message);
      setBusy(false);
    }
  }

  // Step 1 of restoring from the cloud: sign in and download the encrypted vault.
  async function cloudSignInStep(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      setPending(await cloudRestoreStart(email, pw));
      setPw('');
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }
  // Step 2: the PIN decrypts it on this device.
  async function cloudPinStep(e: FormEvent) {
    e.preventDefault();
    if (!pending || !a) return setErr('Enter your vault PIN.');
    setBusy(true); setErr('');
    try {
      await onRestore(pending.text, a);
      onCloudLinked(await cloudRestoreFinish(pending));
    } catch (x) {
      setErr((x as Error).message);
      setBusy(false);
    }
  }

  if (mode === 'cloud') {
    if (!pending) {
      return (
        <form onSubmit={cloudSignInStep} className="center">
          <h1>Restore from cloud</h1>
          <p className="muted">Sign in to the account you synced with. Your vault downloads encrypted; it opens with your PIN.</p>
          {!firebaseConfigured() && <p className="err">Cloud is not set up yet (lib/firebase-config.ts).</p>}
          <input type="email" autoFocus autoComplete="username" placeholder="Account email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <input type="password" autoComplete="current-password" placeholder="Account password" value={pw} onChange={(e) => setPw(e.target.value)} />
          {err && <p className="err">{err}</p>}
          <button className="primary" disabled={busy || !firebaseConfigured()}>{busy ? 'Signing in…' : 'Sign in'}</button>
          <button type="button" className="link" onClick={() => go('create')}>← Back</button>
        </form>
      );
    }
    return (
      <form onSubmit={cloudPinStep} className="center">
        <h1>Enter your vault PIN</h1>
        <p className="muted">This is the PIN you chose when you created the vault (not the account password).</p>
        <input type="password" autoFocus placeholder="Vault PIN" value={a} onChange={(e) => setA(e.target.value)} />
        {err && <p className="err">{err}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Opening…' : 'Open vault'}</button>
        <button type="button" className="link" onClick={() => go('cloud')}>← Use another account</button>
      </form>
    );
  }

  if (mode === 'restore') {
    return (
      <form onSubmit={restore} className="center">
        <h1>Restore backup</h1>
        <p className="muted">Choose your robinvault-backup.json and enter the PIN it was made with.</p>
        {!inTab && (
          <p className="warn">
            Chrome may close this popup when the file picker opens.{' '}
            <button type="button" className="link" onClick={openInTab}>Open in a tab first</button>
          </p>
        )}
        <input type="file" accept=".json,application/json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <input type="password" placeholder="PIN of that backup" value={a} onChange={(e) => setA(e.target.value)} />
        {err && <p className="err">{err}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Restoring…' : 'Restore'}</button>
        <button type="button" className="link" onClick={() => go('create')}>← Back</button>
      </form>
    );
  }

  return (
    <form onSubmit={create} className="center">
      <h1>RobinVault</h1>
      <p className="muted">Create a PIN. It encrypts everything and is asked every time you open this.</p>
      <input type="password" autoFocus placeholder="PIN or passphrase" value={a} onChange={(e) => setA(e.target.value)} />
      <input type="password" placeholder="Repeat" value={b} onChange={(e) => setB(e.target.value)} />
      {weak && <p className="warn">Digits-only PINs under 8 are easier to guess. A longer PIN or a few words is safer.</p>}
      <p className="warn">If you forget it, nobody can recover your data. There is no reset.</p>
      {err && <p className="err">{err}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Creating…' : 'Create vault'}</button>
      <button type="button" className="link" onClick={() => go('cloud')}>Restore from cloud (sign in)</button>
      <button type="button" className="link" onClick={() => go('restore')}>Restore from backup file</button>
    </form>
  );
}

function Lock({ onUnlock, onErase }: { onUnlock: (pin: string) => Promise<void>; onErase: () => Promise<void> }) {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => { lockoutRemaining().then(setWait); }, []);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setInterval(() => setWait((w) => Math.max(0, w - 1)), 1000);
    return () => clearInterval(t);
  }, [wait > 0]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (wait > 0 || !pin) return;
    setBusy(true); setErr('');
    try { await onUnlock(pin); }
    catch (x) { setErr((x as Error).message); setWait(await lockoutRemaining()); setPin(''); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="center">
      <h1>🔒 RobinVault</h1>
      <input type="password" autoFocus placeholder="Enter PIN" value={pin} onChange={(e) => setPin(e.target.value)} />
      {err && <p className="err">{err}</p>}
      {wait > 0 && <p className="warn">Locked for {wait}s after too many wrong tries.</p>}
      <button className="primary" disabled={busy || wait > 0}>{busy ? 'Unlocking…' : 'Unlock'}</button>
      <button type="button" className="link danger"
        onClick={() => { if (confirm('Erase the whole vault on this device? This cannot be undone.')) onErase(); }}>
        Forgot PIN? Erase vault
      </button>
    </form>
  );
}

function List({ items, inTab, cloudEmail, syncMsg, onLock, onAdd, onCloud, onOpen }: {
  items: Item[]; inTab: boolean; cloudEmail?: string; syncMsg: string;
  onLock: () => void; onAdd: () => void; onCloud: () => void; onOpen: (id: string) => void;
}) {
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return items
      .filter((i) => !s || i.title.toLowerCase().includes(s) || i.username.toLowerCase().includes(s))
      .sort((x, y) => x.title.localeCompare(y.title));
  }, [items, q]);
  const colour = (t: string) => 'c' + ((t.codePointAt(0) ?? 0) % 6);
  return (
    <>
      <div className="bar">
        <button className="link" onClick={onLock}>🔒 Lock</button>
        <span>
          <button className="link" onClick={onCloud}>{cloudEmail ? '☁ Sync' : '☁ Sign in'}</button>
          <button className="link plus" aria-label="Add item" onClick={onAdd}>+</button>
        </span>
      </div>
      <h1 className="big">RobinVault</h1>
      <input placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="group">
        {shown.map((i) => (
          <li key={i.id} onClick={() => onOpen(i.id)}>
            <span className={`ico ${colour(i.title)}`}>{(i.title.trim()[0] ?? '?').toUpperCase()}</span>
            <span className="txt">
              <b>{i.title}</b>
              <span className="muted">{i.username || 'No username'}{i.attachments.length ? ` · 📎${i.attachments.length}` : ''}</span>
            </span>
            <span className="chev">›</span>
          </li>
        ))}
        {!shown.length && <li className="muted empty">{items.length ? 'No matches.' : 'Nothing saved yet. Tap + to add your first item.'}</li>}
      </ul>
      {cloudEmail && <p className="note">{cloudEmail}</p>}
      {cloudEmail && syncMsg && <p className="muted status">{syncMsg}</p>}
      <footer>
        <button className="link" onClick={exportBackup}>Export encrypted backup</button>
        {!inTab && <button className="link" onClick={openInTab}>Open in tab</button>}
      </footer>
    </>
  );
}

function Cloud({ cloud, syncMsg, onBack, onSignedIn, onSignOut, onSync, onOverwrite }: {
  cloud?: CloudSaved; syncMsg: string; onBack: () => void;
  onSignedIn: (saved: CloudSaved) => Promise<void>;
  onSignOut: () => Promise<void>; onSync: () => Promise<void>; onOverwrite: () => Promise<void>;
}) {
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(create: boolean) {
    setBusy(true); setErr(''); setInfo('');
    try {
      const saved = await cloudSignIn(email, pw, create);
      setPw('');
      await onSignedIn(saved);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function forgot() {
    setErr(''); setInfo('');
    if (!email.trim()) return setErr('Type your email first.');
    try { await sendPasswordReset(email.trim()); setInfo('If that account exists, a reset email is on its way.'); }
    catch (x) { setErr((x as Error).message); }
  }

  return (
    <>
      <header>
        <button className="link" onClick={onBack}>← Back</button>
      </header>
      <h2>Cloud sync</h2>
      <p className="muted">
        Only your <b>encrypted</b> vault is uploaded. Your PIN never leaves this device, so the cloud cannot read your passwords.
        The account password is separate from your PIN.
      </p>
      {!firebaseConfigured() && <p className="err">Cloud is not set up yet: add your Firebase keys in lib/firebase-config.ts.</p>}

      {!cloud ? (
        <form onSubmit={(e) => { e.preventDefault(); void submit(false); }}>
          <input type="email" autoComplete="username" placeholder="Account email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <input type="password" autoComplete="current-password" placeholder="Account password (10+ characters)" value={pw} onChange={(e) => setPw(e.target.value)} />
          {err && <p className="err">{err}</p>}
          {info && <p className="muted">{info}</p>}
          <button className="primary" disabled={busy || !firebaseConfigured()}>{busy ? 'Please wait…' : 'Sign in'}</button>
          <p className="muted">First time using Cloud Sync? Tap <b>Create a new account</b> below to register.</p>
          <button type="button" className="link" disabled={busy || !firebaseConfigured()} onClick={() => submit(true)}>Create a new account</button>
          <button type="button" className="link" onClick={forgot}>Forgot account password?</button>
        </form>
      ) : (
        <>
          <div className="field">
            <label>Signed in as</label>
            <div>{cloud.email}</div>
            <div className="muted">
              {cloud.lastSync ? `Last synced ${new Date(cloud.lastSync).toLocaleString()}` : 'Not synced yet'}
            </div>
          </div>
          {syncMsg && <p className="muted status">{syncMsg}</p>}
          <button className="primary" onClick={() => void onSync()}>Sync now</button>
          <button className="link" onClick={() => void onSignOut()}>Sign out (keeps this device's vault)</button>
          <details>
            <summary className="muted">Advanced</summary>
            <button className="link danger"
              onClick={() => { if (confirm("Replace the cloud copy with THIS device's vault? Changes only in the cloud will be lost.")) void onOverwrite(); }}>
              Replace cloud copy with this device
            </button>
          </details>
        </>
      )}
    </>
  );
}

function View({ item, onBack, onEdit, onDelete }: {
  item: Item; onBack: () => void; onEdit: (i: Item) => void; onDelete: (id: string) => void;
}) {
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState('');
  const doCopy = async (what: string, text: string) => { await copy(text); setCopied(what); setTimeout(() => setCopied(''), 1500); };
  return (
    <>
      <header>
        <button className="link" onClick={onBack}>← Back</button>
        <button className="link" onClick={() => onEdit(item)}>Edit</button>
      </header>
      <h2>{item.title}</h2>
      {item.username && (
        <div className="field">
          <label>Username</label>
          <div className="row"><span>{item.username}</span>
            <button className="link" onClick={() => doCopy('u', item.username)}>{copied === 'u' ? 'Copied' : 'Copy'}</button></div>
        </div>
      )}
      <div className="field">
        <label>Secret</label>
        <div className="row">
          <span className="mono">{show ? item.secret : '•'.repeat(Math.min(item.secret.length, 16))}</span>
          <span>
            <button className="link" onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button>
            <button className="link" onClick={() => doCopy('s', item.secret)}>{copied === 's' ? 'Copied' : 'Copy'}</button>
          </span>
        </div>
      </div>
      {item.attachments.length > 0 && (
        <div className="field">
          <label>Attachments</label>
          {item.attachments.map((a, i) => (
            <div className="row" key={i}>
              <span>📎 {a.name} <span className="muted">({Math.ceil(a.size / 1024)} KB)</span></span>
              <button className="link" onClick={() => downloadBlob(new Blob([a.content], { type: 'application/json' }), a.name)}>Download</button>
            </div>
          ))}
        </div>
      )}
      <button className="link danger" onClick={() => { if (confirm('Delete this item?')) onDelete(item.id); }}>Delete item</button>
    </>
  );
}

function Edit({ item, onCancel, onSave }: { item?: Item; onCancel: () => void; onSave: (i: Item) => Promise<void> }) {
  const [title, setTitle] = useState(item?.title ?? '');
  const [username, setUsername] = useState(item?.username ?? '');
  const [secret, setSecret] = useState(item?.secret ?? '');
  const [atts, setAtts] = useState<Attachment[]>(item?.attachments ?? []);
  const [show, setShow] = useState(false);
  const [err, setErr] = useState('');

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > MAX_ATTACH_BYTES) return setErr('File too large (max 200 KB).');
    const text = await f.text();
    try { JSON.parse(text); } catch { return setErr('That file is not valid JSON.'); }
    setErr('');
    setAtts((a) => [...a, { name: f.name, size: f.size, content: text }]);
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return setErr('Title is required.');
    await onSave({ id: item?.id ?? newId(), title: title.trim(), username: username.trim(), secret, attachments: atts, updatedAt: Date.now() });
  }
  return (
    <form onSubmit={save}>
      <header>
        <button type="button" className="link" onClick={onCancel}>Cancel</button>
        <button className="link bold">Save</button>
      </header>
      <h2>{item ? 'Edit item' : 'New item'}</h2>
      <input autoFocus placeholder="Title (e.g. Gmail)" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
      <input placeholder="Username / email (optional)" value={username} onChange={(e) => setUsername(e.target.value)} />
      <div className="row">
        <input type={show ? 'text' : 'password'} placeholder="Password / secret" value={secret} onChange={(e) => setSecret(e.target.value)} />
        <button type="button" className="link" onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button>
      </div>
      <button type="button" className="link" onClick={() => { setSecret(generate()); setShow(true); }}>Generate strong password</button>
      <label className="muted">Attach JSON file</label>
      <input type="file" accept=".json,application/json" onChange={onFile} />
      {atts.map((a, i) => (
        <div className="row" key={i}>
          <span>📎 {a.name}</span>
          <button type="button" className="link danger" onClick={() => setAtts(atts.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      {err && <p className="err">{err}</p>}
    </form>
  );
}
