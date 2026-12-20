import Link from "next/link";
import { requireUser } from "@/server/auth";
import { findPrivateClientEntry } from "@/server/data/private-clients";
import { recentClientPayments } from "@/server/data/private-client-payments";
import { clientAccess, daysLeft, PRIVATE_CLIENT_PERIOD_DAYS, PRIVATE_CLIENT_PRICE_USD } from "@/lib/private-client";
import { paymentStatusLabel } from "@/lib/nowpayments";
import { formatEastern } from "@/lib/dates";
import { CryptoPayButton } from "@/components/portal/crypto-pay-button";

// The private client's membership page (/membership): where their access stands, and $50 for 30 more days by crypto
// (NOWPayments). A lapsed or paused client is sent here from every member page.
// Card is shown as coming soon. Access is added by the payment notification, never by landing here with ?paid=1.
export default async function MembershipPage({ searchParams }: { searchParams: { paid?: string } }) {
  const user = await requireUser();
  const entry = await findPrivateClientEntry(user.email);
  if (!entry || !user.email) return null;

  const now = new Date();
  const accessUntil = new Date(entry.accessUntilMs);
  const access = clientAccess({ status: entry.status, accessUntil }, now);
  const until = formatEastern(accessUntil, { month: "long", day: "numeric", year: "numeric" });
  const left = daysLeft(accessUntil, now);
  const payments = await recentClientPayments(user.email);

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        {access === "active" && (
          <Link href="/dashboard" className="text-sm font-medium text-brand-700 hover:underline">
            ← Back to the site
          </Link>
        )}
        <h1 className="mt-3 text-2xl font-semibold text-slate-900">Membership</h1>
        <p className="mt-1 text-sm text-slate-600">
          {access === "active" && `Your access runs until ${until} (${left} ${left === 1 ? "day" : "days"} left).`}
          {access === "expired" && `Your access ended on ${until}. Pay below to pick up where you left off: the picks you missed are added back.`}
          {access === "paused" && "Your access is paused right now. Message the person who invited you."}
        </p>
      </div>

      {searchParams.paid === "1" && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
          Thanks. Your 30 days are added as soon as the payment is confirmed on the network, which can take a few minutes
          up to about an hour. This page shows it once it&apos;s done.
        </div>
      )}

      {access !== "paused" && (
        <div className="rounded-[20px] border border-slate-200 bg-white p-6">
          <div className="flex items-baseline justify-between">
            <h2 className="text-lg font-semibold text-slate-900">{PRIVATE_CLIENT_PERIOD_DAYS} days of access</h2>
            <div className="text-2xl font-semibold text-slate-900">${PRIVATE_CLIENT_PRICE_USD}</div>
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Adds {PRIVATE_CLIENT_PERIOD_DAYS} days on top of any time you have left. One payment, nothing renews by itself.
          </p>

          <div className="mt-5 space-y-3">
            <CryptoPayButton label={`Pay $${PRIVATE_CLIENT_PRICE_USD} with crypto`} />
            <button
              type="button"
              disabled
              className="inline-flex h-11 w-full cursor-not-allowed items-center justify-center rounded-full border border-slate-200 bg-slate-50 px-6 text-sm font-semibold text-slate-400"
            >
              Pay by card, coming soon
            </button>
          </div>
          <p className="mt-4 text-xs text-slate-400">
            Crypto checkout is run by NOWPayments. You pick the coin on their page and the price is set in US dollars.
          </p>
        </div>
      )}

      {payments.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white">
          <h2 className="border-b border-slate-200 p-4 text-sm font-semibold text-slate-900">Recent payments</h2>
          <ul className="divide-y divide-slate-100">
            {payments.map((p) => (
              <li key={p.id} className="flex items-center justify-between px-4 py-3 text-sm">
                <span className="text-slate-600">
                  {formatEastern(new Date(p.createdAtMs), { month: "short", day: "numeric" })} · ${(p.priceUsdCents / 100).toFixed(0)}
                  {p.payCurrency ? ` in ${p.payCurrency.toUpperCase()}` : ""}
                </span>
                <span className={p.credited ? "font-medium text-emerald-700" : "text-slate-500"}>{paymentStatusLabel(p.status, p.credited)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
