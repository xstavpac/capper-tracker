import { requireUser } from "@/server/auth";
import { findPrivateClientEntry } from "@/server/data/private-clients";
import { clientAccess, daysLeft } from "@/lib/private-client";

// Placeholder until the picks view lands: shows the client their access state. The layout has already checked that
// this email is a listed private client.
export default async function PortalPage() {
  const user = await requireUser();
  const entry = await findPrivateClientEntry(user.email);
  if (!entry) return null;

  const now = new Date();
  const accessUntil = new Date(entry.accessUntilMs);
  const access = clientAccess({ status: entry.status, accessUntil }, now);
  const until = accessUntil.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/New_York" });

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-8">
      {access === "active" ? (
        <>
          <h1 className="text-2xl font-semibold text-slate-900">Welcome to your portal</h1>
          <p className="mt-2 text-slate-600">
            Your picks, odds and results will show here. Your access runs until {until} ({daysLeft(accessUntil, now)}{" "}
            {daysLeft(accessUntil, now) === 1 ? "day" : "days"} left).
          </p>
        </>
      ) : (
        <>
          <h1 className="text-2xl font-semibold text-slate-900">Your membership isn&apos;t active</h1>
          <p className="mt-2 text-slate-600">
            {access === "paused"
              ? "Your access is paused right now."
              : `Your access ended on ${until}.`}{" "}
            Message the person who invited you to get it going again.
          </p>
        </>
      )}
    </div>
  );
}
