"use server";

import { headers } from "next/headers";
import { requireUser } from "@/server/auth";
import { findPrivateClientEntry } from "@/server/data/private-clients";
import { startCryptoCheckout, type StartCheckoutResult } from "@/server/data/private-client-payments";
import { nowPaymentsConfigured } from "@/server/payments/nowpayments";

// Where NOWPayments sends the client back and posts its notifications. Production always uses the real domain, so a
// request's Host header can't point the callback anywhere else; previews use their own host.
function siteOrigin(): string {
  if (process.env.VERCEL_ENV === "production") return "https://bettingview.app";
  const h = headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

// A server action is a public POST endpoint: it re-checks that the signed-in email is a listed private client, and
// only ever starts a checkout for that email.
export async function startCryptoCheckoutAction(): Promise<StartCheckoutResult> {
  const user = await requireUser();
  const entry = await findPrivateClientEntry(user.email);
  if (!entry || !user.email) return { ok: false, error: "We couldn't find your membership." };
  if (!nowPaymentsConfigured()) return { ok: false, error: "Crypto payments aren't open yet. Please check back soon." };
  return startCryptoCheckout(user.email, siteOrigin());
}
