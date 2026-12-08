import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';

const projectId = process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT;
const firebaseConfigured = Boolean(projectId);

if (process.env.NODE_ENV === 'production' && !firebaseConfigured) {
  throw new Error('FIREBASE_PROJECT_ID must be configured for the production Firebase backend');
}

const app = firebaseConfigured
  ? (getApps()[0] || initializeApp({
      credential: applicationDefault(),
      projectId,
    }))
  : null;

export const firebaseAuth = app ? getAuth(app) : null;
export const firestore: Firestore | null = app ? getFirestore(app) : null;
export const firestoreFieldValue = FieldValue;
export const isFirebaseBackendConfigured = firebaseConfigured;

/**
 * Verify a Firebase Authentication ID token issued by the client SDK.
 * Device public-key challenge/response remains an independent second factor.
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<string | null> {
  if (!firebaseAuth) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Firebase Admin is not initialized');
    }
    return null;
  }

  const decoded = await firebaseAuth.verifyIdToken(idToken, true);
  if (!decoded.uid) {
    throw new Error('Firebase ID token does not contain a UID');
  }
  return decoded.uid;
}
