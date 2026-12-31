import { leagueLabel } from "@/lib/league-label";
import { requireUser } from "@/server/auth";
import { matchScoreToGame, LIVE_SPORTS } from "@/server/data/odds";
import { chipSetForLeague, DEFAULT_CHIP_SET, PICK_CATEGORY_LABELS } from "@/server/data/stats";
import { getSportCategoryPanelData } from "@/server/data/pick-aggregates-cappers-adapter";
import { getLiveBoardData } from "@/server/data/live-board-picks";
import { getFreshClientScoresForSport } from "@/server/data/fresh-live-scores";
import { getHeavyConsensusRate } from "@/server/data/heavy-consensus";
import { getDefaultLiveSport } from "@/server/data/live-default-sport";
import Link from "next/link";
import { LiveScoreboard } from "@/components/live/live-scoreboard";
import { parseBoardStatusFilter } from "@/components/live/live-scoreboard-ordering";
import { GridLiveBoard } from "@/components/live/grid-live-board";
import { resolveGridLiveSelection } from "@/lib/grid-live-selection";
import { resolveInitialScope } from "@/lib/live-list-scope";
import { LiveListScopeProvider } from "@/components/live/live-list-scope";
import { LiveCategoryPanel } from "@/components/live/live-category-panel";
import { easternDateKey, easternDefaultDayKey } from "@/lib/dates";
import { getLivePulseRows } from "@/server/data/live-pulse-rows";
import { LivePulseProvider, PulseScoresFeed } from "@/components/live/live-pulse";
import { LivePulseCard } from "@/components/live/live-pulse-chart";
import { ThemedPage } from "@/components/dashboard/themed-page";
import { LiveBanner } from "@/components/live/live-banner";
import { LiveScoresProvider } from "@/components/live/use-live-scores";
import { LiveGameJumpProvider } from "@/components/live/live-game-jump";
import type { LiveCategoryPick } from "@/lib/live-category-picks";

const EMPTY = "live-panel rounded-[18px] border p-10 text-center";

