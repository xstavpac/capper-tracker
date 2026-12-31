import { leagueLabel } from "@/lib/league-label";
import { LIVE_SPORTS } from "@/server/data/odds";
import { orderLeaguesInSeasonFirst } from "@/lib/sport-seasons";
import { SHELL_CONTAINER } from "@/components/layout/shell";
import { LiveBannerRow } from "@/components/live/live-banner-row";
import { PageBanner } from "@/components/dashboard/page-banner";
import { SITE_FONT } from "@/components/dashboard/themed-page";
import { ParlaySlipButton, ParlaySlipActionBar } from "@/components/parlay/parlay-slip-button";

// The /live banner: the shared page banner (with its motto), and under it the league pills with the Parlay slip and the Feed/Grid toggle at their right end. The league and the view are links (query params the page
// reads on the server); a league link keeps the view and drops any selected game.
// slipInRow: draw the Parlay slip button in the league row. Off when Grid's game card is on screen, since the button
// then lives in that card's pinned Prev / Next row (ParlaySlipNavButton) and one button is enough.
export function LiveBanner({ activeSport, isGrid, slipInRow = true }: { activeSport: string; isGrid: boolean; slipInRow?: boolean }) {
  const view = isGrid ? "advanced" : "feed";
  // Out-of-season leagues (MLB, WNBA in winter) sit at the end of the row; in-season ones keep LIVE_SPORTS' order up front.
  const leagues = orderLeaguesInSeasonFirst(LIVE_SPORTS).map((s) => ({ key: s.key, label: leagueLabel(s.label), href: "/live?sport=" + s.key + "&view=" + view }));
  const views = [
    { key: "feed", label: "Feed", href: "/live?sport=" + activeSport + "&view=feed" },
    { key: "advanced", label: "Grid", href: "/live?sport=" + activeSport + "&view=advanced" },
  ];

  return (
    <>
      <PageBanner variant="live" title="Live" motto="EVERY GAME · EVERY SCORE" />
      {/* The league pills: under the banner, in the same container (the banner's strip cancels main's padding the same way), so the first pill lines up with the banner's left edge. No background of their own. */}
      {/* Outside ThemedPage, so it takes the site's typeface here. flow-root keeps the row's margins inside this
          wrapper (they used to collapse through it and show <main>'s own background as a band above and below);
          live-row-bg is the page's background at its top, so the row, the banner strip and the page read as one surface. */}
      <div className={SITE_FONT + " live-row-bg flow-root -mx-4 md:-mx-8"}>
        <div className={SHELL_CONTAINER + " mb-4 mt-3.5 lg:mb-[18px] lg:mt-1.5"}>
          <LiveBannerRow leagues={leagues} league={activeSport} views={views} view={view}>
            {slipInRow && <ParlaySlipButton />}
          </LiveBannerRow>
        </div>
      </div>
      <ParlaySlipActionBar />
    </>
  );
}
