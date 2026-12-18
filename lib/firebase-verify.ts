/**
 * Verifies a Firebase ID token on the server, with no Admin SDK and no secret.
 *
 * The deployed function has no service-account credentials, and adding them
 * would mean shipping a private key to a public host. Firebase ID tokens are
 * plain RS256 JWTs signed by Google's `securetoken` service account, so the
 * same check the Admin SDK performs can be done here with Node's crypto and
 * Google's published public keys (JWKS).
 *
 * Every AI route is expensive (Gemini / OpenRouter quota, Sheets writes), so an
 * unverified caller is rejected before a model is ever contacted.
 */
import { createPublicKey, verify as verifySignature } from "crypto";
// The same public web config the browser loads. It carries no secret, and it
// gives the verifier a default project id so a deploy never has to set one.
import firebaseConfig from "../firebase-applet-config.json";

export interface VerifiedFirebaseUser {
  uid: string;
  email?: string;
  emailVerified: boolean;
}

export interface FirebaseVerifyOptions {
  /** Project the token must belong to. Defaults to the checked-in web config. */
  projectId?: string;
  /** Override for tests. */
  fetchImpl?: typeof fetch;
  /** Override clock for tests. */
  now?: () => number;
}

/** Errors the routes can turn into a precise status instead of a generic 500. */
export class AuthTokenError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status = 401, code = "unauthorized") {
    super(message);
    this.name = "AuthTokenError";
    this.status = status;
    this.code = code;
  }
}

// `/jwk/` (single key set), not `/jwks/` — the latter answers 404 with an HTML
// page, which would read as "verifier unavailable" on every request.
const JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const JWKS_TTL_MS = 6 * 60 * 60 * 1000;
/** Never hammer Google when a token keeps naming an unknown key id. */
const JWKS_MIN_REFRESH_MS = 60 * 1000;

interface Jwk {
  kid?: string;
  kty?: string;
  alg?: string;
  n?: string;
  e?: string;
  [key: string]: unknown;
}

type KeyRing = Map<string, ReturnType<typeof createPublicKey>>;

let keyRing: KeyRing | null = null;
let keyRingFetchedAt = 0;
let keyRingExpiresAt = 0;
let keyRingInFlight: Promise<KeyRing> | null = null;

function decodeSegment(segment: string): Buffer {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, "base64");
}

