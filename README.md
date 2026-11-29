# RobinVault

Encrypted vault for passwords and secrets. Chrome extension (WXT + React + TypeScript) and a phone web app (PWA) built from the SAME code. Opens locked; a PIN is needed every time. Optional cloud sync with an email account (Firebase).

## 1. One-time Firebase setup
1. console.firebase.google.com > create a project.
2. Build > Authentication > Sign-in method > Email/Password > Enable.
3. Build > Firestore Database > Create database (production mode) > Rules tab > paste `firestore.rules` from this folder > Publish.
4. Project settings > General > Your apps > Web (`</>`) > register. Copy `apiKey` and `projectId` into `lib/firebase-config.ts`.
   (The apiKey is a public identifier, not a secret. Never put a service-account/private key anywhere in this project.)

## 2. Chrome extension
```
npm install
npm run build          # then chrome://extensions > Developer mode > Load unpacked > .output/chrome-mv3
npm run dev            # development version with hot reload
```

## 3. Phone app (PWA)
```
npm run build:pwa      # makes the dist-pwa folder
npm run dev:pwa        # test on this computer (http://localhost:5174)
```
Upload the `dist-pwa` folder to a static host with HTTPS (Cloudflare Pages, Netlify, GitHub Pages...). On the phone open the URL, then
- iPhone (Safari): Share > Add to Home Screen
- Android (Chrome): menu > Install app / Add to Home screen

## 4. Using sync
- First device: create your vault (PIN), tap the cloud button, create an account. The encrypted vault uploads.
- New device (extension or phone): on the first screen choose "Restore from cloud", sign in, then enter your vault PIN.
- After that every save syncs automatically, and the vault syncs each time you unlock.

## Security design
- PIN -> AES-256-GCM key with PBKDF2-SHA256 (600,000 iterations, random salt), WebCrypto only. The PIN is never stored or sent anywhere.
- Only the encrypted blob (salt, iv, ciphertext) is uploaded. Firebase cannot read your passwords.
- Firestore rules: each user can read/write only `vaults/{their uid}`, only these fields, size-limited, no deletes.
- The extension may contact only three Google hosts (sign-in, token refresh, Firestore); the PWA ships with the same restriction (CSP + `_headers`).
- The key lives only in memory; closing the popup or 60s idle locks it. Wrong-PIN slowdown after 3 tries.
- Account password and vault PIN are different things. Use a long PIN / passphrase: anyone who got the encrypted blob (for example by breaking into your Google account) could guess the PIN offline.

## Limits
- Forgot PIN = the vault is unrecoverable (cloud copy included). There is no reset.
- Two devices editing the same item at the same time: the newer edit wins. Deletes sync (kept as small tombstones for 30 days).
- A stolen, unlocked phone/computer profile contains a sign-in token for your account; the vault itself is still encrypted.
- The PWA keeps its data in browser storage; "Clear site data" removes the local copy (the cloud copy stays).
- Chrome popups may close when a file picker opens: use "Open in tab".
- Not built: change PIN, autofill, recovery key.
