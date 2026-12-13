import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const SCOPES = ['https://www.googleapis.com/auth/drive'];

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

// In-memory access token cache ONLY (never stored in localStorage or sessionStorage).
const tokenCacheByEmail = new Map<string, string>();
let activeAccessToken: string | null = null;
let isSigningIn = false;

function buildProvider(forceAccountSelect = false): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of SCOPES) {
    provider.addScope(scope);
  }
  if (forceAccountSelect) {
    provider.setCustomParameters({ prompt: 'select_account' });
  }
  return provider;
}

export function initAuth(
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
): () => void {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      const emailKey = user.email?.toLowerCase() ?? user.uid;
      const cached = tokenCacheByEmail.get(emailKey) ?? activeAccessToken;
      if (cached) {
        onAuthSuccess?.(user, cached);
      } else if (!isSigningIn) {
        activeAccessToken = null;
        onAuthFailure?.();
      }
    } else {
      activeAccessToken = null;
      tokenCacheByEmail.clear();
      onAuthFailure?.();
    }
  });
}

export async function googleSignIn(
  forceAccountSelect = false
): Promise<{ user: User; accessToken: string }> {
  try {
    isSigningIn = true;
    const provider = buildProvider(forceAccountSelect);
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Could not obtain a Google Drive access token. Please try signing in again.');
    }
    const emailKey = result.user.email?.toLowerCase() ?? result.user.uid;
    activeAccessToken = credential.accessToken;
    tokenCacheByEmail.set(emailKey, credential.accessToken);
    return { user: result.user, accessToken: credential.accessToken };
  } finally {
    isSigningIn = false;
  }
}

export function getAccessToken(email?: string): string | null {
  if (email) {
    return tokenCacheByEmail.get(email.toLowerCase()) ?? null;
  }
  return activeAccessToken;
}

export function clearAccountToken(email: string): void {
  tokenCacheByEmail.delete(email.toLowerCase());
}

export async function logout(): Promise<void> {
  await auth.signOut();
  activeAccessToken = null;
  tokenCacheByEmail.clear();
}
