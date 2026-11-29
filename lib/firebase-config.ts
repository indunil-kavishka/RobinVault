// Paste the two values from Firebase console:
// Project settings > General > Your apps > Web app > firebaseConfig.
// The apiKey is NOT a secret (Firebase web keys are public identifiers);
// your data is protected by the Firestore rules, not by hiding this key.
// NEVER paste a service-account / private-key JSON here.
export const FIREBASE = {
  apiKey: 'AIzaSyCAMlJl_oEEylt9re0GrZn-wYmkiyoj3Ow',
  projectId: 'robinvault',
};

export const firebaseConfigured = () =>
  !FIREBASE.apiKey.startsWith('PASTE') && !FIREBASE.projectId.startsWith('PASTE');
