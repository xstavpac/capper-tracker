import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import {
  GOOGLE_CALLBACK_PATH,
  GOOGLE_SIGNIN_COOKIE,
  GOOGLE_TOKEN_ENDPOINT,
  decodeSigninCookie,
  safeNextPath,
  sameString,
} from "@/lib/google-direct-signin";

// Where Google sends the browser back to after the account chooser (own-domain flow, see
// lib/google-direct-signin.ts and ../route.ts).
//
// 1. Check `state` against the httpOnly cookie set when the flow started (stops a forged callback).
// 2. Swap Google's one-time `code` for Google's ID token, server to server, with the client secret.
// 3. Hand the ID token and the raw nonce to Supabase (signInWithIdToken). Supabase verifies the token itself and
//    returns a session; its cookies are written straight onto the redirect we return, the same pattern as
//    /auth/callback (see the long comment there on why setAll must not swallow errors in a Route Handler).
//
// No database reads: one call to Google and one to Supabase Auth, the same Auth work the old
// exchangeCodeForSession did.
export async function GET(request: NextRequest) {
  const { origin, searchParams } = request.nextUrl;
  const failed = () => clearCookie(NextResponse.redirect(`${origin}/sign-in?error=auth_callback_failed`));

  const saved = decodeSigninCookie(request.cookies.get(GOOGLE_SIGNIN_COOKIE)?.value);

  // Closed the chooser or pressed Cancel: back to sign-in, no error banner.
  const googleError = searchParams.get("error");
  if (googleError) {
    if (googleError !== "access_denied") console.error("[auth/google/callback] Google returned error:", googleError);
    return googleError === "access_denied" ? clearCookie(NextResponse.redirect(`${origin}/sign-in`)) : failed();
  }

  const code = searchParams.get("code");
  const state = searchParams.get("state");
  if (!code || !state || !saved || !sameString(state, saved.state)) {
    console.error("[auth/google/callback] missing code, missing or mismatched state");
    return failed();
  }

  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    console.error("[auth/google/callback] GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set");
    return failed();
  }

  try {
    const tokenRes = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: `${origin}${GOOGLE_CALLBACK_PATH}`,
        grant_type: "authorization_code",
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    const tokenJson = (await tokenRes.json().catch(() => null)) as { id_token?: string; error?: string } | null;
    if (!tokenRes.ok || !tokenJson?.id_token) {
      // Logs Google's error code only (e.g. invalid_client, redirect_uri_mismatch), never the response body.
      console.error("[auth/google/callback] token exchange failed:", tokenRes.status, tokenJson?.error ?? "no id_token");
      return failed();
    }

    const next = safeNextPath(saved.next, "/dashboard");
    const response = NextResponse.redirect(`${origin}${next}`);
    const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          // No try/catch, by design: a failed cookie write must become a failed sign-in, not a silent one.
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    });

    const { error } = await supabase.auth.signInWithIdToken({
      provider: "google",
      token: tokenJson.id_token,
      nonce: saved.nonce,
    });
    if (error) {
      console.error("[auth/google/callback] signInWithIdToken failed:", error.message);
      return failed();
    }
    return clearCookie(response);
  } catch (err) {
    console.error("[auth/google/callback] threw:", err);
    return failed();
  }
}

function clearCookie(response: NextResponse): NextResponse {
  response.cookies.set(GOOGLE_SIGNIN_COOKIE, "", { path: "/auth/google", maxAge: 0 });
  return response;
}
