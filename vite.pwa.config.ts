import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Same app as the extension, built as a normal website (PWA) for your phone.
// Security rules for the built site: only this site's own files may run, and the only
// servers it may contact are the three Firebase hosts.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  'connect-src https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com',
  "manifest-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export default defineConfig(({ command }) => ({
  root: 'pwa',
  envDir: '..',
  base: './',
  plugins: [
    react(),
    {
      // The CSP tag is only added to the production build (the dev server needs inline scripts).
      name: 'robinvault-csp',
      transformIndexHtml(html: string) {
        return html.replace(
          '<!--CSP-->',
          command === 'build' ? `<meta http-equiv="Content-Security-Policy" content="${CSP}" />` : '',
        );
      },
    },
  ],
  build: { outDir: '../dist-pwa', emptyOutDir: true, target: 'es2022' },
  server: { port: 5174 },
  preview: { port: 5175 },
}));