export default async function LivePage({
  searchParams,
}: {
  searchParams: { sport?: string; view?: string; gameId?: string; status?: string };
}) {
  const user = await requireUser();

  // No ?sport= means a fresh visit to /live: open on the league whose game is live or starts
  // first (getDefaultLiveSport), MLB when nothing is scheduled. A ?sport= in the URL - a tab
  // the viewer picked, a shared link - is never overridden. Tab order/visibility is untouched.
  const activeSport = searchParams.sport || (await getDefaultLiveSport());
  const sportLabel = LIVE_SPORTS.find((s) => s.key === activeSport)?.label ?? activeSport;

  // Only sports with categories beyond the universal set (every league tab
  // here has its own chip set today) get the category record query - for
  // anything else it'd just duplicate the Dashboard's all-sports breakdown.
  const leagueChipSet = chipSetForLeague(sportLabel);
  const hasSportSpecificCategories = leagueChipSet.length > DEFAULT_CHIP_SET.length;

  // The Heavy Consensus hit rate is the viewer's own, cached per viewer (24 h TTL,
  // cleared by refresh-scores); each game's consensus itself is worked out from the
  // picks below, client-side, so it costs no query of its own.
  // Picks Pulse (the chart card under the sport chips): the viewer's picks on today's slate, every sport, from a per-user
  // cached read (live-pulse-rows.ts: Data Cache under its own tag, busted when the day's picks or their grades change,
  // 15 min backstop).
  const pulseNow = new Date();
  const pulseDayKey = easternDefaultDayKey(pulseNow);
  const [{ odds, scores, expanderPicksByGame }, sportCategoryPanel, heavyRate, pulseRows] = await Promise.all([
    getLiveBoardData(user.id, activeSport, sportLabel, undefined, getFreshClientScoresForSport),
    hasSportSpecificCategories ? getSportCategoryPanelData(user.id, sportLabel) : Promise.resolve(null),
    getHeavyConsensusRate(user.id),
    getLivePulseRows(user.id, pulseDayKey).catch(() => []),
  ]);
  const sportCategoryBreakdown = sportCategoryPanel?.breakdown ?? [];

  // The category panel's slice of the board: just what a one-line pick row and
  // the board's own visibility rule need, not a second copy of every
  // ExpanderPick. gameIndex ties a pick to its card, which its row opens.
  const categoryPanelGames = odds.map((g) => ({ id: g.id, homeTeam: g.homeTeam, awayTeam: g.awayTeam, commenceTime: g.commenceTime }));
  const categoryPanelPicks: LiveCategoryPick[] = expanderPicksByGame.flatMap((gamePicks, gameIndex) =>
    gamePicks.map((p) => ({
      pickId: p.pickId,
      gameIndex,
      category: p.category,
      betDetail: p.betDetail,
      capperId: p.capperId,
      capperName: p.capperName,
      status: p.status,
      gameTime: p.gameTime,
    }))
  );

  // Board Pulse's slate is FIXED for the day: every game scheduled for today's
  // Eastern date, whether it's already Final (and thus hidden from the board by
  // orderBoardGames) or hasn't started yet. Taken straight from today's odds
  // snapshot here, never from the board's filtered/rendered list - that
  // coupling made "expected upsets today" shrink through the day as games
  // finalized (see board-pulse.ts and the note in live-scoreboard-ordering.ts).
  // Carried-over still-live games from last night are a different slate and are
  // excluded by the date match.
  const todayKey = easternDateKey(new Date());
  const boardPulseOdds = odds.filter((g) => easternDateKey(new Date(g.commenceTime)) === todayKey);

  // Only ever used to pick which empty-state message to show, never on its
  // own - getOddsForSport can return real cached odds for today even when
  // this is false (a prior successful fetch already populated OddsSnapshot,
  // and cache hits never touch the key at all), so gating the "not
  // configured" banner on this alone showed it right alongside real games.
  const hasApiKey = process.env.ODDS_API_KEY ? true : false;

  // MLB is currently the only sport with pregame odds detailed enough
  // (moneyline favorite + a totals line on every game) for Board Pulse to
  // mean anything - same "MLB-only for now" scoping as F5 ML/NRFI elsewhere
  // on this page.
  const showBoardPulse = activeSport === "baseball_mlb";

  // The view toggle, like the sport tabs, is a plain query param on this
  // same route (reached by a client-side navigation - see
  // live-banner-row.tsx) - not client-only state, and not localStorage/cookie
  // persisted anywhere - per the app-wide convention (sport tabs, the Picks
  // page's filters) of representing selection as a URL a Server Component
  // reads, rather than inventing a new client-only mechanism for this one
  // feature. That also means there's no stored "standard" preference from
  // before this rename to migrate: the old default view was simply the
  // absence of a `view` param, never an explicit value written anywhere.
  // Grid is now the default for a request with no `view` param at all;
  // "advanced" is kept as an explicit alias for Grid (unchanged from
  // before the rename) so existing bookmarked/shared ?view=advanced links
  // keep resolving to Grid, and "feed" is the explicit value for the
  // renamed Standard-now-Feed view. Sport tab links below carry `view`
  // forward so switching sport while on Feed doesn't silently drop back to
  // Grid's new default; they never carry gameId/team forward, which is
  // what "explicitly clears the old selection" means in practice - a fresh
  // nav with no gameId/team simply has nothing for resolveGridLiveSelection
  // to find, so it falls back to the new sport's first game on its own
  // (see grid-live-selection.ts).
  const isGrid = searchParams.view !== "feed";

  // ?status=live|pending (the Slate Bar's Live games / Pending cells): narrows the list to live games or
  // games not started yet. Anything else is no filter. Banner links drop it, so switching league or view clears it.
  const statusFilter = parseBoardStatusFilter(searchParams.status);

  // Initial selection for Grid Live, resolved server-side from this
  // request's own searchParams against the same board the client will
  // render (same odds, same orderBoardGames, matched against the initial
  // score snapshot). GridLiveBoard re-runs this exact function
  // client-side on every score poll tick to catch a selection that goes
  // stale after this initial render (e.g. the selected game finishing) -
  // see that component for why it can't be resolved once, here, and left
  // alone.
  // The list opens on today's and live games (orderBoardGames' todayOnly scope); a ?gameId= for a
  // later-day game opens it expanded, so the link still lands on that game.
  const initialScope = resolveInitialScope(
    odds.map((game) => ({ game, score: matchScoreToGame(scores, game, activeSport) })),
    todayKey,
    searchParams.gameId ?? null,
    new Date(),
    statusFilter ?? undefined
  );
  const initialSelection = isGrid ? resolveGridLiveSelection(initialScope.gameIds, searchParams.gameId ?? null) : null;

  // The one score poll on the page is mounted exactly when a board is, as
  // before - the category panel reads it through the provider and counts
  // nothing when there is no board to count.
  // A status filter that matches no game gets its own message instead of an empty board.
  const filterEmpty = statusFilter !== null && initialScope.gameIds.length === 0;
  const showGrid = odds.length > 0 && isGrid && initialSelection !== null && !filterEmpty;
  const showFeed = odds.length > 0 && !isGrid && !filterEmpty;

  const categoryPanel = (
    <LiveCategoryPanel
      // A league switch no longer reloads the page, so the open tile is dropped here instead.
      key={activeSport}
      sportKey={activeSport}
      sportLabel={sportLabel}
      chipSet={leagueChipSet.map((key) => ({ key, label: PICK_CATEGORY_LABELS[key] }))}
      items={sportCategoryBreakdown}
      games={categoryPanelGames}
      picks={categoryPanelPicks}
    />
  );
  const emptyState = (filterEmpty || (odds.length === 0 && hasApiKey)) && (
    <div className={EMPTY}>
      <p className="text-[13px] font-medium text-muted-foreground">{filterEmpty ? (statusFilter === "live" ? "No live games in " : "No games waiting to start in ") + leagueLabel(sportLabel) + " right now." : "No games found for this sport right now."}</p>
    </div>
  );

  return (
    <LivePulseProvider rows={pulseRows} dayKey={pulseDayKey} serverNowMs={pulseNow.getTime()} activeSport={activeSport} boardMounted={showGrid || showFeed} initialScores={scores}>
    {/* The banner: league chips (links, like the view toggle - see isGrid above), the
        Feed/Grid toggle and the Parlay slip control. */}
    <LiveBanner activeSport={activeSport} isGrid={isGrid} slipInRow={!showGrid} />
    <ThemedPage frost>
      {/* Picks Pulse: between the sport chips and the record by category, all sports, on every view. */}
      <LivePulseCard />
      {statusFilter && (
        <div className="mb-3 flex items-center justify-between gap-3 live-panel rounded-xl border px-3 py-2 text-[13px] font-semibold text-foreground">
          <span>{statusFilter === "live" ? "Showing live games only" : "Showing games that have not started"}</span>
          <Link href={"/live?sport=" + activeSport + "&view=" + (isGrid ? "advanced" : "feed")} className="flex min-h-11 items-center text-brand-700 dark:text-brand-300">
            Show all
          </Link>
        </div>
      )}

      {showGrid || showFeed ? (
        <LiveScoresProvider key={activeSport} activeSport={activeSport} initialScores={scores}>
          {/* A category-panel row sends the viewer to its game on whichever board is mounted. */}
          <LiveGameJumpProvider>
          <LiveListScopeProvider key={activeSport} sportKey={activeSport} initialShowAll={initialScope.showAll} statusFilter={statusFilter}>
          <PulseScoresFeed sportKey={activeSport} />
          {categoryPanel}
          {/* Grid Live's board fills the themed page's width; Feed's LiveScoreboard sits in the same full-width column. */}
          {showGrid && initialSelection && (
            <GridLiveBoard
              key={activeSport}
              activeSport={activeSport}
              sportLabel={sportLabel}
              odds={odds}
              initialScores={scores}
              matchedPicksByGame={expanderPicksByGame}
              initialSelection={initialSelection}
              heavyRate={heavyRate}
            />
          )}
          {showFeed && (
            <div>
              <LiveScoreboard
                key={activeSport}
                activeSport={activeSport}
                sportLabel={sportLabel}
                odds={odds}
                boardPulseOdds={boardPulseOdds}
                initialScores={scores}
                matchedPicksByGame={expanderPicksByGame}
                showBoardPulse={showBoardPulse}
                heavyRate={heavyRate}
              />
            </div>
          )}
          </LiveListScopeProvider>
          </LiveGameJumpProvider>
        </LiveScoresProvider>
      ) : (
        <>
          {categoryPanel}
          {emptyState}
        </>
      )}
    </ThemedPage>
    </LivePulseProvider>
  );
}
