import { requireAdminOpsPage } from "@/server/admin-gate";
import { emailsWithAccounts, listPrivateClients } from "@/server/data/private-clients";
import { AddPrivateClientForm, PrivateClientRowControls } from "@/components/admin/private-client-controls";
import {
  PRIVATE_CLIENT_DEFAULT_HISTORY_DAYS,
  PRIVATE_CLIENT_PERIOD_DAYS,
  PRIVATE_CLIENT_PRICE_USD,
  PRIVATE_CLIENT_SOURCE_EMAIL,
  PRIVATE_CLIENT_TRIAL_DAYS,
  clientAccess,
  daysLeft,
} from "@/lib/private-client";

// Private clients, admin-only (requireAdminOpsPage). Two small reads: the list, and which listed emails already have
// an account. No cache, no polling - reload to refresh.
export default async function PrivateClientsPage() {
  await requireAdminOpsPage();
  const rows = await listPrivateClients();
  const withAccounts = await emailsWithAccounts(rows.map((r) => r.email));
  const now = new Date();
  const fmt = (d: Date) => d.toISOString().slice(0, 10);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">Private clients</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Private clients see the picks on {PRIVATE_CLIENT_SOURCE_EMAIL}, read-only, from their history start date onward. Their record keeps growing; nothing drops off.
          Adding an email sends nothing: that person gets the client portal when they sign in with that email. A new client starts with a {PRIVATE_CLIENT_TRIAL_DAYS}-day trial
          and your last {PRIVATE_CLIENT_DEFAULT_HISTORY_DAYS} days of picks. Each payment (${PRIVATE_CLIENT_PRICE_USD}) is {PRIVATE_CLIENT_PERIOD_DAYS} more days.
        </p>
      </div>

      <AddPrivateClientForm trialDays={PRIVATE_CLIENT_TRIAL_DAYS} historyDays={PRIVATE_CLIENT_DEFAULT_HISTORY_DAYS} />

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No private clients yet.</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => {
            const access = clientAccess(r, now);
            const left = daysLeft(r.accessUntil, now);
            const label = access === "paused" ? "PAUSED" : access === "expired" ? "EXPIRED" : `ACTIVE · ${left} day${left === 1 ? "" : "s"} left`;
            return (
              <li key={r.id} className="space-y-2 rounded-lg border border-border bg-card p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm font-medium text-foreground">{r.email}</span>
                  <span className={`text-xs font-medium ${access === "active" ? "text-foreground" : "text-muted-foreground"}`}>{label}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {withAccounts.has(r.email) ? "Has an account" : "No account yet"} · added {fmt(r.createdAt)} · access until {fmt(r.accessUntil)} · history from {r.historyFromKey}
                </p>
                <PrivateClientRowControls id={r.id} status={r.status} historyFromKey={r.historyFromKey} periodDays={PRIVATE_CLIENT_PERIOD_DAYS} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
