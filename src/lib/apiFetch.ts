/**
 * `fetch` for this app's own `/api/*` routes, carrying the Firebase ID token.
 *
 * The deployed site is public, so the server rejects an API call that does not
 * prove who is calling (see `requireFirebaseAuth` in server.ts). Every route
 * here is same-origin, so the token is attached only when the URL is relative
 * — a Google Sheets, Firebase or OpenRouter request must never receive it.
 */
import { getFirebaseIdToken } from "./googleSheetsAuth";

type AuthFailureHandler = (info: { code: string; message: string }) => void;

let authFailureHandler: AuthFailureHandler | null = null;

/**
 * Called once when the server says the session is no longer valid, so the app
 * can drop back to the sign-in screen instead of showing a broken scan panel.
 */
export function setApiAuthFailureHandler(handler: AuthFailureHandler | null): void {
  authFailureHandler = handler;
}

/** Absolute same-origin URL so credentials and headers behave predictably. */
function resolveUrl(input: RequestInfo | URL): { url: string; sameOrigin: boolean } {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (typeof window === "undefined") return { url: raw, sameOrigin: false };
  try {
    const url = new URL(raw, window.location.origin);
    return { url: url.href, sameOrigin: url.origin === window.location.origin };
  } catch {
    return { url: raw, sameOrigin: false };
  }
}

/** True for this app's own API surface (relative or same-origin `/api/...`). */
export function isOwnApiRequest(input: RequestInfo | URL): boolean {
  const { url, sameOrigin } = resolveUrl(input);
  if (!sameOrigin) return false;
  try {
    return new URL(url).pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

/** Response codes that mean "the caller must sign in again". */
const SESSION_ERROR_CODES = new Set([
  "missing-token",
  "invalid-token",
  "expired-token",
  "bad-signature",
  "bad-alg",
  "bad-token",
  "unknown-key",
  "wrong-project",
  "wrong-issuer",
  "bad-issued-at",
]);

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {});
  if (isOwnApiRequest(input)) {
    // The SDK reuses a cached ID token for up to an hour and only reaches out
    // to Google when the current one is close to expiry.
    const idToken = await getFirebaseIdToken();
    if (idToken && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${idToken}`);
    }
  }
  const response = await fetch(input, { ...init, headers });
  if (response.status === 401 && authFailureHandler) {
    // Read the body without consuming it for the caller.
    try {
      const body: any = await response.clone().json();
      const code = typeof body?.code === "string" ? body.code : "";
      if (SESSION_ERROR_CODES.has(code) || code === "") {
        authFailureHandler({ code, message: String(body?.error || "") });
      }
    } catch {
      authFailureHandler({ code: "", message: "" });
    }
  }
  return response;
}
