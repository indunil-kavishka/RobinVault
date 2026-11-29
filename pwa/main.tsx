import React from 'react';
import ReactDOM from 'react-dom/client';
import App from '../entrypoints/popup/App';
import '../entrypoints/popup/style.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// Works offline + can be installed ("Add to Home Screen"). Needs HTTPS (or localhost).
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
// Ask the browser not to clear the vault when storage is low (it can still be cleared by "clear site data").
navigator.storage?.persist?.().catch(() => {});
