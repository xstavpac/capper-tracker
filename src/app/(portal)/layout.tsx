import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/server/auth";
import { findPrivateClientEntry } from "@/server/data/private-clients";
import { belongsInPortal } from "@/lib/private-client";
import { SITE_FONT } from "@/components/dashboard/themed-page";
import { PortalSignOut } from "@/components/portal/portal-sign-out";

// The private client portal: its own small shell (no app header, nav, ticker or admin), read-only. Only an email
// listed in /admin > Private clients gets in; anyone else signed in goes to their own dashboard. Paused or expired
// clients still get in here, and the page shows them their membership state instead of picks.
export const dynamic = "force-dynamic";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  // The one cached client list - no query per page load (server/data/private-clients.ts).
  const entry = await findPrivateClientEntry(user.email);
  if (!belongsInPortal(user.email, entry !== null)) redirect("/dashboard");

  return (
    <div className={`flex min-h-screen flex-col bg-slate-50 ${SITE_FONT}`}>
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-4">
          <Link href="/portal" className="flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- fixed local asset, not worth next/image's overhead */}
            <img src="/logo-mark.png" alt="Bettingview" className="h-9 w-auto" />
            <span className="hidden rounded-full bg-[#EAF1FF] px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-brand-700 sm:inline-block">
              Private client
            </span>
          </Link>
          <div className="flex items-center gap-3">
            <Link href="/portal/membership" className="text-sm font-medium text-slate-600 hover:text-slate-900">
              Membership
            </Link>
            <span className="hidden max-w-[220px] truncate text-sm text-slate-500 sm:inline">{user.email}</span>
            <PortalSignOut />
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">{children}</main>
    </div>
  );
}
