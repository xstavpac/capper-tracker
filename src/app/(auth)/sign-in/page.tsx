"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { GoogleIcon } from "@/components/auth/google-icon";
import { shouldUseDirectGoogleSignin } from "@/lib/google-direct-signin";
import { XIcon } from "@/components/auth/x-icon";
import { LandingBackdrop } from "@/components/marketing/landing-backdrop";
import { CLIENT_HOME_PATH, signInModeFromParams, type SignInMode } from "@/lib/private-client";

// One panel, two sides: Member (Google, X, email and password, Get started free) and Private client (invitation
// only: email and password, plus a first-time "set your password" step). Same video backdrop as the landing page.
// Both sides sign in the same way and land on the regular site: a private client is a full member. Whether an email
// is a private client is checked by the app layout, against the list in /admin > Private clients, never here.

const INPUT_CLASS =
  "h-[46px] w-full rounded-[10px] border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-600 focus:outline-none focus:ring-1 focus:ring-brand-600";
const PRIMARY_BUTTON_CLASS =
  "h-[50px] w-full rounded-full bg-brand-600 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60";
const LINK_CLASS = "font-medium text-brand-600 hover:text-brand-700";

function friendlyError(message: string) {
  return message === "Invalid login credentials" ? "Incorrect email or password." : message;
}

