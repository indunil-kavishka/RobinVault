import { defineConfig } from 'wxt';

// The only servers the extension may talk to: Firebase sign-in and Firestore (your encrypted vault).
const FIREBASE_HOSTS = [
  'https://identitytoolkit.googleapis.com',
  'https://securetoken.googleapis.com',
  'https://firestore.googleapis.com',
];

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: ({ command }) => {
    // `npm run dev` (command === 'serve') needs localhost for hot-reload. The real build never gets it.
    const dev = command === 'serve';
    const connectSrc = [...FIREBASE_HOSTS, ...(dev ? ['ws://localhost:*', 'http://localhost:*'] : [])].join(' ');
    return {
      name: 'RobinVault',
      description: 'Encrypted vault for passwords and secrets. Locked with a PIN every time it opens. Optional cloud sync.',
      // "storage" only. No tabs/history/page access, no content scripts.
      permissions: ['storage'],
      host_permissions: FIREBASE_HOSTS.map((h) => `${h}/*`),
      content_security_policy: {
        extension_pages:
          `script-src 'self'; object-src 'self'; connect-src ${connectSrc}; base-uri 'none'; form-action 'none'`,
      },
    };
  },
});