import { getApp, getApps, initializeApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import firebaseConfig from "../../firebase-applet-config.json";

export const GOOGLE_SHEETS_SCOPES = [
  "https://www.googleapis.com/auth/spreadsheets",
] as const;

/** Minimal account fields the UI needs; Firebase's User satisfies this shape. */
export interface GoogleAccountProfile {
  displayName?: string | null;
  email?: string | null;
  photoURL?: string | null;
}

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
for (const scope of GOOGLE_SHEETS_SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({ prompt: "select_account" });

let isSigningIn = false;

/**
 * Google Sheets OAuth token + account profile. Persisted so a page refresh
 * keeps the user signed in (until they sign out or the token expires), instead
 * of forcing another Google popup on every reload. The profile lives under its
 * own key so it survives token expiry: signed-in users can keep using the app
 * and only the Google Sheets save panel asks them to reconnect.
 *
 * Keeping our own copy also makes refresh independent of Firebase's IndexedDB
 * persistence, which some mobile browsers / standalone PWAs drop.
 */
const TOKEN_STORAGE_KEY = "odds_google_sheets_token_v1";
const PROFILE_STORAGE_KEY = "odds_google_account_profile_v1";
/** Google access tokens live ~60 min; expire slightly early to avoid 401s. */
const TOKEN_TTL_MS = 55 * 60 * 1000;

let cachedAccessToken: string | null = null;
let tokenExpiresAt = 0;
let cachedProfile: GoogleAccountProfile | null = null;

const EMPTY_PROFILE: GoogleAccountProfile = {
  displayName: null,
  email: null,
  photoURL: null,
};

type StoredAccessToken = { accessToken: string; expiresAt: number };

function readStorage(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage can be blocked or full; the in-memory session still works.
  }
}

function removeStorage(key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage failures.
  }
}

function fieldOf(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value ? value : null;
}

function sanitizeProfile(value: unknown): GoogleAccountProfile | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const profile: GoogleAccountProfile = {
    displayName: fieldOf(record, "displayName"),
    email: fieldOf(record, "email"),
    photoURL: fieldOf(record, "photoURL"),
  };
  return profile.displayName || profile.email || profile.photoURL ? profile : null;
}

function pickProfile(user: User | GoogleAccountProfile | null | undefined): GoogleAccountProfile {
  if (!user) return EMPTY_PROFILE;
  const record = user as unknown as Record<string, unknown>;
  return {
    displayName: fieldOf(record, "displayName"),
    email: fieldOf(record, "email"),
    photoURL: fieldOf(record, "photoURL"),
  };
}

function sameProfile(a: GoogleAccountProfile | null, b: GoogleAccountProfile): boolean {
  if (!a) return false;
  return (
    (a.displayName ?? null) === (b.displayName ?? null) &&
    (a.email ?? null) === (b.email ?? null) &&
    (a.photoURL ?? null) === (b.photoURL ?? null)
  );
}

function readStoredToken(): StoredAccessToken | null {
  const raw = readStorage(TOKEN_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredAccessToken>;
    if (
      typeof parsed.accessToken === "string" &&
      parsed.accessToken &&
      typeof parsed.expiresAt === "number" &&
      parsed.expiresAt > Date.now()
    ) {
      return { accessToken: parsed.accessToken, expiresAt: parsed.expiresAt };
    }
  } catch {
    // Fall through and drop the unreadable value.
  }
  removeStorage(TOKEN_STORAGE_KEY);
  return null;
}

function readStoredProfile(): GoogleAccountProfile | null {
  const raw = readStorage(PROFILE_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = sanitizeProfile(JSON.parse(raw));
    if (parsed) return parsed;
  } catch {
    // Fall through and drop the unreadable value.
  }
  removeStorage(PROFILE_STORAGE_KEY);
  return null;
}

function persistProfile(profile: GoogleAccountProfile): void {
  cachedProfile = profile;
  writeStorage(PROFILE_STORAGE_KEY, JSON.stringify(profile));
}

function persistAccessToken(accessToken: string, profile?: User | GoogleAccountProfile | null): void {
  cachedAccessToken = accessToken;
  tokenExpiresAt = Date.now() + TOKEN_TTL_MS;
  writeStorage(
    TOKEN_STORAGE_KEY,
    JSON.stringify({ accessToken, expiresAt: tokenExpiresAt } satisfies StoredAccessToken)
  );
  if (profile) {
    const next = pickProfile(profile);
    if (!sameProfile(cachedProfile, next)) persistProfile(next);
  }
}

const restoredToken = readStoredToken();
if (restoredToken) {
  cachedAccessToken = restoredToken.accessToken;
  tokenExpiresAt = restoredToken.expiresAt;
}
cachedProfile = readStoredProfile();

export function initGoogleSheetsAuth(
  onAuthSuccess?: (user: GoogleAccountProfile, accessToken: string) => void,
  onAuthFailure?: (user: GoogleAccountProfile | null) => void
) {
  return onAuthStateChanged(auth, (user) => {
    const accessToken = getGoogleSheetsAccessToken();
    if (user) {
      const profile = pickProfile(user);
      if (Object.values(profile).some(Boolean) && !sameProfile(cachedProfile, profile)) {
        persistProfile(profile);
      }
      const resolvedProfile =
        cachedProfile ?? (Object.values(profile).some(Boolean) ? profile : EMPTY_PROFILE);
      if (accessToken) {
        onAuthSuccess?.(resolvedProfile, accessToken);
      } else if (!isSigningIn) {
        onAuthFailure?.(resolvedProfile);
      }
      return;
    }

    // Firebase's own session may be missing after a reload (private tab,
    // evicted IndexedDB, some mobile/PWA storage policies). Our persisted token
    // is the session source of truth, so stay signed in while it is valid.
    if (accessToken) {
      onAuthSuccess?.(cachedProfile ?? EMPTY_PROFILE, accessToken);
      return;
    }
    onAuthFailure?.(cachedProfile);
  });
}

export async function signInWithGoogleSheets(): Promise<{
  user: GoogleAccountProfile;
  accessToken: string;
}> {
  isSigningIn = true;
  try {
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error("Google Sheets ခွင့်ပြုချက် token မရရှိပါ။ ထပ်မံကြိုးစားပါ။");
    }
    const profile = pickProfile(result.user);
    persistAccessToken(credential.accessToken, profile);
    return { user: profile, accessToken: credential.accessToken };
  } finally {
    isSigningIn = false;
  }
}

export function getGoogleSheetsAccessToken(): string | null {
  if (!cachedAccessToken) return null;
  if (tokenExpiresAt <= Date.now()) {
    clearGoogleSheetsAccessToken();
    return null;
  }
  return cachedAccessToken;
}

export function getGoogleSheetsTokenExpiresAt(): number | null {
  if (!cachedAccessToken || tokenExpiresAt <= Date.now()) return null;
  return tokenExpiresAt;
}

/** Last known Google account (persisted across refresh, even after token expiry). */
export function getStoredGoogleProfile(): GoogleAccountProfile | null {
  return cachedProfile;
}

/** Clears only the OAuth token; the account profile stays for the in-app UI. */
export function clearGoogleSheetsAccessToken(): void {
  cachedAccessToken = null;
  tokenExpiresAt = 0;
  removeStorage(TOKEN_STORAGE_KEY);
}

export function clearGoogleAccountProfile(): void {
  cachedProfile = null;
  removeStorage(PROFILE_STORAGE_KEY);
}

export async function signOutGoogleSheets(): Promise<void> {
  clearGoogleSheetsAccessToken();
  clearGoogleAccountProfile();
  await signOut(auth);
}
