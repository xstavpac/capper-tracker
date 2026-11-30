"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { OddsGame, ScoreGame } from "@/server/data/odds";
import { orderBoardGames, matchScoreToGame, hiddenLaterGameCount } from "@/components/live/live-scoreboard-ordering";
import { useLiveListScope } from "@/components/live/live-list-scope";
import { needsExpandToShow } from "@/lib/live-list-scope";
import { easternDateKey } from "@/lib/dates";
import { useSharedLiveScores } from "@/components/live/use-live-scores";
import { resolveGridLiveSelection, type GridLiveSelection } from "@/lib/grid-live-selection";
import { buildGridLiveGamePanelData } from "@/components/live/grid-live-team-panel-data";
import { GridLiveGameList } from "@/components/live/grid-live-game-list";
import { GameDetailPanel } from "@/components/live/team-picks-panel";
import { scoreLogos } from "@/lib/team-logo";
import { boardTeamRecords } from "@/lib/feed-team-record";
import type { HeavyConsensusRate } from "@/lib/heavy-consensus";
import type { ExpanderPick } from "@/components/live/game-picks-expander";
import { getLiveGameProgress } from "@/lib/live-game-progress";
import { GAME_NAV_ROW_HEIGHT } from "@/components/live/game-nav-row";
import { useRegisterLiveGameJump } from "@/components/live/live-game-jump";

