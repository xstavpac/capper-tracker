// Google sign-in on BettingView's own domain (Dec 2026).
//
// Why: with Supabase's built-in Google OAuth, Google's account chooser says "to continue to
// kbmdydpacvdmbemcwhry.supabase.co", because Google names the site its redirect goes back to, and that was
// Supabase's own auth server. Here the redirect goes back to www.bettingview.app/auth/google/callback instead:
// our server swaps Google's one-time code for Google's ID token (with the same Google OAuth client Supabase
// uses), then hands that token to Supabase with signInWithIdToken. Supabase checks the token (signature,
// audience, expiry, nonce) and signs the user in to the same account as before: Supabase keys a Google user
// on Google's account id, so existing users keep their account and new users are created as before.
//
// The free alternative to a paid Supabase custom domain. Only the Google button uses this; X, email and
// password are unchanged.
//
// Pure helpers only (no next/headers, no network), so the acceptance test can run them directly.

export const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_CALLBACK_PATH = "/auth/google/callback";
// httpOnly cookie that carries state, nonce and the page to land on across the round trip to Google.
export const GOOGLE_SIGNIN_COOKIE = "bv_google_signin";
export const GOOGLE_SIGNIN_COOKIE_MAX_AGE = 600; // 10 minutes to pick an account.

// The only origins whose callback URL is registered on the Google OAuth client. Anywhere else (Vercel preview
// URLs, localhost) the pages keep using Supabase's own Google flow from the browser, as before.
export const DIRECT_SIGNIN_ORIGINS = ["https://www.bettingview.app", "https://bettingview.app"];

/**
 * Browser-side choice for the Google button: own-domain flow on production, Supabase's flow elsewhere.
 * `offFlag` is NEXT_PUBLIC_GOOGLE_DIRECT_SIGNIN: "off" sends every Google sign-in back through Supabase's own flow
 * (an off switch that needs only a redeploy, no code change).
 */
export function shouldUseDirectGoogleSignin(origin: string, offFlag: string | undefined): boolean {
  if (offFlag?.trim().toLowerCase() === "off") return false;
  return DIRECT_SIGNIN_ORIGINS.includes(origin.replace(/\/+$/, ""));
}

/** Server-side guard: the start and callback routes only run on a production origin with credentials set. */
export function isDirectSigninConfigured(
  env: { [key: string]: string | undefined; GOOGLE_CLIENT_ID?: string; GOOGLE_CLIENT_SECRET?: string },
  origin: string
): boolean {
  if (!env.GOOGLE_CLIENT_ID?.trim() || !env.GOOGLE_CLIENT_SECRET?.trim()) return false;
  return DIRECT_SIGNIN_ORIGINS.includes(origin.replace(/\/+$/, ""));
}

/**
 * Only same-site paths survive as a landing page: "/x" yes; "//evil.com", "/\evil.com", "https://..." and
 * anything else fall back. Stops the round trip being used as an open redirect.
 */
export function safeNextPath(next: string | null | undefined, fallback: string): string {
  if (!next || typeof next !== "string") return fallback;
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  if (/[\r\n\t]/.test(next)) return fallback;
  return next;
}

export function buildGoogleAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  hashedNonce: string;
}): string {
  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", params.state);
  // Supabase compares sha256(raw nonce) with the token's nonce claim, so Google gets the hash and Supabase
  // gets the raw value (stored in the cookie).
  url.searchParams.set("nonce", params.hashedNonce);
  return url.toString();
}

export type SigninCookiePayload = { state: string; nonce: string; next: string };

export function encodeSigninCookie(payload: SigninCookiePayload): string {
  return Buffer.from(JSON.stringify({ s: payload.state, n: payload.nonce, x: payload.next }), "utf8").toString(
    "base64url"
  );
}

export function decodeSigninCookie(value: string | undefined | null): SigninCookiePayload | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown>;
    const { s, n, x } = parsed;
    if (typeof s !== "string" || typeof n !== "string" || typeof x !== "string") return null;
    if (s.length < 16 || n.length < 16) return null;
    return { state: s, nonce: n, next: x };
  } catch {
    return null;
  }
}

/** Constant-time string comparison for the state check. */
export function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(buf);
  return Buffer.from(buf).toString("base64url");
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Buffer.from(digest).toString("hex");
}
