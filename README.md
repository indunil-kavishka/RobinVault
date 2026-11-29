<p align="center">
  <img src="docs/banner.png" alt="RobinVault" width="100%">
</p>

<p align="center">
  <b>Zero-knowledge password manager</b> as a Chrome extension and a phone app (PWA).<br>
  Your PIN encrypts everything on your device. The cloud only ever sees ciphertext.
</p>

<p align="center">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white">
  <img alt="React" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black">
  <img alt="WXT" src="https://img.shields.io/badge/WXT-extension%20framework-0A84FF">
  <img alt="Firebase" src="https://img.shields.io/badge/Firebase-Auth%20%2B%20Firestore-FFCA28?logo=firebase&logoColor=black">
  <img alt="PWA" src="https://img.shields.io/badge/PWA-installable-5A0FC8?logo=pwa&logoColor=white">
  <img alt="Encryption" src="https://img.shields.io/badge/AES--256--GCM-WebCrypto-2EA44F">
</p>

---

## ✨ Features

| | |
|---|---|
| 🔒 **PIN lock on every open** | The vault is locked each time the popup or app opens. Wrong PINs are slowed down (5 s, 10 s, 20 s … up to 5 min). |
| 🗝️ **Items** | Title, username, secret, and attached JSON files (validated, up to 200 KB each), all inside the encrypted vault. |
| 🎲 **Password generator** | 20 random characters from the browser's secure random source (no modulo bias). |
| 🔎 **Search, copy, show/hide** | Copied secrets are wiped from the clipboard after 20 s (best effort). |
| ⏱️ **Auto-lock** | Locks after 60 s without interaction. The key lives in memory only. |
| ☁️ **Optional cloud sync** | Email account via Firebase Auth. Only the encrypted blob is uploaded. Merge by newest edit, deletes sync too. |
| 📱 **Phone app (PWA)** | The same code, installable on iPhone and Android, works offline. |
| 💾 **Encrypted backup** | Export a backup file, restore it on any device with the PIN. |
| 🎨 **iPhone-style UI** | Grouped cards, big titles, light and dark mode. |

## 🛡️ Security design

```mermaid
flowchart LR
  PIN["🔑 PIN (never stored, never sent)"] -->|"PBKDF2-SHA256<br/>600,000 iterations + random salt"| KEY["AES-256 key<br/>(non-extractable, memory only)"]
  ITEMS["📒 Items + JSON attachments"] -->|"AES-256-GCM, fresh IV per save"| BLOB["🔐 Encrypted blob<br/>(salt, iv, ciphertext)"]
  KEY --> BLOB
  BLOB --> LOCAL["💽 This device<br/>(chrome.storage / localStorage)"]
  BLOB -->|"optional"| CLOUD["☁️ Firestore<br/>vaults/{your uid}"]
```

- **Zero-knowledge.** The PIN and the key never leave the device. A wrong PIN is detected because AES-GCM authentication fails, so no PIN hash is stored.
- **Browser crypto only.** WebCrypto (`PBKDF2`, `AES-GCM`). No third-party crypto code.
- **Tiny network surface.** The extension may contact only three Google hosts (sign-in, token refresh, Firestore) through its Content Security Policy. The PWA ships with the same restriction (CSP meta tag + `_headers`).
- **Minimal permissions.** The extension asks for `storage` only: no tabs, no browsing history, no access to web pages.
- **Locked-down database.** [`firestore.rules`](firestore.rules) lets each signed-in user read and write only `vaults/{their uid}`, only with the expected fields, size-limited, no deletes.
- **Safe rendering.** React escapes all text and there is no `innerHTML`.

### Threat model

| ✅ Protected | ⚠️ Not protected |
|---|---|
| Someone who gets the encrypted data (stolen file, cloud breach, lost device) cannot read it without the PIN | Malware or a malicious browser extension on a device **while it is unlocked** |
| Other users of the cloud project (Firestore rules) | A **weak PIN**: anyone holding the encrypted blob can guess a short PIN offline. Use 10+ characters or a few random words |
| Cloud provider reading your passwords | **Forgetting the PIN**: there is no reset and no backdoor, the data is unrecoverable (cloud copy included) |

> **Heads up:** this is a learning / personal project and has **not** been independently security-audited. Keep important passwords backed up elsewhere too.

## 🚀 Getting started

### 1. Install

```bash
git clone https://github.com/<your-username>/<your-repo>.git
cd <your-repo>
npm install
```

### 2. (Optional) Cloud sync: set up Firebase

Skip this if you only want a local vault. The app works without it.

