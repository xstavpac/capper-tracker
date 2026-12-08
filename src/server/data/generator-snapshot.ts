// The Parlay Generator's snapshot: the pool of games and pending picks in scope,
// the slip's picks, and both record maps. One loader for both generators -
// Standard (actions/parlay-generate.ts) and Consensus Hybrid
// (actions/parlay-hybrid.ts) - so the pool, the window and the record hierarchy
// can never drift apart.
//
// Reads, per call: the slip's own rows (getOwnedSlipPickRows - none for an empty
// slip), one board per league needed (getLiveBoardData - sequential, as
// everywhere), and ONE record bundle (getCapperRecordBundle: every slip pick's
// and candidate's card - its in-league and all-time market record - and every
// candidate prop's per-market record, in a single query). Nothing about a pick or a game is taken from the client: the request
// names picks and games by id.
//
// For lib/parlay/scoring.ts the bundle also carries pricing and no all-leagues category pairs (a card already holds
// that record), slip picks get per-market prop records too, and the snapshot carries the platform rates
// (getPlatformCategoryRates: one small shared table behind the Data Cache).
import { getCapperRecordBundle, type PropMarketEntry } from "@/server/data/picks";
import { getPlatformCategoryRates } from "@/server/data/platform-category-rates";
import { buildPlatformRates, trimPlatformRates } from "@/lib/parlay/scoring";
import { propMarketKey } from "@/lib/prop-market-key";
import { propMarketRecordKey } from "@/lib/record-keys";
import { gameStatusFor } from "@/server/data/expander-pick";
import { hasKickedOff, isGameOver } from "@/lib/parlay/game-over";
import { getOwnedSlipPickRows, loadSlipBoards, offBoardSlipPick, picksOnBoards } from "@/server/data/parlay-slip-picks";
import { freshLiveFeedsForBoards, liveStatesFromFeeds } from "@/server/data/live-state";
import { withLiveState } from "@/lib/parlay/game-progress";
import type { PickCategoryKey } from "@/server/data/stats";
import { autoGenerateWindow } from "@/lib/parlay/auto-generate-window";
import { doubleheaderGameIds } from "@/lib/parlay/doubleheader";
import type { ParlayRejection } from "@/lib/parlay/leg-cap";
import type { GeneratorGame, GeneratorPick } from "@/lib/parlay/auto-generate";
import type { GeneratorSnapshot } from "@/lib/parlay/generator";
import type { SnapshotLeagueStats, SnapshotStats, TraceCollector } from "@/lib/parlay/run-trace";
import { priceStartedGames } from "@/server/data/live-prices";
import { freshMarketLines } from "@/server/data/swap-market-lines";
import { marketLinesFromBooks, newerMarketLines, type MarketLines } from "@/lib/parlay/market-lines";
import { isStarted } from "@/lib/parlay/game-progress";
import type { LiveListingGame } from "@/lib/parlay/live-price";

export const SLIP_CHANGED = "Your slip has changed - a pick was graded or removed. Refresh the page and try again.";

export type SnapshotScope = {
  // "Include live games" (include-live.ts): on, a started game's picks get FanDuel's live price
  // (live-prices.ts). Absent (Consensus Hybrid) is off: no live-price call.
  includeLive?: boolean;
  // League scope: the full slate (no targets) is these leagues' games in
  // Auto-Generate's window (auto-generate-window.ts).
  leagues: string[];
  slipPickIds: string[];
  targets: { gameId: string; leagueName: string }[];
};

// A full-slate game with pending picks that the snapshot left out: it has
// started and is past its progress cutoff (or is over), or it is outside Auto-Generate's window. From the boards
// already loaded - no read of its own. Only Consensus Hybrid's "Why only N games?"
// reads it.
export type SnapshotSkippedGame = { gameId: string; gameLabel: string; gameTime: string; leagueName: string; picks: number; reason: "started" | "outside-window" };

