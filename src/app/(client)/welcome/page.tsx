import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/server/auth";
import { ensurePrivateClientSetup, findPrivateClientEntry } from "@/server/data/private-clients";
import { CLIENT_HOME_PATH, clientRedirect, MEMBERSHIP_PATH } from "@/lib/private-client";

// A private client's one-time setup stop, on their first visit with access (the app layout sends them here while
// setup hasn't run): makes them a pick recipient of the source account and copies the history in - a few
// INSERT ... SELECT batches inside the database, a few seconds at most - then on to the dashboard. Anyone already set
// up goes straight through.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function WelcomePage() {
  const user = await requireUser();
  const entry = await findPrivateClientEntry(user.email);
  if (!entry) redirect(CLIENT_HOME_PATH);
  if (clientRedirect(entry, new Date()) === MEMBERSHIP_PATH) redirect(MEMBERSHIP_PATH);

  const result = await ensurePrivateClientSetup(user.email);
  if (result === null || (result.ok && result.setUp)) redirect(CLIENT_HOME_PATH);

  return (
    <div className="mx-auto max-w-xl space-y-3 rounded-[20px] border border-slate-200 bg-white p-6">
      <h1 className="text-xl font-semibold text-slate-900">We&apos;re still setting up your account</h1>
      <p className="text-sm text-slate-600">Your picks didn&apos;t finish loading. Give it a minute and try again.</p>
      <Link href={CLIENT_HOME_PATH} className="inline-flex h-10 items-center rounded-full bg-brand-600 px-5 text-sm font-semibold text-white hover:bg-brand-700">
        Try again
      </Link>
    </div>
  );
}