function decodeJsonSegment(segment: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(decodeSegment(segment).toString("utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function resolveFirebaseProjectId(explicit?: string): string {
  const fromEnv = String(explicit || process.env.FIREBASE_PROJECT_ID || "").trim();
  if (fromEnv) return fromEnv;
  return String((firebaseConfig as { projectId?: string })?.projectId || "").trim();
}

async function loadKeyRing(fetchImpl: typeof fetch, now: number): Promise<KeyRing> {
  if (keyRingInFlight) return keyRingInFlight;
  keyRingInFlight = (async () => {
    let response: Response;
    try {
      response = await fetchImpl(JWKS_URL, { headers: { Accept: "application/json" } });
    } catch {
      throw new AuthTokenError("Could not reach the sign-in verifier.", 503, "verifier-unreachable");
    }
    if (!response.ok) {
      throw new AuthTokenError("Sign-in verification is unavailable right now.", 503, "verifier-unavailable");
    }
    const body: any = await response.json().catch(() => null);
    const keys: Jwk[] = Array.isArray(body?.keys) ? body.keys : [];
    const ring: KeyRing = new Map();
    for (const jwk of keys) {
      if (typeof jwk.kid !== "string") continue;
      if (jwk.kty && jwk.kty !== "RSA") continue;
      try {
        ring.set(jwk.kid, createPublicKey({ key: jwk as any, format: "jwk" }));
      } catch {
        // A key this runtime cannot read is simply not used.
      }
    }
    if (ring.size === 0) {
      throw new AuthTokenError("Sign-in verification is misconfigured.", 503, "verifier-misconfigured");
    }
    keyRing = ring;
    keyRingFetchedAt = now;
    keyRingExpiresAt = now + JWKS_TTL_MS;
    return ring;
  })().finally(() => {
    keyRingInFlight = null;
  });
  return keyRingInFlight;
}

async function resolveSigningKey(
  kid: string,
  fetchImpl: typeof fetch,
  now: number
): Promise<ReturnType<typeof createPublicKey>> {
  const usable = keyRing && keyRing.size > 0 && keyRingExpiresAt > now ? keyRing : null;
  if (usable?.has(kid)) return usable.get(kid)!;
  if (usable && now - keyRingFetchedAt < JWKS_MIN_REFRESH_MS) {
    throw new AuthTokenError("Sign-in token is not recognised. Please sign in again.", 401, "unknown-key");
  }
  const ring = await loadKeyRing(fetchImpl, now);
  const key = ring.get(kid);
  if (!key) throw new AuthTokenError("Sign-in token is not recognised. Please sign in again.", 401, "unknown-key");
  return key;
}

/** Clears the cached public keys (tests, or after a suspected rotation). */
export function clearFirebaseKeyCache(): void {
  keyRing = null;
  keyRingFetchedAt = 0;
  keyRingExpiresAt = 0;
}

/**
 * Verify one ID token and return the identity it carries.
 *
 * Checks signature, `alg`, issuer, audience, expiry and subject. Throws
 * AuthTokenError for anything else, so a route can answer 401/503 precisely.
 */
export async function verifyFirebaseIdToken(
  idToken: string,
  options: FirebaseVerifyOptions = {}
): Promise<VerifiedFirebaseUser> {
  const token = String(idToken || "").trim();
  if (!token) throw new AuthTokenError("Missing sign-in token.", 401, "missing-token");
  if (token.length > 8192) throw new AuthTokenError("Sign-in token is malformed.", 401, "bad-token");

  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthTokenError("Sign-in token is malformed.", 401, "bad-token");

  const header = decodeJsonSegment(parts[0]);
  const payload = decodeJsonSegment(parts[1]);
  if (!header || !payload) throw new AuthTokenError("Sign-in token is malformed.", 401, "bad-token");

  // Only RS256 is issued for Firebase ID tokens. Anything else — including
  // `none` — is an attempt to bypass verification.
  if (header.alg !== "RS256") throw new AuthTokenError("Sign-in token uses an unsupported algorithm.", 401, "bad-alg");
  const kid = typeof header.kid === "string" ? header.kid : "";
  if (!kid) throw new AuthTokenError("Sign-in token has no key id.", 401, "bad-token");

  const fetchImpl = options.fetchImpl || fetch;
  const now = options.now ? options.now() : Date.now();
  const key = await resolveSigningKey(kid, fetchImpl, now);

  let valid = false;
  try {
    valid = verifySignature("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`, "utf8"), key, decodeSegment(parts[2]));
  } catch {
    valid = false;
  }
  if (!valid) throw new AuthTokenError("Sign-in token signature is invalid.", 401, "bad-signature");

  const projectId = resolveFirebaseProjectId(options.projectId);
  if (!projectId) throw new AuthTokenError("Server sign-in verification is misconfigured.", 503, "verifier-misconfigured");

  if (payload.aud !== projectId) {
    throw new AuthTokenError("Sign-in token belongs to another project.", 401, "wrong-project");
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new AuthTokenError("Sign-in token has the wrong issuer.", 401, "wrong-issuer");
  }

  const exp = Number(payload.exp);
  const iat = Number(payload.iat);
  const authTime = Number(payload.auth_time ?? payload.iat);
  const clockSkewSeconds = 60;
  if (!Number.isFinite(exp) || exp * 1000 <= now - clockSkewSeconds * 1000) {
    throw new AuthTokenError("Sign-in expired. Please sign in again.", 401, "expired-token");
  }
  // `iat` in the future means a forged or skewed clock; both are rejected.
  if (!Number.isFinite(iat) || iat * 1000 > now + clockSkewSeconds * 1000) {
    throw new AuthTokenError("Sign-in token is not valid yet.", 401, "bad-issued-at");
  }
  if (!Number.isFinite(authTime) || authTime * 1000 > now + clockSkewSeconds * 1000) {
    throw new AuthTokenError("Sign-in token is not valid yet.", 401, "bad-issued-at");
  }

  const uid = typeof payload.sub === "string" ? payload.sub : "";
  const userId = typeof payload.user_id === "string" ? payload.user_id : "";
  if (!uid || (userId && userId !== uid)) {
    throw new AuthTokenError("Sign-in token has no account.", 401, "invalid-token");
  }

  const email = typeof payload.email === "string" ? payload.email : undefined;
  return {
    uid,
    email,
    // `email_verified` is optional in the claim set; treat a string "true" as set.
    emailVerified: payload.email_verified === true || payload.email_verified === "true",
  };
}