function SignInPanel() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // ?as=client, or a bounce from a client page (/membership, /welcome, an old /portal link), opens the Private client side.
  const [mode, setMode] = useState<SignInMode>(() =>
    signInModeFromParams(searchParams.get("as"), searchParams.get("callbackUrl"))
  );
  const callbackUrl = searchParams.get("callbackUrl") || CLIENT_HOME_PATH;

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstTime, setFirstTime] = useState(false);
  const [checkEmail, setCheckEmail] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    searchParams.get("error") === "auth_callback_failed" ? "Something went wrong signing you in. Please try again." : null
  );
  const [loading, setLoading] = useState<"google" | "x" | "password" | null>(null);

  function switchMode(next: SignInMode) {
    setMode(next);
    setError(null);
    setFirstTime(false);
    setCheckEmail(false);
  }

  // "x" is Supabase's OAuth 2.0 X/Twitter provider (not its legacy "twitter" OAuth 1.0a one).
  // Google goes through /auth/google, which signs in on bettingview.app's own domain so Google's account chooser
  // names BettingView rather than the Supabase auth server (Supabase's own flow on previews and localhost).
  async function handleOAuth(provider: "google" | "x") {
    setError(null);
    setLoading(provider);
    if (provider === "google" && shouldUseDirectGoogleSignin(window.location.origin, process.env.NEXT_PUBLIC_GOOGLE_DIRECT_SIGNIN)) {
      window.location.assign(`/auth/google?next=${encodeURIComponent(callbackUrl)}`);
      return;
    }
    const supabase = createSupabaseBrowserClient();
    const { error: oauthError } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(callbackUrl)}` },
    });
    if (oauthError) {
      setError(oauthError.message);
      setLoading(null);
    }
  }

  async function handlePasswordSignIn(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading("password");
    const supabase = createSupabaseBrowserClient();
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
    setLoading(null);
    if (signInError) {
      setError(friendlyError(signInError.message));
      return;
    }
    router.push(callbackUrl);
    router.refresh();
  }

  // A private client's first visit: they make a password with the email Stav listed. Supabase sends its usual
  // confirmation mail, whose link lands on the site. Whether the email is listed is checked by the app layout, so this
  // form never reveals who is or isn't a client.
  async function handleSetPassword(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading("password");
    const supabase = createSupabaseBrowserClient();
    const { data, error: signUpError } = await supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(callbackUrl)}` },
    });
    setLoading(null);
    if (signUpError) {
      setError(signUpError.message);
      return;
    }
    // A session comes back at once only when email confirmation is off in Supabase.
    if (data.session) {
      router.push(callbackUrl);
      router.refresh();
    } else {
      setCheckEmail(true);
    }
  }

  const isClient = mode === "client";

  return (
    <div className="flex w-full flex-col items-center px-4 py-10">
      <Link href="/" className="mb-7 block">
        {/* eslint-disable-next-line @next/next/no-img-element -- fixed local asset, not worth next/image's overhead */}
        <img src="/logo-mark.png" alt="Bettingview" className="h-14 w-auto" />
      </Link>

      <div className="w-full max-w-[440px] rounded-[20px] bg-white px-6 py-8 shadow-[0_10px_40px_-12px_rgba(15,23,42,0.25)] sm:px-9">
        <div role="tablist" aria-label="Sign in as" className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
          {(["member", "client"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => switchMode(m)}
              className={`h-10 rounded-lg text-sm font-semibold transition ${
                mode === m ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"
              }`}
            >
              {m === "member" ? "Member" : "Private client"}
            </button>
          ))}
        </div>

        <div className="mt-7">
          {isClient && (
            <span className="inline-block rounded-full bg-[#EAF1FF] px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-brand-700">
              Invitation only
            </span>
          )}
          <h1 className={`text-2xl font-semibold text-slate-900 ${isClient ? "mt-3" : ""}`}>
            {isClient ? (firstTime ? "Set your password" : "Private client sign in") : "Welcome back"}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {isClient ? "Use the email address your invitation was sent to." : "Sign in to your account"}
          </p>
        </div>

        {!isClient && (
          <>
            <div className="mt-6 flex flex-col gap-3">
              <button
                type="button"
                onClick={() => handleOAuth("google")}
                disabled={loading !== null}
                className="flex h-[46px] w-full items-center justify-center gap-2 rounded-[10px] border border-slate-300 bg-white text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <GoogleIcon />
                Continue with Google
              </button>
              <button
                type="button"
                onClick={() => handleOAuth("x")}
                disabled={loading !== null}
                className="flex h-[46px] w-full items-center justify-center gap-2 rounded-[10px] bg-[#0B0F19] text-sm font-medium text-white transition hover:bg-black disabled:cursor-not-allowed disabled:opacity-60"
              >
                <XIcon />
                Continue with X
              </button>
            </div>
            <div className="my-5 flex items-center gap-3">
              <div className="h-px flex-1 bg-slate-200" />
              <span className="text-xs text-slate-400">or</span>
              <div className="h-px flex-1 bg-slate-200" />
            </div>
          </>
        )}

        {checkEmail ? (
          <div className="mt-6 rounded-xl bg-slate-50 p-4 text-sm text-slate-600">
            <p className="font-medium text-slate-900">Check your email</p>
            <p className="mt-1">
              We sent a confirmation link to {email}. Open it to finish, and you&apos;ll land in your account. If this
              email already had a password, sign in with that instead.
            </p>
            <button
              type="button"
              onClick={() => {
                setCheckEmail(false);
                setFirstTime(false);
              }}
              className={`mt-3 text-sm ${LINK_CLASS}`}
            >
              Back to sign in
            </button>
          </div>
        ) : (
          <form
            onSubmit={isClient && firstTime ? handleSetPassword : handlePasswordSignIn}
            className={`space-y-4 ${isClient ? "mt-6" : ""}`}
          >
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-slate-700">Email</span>
              <input
                type="email"
                required
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={INPUT_CLASS}
              />
            </label>
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label htmlFor="sign-in-password" className="text-sm font-medium text-slate-700">
                  Password
                </label>
                {!firstTime && (
                  <Link href="/forgot-password" className={`text-xs ${LINK_CLASS}`}>
                    Forgot password?
                  </Link>
                )}
              </div>
              <input
                id="sign-in-password"
                type="password"
                required
                minLength={firstTime ? 6 : undefined}
                autoComplete={firstTime ? "new-password" : "current-password"}
                placeholder={firstTime ? "Choose a password" : "Password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>

            {error && <p className="text-sm text-red-600">{error}</p>}

            <button type="submit" disabled={loading !== null} className={PRIMARY_BUTTON_CLASS}>
              {loading === "password"
                ? firstTime
                  ? "Setting password..."
                  : "Signing in..."
                : isClient
                  ? firstTime
                    ? "Set password"
                    : "Sign in"
                  : "Sign in"}
            </button>
          </form>
        )}

        <div className="mt-6 text-center text-sm text-slate-500">
          {isClient ? (
            <>
              {!checkEmail && (
                <p>
                  {firstTime ? "Already set your password? " : "First time here? "}
                  <button
                    type="button"
                    onClick={() => {
                      setFirstTime(!firstTime);
                      setError(null);
                    }}
                    className={LINK_CLASS}
                  >
                    {firstTime ? "Sign in" : "Set your password"}
                  </button>
                </p>
              )}
              <p className="mt-2 text-xs text-slate-400">Access needs an active client membership.</p>
            </>
          ) : (
            <p>
              Don&apos;t have an account?{" "}
              <Link href="/sign-up" className={LINK_CLASS}>
                Get started free
              </Link>
            </p>
          )}
        </div>
      </div>

      <p className="mt-5 text-center text-xs text-slate-500">
        By continuing, you agree to our{" "}
        <Link href="/privacy" className="font-medium text-slate-600 hover:text-slate-800">
          Privacy Policy
        </Link>
        .
      </p>
    </div>
  );
}

export default function SignInPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <LandingBackdrop>
        <Suspense>
          <SignInPanel />
        </Suspense>
      </LandingBackdrop>
    </div>
  );
}