// Grid Live's client shell: a compact game list beside a fixed
// game-detail picks panel. Data assembly (odds, scores, picks, team-group
// classification) is entirely server-computed in live/page.tsx and passed
// down as props here, unchanged from how LiveScoreboard already receives it
// - this component adds no second data-fetching path, only the live-score
// poll (shared via useLiveScores, the same hook Feed Live now uses) and
// the selection/fallback logic below.
//
// Selection (`gameId`) is mirrored into the URL (per the app-wide convention
// of representing selection as a query param a Server Component can read on
// refresh/share) but is driven by CLIENT state, not by navigating to a new
// URL: `initialSelection` seeds that state from what the server resolved on
// this request's own searchParams via resolveGridLiveSelection, and a
// game click (GridLiveGameList's onSelectGame) updates the state
// directly, then calls router.replace only to keep the address bar in sync -
// it does NOT wait on or remount from that navigation. Every game's odds/
// score/picks are already present in this component's props (the whole
// board's worth, not just the selected game's), so switching games never
// needs a server round-trip; doing it as a real <Link> navigation instead
// (the previous implementation) re-ran live/page.tsx's full data fetch on
// every click, which was the cause of a flicker + scroll-to-top there.
//
// The poll-tick effect below still exists to react to something the URL/
// clicks can't: a live poll tick finalizing the selected game out from under
// the viewer. On every tick it re-runs the SAME shared resolver against the
// freshly-sorted game list; if the previously-selected game dropped out, it
// falls back (first game in the new list) and syncs both client state and
// the URL.
export function GridLiveBoard({
  activeSport,
  sportLabel,
  odds,
  initialScores,
  matchedPicksByGame,
  initialSelection,
  heavyRate,
}: {
  activeSport: string;
  sportLabel: string;
  odds: OddsGame[];
  initialScores: ScoreGame[];
  matchedPicksByGame: ExpanderPick[][];
  initialSelection: GridLiveSelection;
  // The viewer's own Heavy Consensus hit rate, for the detail panel's pills.
  heavyRate: HeavyConsensusRate | null;
}) {
  const router = useRouter();
  const scores = useSharedLiveScores();
  const [selection, setSelection] = useState(initialSelection);

  // Mobile stacks the panel below the game list (see this component's
  // grid-cols-1/lg:grid-cols-[...] below), so a click there leaves the panel
  // off-screen until the user manually scrolls. Desktop already shows both
  // side by side, so it must never scroll here - same counter-triggered
  // pattern as bulk-import-form.tsx's resultsRef (a plain ref + an effect
  // gated on `scrollTrigger > 0` so it can't fire on mount), but ALSO gated
  // on the live lg: breakpoint check so desktop is untouched even though the
  // counter still bumps there. The counter is only ever bumped from
  // handleSelectGame - a deliberate click - never from the poll-tick
  // auto-fallback effect below, so a game auto-finalizing out from under the
  // viewer can't yank their scroll position.
  const panelRef = useRef<HTMLDivElement>(null);
  const [scrollTrigger, setScrollTrigger] = useState(0);

  useEffect(() => {
    if (scrollTrigger === 0) return;
    if (window.matchMedia("(min-width: 1024px)").matches) return;
    panelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [scrollTrigger]);

  // Desktop's scroll targets: the leading team section's header inside
  // GameDetailPanel (the common case), or this empty-state div when no game
  // is resolved at all (selection.gameId doesn't match any game - see
  // panelData below). No sticky/fixed nav exists anywhere in this app (this
  // was checked, not assumed), so there's no covering header to clear -
  // scroll-mt-4 on the header (team-picks-panel.tsx) is just breathing room,
  // not a clearance offset.
  const firstHeaderRef = useRef<HTMLDivElement>(null);
  const emptyStateRef = useRef<HTMLDivElement>(null);

  // Desktop's side-by-side layout (see the grid-cols-1/lg:grid-cols-[...]
  // below) never needed the mobile effect above - both columns are already
  // on screen together - EXCEPT that the page itself scrolls independently
  // of either column, so on a long slate (the game list is taller than the
  // panel) a click on a game near the bottom of the list leaves the panel's
  // content changed but still scrolled out of view above the fold. This
  // scrolls the PAGE, not either column, to bring the newly-selected game's
  // first team header into view - not the panel's top edge, since that would
  // also drag the score/progress-bar area into view for no reason when the
  // header itself is the useful landing spot. Same scrollTrigger counter as
  // the mobile effect (deliberate click only, never the poll-tick
  // auto-fallback effect below - see this file's header comment). Skips the
  // scroll entirely when the target is already fully on screen, so clicking
  // a game near the top of the list never causes a pointless jump.
  useEffect(() => {
    if (scrollTrigger === 0) return;
    if (!window.matchMedia("(min-width: 1024px)").matches) return;
    const target = firstHeaderRef.current ?? emptyStateRef.current;
    if (!target) return;

    // The pinned Prev/Next row covers the top of the viewport, so the header only counts as
    // visible below it. When the row exists, land with the card's own top (row + matchup title)
    // at the viewport top rather than the header at 16px: the row would otherwise sit on the title.
    const card = target.closest("section");
    if (card?.querySelector("[data-game-nav-row]")) {
      target.style.scrollMarginTop = Math.max(16, target.getBoundingClientRect().top - card.getBoundingClientRect().top) + "px";
    }
    const rect = target.getBoundingClientRect();
    const alreadyVisible = rect.top >= GAME_NAV_ROW_HEIGHT && rect.bottom <= window.innerHeight;
    if (alreadyVisible) return;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    target.focus({ preventScroll: true });
  }, [scrollTrigger]);

  // Mirrors LiveScoreboard's own `initialScores` resync: a sport switch
  // remounts this component (see live/page.tsx's key={activeSport}), but the
  // effect also covers a same-mount prop change (e.g. a fresh server
  // response after this component's own router.replace below).
  useEffect(() => {
    setSelection(initialSelection);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initialSelection is a fresh object every render; compare by its fields instead of identity
  }, [initialSelection.gameId]);

  const gamesWithScores = useMemo(
    () =>
      odds.map((game, gameIndex) => ({
        game,
        gameIndex,
        score: matchScoreToGame(scores, game, activeSport),
      })),
    [odds, scores, activeSport]
  );
  // The list shows today's and live games until "See more" is on (live-list-scope.tsx); the
  // category panel and Feed read the same toggle. Only what is DISPLAYED narrows - odds and
  // matchedPicksByGame above still cover the whole lookahead window.
  const { showAll, setShowAll, statusFilter } = useLiveListScope();
  const sortedGames = useMemo(
    () => orderBoardGames(gamesWithScores, easternDateKey(new Date()), new Date(), { todayOnly: !showAll, status: statusFilter ?? undefined }),
    [gamesWithScores, showAll, statusFilter]
  );
  const hiddenCount = useMemo(
    () => hiddenLaterGameCount(gamesWithScores, easternDateKey(new Date()), new Date(), statusFilter ?? undefined),
    [gamesWithScores, statusFilter]
  );
  const sortedGameIds = useMemo(() => sortedGames.map(({ game }) => game.id), [sortedGames]);

  // Re-check the current selection against the live-updated game list on
  // every poll tick. Reads/writes React state from inside an effect (not
  // during render) specifically to catch the "selected game just went
  // Final and fell out of sortedGameIds" case - see the file header.
  useEffect(() => {
    const resolved = resolveGridLiveSelection(sortedGameIds, selection.gameId);
    if (resolved.gameId === selection.gameId) return;

    setSelection(resolved);
    // `view=advanced` is the query-param value for this toggle, kept
    // unchanged from before the Grid rename to avoid breaking bookmarked/
    // shared links - see live/page.tsx's isGrid.
    const params = new URLSearchParams({ sport: activeSport, view: "advanced" });
    if (resolved.gameId) params.set("gameId", resolved.gameId);
    if (statusFilter) params.set("status", statusFilter);
    router.replace("/live?" + params.toString(), { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sortedGameIds is the only thing that should re-trigger this check; selection is read, not depended on, to avoid re-running on the very setSelection this effect performs
  }, [sortedGameIds]);

  // A game click updates the client state directly (no remount, no data
  // refetch - see the file header) and mirrors the choice into the URL via
  // replace so a refresh/share lands back on the same game; `scroll: false`
  // keeps this from also fighting the "don't jump the page" fix with its own
  // scroll reset.
  function handleSelectGame(gameId: string) {
    // A game the collapsed list hides (a jump from elsewhere, a link) opens the list first, in
    // the same render as the selection, so the poll-tick check below finds it on the board.
    if (!showAll && needsExpandToShow(gamesWithScores, easternDateKey(new Date()), gameId)) setShowAll(true);
    setSelection({ gameId });
    router.replace("/live?sport=" + activeSport + "&view=advanced&gameId=" + gameId + (statusFilter ? "&status=" + statusFilter : ""), { scroll: false });
    setScrollTrigger((t) => t + 1);
  }

  // A row in the category panel above selects its game exactly as a click in
  // the game list does.
  useRegisterLiveGameJump(handleSelectGame);

  // Double-click only - a real navigation (router.push, not the replace()
  // above) to Feed Live's own game-card page. Deliberately not folded
  // into handleSelectGame: that one exists specifically to AVOID a
  // navigation on every game click (see file header), while this is opening
  // a genuinely different view (head-to-head header, full picks list) that
  // Grid's in-panel GameDetailPanel has no equivalent for.
  // Carries an explicit view=advanced so the detail page's "Back to Live"
  // link can mirror it back out and land the user on Grid again, rather
  // than relying on Grid merely being live/page.tsx's current default.
  function handleOpenGame(gameId: string) {
    router.push("/live/" + gameId + "?sport=" + activeSport + "&view=advanced");
  }

  const selectedIndex = selection.gameId ? sortedGameIds.indexOf(selection.gameId) : -1;
  const selectedEntry = selectedIndex >= 0 ? sortedGames[selectedIndex] : undefined;

  const panelData =
    selectedEntry &&
    buildGridLiveGamePanelData(
      selectedEntry.game,
      activeSport,
      sportLabel,
      matchedPicksByGame[selectedEntry.gameIndex] ?? [],
      scoreLogos(selectedEntry.score),
      boardTeamRecords(selectedEntry.score, selectedEntry.game, activeSport)
    );

  // Selected game's live progress (see lib/live-game-progress.ts) - null for
  // a preview/final game or a sport/state this doesn't cover yet. Computed
  // once here (not inside GameDetailPanel) since it needs the same
  // score/activeSport GridLiveGameList already derives its own per-card
  // progress from, and both places should read the identical value for the
  // identical game rather than each deriving it independently.
  const selectedProgress = selectedEntry ? getLiveGameProgress(activeSport, selectedEntry.score) : null;

  return (
    <div className="grid grid-cols-1 items-start gap-3.5 lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)] min-[1500px]:grid-cols-[minmax(0,380px)_minmax(0,1fr)] min-[1700px]:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
      <GridLiveGameList
        sortedGames={sortedGames}
        hiddenCount={hiddenCount}
        matchedPicksByGame={matchedPicksByGame}
        activeSport={activeSport}
        sportLabel={sportLabel}
        selectedGameId={selection.gameId}
        onSelectGame={handleSelectGame}
        onOpenGame={handleOpenGame}
      />
      <div ref={panelRef}>
        {panelData ? (
          <GameDetailPanel
            data={panelData}
            commenceTime={selectedEntry.game.commenceTime}
            pickCount={(matchedPicksByGame[selectedEntry.gameIndex] ?? []).length}
            progress={selectedProgress}
            firstHeaderRef={firstHeaderRef}
            heavyRate={heavyRate}
            nav={{
              index: selectedIndex,
              total: sortedGameIds.length,
              onPrev: () => selectedIndex > 0 && handleSelectGame(sortedGameIds[selectedIndex - 1]),
              onNext: () => selectedIndex < sortedGameIds.length - 1 && handleSelectGame(sortedGameIds[selectedIndex + 1]),
            }}
            slipGame={{
              gameId: selectedEntry.game.id,
              gameLabel: panelData.away.teamLabel + " @ " + panelData.home.teamLabel,
              gameTime: selectedEntry.game.commenceTime,
              gameStatus: selectedEntry.score?.status ?? null,
              leagueName: sportLabel,
            }}
          />
        ) : (
          <div
            ref={emptyStateRef}
            tabIndex={-1}
            className="live-panel scroll-mt-4 rounded-[18px] border p-10 text-center outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
          >
            <p className="text-[13px] font-medium text-muted-foreground">No games found for this sport right now.</p>
          </div>
        )}
      </div>
    </div>
  );
}