export type LoadedSnapshot = {
  snapshot: GeneratorSnapshot;
  skippedGames: SnapshotSkippedGame[];
  // The Odds API sport key each game lists under (gameId -> key), from its board
  // row: the key its event-level odds are asked for under.
  eventSportKeys: Record<string, string>;
};

// Every candidate prop's (capper, league, market key), deduped - picks with no
// key (game lines, a prop with no propMarket) send nothing.
export function propMarketEntriesOf(picks: GeneratorPick[]): PropMarketEntry[] {
  const out = new Map<string, PropMarketEntry>();
  for (const p of picks) {
    const key = propMarketKey({ betType: p.betType, sportName: p.leagueName, propMarket: p.propMarket });
    if (key) out.set(propMarketRecordKey(p.capperId, p.leagueName, key), { capperId: p.capperId, leagueSport: p.leagueName, propMarketKey: key });
  }
  return Array.from(out.values());
}

const withMarketLines = (lines: MarketLines | undefined): { marketLines?: MarketLines } => (lines ? { marketLines: lines } : {});

// The Swap modal's Hedge row lines (market-lines.ts), in place on `games`. No Odds API call:
//   - a started game: FanDuel's live listing when the build fetched one ("Include live games"), else none - a pre-game
//     line is never shown for a game under way;
//   - pre-game: market by market, the newer of the board's line and the import's latest listing (swap-market-lines.ts:
//     one trimmed, shared-cached read per sport per 10 minutes fleet-wide, only for sports with an upcoming game here).
export async function addHedgeMarketLines(
  games: GeneratorGame[],
  liveListings: Map<string, LiveListingGame[]>,
  sportKeyOf: Map<string, string>,
  now: Date,
  readFresh: (sportKey: string) => Promise<Map<string, MarketLines>> = freshMarketLines
): Promise<void> {
  const asOf = now.toISOString();
  const upcomingSports = new Set<string>();
  for (const g of games) if (!isStarted(g, now)) upcomingSports.add(sportKeyOf.get(g.leagueName) ?? g.sportKey ?? "");
  upcomingSports.delete("");
  const fresh = new Map<string, Map<string, MarketLines>>();
  await Promise.all(Array.from(upcomingSports, async (s) => void fresh.set(s, await readFresh(s))));
  for (const g of games) {
    if (isStarted(g, now)) {
      const listed = liveListings.get(g.leagueName)?.find((e) => e.id === g.gameId);
      const live = listed ? marketLinesFromBooks([{ key: "fanduel", title: "FanDuel", markets: listed.markets }], listed.homeTeam, listed.awayTeam, asOf, true) : undefined;
      if (live) g.marketLines = live;
      else delete g.marketLines;
      continue;
    }
    const newer = fresh.get(sportKeyOf.get(g.leagueName) ?? g.sportKey ?? "")?.get(g.gameId);
    const lines = newerMarketLines(g.marketLines, newer);
    if (lines) g.marketLines = lines;
  }
}

