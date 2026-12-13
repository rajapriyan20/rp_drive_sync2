import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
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
let isCheckingRedirect = false;

export function isStandalonePWA(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

function buildProvider(forceAccountSelect = false, loginHint?: string): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of SCOPES) {
    provider.addScope(scope);
  }
  if (forceAccountSelect) {
    provider.setCustomParameters({ prompt: 'select_account' });
  } else if (loginHint) {
    provider.setCustomParameters({ login_hint: loginHint });
  }
  return provider;
}

function cacheTokenForUser(user: User, accessToken: string): void {
  const emailKey = user.email?.toLowerCase() ?? user.uid;
  activeAccessToken = accessToken;
  tokenCacheByEmail.set(emailKey, accessToken);
}

export function formatAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const rawMessage = err instanceof Error ? err.message : String(err || '');
  const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';

  switch (code) {
    case 'auth/unauthorized-domain':
      return `Sign-in blocked because "${host}" is not in Firebase Authorized Domains. Add "${host}" in Firebase Console → Authentication → Settings → Authorized domains (${code}).`;
    case 'auth/popup-closed-by-user':
      return `Sign-in window closed before completing authentication. Inside an installed phone app, tap "Sign in via redirect" below or open RP Drive Sync directly in Chrome (${code}).`;
    case 'auth/popup-blocked':
      return `Your browser blocked the sign-in popup window. Tap "Sign in via redirect" below to sign in without popups (${code}).`;
    case 'auth/cancelled-popup-request':
      return `Another sign-in window was already open. Wait a moment and try again (${code}).`;
    case 'auth/network-request-failed':
      return `Network request failed while contacting Google sign-in. Check your connection and try again (${code}).`;
    case 'auth/operation-not-supported-in-this-environment':
      return `Popup sign-in is not supported in this standalone app window. Use "Sign in via redirect" below (${code}).`;
    default:
      if (rawMessage) {
        return code && !rawMessage.includes(code) ? `${rawMessage} (${code})` : rawMessage;
      }
      return 'Google Drive sign-in was cancelled or failed. Please try again.';
  }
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
      } else if (!isSigningIn && !isCheckingRedirect) {
        activeAccessToken = null;
        onAuthFailure?.();
      }
    } else if (!isCheckingRedirect) {
      activeAccessToken = null;
      tokenCacheByEmail.clear();
      onAuthFailure?.();
    }
  });
}

/**
 * Completes a pending Firebase redirect sign-in on startup (e.g. after returning
 * from Google OAuth inside an installed Android/iOS PWA).
 */
export async function completeRedirectSignIn(): Promise<{
  user: User;
  accessToken: string;
} | null> {
  try {
    isCheckingRedirect = true;
    const result = await getRedirectResult(auth);
    if (!result) return null;
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        'Google sign-in returned without a Drive access token. Please try signing in again.'
      );
    }
    cacheTokenForUser(result.user, credential.accessToken);
    return { user: result.user, accessToken: credential.accessToken };
  } finally {
    isCheckingRedirect = false;
  }
}

/**
 * Starts full-page redirect sign-in. Recommended fallback inside installed
 * standalone mobile PWAs when Custom Tab popups drop window.opener.
 */
export async function googleSignInWithRedirect(
  forceAccountSelect = false,
  loginHint?: string
): Promise<void> {
  isSigningIn = true;
  try {
    const provider = buildProvider(forceAccountSelect, loginHint);
    await signInWithRedirect(auth, provider);
  } finally {
    isSigningIn = false;
  }
}

/**
 * Primary interactive Google Drive sign-in using Firebase Auth popup.
 * Automatically falls back to redirect if popups are blocked or unsupported.
 * Returns null only when a redirect navigation has been initiated.
 */
export async function googleSignIn(
  forceAccountSelect = false,
  loginHint?: string
): Promise<{ user: User; accessToken: string } | null> {
  try {
    isSigningIn = true;
    const provider = buildProvider(forceAccountSelect, loginHint);
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        'Could not obtain a Google Drive access token. Please try signing in again.'
      );
    }
    cacheTokenForUser(result.user, credential.accessToken);
    return { user: result.user, accessToken: credential.accessToken };
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment'
    ) {
      const provider = buildProvider(forceAccountSelect, loginHint);
      await signInWithRedirect(auth, provider);
      return null;
    }
    throw err;
  } finally {
    isSigningIn = false;
  }
}

export function getSignedInFirebaseEmail(): string | null {
  return auth.currentUser?.email ?? null;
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
