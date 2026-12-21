import { NextResponse, type NextRequest } from "next/server";
import {
  GOOGLE_CALLBACK_PATH,
  GOOGLE_SIGNIN_COOKIE,
  GOOGLE_SIGNIN_COOKIE_MAX_AGE,
  buildGoogleAuthUrl,
  encodeSigninCookie,
  isDirectSigninConfigured,
  randomToken,
  safeNextPath,
  sha256Hex,
} from "@/lib/google-direct-signin";

// Start of "Continue with Google" on bettingview.app (the sign-in and sign-up pages send the browser here with
// ?next= only on production; elsewhere they keep Supabase's own Google flow). Sends the browser to Google with our
// own callback URL, so Google's account chooser says "to continue to bettingview.app" (see
// lib/google-direct-signin.ts).
//
// The Supabase fallback deliberately stays in the browser, not here: a server Supabase client only writes cookies
// on auth events, so a server-side signInWithOAuth would drop the PKCE verifier and the callback would fail.
//
// No database reads: one redirect.
export async function GET(request: NextRequest) {
  const { origin, searchParams } = request.nextUrl;
  const next = safeNextPath(searchParams.get("next"), "/dashboard");

  if (!isDirectSigninConfigured(process.env, origin)) {
    console.error("[auth/google] not configured for this origin (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, or not production)");
    return NextResponse.redirect(`${origin}/sign-in?error=auth_callback_failed`);
  }

  const state = randomToken();
  const nonce = randomToken();
  const authUrl = buildGoogleAuthUrl({
    clientId: process.env.GOOGLE_CLIENT_ID!.trim(),
    redirectUri: `${origin}${GOOGLE_CALLBACK_PATH}`,
    state,
    hashedNonce: await sha256Hex(nonce),
  });
  const response = NextResponse.redirect(authUrl);
  response.cookies.set(GOOGLE_SIGNIN_COOKIE, encodeSigninCookie({ state, nonce, next }), {
    httpOnly: true,
    secure: origin.startsWith("https://"),
    sameSite: "lax",
    path: "/auth/google",
    maxAge: GOOGLE_SIGNIN_COOKIE_MAX_AGE,
  });
  return response;
}