// `trace` (diagnostics only, run-trace.ts) is told what the loader read and where the picks went; nothing it
// does reaches the snapshot.
export async function loadGeneratorSnapshot(userId: string, scope: SnapshotScope, now: Date, trace?: TraceCollector): Promise<LoadedSnapshot | ParlayRejection> {
  const rows = await getOwnedSlipPickRows(userId, scope.slipPickIds);
  if (rows.length !== scope.slipPickIds.length || rows.some((r) => r.status !== "PENDING")) return { error: SLIP_CHANGED };

  // Every league anything comes from: the scope, the targets, the slip.
  const pickStats: Record<string, { fetched: number; matched: number }> | undefined = trace ? {} : undefined;
  const boards = await loadSlipBoards(userId, rows, [...scope.leagues, ...scope.targets.map((t) => t.leagueName)], pickStats);
  const onBoard = picksOnBoards(boards, scope.slipPickIds);
  const rowById = new Map(rows.map((r) => [r.id, r]));
  // Every live game's progress and score, from the score feed's shared cache (no DB read): what keeps a
  // started game in the pool up to its sport's cutoff, and the "Started · Q2 4:12 · 45-41" line.
  // Read no older than LIVE_STATE_MAX_AGE_MS (fresh-live-scores.ts): the shared cache can serve an entry hours
  // old. A league that cannot be read fresh is UNAVAILABLE - its started games go by time since start only.
  const feeds = await freshLiveFeedsForBoards(boards, now);
  const liveStates = liveStatesFromFeeds(boards, feeds);
  const slipPicks: GeneratorPick[] = scope.slipPickIds.map((id) => {
    const p = onBoard.get(id) ?? offBoardSlipPick(rowById.get(id)!, boards);
    return withLiveState(p, liveStates.get(p.gameId) ?? null);
  });
  const slipGameIds = new Set(slipPicks.map((p) => p.gameId));
  const targetIds = new Set(scope.targets.map((t) => t.gameId));
  const fullSlate = scope.targets.length === 0;

  const games: GeneratorGame[] = [];
  const skippedGames: SnapshotSkippedGame[] = [];
  const eventSportKeys: Record<string, string> = {};
  const leagueStats: SnapshotLeagueStats[] = [];
  const gameStats: SnapshotStats["games"] = [];
  for (const { key, label, board } of boards) {
    const stats: SnapshotLeagueStats = { league: label, boardGames: board.odds.length, pickRowsFetched: pickStats?.[label]?.fetched ?? 0, pickRowsMatched: pickStats?.[label]?.matched ?? 0, pickRowsUnmatched: 0, matchedPending: 0, gamesWithPending: 0, gamesKept: 0 };
    leagueStats.push(stats);
    const inWindow = autoGenerateWindow(label, board.odds.map((g) => g.commenceTime), now);
    // From the whole board: the other game of a doubleheader may already be under way.
    const doubleheaders = doubleheaderGameIds(board.odds, board.scores);
    board.odds.forEach((game, i) => {
      // A live game is fine for a target or a slip pick (it is priced as posted);
      // only a game that is over is skipped. The full slate keeps a game under way
      // while it is within its sport's progress cutoff (inWindow, game-progress.ts).
      // From the fresh read, never the board's own (cached) scores.
      const feed = feeds.get(key);
      const stateUnavailable = !feed || feed.kind === "UNAVAILABLE";
      const gameStatus = feed && feed.kind !== "UNAVAILABLE" ? gameStatusFor(feed.scores, game, key) : null;
      const liveState = liveStates.get(game.id) ?? null;
      // Copies, never the board's own objects (the board can be a cached value); a pick's odds stay as stored.
      const picks = board.expanderPicksByGame[i]
        .filter((p): p is GeneratorPick => p.status === "PENDING" && typeof p.datePosted === "string")
        // The game's status from the same fresh read, so the card (live badge, price label) agrees with the pool.
        .map((p) => withLiveState(p.gameStatus === gameStatus ? p : { ...p, gameStatus }, liveState));
      const over = isGameOver({ gameTime: game.commenceTime, gameStatus }, now);
      const wanted =
        !over &&
        (targetIds.has(game.id) || slipGameIds.has(game.id) || (fullSlate && scope.leagues.includes(label) && inWindow(game.commenceTime, { gameStatus, liveState, stateUnavailable })));
      if (trace) {
        const matched = board.expanderPicksByGame[i].length;
        stats.matchedPending += picks.length;
        if (picks.length > 0) stats.gamesWithPending++;
        if (wanted) stats.gamesKept++;
        if (matched > 0 && gameStats.length < 80) {
          const why = wanted ? "kept" : over ? "over" : hasKickedOff(game.commenceTime, now) ? "started" : fullSlate && scope.leagues.includes(label) ? "outside-window" : "not-targeted";
          gameStats.push([label, picks[0]?.gameLabel ?? game.awayTeam + " @ " + game.homeTeam, matched, picks.length, why]);
        }
      }
      if (!wanted) {
        if (fullSlate && scope.leagues.includes(label) && picks.length > 0) {
          const reason = over || hasKickedOff(game.commenceTime, now) ? "started" : "outside-window";
          skippedGames.push({ gameId: game.id, gameLabel: picks[0].gameLabel ?? game.awayTeam + " @ " + game.homeTeam, gameTime: game.commenceTime, leagueName: label, picks: picks.length, reason });
        }
        return;
      }
      games.push({
        gameId: game.id,
        gameLabel: picks[0]?.gameLabel ?? game.awayTeam + " @ " + game.homeTeam,
        gameTime: game.commenceTime,
        gameStatus,
        ...(liveState ? { liveState } : {}),
        ...(stateUnavailable ? { stateUnavailable: true } : {}),
        leagueName: label,
        picks,
        doubleheader: doubleheaders.has(game.id),
        sportKey: game.sportKey ?? key,
        // The board's own lines (already loaded, each market stamped with its book's last_update): the Hedge row's base.
        ...withMarketLines(marketLinesFromBooks(game.bookmakers ?? [], game.homeTeam, game.awayTeam, null)),
      });
      eventSportKeys[game.id] = game.sportKey ?? key;
    });
  }

  // ONE record bundle: every slip pick's and candidate's card. A slip pick's
  // is what its row shows and how two conflicting slip picks are ranked; a
  // candidate's in-league record (all-time when it has none) is the 55% gate,
  // the score's records, Hedge and Contrarian (recordForGate). A candidate
  // player prop with a market key (prop-market-key.ts) also gets its per-market
  // record - only the slate's own (capper, league, market) entries - which is
  // what recordForGate gates and ranks it on; counted from games before `now`.
  // Live prices for started games (live-prices.ts): one shared-cached Odds API call per league, only with
  // "Include live games" on and a started game in the pool. A failure keeps posted prices. No DB read.
  const sportKeyOf = new Map(boards.map((b) => [b.label, b.key]));
  const live = await priceStartedGames({ games: games.splice(0), slipPicks: slipPicks.splice(0), includeLive: scope.includeLive === true, sportKeyOf: (l) => sportKeyOf.get(l) }, now);
  games.push(...live.games);
  slipPicks.push(...live.slipPicks);
  await addHedgeMarketLines(games, live.listings, sportKeyOf, now);
  const candidates = games.flatMap((g) => g.picks);
  if (trace) {
    for (const s of leagueStats) s.pickRowsUnmatched = Math.max(0, s.pickRowsFetched - s.pickRowsMatched);
    trace.extras({ snapshot: { leagues: leagueStats, poolPicks: candidates.length, games: gameStats, liveFeeds: Object.fromEntries(boards.map((b) => [b.label, feeds.get(b.key)?.kind ?? "UNAVAILABLE"])) } });
  }
  const { leagueRecords, categoryRecords, propMarketRecords } = await getCapperRecordBundle(userId, {
    leagueEntries: [...slipPicks, ...candidates].map((p) => ({ capperId: p.capperId, leagueSport: p.leagueName, category: p.category })),
    categoryPairs: [],
    propMarketEntries: propMarketEntriesOf([...slipPicks, ...candidates]),
    asOf: now,
    includePricing: true,
  });
  const rateRows = await getPlatformCategoryRates();

  return {
    snapshot: {
      builtAt: now.toISOString(),
      games,
      slipPicks,
      targets: scope.targets.map((t) => t.gameId),
      leagueRecords,
      categoryRecords,
      propMarketRecords,
      platformRates: trimPlatformRates(buildPlatformRates(rateRows), [...slipPicks, ...candidates]),
      platformRateRows: rateRows.length,
      livePricing: live.livePricing,
    },
    eventSportKeys,
    skippedGames,
  };
}
