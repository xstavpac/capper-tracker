// Proof for the own-domain Google sign-in helpers (lib/google-direct-signin.ts). Run with:
//   npx tsx src/lib/google-direct-signin-acceptance-test.ts
//
// Pure: no network, no Supabase, no next/headers. The live round trip (Google's chooser, the token swap,
// Supabase's signInWithIdToken) needs real credentials and is checked by signing in on production.
import {
  buildGoogleAuthUrl,
  decodeSigninCookie,
  encodeSigninCookie,
  isDirectSigninConfigured,
  randomToken,
  safeNextPath,
  sameString,
  sha256Hex,
  shouldUseDirectGoogleSignin,
} from "@/lib/google-direct-signin";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

async function main() {
  const env = { GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "secret" };

  // ---- which Google flow the button uses (browser side) ----
  check("1: production www origin -> own-domain flow", shouldUseDirectGoogleSignin("https://www.bettingview.app", undefined), true);
  check("1b: apex origin -> own-domain flow", shouldUseDirectGoogleSignin("https://bettingview.app", undefined), true);
  check("2: Vercel preview -> Supabase flow", shouldUseDirectGoogleSignin("https://capper-tracker-git-x.vercel.app", undefined), false);
  check("2b: localhost -> Supabase flow", shouldUseDirectGoogleSignin("http://localhost:3000", undefined), false);
  check("3: off switch -> Supabase flow", shouldUseDirectGoogleSignin("https://www.bettingview.app", " OFF "), false);
  check("3b: any other flag value -> own-domain flow", shouldUseDirectGoogleSignin("https://www.bettingview.app", "on"), true);

  // ---- server guard on the start route ----
  check("4: production with credentials -> configured", isDirectSigninConfigured(env, "https://www.bettingview.app"), true);
  check("4b: preview with credentials -> not configured", isDirectSigninConfigured(env, "https://capper-tracker-ten.vercel.app"), false);
  check("4c: no client id -> not configured", isDirectSigninConfigured({ GOOGLE_CLIENT_SECRET: "s" }, "https://www.bettingview.app"), false);
  check("4d: blank secret -> not configured", isDirectSigninConfigured({ ...env, GOOGLE_CLIENT_SECRET: "  " }, "https://www.bettingview.app"), false);

  // ---- landing page is never an open redirect ----
  check("6: /dashboard kept", safeNextPath("/dashboard", "/x"), "/dashboard");
  check("6b: path with query kept", safeNextPath("/membership?plan=basic", "/x"), "/membership?plan=basic");
  check("7: null -> fallback", safeNextPath(null, "/dashboard"), "/dashboard");
  check("7b: protocol-relative -> fallback", safeNextPath("//evil.example", "/dashboard"), "/dashboard");
  check("7c: backslash trick -> fallback", safeNextPath("/\\evil.example", "/dashboard"), "/dashboard");
  check("7d: absolute URL -> fallback", safeNextPath("https://evil.example", "/dashboard"), "/dashboard");
  check("7e: header injection -> fallback", safeNextPath("/a\r\nSet-Cookie: x", "/dashboard"), "/dashboard");

  // ---- Google URL ----
  const url = new URL(
    buildGoogleAuthUrl({
      clientId: "cid",
      redirectUri: "https://www.bettingview.app/auth/google/callback",
      state: "st",
      hashedNonce: "hn",
    })
  );
  check("8: Google auth host", url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  check("8b: redirect is our own domain", url.searchParams.get("redirect_uri"), "https://www.bettingview.app/auth/google/callback");
  check("8c: code flow with openid", [url.searchParams.get("response_type"), url.searchParams.get("scope")], ["code", "openid email profile"]);
  check("8d: state and hashed nonce passed", [url.searchParams.get("state"), url.searchParams.get("nonce")], ["st", "hn"]);

  // ---- nonce: Supabase compares sha256(raw) hex with the token's nonce claim ----
  check("9: sha256Hex known vector", await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

  // ---- cookie round trip ----
  const state = randomToken();
  const nonce = randomToken();
  check("10: random tokens are long and distinct", [state.length >= 40, nonce.length >= 40, state !== nonce], [true, true, true]);
  const cookie = encodeSigninCookie({ state, nonce, next: "/dashboard" });
  check("10b: cookie decodes to what was stored", decodeSigninCookie(cookie), { state, nonce, next: "/dashboard" });
  check("11: missing cookie -> null", decodeSigninCookie(undefined), null);
  check("11b: garbage cookie -> null", decodeSigninCookie("not-base64-json"), null);
  check(
    "11c: short state -> null",
    decodeSigninCookie(Buffer.from(JSON.stringify({ s: "x", n: nonce, x: "/" })).toString("base64url")),
    null
  );

  // ---- state comparison ----
  check("12: same state", sameString(state, state), true);
  check("12b: different state", sameString(state, randomToken()), false);
  check("12c: different length", sameString("abc", "abcd"), false);

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  if (failures > 0) process.exit(1);
}

main();
