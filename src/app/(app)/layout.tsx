import { SiteHeader } from "@/components/layout/site-header";
import { LiveTicker } from "@/components/marketing/live-ticker";
import { MobileTabBar } from "@/components/layout/mobile-tab-bar";
import { ThemeProvider } from "@/components/layout/theme-provider";
import { SITE_FONT } from "@/components/dashboard/themed-page";
import { ParlayPoolProvider } from "@/components/parlay/parlay-pool-context";
import { getLiveTickerGames } from "@/server/data/live-ticker";
import { redirect } from "next/navigation";
import { requireUser } from "@/server/auth";
import Link from "next/link";
import { findPrivateClientEntry } from "@/server/data/private-clients";
import { clientRedirect, daysLeft, isPrivateClientEmail, MEMBERSHIP_PATH, PRIVATE_CLIENT_RENEW_NOTICE_DAYS } from "@/lib/private-client";
import { getPendingReviewCount } from "@/server/data/ingest-review-queue";
import { getNavFeatureFlags, ADMIN_OPS_CONSOLE_FLAG_KEY } from "@/server/data/feature-flags";
import { getFeedHealthSummary } from "@/server/data/feed-health";

// Every route under here needs a live, per-request session - never
// statically prerender them. Without this, Next's build-time trial-render
// can hit requireUser()'s intentional throw (no session at build time)
// before it detects the cookies() call as a dynamic-API signal, failing the
// whole build instead of just marking these routes dynamic.
export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const [user, tickerGames] = await Promise.all([requireUser(), getLiveTickerGames()]);
  // A private client (an email listed in /admin > Private clients) is a full member while their access runs. Lapsed or
  // paused, they go to the membership page; on their first visit with access, to the one-time setup stop (/welcome).
  // The lookup reads the one cached client list (server/data/private-clients.ts), so it adds no query per page.
  const now = new Date();
  const listed = await findPrivateClientEntry(user.email);
  const client = listed && isPrivateClientEmail(user.email, true) ? listed : null;
  if (client) {
    const to = clientRedirect(client, now);
    if (to) redirect(to);
  }
  const clientDaysLeft = client ? daysLeft(new Date(client.accessUntilMs), now) : null;
  // Admin menu-item visibility only, from the shared flag snapshot (no per-request
  // query). The gated pages do their own uncached check - see feature-flags.ts.
  // Pending Telegram-ingest review items for the Catalog Import badge: a cached per-user count, never a per-render query.
  const [[showAdminOps], reviewCount] = await Promise.all([
    getNavFeatureFlags([ADMIN_OPS_CONSOLE_FLAG_KEY], user.id),
    getPendingReviewCount(user.id),
  ]);
  // Admins only: Feed health's ⚠ Check feed count for the Admin menu badge - the
  // shared cached entry (ADMIN_STATUS_CACHE_SECONDS), never a per-render query.
  // A failed read shows no badge rather than breaking every page.
  const adminAlertCount = showAdminOps ? await getFeedHealthSummary().then((s) => s.checkCount, () => 0) : 0;

  return (
    <ThemeProvider initialTheme={user.themePreference} portalFontClass={SITE_FONT}>
      <ParlayPoolProvider key={user.id} userId={user.id}>
        <div className="isolate flex min-h-screen flex-col">
          <LiveTicker initialGames={tickerGames} />
          <SiteHeader
            user={{ name: user.name, email: user.email, profilePictureUrl: user.profilePictureUrl }}
            showAdminOps={showAdminOps}
            reviewCount={reviewCount}
            adminAlertCount={adminAlertCount}
            privateClient={client !== null}
          />
          {clientDaysLeft !== null && clientDaysLeft <= PRIVATE_CLIENT_RENEW_NOTICE_DAYS && (
            <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              Your access ends in {clientDaysLeft} {clientDaysLeft === 1 ? "day" : "days"}.{" "}
              <Link href={MEMBERSHIP_PATH} className="font-semibold underline">
                Extend for 30 days
              </Link>
            </div>
          )}
          {/* The swirl backdrop behind every page in light (.app-swirl, globals.css): sticky and one screen tall, so it
              always fills the view; its negative bottom margin gives back the room it takes, so <main> starts where it
              did. -z-10 inside this wrapper's isolate puts it under the page and over nothing else. Dark hides it and
              <main> keeps its own background there. */}
          <div aria-hidden="true" className="app-swirl pointer-events-none sticky top-0 -z-10 -mb-[100vh] h-screen flex-none" />
          {/* Full width. Below md the bottom padding also clears the fixed tab bar. Its padding (p-4, md:p-8) is what ThemedPage's backdrop cancels - see themed-page.tsx. */}
          <main className="flex-1 p-4 max-md:pb-[calc(56px+env(safe-area-inset-bottom)+16px)] dark:bg-background md:p-8">{children}</main>
          <MobileTabBar />
        </div>
      </ParlayPoolProvider>
    </ThemeProvider>
  );
}
