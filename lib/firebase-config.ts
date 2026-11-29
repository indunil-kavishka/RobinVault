// Values are loaded from .env (see .env.example).
// Copy .env.example to .env and paste your Firebase apiKey and projectId.
export const FIREBASE = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || '',
};

export const firebaseConfigured = () =>
  Boolean(FIREBASE.apiKey && FIREBASE.projectId) &&
  !FIREBASE.apiKey.startsWith('PASTE') &&
  !FIREBASE.projectId.startsWith('PASTE');