1. [console.firebase.google.com](https://console.firebase.google.com) → create a project (turn Analytics off).
2. **Build → Authentication → Sign-in method → Email/Password → Enable.**
3. **Build → Firestore Database → Create database** (production mode), then **Rules** → paste [`firestore.rules`](firestore.rules) → **Publish**.
4. **Project settings → General → Your apps → Web (`</>`)** → register an app, then copy `apiKey` and `projectId` into [`lib/firebase-config.ts`](lib/firebase-config.ts).

> The web `apiKey` is a public identifier, not a secret. Your data is protected by the Firestore rules and by encryption. **Never** commit a service-account / private-key file.

### 3. Chrome extension

```bash
npm run build
```

Open `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → choose `.output/chrome-mv3` (not the `-dev` folder).

After code changes run `npm run build` again and press the reload icon on the extension.

### 4. Phone app (PWA)

```bash
npm run build:pwa      # creates dist-pwa/
npm run dev:pwa        # try it locally on http://localhost:5174
```

Deploy `dist-pwa/` to any static host with HTTPS, for example **Netlify** or **Cloudflare Pages**:

| Setting | Value |
|---|---|
| Build command | `npm run build:pwa` |
| Publish directory | `dist-pwa` |
| Environment variable | `NODE_VERSION` = `22` |

Then on the phone open the URL and
- **iPhone (Safari):** Share → **Add to Home Screen**
- **Android (Chrome):** menu → **Install app**

`pwa/public/_headers` already contains the security headers (CSP, `nosniff`, no referrer, …) for Netlify and Cloudflare Pages.

## 🔄 Using sync across devices

1. **Device A:** create the vault (choose a PIN), tap **☁ Sign in** → **Create a new account** (account password ≠ PIN).
2. **Device B** (phone or another browser): on the first screen choose **Restore from cloud (sign in)**, sign in, then enter the **vault PIN**. *Do not press "Create vault" on device B.*
3. From then on every save syncs automatically, and the vault syncs each time you unlock.

Two devices editing the same item: the newer edit wins. Deleted items are kept as small tombstones for 30 days so deletes reach every device.

## 🗂️ Project structure

```
.
├── entrypoints/popup/     # the app UI (React) – shared by extension and PWA
│   ├── App.tsx
│   └── style.css
├── lib/
│   ├── crypto.ts          # PBKDF2 + AES-GCM (WebCrypto)
│   ├── vault.ts           # encrypted storage, lockout, backup/restore, merge
│   ├── storage.ts         # chrome.storage.local  ⇄  localStorage
│   ├── firebase.ts        # Firebase Auth + Firestore over REST (no SDK)
│   ├── cloud.ts           # sign-in, pull → merge → push sync
│   └── firebase-config.ts # your Firebase keys
├── pwa/                   # phone app shell: index.html, service worker, manifest, icons
├── public/icon/           # extension icons
├── firestore.rules        # database security rules
├── wxt.config.ts          # extension manifest + CSP
└── vite.pwa.config.ts     # PWA build
```

## 🧰 Tech stack

**TypeScript** · **React 19** · **[WXT](https://wxt.dev)** (Manifest V3 extension framework) · **Vite** · **WebCrypto** · **Firebase Auth + Firestore (REST)** · **Service Worker / Web App Manifest**

## 🧪 Scripts

| Command | What it does |
|---|---|
| `npm run build` | Builds the Chrome extension into `.output/chrome-mv3` |
| `npm run dev` | Dev extension with hot reload (`.output/chrome-mv3-dev`, needs the terminal to stay open) |
| `npm run build:pwa` | Builds the phone app into `dist-pwa/` |
| `npm run dev:pwa` | Runs the phone app locally |
| `npm run compile` | Type-check |

## 🗺️ Roadmap

- [ ] Change PIN
- [ ] Optional recovery key
- [ ] Import from CSV (other password managers)
- [ ] Autofill on login pages
- [ ] Better clipboard clearing and TOTP codes

## ⚠️ Known limitations

- Forgot PIN = vault is lost. This is by design.
- The PWA keeps its local copy in browser storage; "Clear site data" removes that copy (the cloud copy stays).
- Chrome closes extension popups when a file picker opens. Use **Open in tab** for attaching files or restoring a backup.
- Sync happens on save and on unlock, not in the background.

## 📄 License

No license has been chosen yet. Add a `LICENSE` file (for example MIT) if you want others to reuse the code.

---

<p align="center">
  Built by <a href="https://github.com/indunil-kavishka">@indunil-kavishka</a> 🐦🔒
</p>
