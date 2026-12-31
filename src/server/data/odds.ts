import { unstable_cache, revalidateTag } from "next/cache";
import { matchScoreEitherWay, teamOrientation } from "@/lib/score-orientation";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { sameEasternDay, easternDateKey, addDaysToDateKey, closestByTime, withinDateDriftDays, APP_TIME_ZONE, secondsUntilEasternMidnight } from "@/lib/dates";
import { isSportInSeason, oddsApiRequestKeys } from "@/lib/sport-seasons";
import type { OddsFetchStatus, BackfillStatus } from "@/lib/odds-cron-status";
import { findSameDayDuplicateEvents, warnSameDayDuplicateEvents } from "@/lib/odds-duplicate-events";
import { teamNamesMatch, teamNameEndsWith } from "@/lib/team-name-match";
import { cacheKeys } from "@/lib/cache-keys";
import { memoizeWithTtl, resolveTtlSeconds } from "@/server/data/ttl-memo";
import { espnFeedStatus, isUnplayed, mlbFeedStatus, resolveFeedStatus } from "@/lib/feed-game-status";
import { cachedByTag } from "@/server/data/cached";
import { persistOddsApiUsage } from "@/server/data/odds-api-usage";
import { mlbLogoUrl, normalizeEspnLogoUrl } from "@/lib/team-logo";
import { espnCompetitorRecord, mlbLeagueRecord } from "@/lib/feed-team-record";
import { getBoardGamesProjection, readOddsEvents, readSnapshotData, type OddsEventRow } from "@/server/data/odds-projections";
import { OddsSnapshotMissingError, readSnapshotOrSeed, type OddsSeedDeps } from "@/server/data/odds-seed-claim";
import { PRICING_BOOKMAKERS_PARAM, SHARP_PRICING_BOOK, pricingBooks } from "@/server/data/pricing-book";
import { getStoredSchedule, getUpcomingScheduleGames } from "@/server/data/schedule-store";
import { scheduleWindowKeys } from "@/lib/schedule-store";
import { MMA_LABEL, MMA_SPORT_KEY, ufcEventsToGames, eventsNeedingFightResults, fightResultsFromFightPage, withFightResults } from "@/lib/ufc-fights";
import { consensusSpreadPoint } from "@/lib/spread-sign-check";

// Live scores are current-ish data polled every 25s per open /live tab -
// keep the window tight (env-overridable, clamped 1-300s).
//
// The odds snapshot only changes when a write path runs (the daily seed, the
// every-4h backfill, the NFL / NHL prop enrichments, an on-demand seed of a
// missing row), and every write that can replace a cached value calls
// revalidateTag right after it (odds-snapshot-write-guard-acceptance-test.ts
// pins that). So this TTL is a backstop for a FAILED invalidation, not a
// freshness window - and every expiry re-reads the whole snapshot (~400KB for
// a Saturday NCAAF board), so it is 1 hour, not the old 60s. Worst case, when
// a write's revalidateTag call itself fails (logged, the write still lands):
// readers keep the pre-write snapshot for up to this TTL, plus the one stale
// read that triggers the background refresh after it - e.g. a late game the
// backfill added, or newly enriched prop prices, show up to ~1h late.
// Env-overridable up to 6h (ODDS_CACHE_TTL_SECONDS).
const LIVE_SCORES_TTL_SECONDS = resolveTtlSeconds(process.env.LIVE_SCORES_TTL_SECONDS, 15);
const ODDS_CACHE_TTL_SECONDS = resolveTtlSeconds(process.env.ODDS_CACHE_TTL_SECONDS, 3600, 6 * 3600);

// The Odds API returns x-requests-remaining / -used / -last on every response.
// Once `remaining` drops below this, the per-call credits log escalates from
// info to warning, so an imminent monthly-cap exhaustion is visible in the
// logs BEFORE fetches start failing - the failure mode that silently blanked
// the Live/odds board for stretches of late 2026 on the free tier. Default is
// deliberately generous (roughly a day's worth of fetch budget) so the
// warning leads the actual outage by days, not minutes. Env-overridable.
const ODDS_API_CREDITS_LOW_WATERMARK = Number(process.env.ODDS_API_CREDITS_LOW_WATERMARK) || 1000;

export type OddsGame = {
  id: string;
  sportKey: string;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
  bookmakers: {
    key: string;
    title: string;
    markets: {
      key: string;
      // Present on every market the Odds API returns (confirmed on real
      // player_anytime_td data, see nfl-prop-odds.ts) - was never typed
      // here before because nothing read it; kept optional since old
      // cached OddsSnapshot rows (written before this field was read)
      // won't have it.
      last_update?: string;
      outcomes: {
        name: string;
        price: number;
        point?: number;
        // Player-prop-only: the Odds API puts the subject's name here, not
        // in `name` (which stays "Over"/"Under"/"Yes" for props - see
        // nfl-prop-odds.ts). Absent for h2h/spreads/totals outcomes, where
        // `name` alone (a team name) already identifies the outcome.
        description?: string;
      }[];
    }[];
  }[];
  // Pinnacle's game lines, kept out of `bookmakers` (fetchMergedOddsListing): only import price lookups read them
  // (pricing-book.ts pricingBooks), so every screen and model reading `bookmakers` shows the US books it always did.
  // Absent when Pinnacle does not list the game, and on rows written before it was requested. The card projection
  // (getBoardGamesProjection) drops it.
  sharpBookmakers?: OddsGame["bookmakers"];
};

// One entry per inning that has started. `runs` is null (not 0) for a half
// that hasn't been played yet - the schedule endpoint's linescore just omits
// the "runs" key on an in-progress/upcoming half, and collapsing that to 0
// would make "hasn't batted yet" indistinguishable from "batted and scored
// nothing," which situational reads like "scored first" depend on.
export type ScoreGameInning = {
  num: number;
  home: { runs: number } | null;
  away: { runs: number } | null;
};

// One period's points / goals / runs for each side: quarters (NBA, WNBA, NFL,
// NCAAF), halves (NCAAB), periods (NHL) or innings (MLB), then any overtime.
// The linescore shape segmentFromLinescore (lib/settle.ts) reads; entry i is
// period i + 1.
export type ScoreGameSegment = { home: number; away: number };

export type ScoreGame = {
  id: string;
  homeTeam: string;
  awayTeam: string;
  // "postponed" / "cancelled": see FeedGameStatus (lib/feed-game-status.ts). Never scored.
  status: "preview" | "live" | "final" | "postponed" | "cancelled";
  scores: { name: string; score: string }[] | null;
  commenceTime: string;
  // MLB-only (from the schedule endpoint's `hydrate=linescore`) - "Top"/
  // "Bottom"/"Middle"/"End" + an ordinal like "9th". Null for preview/final
  // games and for every ESPN-backed sport (innings are baseball-specific).
  inningHalf: string | null;
  inningOrdinal: string | null;
  // MLB-only, same `hydrate=linescore` payload as inningHalf/inningOrdinal -
  // populated for live and final games, null for preview and for every
  // ESPN-backed sport.
  innings: ScoreGameInning[] | null;
  // Per-period scores for live and final games, the same shape for every
  // sport: ESPN's competitors[].linescores, or MLB's innings above. The period
  // in progress is included with its score so far. Null before the game and
  // when the feed sent none; absent for CFL and schedule-only rows.
  segments?: ScoreGameSegment[] | null;
  // ESPN-backed sports only (NBA/WNBA/NFL/NCAAF/NHL, via getEspnScores'
  // shared mapping) - the scoreboard's own `status.period` (quarter/period
  // number, 1-based, >4/>3 in OT) and `status.displayClock` ("12:34" mm:ss
  // remaining in that period). Populated for live games only; null for
  // preview/final and for every non-ESPN sport (MLB, CFL). Optional (not
  // just nullable) so the many existing ScoreGame literals elsewhere
  // (tests, live-ticker.ts, oddsGameToScheduleGame) don't all need updating
  // just to add "period: null, clock: null" - undefined and null both mean
  // "no live-progress data" to every reader.
  period?: number | null;
  clock?: string | null;
  // When this row was read from ESPN / MLB Stats API (ISO). Stamped by
  // fetchLiveScoresUncached, so a value served from the Data Cache still says
  // how old it really is (unstable_cache returns an expired entry as is - see
  // fresh-live-scores.ts). Sent to browsers too, so a client can tell a stale
  // cache entry from current state.
  fetchedAt?: string;
  // MLB only - the MLB Stats API schedule's own doubleheader metadata
  // (already present in the `hydrate=linescore` response getMlbLiveScores
  // fetches, previously read but not captured here). gameNumber is 1 or 2
  // for a leg of a doubleheader, null for a single game. doubleHeaderStatus
  // is the raw API flag: "Y" (traditional doubleheader, two full 9-inning
  // games), "S" (split doubleheader, separate admissions/times), or "N" (not
  // a doubleheader). Both null/undefined for every non-MLB sport. This is
  // the authoritative signal pickBestScheduleCandidate trusts over its own
  // start-time-order fallback - see that function's own comment.
  gameNumber?: number | null;
  doubleHeaderStatus?: "Y" | "S" | "N" | null;
  // NCAAF only (see getNcaafLiveScores) - ESPN's own split of each team's
  // display name: the school ("Montana State") and its short form ("Montana
  // St"). Catalog import derives team recognition for schools outside the
  // hand-kept list from these (lib/feed-teams.ts). Absent for every other sport.
  homeLocation?: string;
  awayLocation?: string;
  homeShortName?: string;
  awayShortName?: string;
  // NCAAF only: an FCS-vs-FCS game, on the feed for import matching and
  // grading alone. The odds feed has no line for it, so /live has no card to
  // put its score on - toClientScores drops it before anything is sent to a
  // browser.
  fcsOnly?: true;
  // Team logo image URLs (ESPN's logo CDN), for the Live page. ESPN-backed pro
  // leagues read the scoreboard's own `team.logo`; MLB maps its Stats API team id
  // to ESPN's abbreviation (lib/team-logo.ts). Absent/null when the feed gave none:
  // the UI then keeps its team-color mark. Safe to send to browsers.
  homeLogoUrl?: string | null;
  awayLogoUrl?: string | null;
  // Each team's overall record as this same response carries it ("8-3"; NHL "11-14-2" W-L-OTL), for the Live
  // card's team headers (lib/feed-team-record.ts). Absent when the feed gave none. Safe to send to browsers.
  homeRecord?: string;
  awayRecord?: string;
  // The feed sent no score for at least one side, and `scores` shows "0" in its
  // place for display. persistFinalScores never writes a result from such a
  // game. Server-only: toClientScores drops it.
  scoreMissing?: true;
  // MMA (UFC) finals only - the fight's length and scheduled length in seconds (lib/ufc-fights.ts). Round totals and
  // goes the distance grade from it; persistFinalScores stores it in firstFiveHomeScore / firstFiveAwayScore.
  fightClock?: { elapsedSeconds: number; scheduledSeconds: number };
  // ESPN's own season type for this game (event.season.type: 1 = preseason).
  // Absent when the feed gave none (and for every non-ESPN sport):
  // persistFinalScores then falls back to the configured date window.
  // Server-only: toClientScores drops it.
  preseason?: boolean;
};

export const LIVE_SPORTS = [
  { key: "americanfootball_nfl", label: "NFL" },
  { key: "basketball_nba", label: "NBA" },
  { key: "baseball_mlb", label: "MLB" },
  { key: "icehockey_nhl", label: "NHL" },
  { key: "basketball_wnba", label: "WNBA" },
  { key: "americanfootball_ncaaf", label: "NCAAF" },
  { key: "basketball_ncaab", label: "NCAAB" },
  // UFC fights (lib/ufc-fights.ts): moneylines only for now. The Odds API's one MMA key carries every promotion; the
  // snapshot keeps only fights on ESPN's UFC card, and is fetched only on a UFC card day (ufcCardToday).
  { key: MMA_SPORT_KEY, label: MMA_LABEL },
];

// The leagues the parlay tools (Auto-Generate, the FanDuel-linked hybrid builder, My Parlays) build from. MMA is left
// out until those tools are reviewed for fights: they read spreads and totals and buy live FanDuel prices.
export const PARLAY_SPORTS = LIVE_SPORTS.filter((s) => s.key !== MMA_SPORT_KEY);

// Exported for nfl-prop-odds.ts's event-level fetch, which is otherwise the
// same "hit the Odds API, read the usage headers" pattern as everything
// else in this file.
export const ODDS_API_BASE_URL = "https://api.the-odds-api.com/v4";
const BASE_URL = ODDS_API_BASE_URL;

// Shared, cross-instance layer over getOddsForSportUncached (cachedByTag ->
// unstable_cache / Next's Data Cache), keyed by cacheKeys.odds(sportKey,
// fetchDate). Previously this was a process-local memo (memoizeWithTtl) -
// fine for collapsing a burst of hits on ONE warm serverless instance, but
// Vercel scales instances up/down often enough under this app's real,
// sporadic traffic that most requests land on a different instance and miss
// the process-local cache entirely, each miss re-paying a full DB round-trip
// for a JSON blob that can be 100KB-1MB for a full week of games across all
// bookmakers. unstable_cache's Data Cache is shared platform-level storage,
// not per-instance memory, so it actually survives that churn.
//
// Freshness contract: every OddsSnapshot write path (seedOddsSnapshot,
// backfillOddsForSport, seedNflPropOddsForToday, seedNhlGoalScorerOddsForToday;
// the on-demand seed is the documented exception - see oddsSeedDeps) calls revalidateTag for its
// (sportKey, fetchDate) key immediately after a successful write. The next
// read for that exact key after a successful invalidation gets a fresh
// fetch, not a stale value. ODDS_CACHE_TTL_SECONDS (below) is a best-effort
// backstop, not a freshness SLA: it only matters if a write's revalidateTag
// call itself fails (each write path logs and continues rather than failing
// the write - see each one's own comment), and in that case this cache
// offers no hard bound on how stale a read can be, only "eventually, once
// something reads this key again." Every current consumer of this data
// (grading's ledger fields, prop-odds resolution, pick recovery) is
// independently designed to degrade to "missing" rather than "wrong" when
// that backstop path is the one that fires, so relying on it in the rare
// case a tag invalidation fails is safe, not silently incorrect.
//
// getOddsForSport computes its own fetchDate here (needed to build the cache
// key before the cached function even runs) rather than reading it back from
// getOddsForSportUncached's result - a second new Date() call, independent
// of the one inside getOddsForSportUncached, milliseconds apart in practice.
// This is NOT the same risk as a write path recomputing its own key: a write
// path's revalidateTag must match the exact fetchDate it just wrote under,
// which is why those paths thread the value through instead of recomputing
// it (see seedOddsSnapshot/backfillOddsForSport/seedNflPropOddsForToday).
// Here there's no write to match - worst case an extremely rare request
// exactly at the Eastern midnight boundary builds a key for the wrong day,
// which self-corrects on the very next request either way.
//
// Missing row: the cached read never fetches from the Odds API itself (it
// throws OddsSnapshotMissingError, which is never stored). readSnapshotOrSeed
// decides which one request across the fleet does the fetch - see
// odds-seed-claim.ts. Everyone else gets [] for that request.
//
// pastFetchDate: the ET day of an already-finished day's snapshot, for pricing a
// game that started on that day (see pastSnapshotDateFor). Read-only, never seeds -
// see getPastDayOddsForSport. Omitted (every caller but resolveOddsGame) = today,
// exactly as before.
export async function getOddsForSport(sportKey: string, pastFetchDate?: string): Promise<OddsGame[]> {
  if (pastFetchDate !== undefined) return getPastDayOddsForSport(sportKey, pastFetchDate);
  const fetchDate = easternDateKey(new Date());
  return readSnapshotOrSeed<OddsGame, OddsGame[]>({
    sportKey,
    fetchDate,
    read: async () =>
      (
        await cachedByTag(cacheKeys.odds(sportKey, fetchDate), ODDS_CACHE_TTL_SECONDS, () =>
          getOddsForSportUncached(sportKey, { fetchIfMissing: false })
        )
      ).games,
    fromSeeded: (games) => games,
    empty: [],
    deps: oddsSeedDeps,
  });
}

// Today's board for the readers that only render it - the /live board (and so
// Auto-Generate and the slip, through getLiveBoardData) and the game page: the
// same games as getOddsForSport, each keeping every top-level field, with its
// bookmakers cut to what those readers reach - bookmakers[0] (its title) and the
// first book carrying each of h2h / spreads / totals (findMarketAcrossBooks), with
// only those three markets (getBoardGamesProjection, odds-projections.ts). The
// full blob is ~400KB for a Saturday NCAAF board; this is ~130KB. It is also the
// import's list of the day's games (createRequestOddsLoader): the import matches
// teams off it, then reads each game it prices in FULL (readOddsEvents) - it never
// prices off this trimmed board.
//
// Its own cache entry, tagged with cacheKeys.odds(sportKey, fetchDate) so every
// snapshot write path's revalidateTag invalidates it too. Off-season reads [] like getOddsForSportUncached. A missing row
// goes through the same fleet-wide seed claim as getOddsForSport (the cached read
// throws OddsSnapshotMissingError, never stored); the request that seeds gets the
// freshly fetched full games for that one render, which carry the same
// reader-visible fields.
//
// Lives until the end of the ET day (the key is dated, so the next day reads a new entry): every write path
// revalidates the odds(sportKey, fetchDate) tag it carries, so the TTL is only the backstop for a failed
// invalidation.
export async function getBoardOddsForSport(sportKey: string): Promise<OddsGame[]> {
  return (await getBoardOddsWithSource(sportKey)).games;
}

// getBoardOddsForSport, saying where the games came from: "projection" (the cached projected board - every top-level
// field, bookmakers trimmed) or "seeded" (this request's own on-demand seed: the freshly fetched FULL games). The
// import's request loader prices only full games, so it must know which it holds.
export async function getBoardOddsWithSource(sportKey: string): Promise<{ games: OddsGame[]; source: "projection" | "seeded" }> {
  const fetchDate = easternDateKey(new Date());
  if (!isSportInSeason(sportKey)) return { games: [], source: "projection" };
  return readSnapshotOrSeed<OddsGame, { games: OddsGame[]; source: "projection" | "seeded" }>({
    sportKey,
    fetchDate,
    read: async () => ({
      games: await cachedByTag(
        cacheKeys.boardOdds(sportKey, fetchDate),
        secondsUntilEasternMidnight(new Date()),
        async () => {
          const games = await getBoardGamesProjection(sportKey, fetchDate);
          if (games === null) throw new OddsSnapshotMissingError(sportKey, fetchDate);
          return games;
        },
        [cacheKeys.odds(sportKey, fetchDate)]
      ),
      source: "projection" as const,
    }),
    fromSeeded: (games) => ({ games, source: "seeded" as const }),
    empty: { games: [], source: "projection" },
    deps: oddsSeedDeps,
  });
}

// How a resolver gets a sport's odds games. Every resolver below defaults to
// getOddsForSport; a caller resolving many things in one request passes one
// createRequestOddsLoader() instead.
//
// pastFetchDate is set only by resolveOddsGame, and only for a game whose own ET
// day is already over (pastSnapshotDateFor): that game is in that day's snapshot
// and never in today's. Omitted = today's snapshot, as every loader always read.
export type OddsLoader = (sportKey: string, pastFetchDate?: string) => Promise<OddsGame[]>;

// The past ET day whose snapshot holds this game, or undefined when the game's own
// ET day is today or later (today's snapshot - the freshest row that lists it).
//
// Why: every snapshot write (seed, backfill, prop enrichment) keeps only games that
// have not started, and the day's row is written at ET midnight or later. So a game
// from an earlier ET day had started before today's row existed and can never be in
// it - reading today's row for it always found nothing, and a pick entered after ET
// midnight on a game that tipped before it was stored at -110 with no favored side
// (Thunder @ Blazers, 04:00Z tip, imported 06:06Z, 2026-11-11). Choosing the row by
// the game's day (min(game day, today)) fixes exactly those reads and no others:
// for every game on today or later the result is undefined, the read is today's
// row, byte-for-byte as before. There is deliberately no fallback to today's row
// for a past-day game: nothing there can be it, and a same-teams game later in a
// series could be matched instead.
export function pastSnapshotDateFor(commenceTime: string, now: Date = new Date()): string | undefined {
  const start = new Date(commenceTime);
  if (Number.isNaN(start.getTime())) return undefined;
  const gameDay = easternDateKey(start);
  return gameDay < easternDateKey(now) ? gameDay : undefined;
}

// How long a past day's full blob may live in the shared cache. Nothing writes a
// snapshot after its ET day ends (see YESTERDAY_ODDS_CACHE_TTL_SECONDS), and any
// write that does still revalidates the odds(sportKey, fetchDate) tag this entry
// carries, so the TTL is only a backstop and can be long.
const PAST_DAY_ODDS_CACHE_TTL_SECONDS = 6 * 3600;

// A missing past-day row is not cached: the one write that can land after its day
// ends (a run that started seconds before ET midnight) must be seen once it lands.
class PastDaySnapshotMissing extends Error {}

export type PastDayOddsDeps = {
  // The (sportKey, fetchDate) row's games, or null when there is no row.
  readRow: (sportKey: string, fetchDate: string) => Promise<OddsGame[] | null>;
  cached: <T>(key: string, ttlSeconds: number, fn: () => Promise<T>, tags: string[]) => Promise<T>;
};

const pastDayOddsDeps: PastDayOddsDeps = {
  readRow: async (sportKey, fetchDate) => {
    const games = await readSnapshotData(sportKey, fetchDate);
    if (!games) return null;
    console.log(
      "[getOddsForSport] past-day snapshot read from db",
      JSON.stringify({ sportKey, fetchDate, gameCount: games.length, bytes: Buffer.byteLength(JSON.stringify(games)) })
    );
    return games;
  },
  cached: (key, ttlSeconds, fn, tags) => cachedByTag(key, ttlSeconds, fn, tags),
};

// A finished ET day's FULL snapshot (every bookmaker and market - pricing needs
// them; getYesterdayOddsForSport's projection does not carry them). Read-only: no
// seed claim, no Odds API call, no write, ever - an on-demand seed here would write
// today's listing into a past day's row. A missing row (that day's seed never ran,
// or the sport was off-season) is [] - the pick stays DEFAULTED, as it was before.
export async function getPastDayOddsForSport(
  sportKey: string,
  fetchDate: string,
  deps: PastDayOddsDeps = pastDayOddsDeps
): Promise<OddsGame[]> {
  try {
    return await deps.cached(
      cacheKeys.pastDayOdds(sportKey, fetchDate),
      PAST_DAY_ODDS_CACHE_TTL_SECONDS,
      async () => {
        const games = await deps.readRow(sportKey, fetchDate);
        if (games === null) throw new PastDaySnapshotMissing();
        return games;
      },
      [cacheKeys.odds(sportKey, fetchDate)]
    );
  } catch (err) {
    if (err instanceof PastDaySnapshotMissing) return [];
    throw err;
  }
}

// One odds read per sport for the life of the returned loader. A catalog import
// resolves every pasted line concurrently and each line asks for its sport's
// odds up to three times (game match, pricing, props); the shared cache only
// helps a later call once an earlier one has finished AND its entry was stored,
// so the import holds the promise itself instead of depending on that. Lazy: a
// sport is read only if some line actually needs it, exactly as before. A
// rejected read is dropped so the next line retries, as each line used to.
// The games are shared between every caller - read-only. Held per (sport, day):
// a past day's snapshot is its own read, and today's is still read at most once.
//
// With no `load` (every production caller) the games are read in two layers, so an import never pulls a whole
// day's board into the app:
//   1. the list: the day's projected board (getBoardOddsWithSource / getBoardGamesProjection - every top-level field
//      exactly as stored, cached until the end of the ET day). Matching reads only top-level fields, so it picks
//      the same game it did off the full board. Each listed game is a STUB: its `bookmakers` is [] - nothing is ever
//      priced off the trimmed projection.
//   2. the game: resolveOddsGame hydrates the stub it picked (hydrateOddsGame) to that game's full object (every
//      book, every market, props). The first hydration for a (sport, day) reads, in ONE statement, every candidate
//      game the invocation's declared items can match (declareOddsNicknames; readOddsEvents "batch"); each game is
//      cached on its own (cacheKeys.oddsEvent, until the end of the ET day, tagged odds(sportKey, fetchDate)), so
//      only the games no earlier invocation cached are read. A game that read did not carry is read alone, as a
//      labelled fallback (readOddsEvents "fallback", "[odds-events] fallback read").
// A request that seeds today's row itself gets the freshly fetched full games, which need no hydration.
//
// A `load` (tests, and anything that wants whole games) keeps the old single layer: its games are handed back as-is.
export type RequestOddsDeps = {
  // The day's listed games and the fetchDate they were read for. full: the games are complete (a fresh seed), not
  // projection stubs. pastFetchDate undefined = today.
  readList: (sportKey: string, pastFetchDate?: string) => Promise<{ games: OddsGame[]; fetchDate: string; full: boolean }>;
  readEvents: (sportKey: string, fetchDate: string, eventIds: string[], kind: "batch" | "fallback") => Promise<OddsEventRow[]>;
  cached: <T>(key: string, ttlSeconds: number, fn: () => Promise<T>, tags: string[]) => Promise<T>;
  now: () => Date;
};

// A past day's projected board, cached like today's (its own dated key, tagged odds(sportKey, fetchDate)). A missing
// row is [] and not cached, as getPastDayOddsForSport.
async function readPastDayList(sportKey: string, fetchDate: string): Promise<OddsGame[]> {
  try {
    return await cachedByTag(
      cacheKeys.boardOdds(sportKey, fetchDate),
      secondsUntilEasternMidnight(new Date()),
      async () => {
        const games = await getBoardGamesProjection(sportKey, fetchDate);
        if (games === null) throw new PastDaySnapshotMissing();
        return games;
      },
      [cacheKeys.odds(sportKey, fetchDate)]
    );
  } catch (err) {
    if (err instanceof PastDaySnapshotMissing) return [];
    throw err;
  }
}

export const requestOddsDeps: RequestOddsDeps = {
  readList: async (sportKey, pastFetchDate) => {
    if (pastFetchDate !== undefined) return { games: await readPastDayList(sportKey, pastFetchDate), fetchDate: pastFetchDate, full: false };
    const fetchDate = easternDateKey(new Date());
    const { games, source } = await getBoardOddsWithSource(sportKey);
    return { games, fetchDate, full: source === "seeded" };
  },
  readEvents: readOddsEvents,
  cached: (key, ttlSeconds, fn, tags) => cachedByTag(key, ttlSeconds, fn, tags),
  now: () => new Date(),
};

// Stub -> how to get its full game. Stubs are this module's own objects (never a cached value), so a WeakMap ties
// each to its request without touching what callers see.
const stubHydrators = new WeakMap<object, () => Promise<OddsGame | null>>();

// The full game behind `g`: g itself when it is already full, else its hydrated object (null when the row no longer
// has it - the row was rewritten between the list and this read).
export async function hydrateOddsGame(g: OddsGame): Promise<OddsGame | null> {
  const hydrate = stubHydrators.get(g);
  return hydrate ? hydrate() : g;
}

// Tells the request's loader which teams its items name, before any of them resolves, so the one batch read per
// (sport, day) carries every game they can match. nicknameSets: one entry per item, its team nicknames as matching
// uses them (canonicalNicknames). A loader that is not a request loader ignores it.
export function declareOddsNicknames(loader: OddsLoader, sportKey: string, nicknameSets: string[][]): void {
  const declare = (loader as Partial<{ declare: (sportKey: string, sets: string[][]) => void }>).declare;
  if (typeof declare === "function") declare(sportKey, nicknameSets);
}

// Lower-case, accents and punctuation folded, single spaces: the form the candidate filter compares.
function foldTeamText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[.'’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// The listed games an item naming these nicknames could match - a deliberate SUPERSET of what matching will pick:
// a game is a candidate when, for some item, the last word of each of its nicknames (the mascot - "tigers" for
// "lsu tigers") appears in the game's home or away name. A game it misses is still priced, through the fallback read.
export function candidateEventIds(games: OddsGame[], nicknameSets: string[][]): string[] {
  const words = nicknameSets
    .map((set) => set.map((n) => foldTeamText(n).split(" ").pop() ?? "").filter((w) => w.length > 0))
    .filter((set) => set.length > 0);
  if (words.length === 0) return [];
  const ids: string[] = [];
  for (const g of games) {
    const teams = ` ${foldTeamText(g.homeTeam)} | ${foldTeamText(g.awayTeam)} `;
    if (words.some((set) => set.every((w) => teams.includes(` ${w} `)))) ids.push(g.id);
  }
  return ids;
}

class OddsEventMissing extends Error {}

function createLayeredRequestOddsLoader(deps: RequestOddsDeps): OddsLoader & { declare: (sportKey: string, sets: string[][]) => void } {
  const declared = new Map<string, string[][]>();
  // Bumped on every declare: a (sport, day) whose last batch predates it may batch again for the NEW candidates.
  let declaredVersion = 0;
  const lists = new Map<string, Promise<OddsGame[]>>();
  // batchedAt: declaredVersion at this (sport, day)'s last batch, -1 before its first.
  type SportDay = { list: OddsGame[]; batchedAt: number; events: Map<string, Promise<OddsEventRow[] | null>> };
  const sportDays = new Map<string, SportDay>();

  // Reads `ids` of one (sport, day), each through its own cache entry, the ones no entry holds in ONE statement.
  // Entries are looked up concurrently; the statement goes out once every id has either come back from its entry or
  // asked to be read. A callback that runs after that (a stale entry's background refresh) reads alone, as a fallback.
  const fetchEvents = (sportKey: string, fetchDate: string, ids: string[], kind: "batch" | "fallback"): Map<string, Promise<OddsEventRow[] | null>> => {
    const out = new Map<string, Promise<OddsEventRow[] | null>>();
    const need: string[] = [];
    const asked = new Set<string>();
    let hits = 0;
    let fired = false;
    let release!: (rows: Promise<Map<string, OddsEventRow[]>>) => void;
    const read = new Promise<Map<string, OddsEventRow[]>>((resolve) => {
      release = (rows) => resolve(rows);
    });
    const group = (rows: OddsEventRow[]) => {
      const byId = new Map<string, OddsEventRow[]>();
      for (const r of rows) byId.set(r.game.id, [...(byId.get(r.game.id) ?? []), r]);
      return byId;
    };
    const runRead = (eventIds: string[], k: "batch" | "fallback") => {
      const log = { sportKey, fetchDate, events: eventIds.length };
      if (k === "fallback") console.warn("[odds-events] fallback read", JSON.stringify(log));
      else console.log("[odds-events] batch read", JSON.stringify({ ...log, cachedHits: hits }));
      return deps.readEvents(sportKey, fetchDate, eventIds, k).then(group);
    };
    const maybeFire = () => {
      if (fired || need.length + hits < ids.length) return;
      fired = true;
      release(need.length === 0 ? Promise.resolve(new Map()) : runRead(need, kind));
    };
    const ttl = secondsUntilEasternMidnight(deps.now());
    for (const id of ids) {
      const p = deps
        .cached(
          cacheKeys.oddsEvent(sportKey, fetchDate, id),
          ttl,
          async () => {
            asked.add(id);
            const rows = fired ? (await runRead([id], "fallback")).get(id) : (need.push(id), maybeFire(), (await read).get(id));
            if (!rows || rows.length === 0) throw new OddsEventMissing();
            return rows;
          },
          [cacheKeys.odds(sportKey, fetchDate)]
        )
        .then(
          (rows) => rows,
          (err: unknown) => {
            if (err instanceof OddsEventMissing) return null;
            throw err;
          }
        );
      // An entry that answered without asking (a cache hit, or another caller's in-flight read) counts toward the
      // statement going out; one that asked already did.
      p.then(
        () => {
          if (!asked.has(id)) {
            hits++;
            maybeFire();
          }
        },
        () => {
          if (!asked.has(id)) {
            hits++;
            maybeFire();
          }
        }
      );
      out.set(id, p);
    }
    return out;
  };

  const hydrate = async (sportKey: string, fetchDate: string, day: SportDay, id: string, ord: number): Promise<OddsGame | null> => {
    let pending = day.events.get(id);
    if (!pending) {
      // The batch: this game plus every candidate the declared items can match that this request has not read yet.
      // Once per (sport, day), and again only after a later declare (a later step of the same import naming teams
      // the first batch could not know) - never for a game the declarations did not foresee: that one is a fallback.
      const fresh =
        day.batchedAt < 0 || day.batchedAt < declaredVersion
          ? candidateEventIds(day.list, declared.get(sportKey) ?? []).filter((c) => !day.events.has(c))
          : [];
      if (day.batchedAt < 0 || fresh.length > 0) {
        day.batchedAt = declaredVersion;
        const ids = [...new Set([id, ...fresh])];
        for (const [k, v] of fetchEvents(sportKey, fetchDate, ids, "batch")) day.events.set(k, v);
      } else {
        day.batchedAt = declaredVersion;
        for (const [k, v] of fetchEvents(sportKey, fetchDate, [id], "fallback")) day.events.set(k, v);
      }
      pending = day.events.get(id)!;
      // A failed read is not kept: the next pick that needs the game tries again.
      pending.catch(() => {
        if (day.events.get(id) === pending) day.events.delete(id);
      });
    }
    const rows = await pending;
    if (!rows || rows.length === 0) {
      console.error("[odds-events] listed game missing from its row", JSON.stringify({ sportKey, fetchDate, eventId: id }));
      return null;
    }
    return (rows.find((r) => r.ord === ord) ?? rows[0]).game;
  };

  const loader = (sportKey: string, pastFetchDate?: string): Promise<OddsGame[]> => {
    const key = pastFetchDate === undefined ? sportKey : `${sportKey}|${pastFetchDate}`;
    const held = lists.get(key);
    if (held) return held;
    const pending = (pastFetchDate === undefined ? deps.readList(sportKey) : deps.readList(sportKey, pastFetchDate)).then(({ games, fetchDate, full }) => {
      if (full) return games;
      const dayKey = `${sportKey}|${fetchDate}`;
      let day = sportDays.get(dayKey);
      if (!day) {
        day = { list: games, batchedAt: -1, events: new Map() };
        sportDays.set(dayKey, day);
      }
      const sportDay = day;
      return games.map((g, i) => {
        const stub: OddsGame = { ...g, bookmakers: [] };
        stubHydrators.set(stub, () => hydrate(sportKey, fetchDate, sportDay, g.id, i + 1));
        return stub;
      });
    });
    lists.set(key, pending);
    pending.catch(() => {
      if (lists.get(key) === pending) lists.delete(key);
    });
    return pending;
  };
  return Object.assign(loader, {
    declare: (sportKey: string, sets: string[][]) => {
      if (sets.length === 0) return;
      declared.set(sportKey, [...(declared.get(sportKey) ?? []), ...sets]);
      declaredVersion++;
    },
  });
}

export function createRequestOddsLoader(load?: OddsLoader, deps: RequestOddsDeps = requestOddsDeps): OddsLoader {
  if (load === undefined) return createLayeredRequestOddsLoader(deps);
  const bySportDay = new Map<string, Promise<OddsGame[]>>();
  return (sportKey, pastFetchDate) => {
    const key = pastFetchDate === undefined ? sportKey : `${sportKey}|${pastFetchDate}`;
    const held = bySportDay.get(key);
    if (held) return held;
    const pending = pastFetchDate === undefined ? load(sportKey) : load(sportKey, pastFetchDate);
    bySportDay.set(key, pending);
    pending.catch(() => {
      if (bySportDay.get(key) === pending) bySportDay.delete(key);
    });
    return pending;
  };
}

// The cross-instance "who seeds today's row" claim: a token in the shared Next
// Data Cache, one per (sport, date, time bucket). Same shape and same accepted
// costs as page-grading.ts's claimWindowViaDataCache. Outside a Next request
// context (scripts, tsx tests) cachedByTag just runs the callback, so every
// call claims and only the per-instance attempt memo throttles.
async function claimOddsSeedViaDataCache(
  sportKey: string,
  fetchDate: string,
  bucket: number,
  windowSeconds: number
): Promise<boolean> {
  let claimed = false;
  await cachedByTag(
    `${cacheKeys.oddsSeedClaim(sportKey, fetchDate)}:${bucket}`,
    windowSeconds,
    async () => {
      claimed = true;
      return true;
    },
    [cacheKeys.oddsSeedClaim(sportKey, fetchDate)]
  );
  return claimed;
}

// The on-demand seed is the one snapshot write with no revalidateTag after it,
// on purpose: it only runs after the cached read REJECTED with
// OddsSnapshotMissingError, which unstable_cache never stores - so there is no
// cached entry for this (sportKey, fetchDate) to invalidate, and the next read
// goes to the DB and finds the new row. (It also runs inside page renders,
// where revalidateTag throws.) odds-snapshot-write-guard-acceptance-test.ts
// holds it to exactly that: the cached read must pass fetchIfMissing: false.
const oddsSeedDeps: OddsSeedDeps<OddsGame> = {
  now: Date.now,
  claimWindow: claimOddsSeedViaDataCache,
  // "cached" here means another instance wrote the row between our read and our
  // fetch - the row exists either way. Anything else left it missing.
  seed: async (sportKey) => {
    const { games, status } = await getOddsForSportUncached(sportKey);
    return status === "seeded" || status === "cached" ? games : null;
  },
};

// What the layout ticker renders from the odds side: which games are on
// today's slate (id, teams, start time - matchScoreToGame's inputs). It never
// looks at a bookmaker or a price.
export type TickerOddsGame = Pick<OddsGame, "id" | "homeTeam" | "awayTeam" | "commenceTime">;

// How long a slim ticker entry may live before a read re-checks the DB. The
// fields it holds (which games exist today, their teams and start times) only
// change when an OddsSnapshot write path runs - the daily seed, the every-4h
// backfill adding a late game, an NFL prop enrichment - and every one of those
// calls revalidateTag on the tag this entry carries, so it is invalidated the
// moment the data can have changed. The TTL is therefore only the backstop for
// a failed invalidation (each write path logs and continues), not a freshness
// mechanism. 10 minutes bounds that failure to a short, unnoticeable window
// (the backfill itself only runs every 4h) while cutting misses from one per
// minute per sport to one per ten. Deliberately NOT ODDS_CACHE_TTL_SECONDS
// (the full blob's backstop, sized separately - see its own comment); live
// SCORES (the part of the ticker that does change by the second) are not
// cached here at all - see getLiveTickerGames.
const TICKER_ODDS_CACHE_TTL_SECONDS = 600;

// Pure so the key/tag/TTL contract is provable without a Next request context.
export function tickerOddsCacheParams(sportKey: string, fetchDate: string) {
  return {
    key: cacheKeys.tickerOdds(sportKey, fetchDate),
    // The tag every OddsSnapshot write path already revalidates for this
    // (sportKey, fetchDate) - so no write path needed to change.
    tags: [cacheKeys.odds(sportKey, fetchDate)],
    ttlSeconds: TICKER_ODDS_CACHE_TTL_SECONDS,
  };
}

async function getTickerOddsUncached(sportKey: string, fetchDate: string): Promise<TickerOddsGame[]> {
  // Same out-of-season guarantee as getOddsForSportUncached: never touch the
  // table (or the network) for a sport that isn't playing.
  if (!isSportInSeason(sportKey)) return [];

  // Projection inside Postgres - the bookmaker/market payload (the bulk of a
  // snapshot) never leaves the database. WITH ORDINALITY + ORDER BY keeps the
  // stored array order, which the ticker's stable sort by start time relies on
  // to order simultaneous games exactly as before.
  const rows = await prisma.$queryRaw<{ games: TickerOddsGame[] }[]>(Prisma.sql`
    SELECT COALESCE(
             (SELECT jsonb_agg(
                       jsonb_build_object(
                         'id', g.elem->>'id',
                         'homeTeam', g.elem->>'homeTeam',
                         'awayTeam', g.elem->>'awayTeam',
                         'commenceTime', g.elem->>'commenceTime')
                       ORDER BY g.ord)
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END)
                     WITH ORDINALITY AS g(elem, ord)),
             '[]'::jsonb
           ) AS games
    FROM odds_snapshots s
    WHERE s."sportKey" = ${sportKey} AND s."fetchDate" = ${fetchDate}
  `);
  if (rows.length > 0) return rows[0].games;

  // No snapshot for today yet. Thrown, not returned as []: this runs inside the
  // ticker's cache callback, and a stored empty slate would outlive the seed by
  // the whole 10-minute TTL. getTickerOddsForSport handles it.
  throw new OddsSnapshotMissingError(sportKey, fetchDate);
}

// The layout ticker's odds read (every authenticated document load, 5-6
// sports). Same cached-per-(sport, day) grain and same invalidation as
// getOddsForSport, but caches and reads only the ticker-shaped slice - see
// TickerOddsGame. Trade-off: the ticker no longer warms getOddsForSport's own
// full-blob entry, so callers that genuinely need the whole blob (live pages,
// grading) fill it themselves; it is still at most one blob read per 60s per
// sport, only when something actually needs it.
//
// Missing row: a page load that beats the cron still seeds today's row, as it
// always has, but through the same claim as getOddsForSport - the two share one
// attempt per sport, so the ticker and a page's own odds read never both fetch.
export async function getTickerOddsForSport(sportKey: string): Promise<TickerOddsGame[]> {
  const fetchDate = easternDateKey(new Date());
  const p = tickerOddsCacheParams(sportKey, fetchDate);
  return readSnapshotOrSeed<OddsGame, TickerOddsGame[]>({
    sportKey,
    fetchDate,
    read: () => cachedByTag(p.key, p.ttlSeconds, () => getTickerOddsUncached(sportKey, fetchDate), p.tags),
    fromSeeded: (games) =>
      games.map((g) => ({ id: g.id, homeTeam: g.homeTeam, awayTeam: g.awayTeam, commenceTime: g.commenceTime })),
    empty: [],
    deps: oddsSeedDeps,
  });
}

// An OddsLoader for the readers that only ask which games a league has - each game's id, teams and start time - and
// never look at a book or a price: catalog import's unresolved-line recovery (gatherLiveTeamNames), the
// disambiguation checks (runTeamWideScheduleCheck, runLeagueActivityCheck), the review row's game lists
// (listTeamCandidateGames, searchLeagueGames) and leagueDaySlateStored. Each used to default to getOddsForSport, whose
// cache miss reads the day's whole board (~1.1 MB for an NFL Sunday, ~1.8 MB across every resolvable league).
// Today is the ticker's read (getTickerOddsForSport: the same games in the same order, projected in Postgres to
// ~1-13 KB per league, cached per sport and day under the odds tag, and already warm from the layout ticker); a past
// day is that day's projected board (readPastDayList). Every game is a STUB: `bookmakers` is []. Anything that prices
// a game keeps getOddsForSport / the request loader's hydration.
export async function getOddsListForSport(sportKey: string, pastFetchDate?: string): Promise<OddsGame[]> {
  const games: Pick<OddsGame, "id" | "homeTeam" | "awayTeam" | "commenceTime">[] =
    pastFetchDate === undefined ? await getTickerOddsForSport(sportKey) : await readPastDayList(sportKey, pastFetchDate);
  return games.map((g) => ({ id: g.id, sportKey, homeTeam: g.homeTeam, awayTeam: g.awayTeam, commenceTime: g.commenceTime, bookmakers: [] }));
}

// True only for a status that means a fresh OddsSnapshot row was actually
// written - "cached"/"off_season"/"no_api_key"/"fetch_failed" all leave the
// cache's current contents (or absence) accurate, so invalidating for those
// would just force an identical re-fetch on the next read. Pure and
// exported so this decision is provable without a Next.js request context -
// revalidateTag itself needs one, this doesn't. Mirrored by
// backfillWriteInvalidatesCache below and nflPropWriteInvalidatesCache
// (nfl-prop-odds.ts) for the other two OddsSnapshot write paths - every
// write path gets the identical treatment, no tier of write is exempt.
export function oddsWriteInvalidatesCache(status: OddsFetchStatus): boolean {
  return status === "seeded";
}

// Seed/refresh today's OddsSnapshot for one sport and report what actually
// happened - the /api/cron/refresh-odds route uses this instead of
// getOddsForSport so it can return a real failure status (and surface Odds
// API credits remaining) rather than a blanket { ok: true } that hid the
// free-tier exhaustion outages. Calls the uncached path directly: the cron
// is the authoritative daily attempt, not a cache consumer.
//
// revalidateTag is safe to call here in the real cron Route Handler (unlike
// inside getOddsForSport's own cache-miss fallback above, which can run
// during render) - but this function is ALSO exercised directly by
// odds-usage-log-failure-acceptance-test.ts, a bare tsx process with no
// Next.js request context at all, where revalidateTag throws
// unconditionally ("Invariant: static generation store missing"). The
// upsert has already succeeded by this point regardless, so a failed
// invalidation must never fail the write it's reporting on - same "log
// loudly, swallow, move on" rule recordBulkUsage above already applies to a
// failed usage-log write on this exact path. Worst case on a real miss here
// is the ODDS_CACHE_TTL_SECONDS backstop, not a wrong result.
// written: the games this call wrote, and the ET day it wrote them under - only when it wrote ("seeded"). The
// refresh-odds run hands them to the event-level prop seeds, so those never read the row back.
export async function seedOddsSnapshot(
  sportKey: string
): Promise<{
  sportKey: string;
  status: OddsFetchStatus;
  games: number | null;
  creditsRemaining: number | null;
  written: { games: OddsGame[]; fetchDate: string } | null;
}> {
  // Existence check first (id only): on every run after today's row landed - a
  // manual re-run, a same-day redeploy's cron - the row's `data` is not read.
  // games is then null ("row already there, not re-read"); a row is never
  // written empty (see the empty-fetch rule below), so it is not zero.
  const { games, status, credits, fetchDate, gamesRead } = await getOddsForSportUncached(sportKey, { existenceOnly: true });
  if (oddsWriteInvalidatesCache(status)) {
    try {
      revalidateTag(cacheKeys.odds(sportKey, fetchDate));
    } catch (err) {
      console.error(
        "[seedOddsSnapshot] revalidateTag failed - odds write succeeded, cache invalidation did not; TTL backstop will catch up",
        JSON.stringify({ sportKey, error: err instanceof Error ? err.message : String(err) })
      );
    }
  }
  return {
    sportKey,
    status,
    games: gamesRead === false ? null : games.length,
    creditsRemaining: credits?.remaining ?? null,
    written: status === "seeded" ? { games, fetchDate } : null,
  };
}

const BULK_MARKET_KEYS = ["h2h", "spreads", "totals"];
// MMA has no spreads, and this step grades moneylines only, so its bulk request asks for h2h alone: 1 credit a call
// instead of 3.
const MMA_BULK_MARKET_KEYS = ["h2h"];
export function bulkMarketKeys(sportKey: string): string[] {
  return sportKey === MMA_SPORT_KEY ? MMA_BULK_MARKET_KEYS : BULK_MARKET_KEYS;
}
function oddsMarketParams(sportKey: string): string {
  return PRICING_BOOKMAKERS_PARAM + "&markets=" + bulkMarketKeys(sportKey).join(",") + "&oddsFormat=american";
}

// persistOddsApiUsage writes to a DB table this file doesn't otherwise touch
// on this path - a write failure there (a transient DB blip, a migration not
// yet applied) must never take down the actual odds fetch/cache-write for
// the sport it's logging usage for. This runs inside the cron's
// Promise.all(LIVE_SPORTS.map(...)) (see /api/cron/refresh-odds), so an
// unguarded throw here for one sport would reject that whole Promise.all and
// 500 the entire cron run, even though every other sport's fetch already
// succeeded moments earlier. Best-effort: log loudly, swallow, move on.
async function recordBulkUsage(
  sportKey: string,
  eventsRequested: number,
  credits: OddsApiCredits,
  httpStatus: number | null,
  caller: "odds-seed" | "odds-backfill"
): Promise<void> {
  try {
    await persistOddsApiUsage({ sportKey, marketsRequested: bulkMarketKeys(sportKey), eventsRequested, credits, httpStatus, caller });
  } catch (err) {
    console.error(
      "[odds-api-usage] failed to persist usage log - odds fetch continues unaffected",
      JSON.stringify({ sportKey, error: err instanceof Error ? err.message : String(err) })
    );
  }
}

export type OddsApiCredits = { remaining: number | null; used: number | null; lastCost: number | null };

// Reads the Odds API usage headers off a response (they're present on error
// responses too, e.g. a 401 OUT_OF_USAGE_CREDITS carries `remaining: 0`) and
// logs them - one `[odds-api] credits` line per real HTTP call, escalated to
// `[odds-api] credits LOW` (warning level) once `remaining` is under
// ODDS_API_CREDITS_LOW_WATERMARK. Returns the parsed values so the
// refresh-odds cron can echo `remaining` in its own response body.
export function readOddsApiCredits(res: Response, ctx: { sportKey: string; requestSportKey: string }): OddsApiCredits {
  const num = (header: string) => {
    const raw = res.headers.get(header);
    if (raw === null || raw.trim() === "") return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  };
  const credits: OddsApiCredits = {
    remaining: num("x-requests-remaining"),
    used: num("x-requests-used"),
    lastCost: num("x-requests-last"),
  };
  const line = JSON.stringify({ ...ctx, ...credits, watermark: ODDS_API_CREDITS_LOW_WATERMARK });
  if (credits.remaining !== null && credits.remaining < ODDS_API_CREDITS_LOW_WATERMARK) {
    console.warn("[odds-api] credits LOW", line);
  } else {
    console.log("[odds-api] credits", line);
  }
  return credits;
}

// Fetches the raw Odds API odds listing for one or more sport keys (see
// oddsApiRequestKeys) and merges them into one deduped OddsGame[] by event
// id, BEFORE any date/started-game filtering the caller applies on top.
//
// `requestKeys[0]` is the authoritative key (the app's real sportKey): if it
// fails, `primaryFailed` is true and the caller must NOT cache the result
// ("missing beats wrong" - a real outage must stay distinguishable from an
// empty slate). Any additional key is the NFL preseason key, queried only
// during the ~5-week pre-regular-season window; its failure is logged and
// skipped (best-effort supplement, not a reason to blow away a good primary
// result). For the ~11 months requestKeys is a single element this is a plain
// one-key fetch, byte-for-byte the same request as before.
// Transient-failure retry for the primary Odds API key (see the loop in
// fetchMergedOddsListing). Worst case adds 2 x 1.5s of sleep per sport; the
// crons fetch sports in parallel, so a run is bounded by one sport's worst case.
export const ODDS_FETCH_MAX_RETRIES = 2;
export const ODDS_FETCH_RETRY_BACKOFF_MS = 1500;

export async function fetchMergedOddsListing(
  sportKey: string,
  requestKeys: string[],
  apiKey: string,
  context: { fetchDate: string },
  // Test seam only: production callers omit it and get the default backoff.
  options: { retryBackoffMs?: number } = {}
): Promise<{ games: OddsGame[]; primaryFailed: boolean; credits: OddsApiCredits | null; httpStatus: number | null }> {
  const retryBackoffMs = options.retryBackoffMs ?? ODDS_FETCH_RETRY_BACKOFF_MS;
  const byId = new Map<string, OddsGame>();
  let primaryFailed = false;
  // Freshest usage headers seen this call - the keys are fetched sequentially
  // against the one account, so the last response's `remaining` is the most
  // current.
  let credits: OddsApiCredits | null = null;
  // The HTTP status of the response those credits came from.
  let httpStatus: number | null = null;
  const multiKey = requestKeys.length > 1;

  for (let i = 0; i < requestKeys.length; i++) {
    const requestSportKey = requestKeys[i];
    const isPrimary = i === 0;
    const url = BASE_URL + "/sports/" + requestSportKey + "/odds/?apiKey=" + apiKey + oddsMarketParams(sportKey);

    // The primary key retries transient failures (a thrown network error or a
    // 5xx) up to ODDS_FETCH_MAX_RETRIES times. A 4xx (401 plan exhausted, 429
    // rate limit, 422) is a real answer and is never retried, and the
    // best-effort preseason key never retries. Exhausted retries fall through
    // to the same failure handling as before, so a genuine outage still ends
    // as primaryFailed -> fetch_failed -> HTTP 500.
    const maxRetries = isPrimary ? ODDS_FETCH_MAX_RETRIES : 0;
    let res: Response | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let threw = false;
      try {
        res = await fetch(url, { cache: "no-store" });
      } catch (err) {
        threw = true;
        res = null;
        console.error(
          "[getOddsForSport] upstream fetch threw",
          // URL is never logged as-is - it carries apiKey as a query param.
          JSON.stringify({
            sportKey,
            requestSportKey,
            primary: isPrimary,
            fetchDate: context.fetchDate,
            attempt: attempt + 1,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
      const transient = threw || (res !== null && res.status >= 500);
      if (!transient || attempt === maxRetries) break;
      console.warn(
        "[getOddsForSport] upstream fetch retry",
        JSON.stringify({
          sportKey,
          requestSportKey,
          fetchDate: context.fetchDate,
          attempt: attempt + 1,
          status: threw ? "threw" : res!.status,
          backoffMs: retryBackoffMs,
        })
      );
      if (retryBackoffMs > 0) await new Promise((resolve) => setTimeout(resolve, retryBackoffMs));
    }
    if (res === null) {
      if (isPrimary) primaryFailed = true;
      continue;
    }

    // Usage headers are on the error response too - a 401/429 for an
    // exhausted plan reports `x-requests-remaining: 0`, which is exactly what
    // we want surfaced when fetches start failing.
    credits = readOddsApiCredits(res, { sportKey, requestSportKey });
    httpStatus = res.status;

    if (!res.ok) {
      // Body is truncated (the-odds-api.com error responses are small JSON,
      // but this guards against ever logging something unexpectedly large).
      const bodyText = await res.text().catch(() => "<unreadable body>");
      console.error(
        "[getOddsForSport] upstream fetch failed",
        JSON.stringify({
          sportKey,
          requestSportKey,
          primary: isPrimary,
          fetchDate: context.fetchDate,
          status: res.status,
          statusText: res.statusText,
          body: bodyText.slice(0, 500),
        })
      );
      if (isPrimary) primaryFailed = true;
      continue;
    }

    const raw = await res.json();
    const list = Array.isArray(raw) ? raw : [];
    for (const g of list) {
      if (byId.has(g.id)) continue;
      const books: OddsGame["bookmakers"] = g.bookmakers ?? [];
      const sharp = books.filter((b) => b.key === SHARP_PRICING_BOOK);
      byId.set(g.id, {
        id: g.id,
        sportKey: g.sport_key,
        homeTeam: g.home_team,
        awayTeam: g.away_team,
        commenceTime: g.commence_time,
        bookmakers: books.filter((b) => b.key !== SHARP_PRICING_BOOK),
        ...(sharp.length > 0 ? { sharpBookmakers: sharp } : {}),
      });
    }

    if (multiKey) {
      // Only during the preseason->regular-season merge window, so it's rare
      // and its whole point is showing which key carried the slate across the
      // handoff.
      console.log(
        "[getOddsForSport] key listing",
        JSON.stringify({ sportKey, requestSportKey, primary: isPrimary, count: list.length })
      );
    }
  }

  return { games: [...byId.values()], primaryFailed, credits, httpStatus };
}

// OddsFetchStatus / BackfillStatus live in @/lib/odds-cron-status (pure, so
// the cron-verdict classification is tsx-testable) and are imported above.
// fetchDate is the Eastern-day key this call actually used - every return
// path carries it (not just the write ones) so every caller, including a
// cache-hit/off-season/no-key read, can build the SAME cacheKeys.odds(...)
// key its own write (if any) would have used, without a second, potentially
// racing new Date() call.
type OddsFetchResult = { games: OddsGame[]; status: OddsFetchStatus; credits: OddsApiCredits | null; fetchDate: string };

// fetchIfMissing: false is the cached read's mode - it reads the row and, when
// there is none, throws OddsSnapshotMissingError instead of fetching (see
// odds-seed-claim.ts for why the read must not fetch, and must not return []).
// The default (true) is the full path the crons and the claim winner use.
//
// existenceOnly: true is the refresh-odds seed's mode (seedOddsSnapshot). It only
// needs to know whether today's row is already there, so it reads the row's id,
// not its `data` (the day's whole board, ~65-770 KB), and a "cached" answer then
// carries no games (gamesRead: false). Every other caller needs the games.
async function getOddsForSportUncached(
  sportKey: string,
  { fetchIfMissing = true, existenceOnly = false }: { fetchIfMissing?: boolean; existenceOnly?: boolean } = {}
): Promise<OddsFetchResult & { gamesRead?: false }> {
  // Computed first, before the season check - it's a pure local date
  // computation (no DB/network), so moving it ahead of the "out-of-season
  // never touches the cache table or the network at all" guarantee below
  // doesn't weaken that guarantee at all, and every return path needs it.
  const fetchDate = easternDateKey(new Date());

  // Every sport in LIVE_SPORTS used to hit the Odds API bulk endpoint every
  // day year-round, including months of pure off-season - the API charges
  // per markets x regions requested regardless of how many (or how few)
  // games come back, so this was pure waste. Checked first, before any DB
  // read/write, so an out-of-season sport never touches the cache table or
  // the network at all.
  if (!isSportInSeason(sportKey)) return { games: [], status: "off_season", credits: null, fetchDate };

  if (existenceOnly) {
    const row = await prisma.oddsSnapshot.findUnique({
      where: { sportKey_fetchDate: { sportKey, fetchDate } },
      select: { id: true },
    });
    if (row) return { games: [], status: "cached", credits: null, fetchDate, gamesRead: false };
  }

  // existenceOnly: the probe above already found no row, so it is not read again -
  // straight to the fetch, as a miss here always went.
  // Only `data`: nothing below reads the row's other columns.
  const existingGames = existenceOnly ? null : await readSnapshotData(sportKey, fetchDate);
  if (existingGames) {
    const cachedGames = existingGames;
    // Logged on every real Postgres read of the day's row, i.e. whenever the
    // shared cache in front of this function missed. (It used to be labelled
    // "cache hit" - the row existed - which read as the opposite.) gameCount
    // is the 2026-08-21 live-page-empty diagnostic: it tells "the row exists
    // but holds no games" (a failed seed written as [] - it shouldn't be, per
    // the empty-fetch-doesn't-write logic below) from "the row has games".
    // `bytes` is the serialized size of `data`, the bulk of what the read
    // transferred.
    console.log(
      "[getOddsForSport] snapshot read from db",
      JSON.stringify({
        sportKey,
        fetchDate,
        gameCount: cachedGames.length,
        bytes: Buffer.byteLength(JSON.stringify(cachedGames)),
      })
    );
    return { games: cachedGames, status: "cached", credits: null, fetchDate };
  }
  if (!fetchIfMissing) throw new OddsSnapshotMissingError(sportKey, fetchDate);

  // MMA: the Odds API is asked only on a UFC card day. Any other day stores an empty row, so the day's readers find
  // it and stop asking (one small write a day instead of a missed read on every page load), and spends nothing. If
  // the ESPN check was wrong on a card day, the backfill cron (same check) fills the row later the same day.
  if (sportKey === MMA_SPORT_KEY && !(await ufcCardToday())) {
    await prisma.oddsSnapshot.upsert({
      where: { sportKey_fetchDate: { sportKey, fetchDate } },
      update: {},
      create: { sportKey, fetchDate, data: [] as any },
      select: { id: true },
    });
    return { games: [], status: "off_season", credits: null, fetchDate };
  }

  const apiKey = process.env.ODDS_API_KEY;
  if (!apiKey) {
    console.error("[getOddsForSport] no ODDS_API_KEY configured", JSON.stringify({ sportKey, fetchDate }));
    return { games: [], status: "no_api_key", credits: null, fetchDate };
  }

  // Almost always just [sportKey] - a second entry (the NFL preseason key)
  // appears only during the ~5-week pre-regular-season window, where both are
  // fetched and merged so the last preseason games and the first Week 1 lines
  // are both captured across the handoff (see oddsApiRequestKeys). The cache
  // above and everything below stays keyed on the app's own sportKey.
  const requestKeys = oddsApiRequestKeys(sportKey);
  const { games: mergedRaw, primaryFailed, credits, httpStatus } = await fetchMergedOddsListing(sportKey, requestKeys, apiKey, {
    fetchDate,
  });
  if (credits) {
    await recordBulkUsage(sportKey, mergedRaw.length, credits, httpStatus, "odds-seed");
  }
  // Primary (regular-season) key failed -> a real outage, not an empty slate.
  // Return [] WITHOUT writing a row, exactly as the single-key failure path
  // did before, so a later request (or the backfill cron) retries and a real
  // API error stays distinguishable in the logs from a legitimately empty
  // day. A supplementary preseason-key failure alone does not land here -
  // fetchMergedOddsListing logged it and carried on with the primary result.
  if (primaryFailed) return { games: [], status: "fetch_failed", credits, fetchDate };

  const fetchedAt = new Date();
  const listed = sportKey === MMA_SPORT_KEY ? keepUfcFights(mergedRaw, await getLiveScoresForSport(MMA_SPORT_KEY)) : mergedRaw;
  const games: OddsGame[] = listed
    // The whole point of caching once/day is to lock in pregame lines - but
    // that only holds if this is the day's first fetch AND it happens before
    // any of that day's games start. Neither is guaranteed: the scheduled
    // cron (see /api/cron/refresh-odds) is meant to win that race, but if
    // anything else (a dev session, a stray request) hits this first, mid-
    // game, the API returns *current* (in-play) prices for already-started
    // games - e.g. a -2400 moneyline on a team already up big late - which
    // would otherwise get cached as if it were the pregame line, permanently,
    // for the rest of the day. Excluding already-started games here means
    // worst case we cache nothing for them (fixable by the cron catching up
    // sportsbook-side next time), never a wrong number silently treated as
    // real - since this feeds real ROI/profit tracking, missing beats wrong.
    .filter((g: OddsGame) => new Date(g.commenceTime) > fetchedAt);
  // Deliberately no upper date bound here - this cache is shared by
  // consumers with genuinely different windows (the odds board wants
  // whatever the Odds API has posted, which for NFL is a full week at once;
  // grading/pregame-facts want today only; bulk-import wants today+tomorrow),
  // and starving the fetch itself to satisfy the narrowest of them silently
  // broke the others (e.g. NFL's odds board going empty days out from a
  // Sunday slate). Each consumer now applies its own window on top of this
  // full cache instead: grading.ts's deriveLedgerFields and pregame-
  // facts.ts's getPregameEventFacts both same-day-scope their own match
  // (with closestByTime disambiguation, same pattern as resolveOddsGame
  // below) precisely to guard the same-team-rematch risk this filter used to
  // paper over; the live ticker (live-ticker.ts) keeps its own same-day
  // display filter independently.

  // Visibility only (nothing is dropped here): two events for the same teams on
  // the same ET date, e.g. the 2026-10-01 Phillies @ Braves phantom.
  warnSameDayDuplicateEvents("seed", sportKey, fetchDate, findSameDayDuplicateEvents(games));

  // select { id }: without it Prisma returns the whole row it just wrote - the day's board sent straight back.
  await prisma.oddsSnapshot.upsert({
    where: { sportKey_fetchDate: { sportKey, fetchDate } },
    update: { data: games as any },
    create: { sportKey, fetchDate, data: games as any },
    select: { id: true },
  });

  // Temporary diagnostic for the 2026-08-21 live-page-empty incident - a
  // "success" response that came back with mergedCount 0 (or every game
  // already started, so the post-filter games.length is 0 while the upstream
  // actually returned some) is a different failure mode than the upstream
  // error case above, and was equally invisible before this.
  console.log(
    "[getOddsForSport] live fetch cached",
    JSON.stringify({
      sportKey,
      requestKeys,
      fetchDate,
      mergedCount: mergedRaw.length,
      cachedCount: games.length,
    })
  );

  return { games, status: "seeded", credits, fetchDate };
}

// Yesterday's cached OddsSnapshot, read-only - never fetches, never writes.
// The Live tab uses this to carry a game that started last night and is
// still in progress after midnight onto today's board: getOddsForSport is
// keyed to today's Eastern date, so once the clock rolls over, a game whose
// commenceTime was "yesterday" is no longer in the list it returns, and a
// still-live game would otherwise just vanish (see LiveScoreboard, which
// drops these again the moment they go Final). Returns [] if last night's
// snapshot is missing - same "nothing to show" outcome as any other day
// with no cached odds. That missing-row [] is never cached (as in
// getPastDayOddsForSport): a seed that straddles ET midnight can still write the
// row, and the on-demand seed revalidates nothing.
//
// Egress: this used to findUnique the whole snapshot blob (70-320 kB, far more
// for NFL with props) on EVERY /live load, per user. It now reads a Postgres-side
// projection (getBoardGamesProjection:every game's top-level fields plus only the
// bookmakers/markets /live can reach) through the shared Data Cache, so one read
// per (sport, day) serves every user. Returned games are NOT full boards - callers
// needing a full bookmaker x market payload must not use this (nothing else does).
//
// TTL: nothing writes a snapshot after its ET day ends - the seed, the backfill
// append and the NFL prop enrichment all write the row for the day they started
// on (the one exception is a run that starts in the last seconds before midnight
// and finishes after it). And any such write still revalidates the exact tag this
// entry carries, so the TTL is only the backstop for a failed revalidateTag and
// can be long.
const YESTERDAY_ODDS_CACHE_TTL_SECONDS = 6 * 3600;

// Pure so the key/tag/TTL contract is provable without a Next request context.
export function yesterdayOddsCacheParams(sportKey: string, fetchDate: string) {
  return {
    key: cacheKeys.yesterdayOdds(sportKey, fetchDate),
    // The tag every OddsSnapshot write path already revalidates for this
    // (sportKey, fetchDate) - so no write path needed to change.
    tags: [cacheKeys.odds(sportKey, fetchDate)],
    ttlSeconds: YESTERDAY_ODDS_CACHE_TTL_SECONDS,
  };
}

// The ET day getYesterdayOddsForSport reads. Exported so a caller choosing between
// today's board and this one (persistFinalScores' ledger) tests a game's day against
// exactly the key that will be read - on the one DST hour where "now minus 24 h" is
// not the previous calendar day, a game on the real previous day simply doesn't
// match and is skipped, never priced off the wrong day's row.
export function yesterdayOddsDateKey(nowMs: number = Date.now()): string {
  return easternDateKey(new Date(nowMs - 86400000));
}

export async function getYesterdayOddsForSport(sportKey: string): Promise<OddsGame[]> {
  const fetchDate = yesterdayOddsDateKey();
  const p = yesterdayOddsCacheParams(sportKey, fetchDate);
  try {
    return await cachedByTag(
      p.key,
      p.ttlSeconds,
      async () => {
        const games = await getBoardGamesProjection(sportKey, fetchDate);
        if (games === null) throw new PastDaySnapshotMissing();
        return games;
      },
      p.tags
    );
  } catch (err) {
    if (err instanceof PastDaySnapshotMissing) return [];
    throw err;
  }
}

// Runs periodically (see /api/cron/backfill-odds), well after the once-daily
// seed fetch above. That seed fetch locks in OddsSnapshot for the rest of
// the day the moment it succeeds - so a game whose sportsbook lines simply
// weren't posted yet when it ran (a doubleheader nightcap, a weather-
// rescheduled game, anything late) is silently absent from the cache with no
// other path to ever pick it up before the next day's seed fetch. This adds
// exactly those missing games and nothing else: it diffs a fresh API
// response against what's already cached today by the Odds API's own event
// id and only appends games not already present. Every already-cached game
// is left byte-for-byte untouched - in particular this must never refresh an
// already-cached game's price with a current/in-play one, same reason
// getOddsForSport excludes started games from its own fetch below.
//
// True only for the one BackfillStatus where the update below actually ran -
// every other status ("off_season"/"no_base_row"/"no_api_key"/"all_started"/
// "fetch_failed"/"nothing_missing") leaves the cache's current contents
// accurate, same reasoning as oddsWriteInvalidatesCache above. This being a
// partial/additive write (only appends missing games) rather than a full
// reseed doesn't change whether to invalidate - it still changed what the
// row contains, which is the only condition that matters here.
export function backfillWriteInvalidatesCache(status: BackfillStatus): boolean {
  return status === "added";
}

// Just what the "is anything missing / has everything started?" checks need
// from a cached game. The full OddsGame carries every bookmaker's every
// market (tens to hundreds of KB per snapshot); id + commenceTime is a few
// bytes per game.
export type OddsGameStub = { id: string; commenceTime: string };

// Reads only each cached game's id and commenceTime for the given fetchDates,
// projected inside Postgres (jsonb_array_elements -> jsonb_agg), so the
// bookmaker/market payload never leaves the database. A fetchDate with no
// snapshot row is ABSENT from the returned map (callers need that to tell "no
// base row" from "a row holding zero games", which comes back as []).
// Order within a snapshot follows the stored array but callers must not
// depend on it. Read-only: any path that must write the snapshot back does
// so with its own statement (see backfillOddsForSport).
export async function getOddsGameStubs(sportKey: string, fetchDates: string[]): Promise<Map<string, OddsGameStub[]>> {
  if (fetchDates.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ fetchDate: string; games: OddsGameStub[] }[]>(Prisma.sql`
    SELECT s."fetchDate",
           COALESCE(
             (SELECT jsonb_agg(jsonb_build_object('id', g->>'id', 'commenceTime', g->>'commenceTime'))
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END) AS g),
             '[]'::jsonb
           ) AS games
    FROM odds_snapshots s
    WHERE s."sportKey" = ${sportKey} AND s."fetchDate" = ANY(${fetchDates}::text[])
  `);
  return new Map(rows.map((r) => [r.fetchDate, r.games]));
}

export async function backfillOddsForSport(sportKey: string): Promise<{ added: number; status: BackfillStatus }> {
  if (!isSportInSeason(sportKey)) return { added: 0, status: "off_season" };

  const fetchDate = easternDateKey(new Date());

  // Nothing to merge into - creating today's first snapshot is
  // getOddsForSport's job (via the seed cron, or a page load that beats it),
  // not this function's. Running the full fetch below without an existing
  // row would just duplicate that path for no benefit.
  // Only id + commenceTime are needed to decide anything here (the diff below
  // is by id, the credit guard by start time), so this never reads the blob.
  // The full blob is only ever touched inside Postgres, by the append below.
  const existingGames = (await getOddsGameStubs(sportKey, [fetchDate])).get(fetchDate);
  if (!existingGames) return { added: 0, status: "no_base_row" };

  const apiKey = process.env.ODDS_API_KEY;
  if (!apiKey) return { added: 0, status: "no_api_key" };

  // MMA: only on a UFC card day, the same check as the daily seed (getOddsForSportUncached).
  if (sportKey === MMA_SPORT_KEY && !(await ufcCardToday())) return { added: 0, status: "off_season" };

  const existingIds = new Set(existingGames.map((g) => g.id));

  // Credit-cost guard: once every game already cached for today has started,
  // there's nothing left this function could add for today - it only ever
  // appends not-yet-started games (see the already-started filter below), so
  // a still-missing game that has ALSO already started is unrecoverable
  // either way, same "missing beats wrong" tradeoff as everywhere else in
  // this file. Skipping here avoids an API call - and its Odds API credit
  // cost (markets x regions, not free) - that's guaranteed to find nothing.
  // Only skips when there's at least one cached game for today AND all of
  // them have started: an empty todayGames list (e.g. the daily seed fetch
  // found nothing posted yet) must NOT skip, since that's exactly the
  // "genuinely still missing" case this function exists to catch - the
  // original doubleheader-nightcap incident this was built for.
  const now = new Date();
  const todayGames = existingGames.filter((g) => easternDateKey(new Date(g.commenceTime)) === fetchDate);
  if (todayGames.length > 0 && todayGames.every((g) => new Date(g.commenceTime) <= now)) {
    return { added: 0, status: "all_started" };
  }

  // Same key selection + merge as getOddsForSport's own fetch (single key for
  // ~11 months, the regular + preseason pair during the NFL handoff window).
  // A primary-key failure aborts this additive pass the same way `!res.ok`
  // did before; a preseason-key-only failure is logged and ignored.
  const requestKeys = oddsApiRequestKeys(sportKey);
  const { games: mergedRaw, primaryFailed, credits, httpStatus } = await fetchMergedOddsListing(sportKey, requestKeys, apiKey, {
    fetchDate,
  });
  if (credits) {
    await recordBulkUsage(sportKey, mergedRaw.length, credits, httpStatus, "odds-backfill");
  }
  if (primaryFailed) return { added: 0, status: "fetch_failed" };

  const fetchedAt = new Date();
  const listed = sportKey === MMA_SPORT_KEY ? keepUfcFights(mergedRaw, await getLiveScoresForSport(MMA_SPORT_KEY)) : mergedRaw;
  const freshGames: OddsGame[] = listed
    // Identical pregame-only guarantee as getOddsForSport's own fetch - a
    // game already under way must never get captured at all here either, so
    // an in-play price can't sneak into the cache as if it were the pregame
    // line. A game that started before ANY fetch (seed or backfill) ever
    // saw it stays permanently missing - that's the existing, deliberate
    // "missing beats wrong" tradeoff, unchanged by this function.
    .filter((g: OddsGame) => new Date(g.commenceTime) > fetchedAt)
    // The raw endpoint has no date bound - it's whatever the API currently
    // has odds posted for, which by evening already includes tomorrow's
    // slate. getOddsForSport gets away without this filter because its one
    // fetch always runs early in the ET day, hours before any future day's lines are
    // posted - but this function runs all day, so without this it would
    // "backfill" every future day's entire slate into today's row on every
    // run. Confirmed live: an unfiltered run at ~8pm ET pulled in 16 of
    // tomorrow's games alongside the 1 real gap it was meant to fill.
    .filter((g: OddsGame) => easternDateKey(new Date(g.commenceTime)) === fetchDate);

  const missingGames = freshGames.filter((g) => !existingIds.has(g.id));
  if (missingGames.length === 0) return { added: 0, status: "nothing_missing" };

  // Visibility only: warn when a game about to be appended shares its teams and
  // ET date with another event in today's API listing (checked over freshGames,
  // so a duplicate between a new and an already-cached event is seen too, and a
  // run that appends nothing stays silent instead of repeating every 4h).
  const missingIds = new Set(missingGames.map((g) => g.id));
  warnSameDayDuplicateEvents(
    "backfill",
    sportKey,
    fetchDate,
    findSameDayDuplicateEvents(freshGames).filter((grp) => grp.events.some((e) => missingIds.has(e.id)))
  );

  // Append server-side (jsonb array || jsonb array == [...existing, ...missing])
  // instead of read-modify-write: the existing games stay byte-for-byte what
  // is stored (this must never refresh an already-cached game), the blob is
  // never pulled into this process, and a concurrent writer's changes aren't
  // clobbered by a stale copy. Zero rows updated means the row vanished
  // between the check and here - fail loudly, as update() did (P2025).
  const appended = await prisma.$executeRaw`
    UPDATE odds_snapshots
    SET data = data || ${JSON.stringify(missingGames)}::jsonb
    WHERE "sportKey" = ${sportKey} AND "fetchDate" = ${fetchDate}
  `;
  if (appended === 0) throw new Error("[backfillOddsForSport] snapshot row disappeared before append: " + sportKey + " " + fetchDate);

  // Same try/catch/log-and-continue treatment as seedOddsSnapshot - this
  // runs from the real cron Route Handler in production, where
  // revalidateTag is safe, but a failed invalidation must never fail the
  // write it's reporting on regardless. Uses this call's own local
  // fetchDate (already matches the WHERE clause above), never a second
  // new Date() computation.
  if (backfillWriteInvalidatesCache("added")) {
    try {
      revalidateTag(cacheKeys.odds(sportKey, fetchDate));
    } catch (err) {
      console.error(
        "[backfillOddsForSport] revalidateTag failed - odds write succeeded, cache invalidation did not; TTL backstop will catch up",
        JSON.stringify({ sportKey, error: err instanceof Error ? err.message : String(err) })
      );
    }
  }

  return { added: missingGames.length, status: "added" };
}

export async function getMlbLiveScores(): Promise<ScoreGame[]> {
  const yesterday = easternDateKey(new Date(Date.now() - 86400000));
  const tomorrow = easternDateKey(new Date(Date.now() + 86400000));
  const url =
    "https://statsapi.mlb.com/api/v1/schedule?sportId=1&startDate=" +
    yesterday +
    "&endDate=" +
    tomorrow +
    "&hydrate=linescore";

  // No per-fetch cache directive here on purpose: live-score caching is owned
  // by getLiveScoresForSport's wrapper (see ttl-memo.ts) - a short
  // TTL layer that fetches once per sport per window and serves that to every
  // polling client. Setting no-store here as well would conflict with the
  // unstable_cache boundary that wrapper puts around this call.
  const res = await fetch(url);
  if (!res.ok) return [];

  const data = await res.json();
  const games = (data.dates ?? []).flatMap((d: any) => d.games ?? []);

  return games.map((g: any) => {
    const status = mlbFeedStatus(g.status, g.gameDate, new Date());
    const innings: ScoreGameInning[] | null =
      status === "live" || status === "final"
        ? (g.linescore?.innings ?? []).map((i: any) => ({
            num: i.num,
            home: typeof i.home?.runs === "number" ? { runs: i.home.runs } : null,
            away: typeof i.away?.runs === "number" ? { runs: i.away.runs } : null,
          }))
        : null;

    return {
      id: String(g.gamePk),
      homeTeam: g.teams.home.team.name,
      awayTeam: g.teams.away.team.name,
      status,
      scores:
        status === "preview" || isUnplayed(status)
          ? null
          : [
              { name: g.teams.home.team.name, score: String(g.teams.home.score ?? 0) },
              { name: g.teams.away.team.name, score: String(g.teams.away.score ?? 0) },
            ],
      commenceTime: g.gameDate,
      homeLogoUrl: mlbLogoUrl(g.teams.home.team.id),
      awayLogoUrl: mlbLogoUrl(g.teams.away.team.id),
      // In the same schedule response (teams.*.leagueRecord), no hydrate needed.
      ...withRecords(mlbLeagueRecord(g.teams.home.leagueRecord), mlbLeagueRecord(g.teams.away.leagueRecord)),
      inningHalf: status === "live" ? (g.linescore?.inningState ?? null) : null,
      inningOrdinal: status === "live" ? (g.linescore?.currentInningOrdinal ?? null) : null,
      // Already present on every game in this same response (confirmed live,
      // 2026-09-25) - was simply never read before. gameNumber is 1 for a
      // single game (not just for game 1 of a doubleheader), so it's only
      // meaningful together with doubleHeaderStatus.
      gameNumber: typeof g.gameNumber === "number" ? g.gameNumber : null,
      doubleHeaderStatus: g.doubleHeader ?? null,
      ...(g.teams.home.score == null || g.teams.away.score == null ? { scoreMissing: true as const } : {}),
      innings,
      segments: segmentsFromInnings(innings),
    };
  });
}

// MLB innings as segments. A half not batted yet in a started inning is 0 runs
// so far. The list stops at the first inning with neither half, or out of
// sequence, so that entry i is always inning i + 1.
export function segmentsFromInnings(innings: ScoreGameInning[] | null): ScoreGameSegment[] | null {
  const out: ScoreGameSegment[] = [];
  for (const i of innings ?? []) {
    if (i.num !== out.length + 1 || (!i.home && !i.away)) break;
    out.push({ home: i.home?.runs ?? 0, away: i.away?.runs ?? 0 });
  }
  return out.length > 0 ? out : null;
}

// The two competitors' scoreboard linescores ([{ value, displayValue, period }])
// as segments. Only the leading periods BOTH sides have a number for: a feed
// caught between updating one side and the other gives a shorter list, never a
// made-up score. Null when that leaves nothing.
export function segmentsFromEspnLinescores(home: unknown, away: unknown): ScoreGameSegment[] | null {
  if (!Array.isArray(home) || !Array.isArray(away)) return null;
  const points = (entry: any): number | null => {
    if (typeof entry?.value === "number" && Number.isFinite(entry.value)) return entry.value;
    const parsed = parseFloat(entry?.displayValue ?? "");
    return Number.isFinite(parsed) ? parsed : null;
  };
  const out: ScoreGameSegment[] = [];
  for (let i = 0; i < Math.min(home.length, away.length); i++) {
    const h = points(home[i]);
    const a = points(away[i]);
    if (h === null || a === null) break;
    out.push({ home: h, away: a });
  }
  return out.length > 0 ? out : null;
}

// A game's two records, only the ones the feed actually gave (an absent key, not null, keeps old literals equal).
function withRecords(home: string | null, away: string | null): { homeRecord?: string; awayRecord?: string } {
  return { ...(home ? { homeRecord: home } : {}), ...(away ? { awayRecord: away } : {}) };
}

// ESPN's season.type on a scoreboard event: 1 preseason, 2 regular season,
// 3 postseason, 4 off-season.
const ESPN_PRESEASON_TYPE = 1;

// Maps one ESPN scoreboard event to our ScoreGame shape - shared by every
// per-date fetch getEspnScores fans out (see below).
function espnEventToScoreGame(
  e: any,
  options: { teamDetail?: boolean; flagNoDivisionGames?: boolean; logos?: boolean } = {}
): ScoreGame {
  const competitors = e.competitions?.[0]?.competitors ?? [];
  const home = competitors.find((c: any) => c.homeAway === "home");
  const away = competitors.find((c: any) => c.homeAway === "away");
  const status = espnFeedStatus(e.status?.type, e.date, new Date());

  return {
    id: String(e.id),
    homeTeam: home?.team?.displayName ?? "",
    awayTeam: away?.team?.displayName ?? "",
    status,
    scores:
      status === "preview" || isUnplayed(status)
        ? null
        : [
            { name: home?.team?.displayName ?? "", score: String(home?.score ?? 0) },
            { name: away?.team?.displayName ?? "", score: String(away?.score ?? 0) },
          ],
    commenceTime: e.date,
    ...(options.logos
      ? { homeLogoUrl: normalizeEspnLogoUrl(home?.team?.logo), awayLogoUrl: normalizeEspnLogoUrl(away?.team?.logo) }
      : {}),
    // competitors[].records, already in this scoreboard response.
    ...withRecords(espnCompetitorRecord(home), espnCompetitorRecord(away)),
    inningHalf: null,
    inningOrdinal: null,
    innings: null,
    segments: status === "live" || status === "final" ? segmentsFromEspnLinescores(home?.linescores, away?.linescores) : null,
    period: status === "live" ? (e.status?.period ?? null) : null,
    clock: status === "live" ? (e.status?.displayClock ?? null) : null,
    ...(home?.score == null || away?.score == null || home.score === "" || away.score === "" ? { scoreMissing: true as const } : {}),
    ...(typeof e.season?.type === "number" ? { preseason: e.season.type === ESPN_PRESEASON_TYPE } : {}),
    ...(options.teamDetail
      ? {
          homeLocation: home?.team?.location,
          awayLocation: away?.team?.location,
          homeShortName: home?.team?.shortDisplayName,
          awayShortName: away?.team?.shortDisplayName,
        }
      : {}),
    // NCAAB: a game with NO side in a Division I conference (ESPN sends no
    // team.conferenceId for it). Kept on the feed for import matching and
    // grading, hidden from browsers - same as NCAAF's fcsOnly. A game with
    // exactly ONE such side (a D1 team's exhibition vs a D2/NAIA school) is
    // deliberately NOT flagged: the odds board can carry it, and flagging would
    // drop its score from /live. See getNcaabLiveScores.
    ...(options.flagNoDivisionGames && competitors.length > 0 && competitors.every((c: any) => !c?.team?.conferenceId)
      ? { fcsOnly: true as const }
      : {}),
  } as ScoreGame;
}

// Fetches one day's scoreboard. ESPN's `dates` param used to accept a
// YYYYMMDD-YYYYMMDD range (see getEspnScores below for why that no longer
// works) but a single YYYYMMDD date has always been - and still is -
// accepted, so this is the unit getEspnScores fans out over the window with.
// A non-ok response is logged (sportPath, dateKey, status) and treated as
// "no events for this date" rather than failing the whole window - one bad
// date (a transient blip, an ESPN-side hiccup) shouldn't blank out the two
// good ones alongside it.
//
// Deliberately NO `limit` param (see getEspnScores' note above `groups=80` -
// this used to carry `limit=1000` to defend against the OLD range-request's
// ~25-event default-page truncation). A 2026-09-21 investigation into 63
// stuck NCAAF picks found `limit` on THIS per-date endpoint is now actively
// harmful, not just unnecessary: ESPN caps the response at exactly 25 events
// whenever `limit` is set above ~500 (confirmed live: limit=500 -> 71 events
// on a real 71-game Saturday, limit=600/1000/2000 -> 25 events, same day,
// repeated 5x, 100% consistent), and `limit` below that threshold behaves
// erratically too (limit=25 -> 50 events, limit=26 -> 52 events - NOT a
// simple page size). `page` is a no-op (page=1 and page=2 return byte-
// identical event lists), so there is no real pagination to fall back to
// either. Omitting `limit` entirely was verified live across 4 different
// high-volume Saturdays (2026-08-29: 8 events, 09-05: 68, 09-12: 80,
// 09-19: 71 - each stable across repeat calls) and reliably returns the
// FULL slate every time. The per-date fetch this function makes (vs. the
// old 3-day range) already solves the original truncation concern on its
// own - a single day's real event count never approaches whatever ESPN's
// actual unparameterized default page size is.
async function getEspnScoresForDate(
  sportPath: string,
  dateKey: string,
  options: { groups?: string } = {}
): Promise<any[]> {
  const params = new URLSearchParams({ dates: dateKey });
  if (options.groups) params.set("groups", options.groups);
  const url =
    "https://site.api.espn.com/apis/site/v2/sports/" + sportPath + "/scoreboard?" + params.toString();

  // Same as getMlbLiveScores: no per-fetch cache directive here - caching is
  // owned by getLiveScoresForSport's short-TTL wrapper (ttl-memo.ts).
  const res = await fetch(url);
  if (!res.ok) {
    console.error(
      "[getEspnScoresForDate] non-ok response - treating as no events for this date",
      JSON.stringify({ sportPath, dateKey, groups: options.groups ?? null, url, status: res.status })
    );
    return [];
  }

  const data = await res.json();
  return data.events ?? [];
}

// Shared by every ESPN-backed score source (NBA, WNBA, ...) - ESPN's free
// public scoreboard endpoint (no key required, same "free/unauthenticated"
// pattern as MLB Stats API) has an identical response shape across sports,
// just a different URL path segment. This only covers full-game status/
// scores, enough for live display and full-game Moneyline/Spread/Total
// grading - first-half and touchdown-prop grading need the heavier
// per-event summary endpoint instead (see getNflGameFacts and
// getNflPlayerTdStats below, NFL-only for now).
//
// One request PER DATE across yesterday..tomorrow, not a single
// dates=YYYYMMDD-YYYYMMDD range request: ESPN's scoreboard now rejects the
// range form outright (HTTP 400 "Failed to get events endpoint.", confirmed
// live against football/nfl, football/college-football, and basketball/wnba
// - a single date on the same endpoint returns 200 fine). The old range call
// silently swallowed that 400 into an empty score feed for every ESPN sport,
// which was invisible for upcoming games (the odds-feed fallback in
// resolveScheduleGameFromFeeds still had them) but broke catalog-import
// matching and grading for every completed game, since a finished game has
// no odds-feed fallback to hide behind.
async function getEspnScores(
  sportPath: string,
  options: { groups?: string; teamDetail?: boolean; flagNoDivisionGames?: boolean; logos?: boolean } = {}
): Promise<ScoreGame[]> {
  const fmt = (d: Date) => easternDateKey(d).replace(/-/g, "");
  const dateKeys = [
    fmt(new Date(Date.now() - 86400000)),
    fmt(new Date()),
    fmt(new Date(Date.now() + 86400000)),
  ];

  const perDateEvents = await Promise.all(dateKeys.map((dateKey) => getEspnScoresForDate(sportPath, dateKey, options)));
  const events = perDateEvents.flat();

  // Lightweight completeness signal: this is a plain visibility line, not a
  // truncation detector - see getEspnScoresForDate's note on why `limit` was
  // removed entirely (ESPN's truncation there was a hard-coded ~25-event cap
  // unrelated to the requested limit value, not a page-size match, so an
  // "actual === requested" check would never have fired for it and isn't
  // implemented here). Cheap to leave in regardless - one line per sport per
  // TTL window (~15s) - so a suspiciously low count is still visible in logs
  // for a human to notice.
  console.log(
    "[getEspnScores]",
    sportPath,
    "dates=" + dateKeys.join(","),
    options.groups ? "groups=" + options.groups : "",
    "->",
    events.length,
    "events"
  );

  // Dedupe by event id: each per-date request is its own independent window,
  // so an event ESPN buckets oddly close to a day boundary could in theory
  // show up under two adjacent date keys.
  const seen = new Set<string>();
  const games: ScoreGame[] = [];
  for (const e of events) {
    const id = String(e.id);
    if (seen.has(id)) continue;
    seen.add(id);
    games.push(espnEventToScoreGame(e, options));
  }
  return games;
}

// UFC fights from ESPN's free UFC scoreboard: one game per fight (lib/ufc-fights.ts). Two requests: the default
// scoreboard (ESPN's current or next card, so a card later this week is matchable when picks arrive days ahead), plus
// the last UFC_LOOKBACK_DAYS Eastern days through today in one date-range read (a card that ran past midnight, today's
// card once it is under way, and a card from a few days back whose draw or no contest only settles once its fight page
// is read). If the range read fails, yesterday and today are read one day each, as before.
//
// The scoreboard says only "Final" for a draw or a no contest. For a card with a finished fight that has no winner and
// no result text, ESPN's fight page for that card is read once (cached an hour) and each bout's result copied in, so
// a no contest or draw reads 0-0 (a moneyline push). Nothing is fetched when every finished fight has a winner.
const UFC_LOOKBACK_DAYS = 3;
export async function getUfcLiveScores(): Promise<ScoreGame[]> {
  const fmt = (d: Date) => easternDateKey(d).replace(/-/g, "");
  const now = new Date();
  const base = "https://site.api.espn.com/apis/site/v2/sports/mma/ufc/scoreboard";
  const read = async (url: string): Promise<any[] | null> => {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        console.error("[getUfcLiveScores] non-ok response", JSON.stringify({ url, status: res.status }));
        return null;
      }
      const data = await res.json();
      return Array.isArray(data?.events) ? data.events : [];
    } catch (err) {
      console.error("[getUfcLiveScores] fetch threw", JSON.stringify({ url, error: err instanceof Error ? err.message : String(err) }));
      return null;
    }
  };
  const from = fmt(new Date(now.getTime() - UFC_LOOKBACK_DAYS * 86400000));
  const [current, recent] = await Promise.all([read(base), read(base + "?dates=" + from + "-" + fmt(now))]);
  let events = [...(current ?? []), ...(recent ?? [])];
  if (recent === null) {
    const [yesterday, today] = await Promise.all([
      read(base + "?dates=" + fmt(new Date(now.getTime() - 86400000))),
      read(base + "?dates=" + fmt(now)),
    ]);
    events = [...events, ...(yesterday ?? []), ...(today ?? [])];
  }
  const pages = await Promise.all(eventsNeedingFightResults(events).map(readUfcFightPage));
  const results = new Map<string, { name?: string; displayName?: string; shortDisplayName?: string }>();
  for (const page of pages) for (const [id, r] of page) results.set(id, r);
  return ufcEventsToGames(withFightResults(events, results), now) as ScoreGame[];
}

// One card's fight page: every bout's result (method) by competition id. Empty on any failure, so the fight simply
// stays unsettled, as it would without this read.
async function readUfcFightPage(eventId: string): Promise<Map<string, { name?: string; displayName?: string; shortDisplayName?: string }>> {
  const url = "https://site.web.api.espn.com/apis/common/v3/sports/mma/ufc/fightcenter/" + encodeURIComponent(eventId);
  try {
    const res = await fetch(url, { next: { revalidate: 3600 } });
    if (!res.ok) {
      console.error("[getUfcLiveScores] fight page non-ok", JSON.stringify({ eventId, status: res.status }));
      return new Map();
    }
    return fightResultsFromFightPage(await res.json());
  } catch (err) {
    console.error("[getUfcLiveScores] fight page threw", JSON.stringify({ eventId, error: err instanceof Error ? err.message : String(err) }));
    return new Map();
  }
}

// Whether a UFC fight on ESPN's card starts later today (Eastern) and has not started yet: the only days the Odds API
// is asked for MMA odds. Reads the same cached score feed every page already reads, so the check itself is free.
export async function ufcCardToday(now: Date = new Date()): Promise<boolean> {
  const today = easternDateKey(now);
  const fights = await getLiveScoresForSport(MMA_SPORT_KEY).catch(() => [] as ScoreGame[]);
  return fights.some((g) => g.status === "preview" && easternDateKey(new Date(g.commenceTime)) === today);
}

// The Odds API's MMA listing carries every promotion. Only fights whose two fighters are on ESPN's UFC feed are kept,
// so the stored snapshot holds UFC fights and nothing else.
export function keepUfcFights<T extends { homeTeam: string; awayTeam: string }>(games: T[], ufcFights: { homeTeam: string; awayTeam: string }[]): T[] {
  return games.filter((g) =>
    ufcFights.some(
      (f) =>
        (teamNamesMatch(g.homeTeam, f.homeTeam, MMA_SPORT_KEY) && teamNamesMatch(g.awayTeam, f.awayTeam, MMA_SPORT_KEY)) ||
        (teamNamesMatch(g.homeTeam, f.awayTeam, MMA_SPORT_KEY) && teamNamesMatch(g.awayTeam, f.homeTeam, MMA_SPORT_KEY))
    )
  );
}

export function getNbaLiveScores(): Promise<ScoreGame[]> {
  return getEspnScores("basketball/nba", { logos: true });
}

export function getWnbaLiveScores(): Promise<ScoreGame[]> {
  return getEspnScores("basketball/wnba", { logos: true });
}

export function getNflLiveScores(): Promise<ScoreGame[]> {
  return getEspnScores("football/nfl", { logos: true });
}

// Same shared ESPN scoreboard helper as every other ESPN-backed sport above,
// just a different sport path. College football is the one sport where the
// default response is both truncated and division-mixed, so the division is
// always named: groups=80 is FBS, groups=81 is FCS.
//
// Both are fetched and merged. FBS-only (how this ran until 2026-10) left
// every FCS-vs-FCS game out of the one feed that catalog-import matching,
// live scores and grading all read, so a pick on one ("Montana State -14.5",
// "Rhode Island Moneyline") could never match a game. An FBS-vs-FCS game is in
// both groups under the same event id, hence the dedupe. The FCS fetch fails
// soft: an error there must not blank the FBS slate.
export function mergeScoreGamesById(...lists: ScoreGame[][]): ScoreGame[] {
  const seen = new Set<string>();
  const out: ScoreGame[] = [];
  for (const g of lists.flat()) {
    if (seen.has(g.id)) continue;
    seen.add(g.id);
    out.push(g);
  }
  return out;
}

export async function getNcaafLiveScores(): Promise<ScoreGame[]> {
  const [fbs, fcs] = await Promise.all([
    getEspnScores("football/college-football", { groups: "80", teamDetail: true, logos: true }),
    getEspnScores("football/college-football", { groups: "81", teamDetail: true, logos: true }).catch((err: unknown) => {
      console.error("[getNcaafLiveScores] FCS fetch failed - serving FBS only", err instanceof Error ? err.message : err);
      return [] as ScoreGame[];
    }),
  ]);
  const fbsIds = new Set(fbs.map((g) => g.id));
  return mergeScoreGamesById(
    fbs,
    fcs.map((g) => (fbsIds.has(g.id) ? g : { ...g, fcsOnly: true as const }))
  );
}

// NCAAB (men's college basketball). groups=50 is all of Division I: the default
// response is only the ~18 featured games (verified live 2026-11-02: 18 events
// without it, 182 with it, the 18 all inside the 182). Same per-date fan-out
// as every ESPN sport (a YYYYMMDD-YYYYMMDD range is HTTP 400) and, as for
// NCAAF, NO `limit` param. teamDetail carries the school / short name the
// catalog import will derive team recognition from; toClientScores strips it.
export function getNcaabLiveScores(): Promise<ScoreGame[]> {
  return getEspnScores("basketball/mens-college-basketball", {
    groups: "50",
    teamDetail: true,
    flagNoDivisionGames: true,
    logos: true,
  });
}

// The score feed as a browser should get it: no FCS-only games (see
// ScoreGame.fcsOnly) and none of the import-only team fields. For NCAAF this
// is exactly the FBS slate the feed held before it carried FCS; for every
// other sport it is the feed unchanged.
export function toClientScores(games: ScoreGame[]): ScoreGame[] {
  return games
    .filter((g) => !g.fcsOnly)
    .map(({ homeLocation, awayLocation, homeShortName, awayShortName, fcsOnly, scoreMissing, preseason, ...rest }) =>
      // A score the feed didn't send is no score, never 0-0.
      scoreMissing ? { ...rest, scores: null } : rest
    );
}

// getLiveScoresForSport for anything that ends up in a response or in client
// component props (/live, the score polls, the ticker). Same shared cache
// underneath - this only trims what is sent.
export async function getClientScoresForSport(sportKey: string): Promise<ScoreGame[]> {
  return toClientScores(await getLiveScoresForSport(sportKey));
}

// FCS games from two days out through the import resolve window
// (MAX_RESOLVE_DATE_DRIFT_DAYS), as schedule-only previews. An FBS game posted
// days ahead resolves through the odds feed; an FCS-vs-FCS game has no odds
// line, so without this a pick dropped before the game enters the
// yesterday..tomorrow score feed has nothing to match (and its teams nothing
// to be recognized from). Schedule data only - never live status or scores -
// so it is cached far longer than the score feed. A failed date is treated as
// "no games that day" (see getEspnScoresForDate). Server-side only: nothing
// sends these to a browser.
const NCAAF_SCHEDULE_TTL_SECONDS = 1800;
const NCAAF_SCHEDULE_CACHE_KEY = "ncaaf-fcs-upcoming-schedule";

async function fetchNcaafUpcomingFcsGames(): Promise<ScoreGame[]> {
  if (!isSportInSeason("americanfootball_ncaaf")) return [];
  const dateKeys: string[] = [];
  for (let day = 2; day <= MAX_RESOLVE_DATE_DRIFT_DAYS; day++) {
    dateKeys.push(easternDateKey(new Date(Date.now() + day * 86400000)).replace(/-/g, ""));
  }
  const perDate = await Promise.all(
    dateKeys.map((dateKey) => getEspnScoresForDate("football/college-football", dateKey, { groups: "81" }))
  );
  return mergeScoreGamesById(
    perDate.flat().map((e) => ({ ...espnEventToScoreGame(e, { teamDetail: true }), fcsOnly: true as const }))
  );
}

// Same two cache layers as getLiveScoresForSport (see dataCachedLiveScores):
// the Data Cache shares one fetch across every serverless instance, the
// process-local memo sits in front of it, and outside a Next request context
// (scripts, tsx tests) it calls straight through.
export async function getNcaafUpcomingFcsGames(): Promise<ScoreGame[]> {
  return memoizeWithTtl(
    NCAAF_SCHEDULE_CACHE_KEY,
    () => {
      const run = unstable_cache(fetchNcaafUpcomingFcsGames, [NCAAF_SCHEDULE_CACHE_KEY], {
        revalidate: NCAAF_SCHEDULE_TTL_SECONDS,
        tags: [NCAAF_SCHEDULE_CACHE_KEY],
      });
      return run().catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("incrementalCache")) return fetchNcaafUpcomingFcsGames();
        throw err;
      });
    },
    { ttlMs: NCAAF_SCHEDULE_TTL_SECONDS * 1000 }
  );
}

// Same shared ESPN scoreboard helper again, sport path "hockey/nhl".
// Confirmed live (real 2025-26 regular-season, overtime, and shootout finals,
// plus preseason previews) during the NHL grading build: identical
// `events[].competitions[0].competitors[]` shape as every other ESPN sport -
// `competitor.score` is the final score INCLUDING overtime and the shootout
// deciding goal, which is exactly what sportsbooks grade NHL moneyline / puck
// line / total against, so no OT/SO-specific handling is needed here or in
// gradePick. Per-period `linescores` from the summary endpoint feed P1-P3
// grading (getEspnGameSegments -> GameResult.linescoreJson); "Final/OT" /
// "Final/SO" status details remain unused (the score already accounts for them).
//
// icehockey_nhl is in RESOLVABLE_SPORT_KEYS, so the grade cron / live routes /
// catalog-import game resolution all reach this - but the NHL season gate
// (SPORT_SEASON_CONFIG: 2026-10-07) keeps it inert until the season opens.
export function getNhlLiveScores(): Promise<ScoreGame[]> {
  return getEspnScores("hockey/nhl", { logos: true });
}

// How many days back The Odds API's /scores endpoint is asked to include
// completed games. 3 covers a Thursday-Saturday CFL slate even if the grade
// cron didn't run again until Monday. daysFrom is what makes /scores return
// completed games at all (without it the endpoint is upcoming + live only) -
// and it also doubles the credit cost of the call from 1 to 2.
const CFL_SCORE_DAYS_FROM = 3;

// How far around a CFL game's start time getCflLiveScores is allowed to hit
// the paid /scores endpoint (see cflGameWithinScoreWindow). 7h back covers a
// ~3h game plus a wide margin for a late final; 1h forward lets the first
// poll land just before kickoff.
const CFL_SCORE_WINDOW_BEFORE_MS = 7 * 60 * 60 * 1000;
const CFL_SCORE_WINDOW_AFTER_MS = 60 * 60 * 1000;

// CFL has no free score source - ESPN dropped CFL coverage after 2022 and
// the official api.cfl.ca is discontinued - so scores come from The Odds
// API's own /scores endpoint at 2 credits per call (daysFrom is required to
// get completed games). The grade cron would otherwise poll this every 15
// minutes all season for a league that plays ~4 games a week, ~90% of those
// calls returning nothing. This gate reads the already-cached CFL
// OddsSnapshot (no API call, no cost) and only allows the /scores fetch when
// a CFL game is currently in progress or just finished. In the dormant state
// (no CFL OddsSnapshot because CFL isn't in LIVE_SPORTS / SPORT_SEASON_CONFIG
// yet) there are no rows, so this returns false and getCflLiveScores never
// hits the network.
export async function cflGameWithinScoreWindow(): Promise<boolean> {
  const today = easternDateKey(new Date());
  const yesterday = easternDateKey(new Date(Date.now() - 86400000));
  // Only start times matter - read id/commenceTime stubs, not the blobs.
  const snapshots = await getOddsGameStubs("americanfootball_cfl", [today, yesterday]);
  const now = Date.now();
  for (const games of snapshots.values()) {
    for (const game of games) {
      const start = new Date(game.commenceTime).getTime();
      if (start <= now + CFL_SCORE_WINDOW_AFTER_MS && start >= now - CFL_SCORE_WINDOW_BEFORE_MS) {
        return true;
      }
    }
  }
  return false;
}

// CFL live/final scores from The Odds API's /scores endpoint - the ONLY
// viable source (see cflGameWithinScoreWindow's note). Unlike every
// getEspnScores-backed sport this hits a paid, authenticated endpoint, so
// callers reach it through dispatchLiveScoresForSport, which applies both the
// season gate and the score-window gate first. The response is flat
// (home_team/away_team/completed/scores), not ESPN's nested
// competitions[].competitors[] - and its event `id` is the SAME id as the
// odds snapshot's (same provider), so game resolution against the odds
// board is exact with no team-name matching needed.
//
// NOT yet wired for grading: americanfootball_cfl is absent from
// RESOLVABLE_SPORT_KEYS, LIVE_SPORTS, and SPORT_SEASON_CONFIG, so nothing
// reaches this in production. Built dormant per
// docs/sports-props-expansion-plan.md.
export async function getCflLiveScores(): Promise<ScoreGame[]> {
  const apiKey = process.env.ODDS_API_KEY;
  if (!apiKey) {
    console.error("[getCflLiveScores] no ODDS_API_KEY configured");
    return [];
  }

  const url =
    BASE_URL +
    "/sports/americanfootball_cfl/scores/?apiKey=" +
    apiKey +
    "&daysFrom=" +
    CFL_SCORE_DAYS_FROM +
    "&dateFormat=iso";

  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    const bodyText = await res.text().catch(() => "<unreadable body>");
    console.error(
      "[getCflLiveScores] upstream fetch failed",
      JSON.stringify({ status: res.status, statusText: res.statusText, body: bodyText.slice(0, 500) })
    );
    return [];
  }

  const raw = await res.json();
  if (!Array.isArray(raw)) return [];

  return raw.map((g: any): ScoreGame => {
    // completed -> final; has partial scores but not completed -> live;
    // no scores yet -> preview. Mirrors ESPN's post/in/pre mapping.
    const status = resolveFeedStatus(g.completed ? "final" : g.scores ? "live" : "preview", g.commence_time, new Date());
    return {
      id: String(g.id),
      homeTeam: g.home_team,
      awayTeam: g.away_team,
      status,
      scores: Array.isArray(g.scores)
        ? g.scores.map((s: any) => ({ name: s.name, score: String(s.score) }))
        : null,
      commenceTime: g.commence_time,
      // CFL has no half/inning data from this endpoint - full-game only, same
      // initial scope as every ESPN-backed sport.
      inningHalf: null,
      inningOrdinal: null,
      innings: null,
    };
  });
}

// Sports with a real score source wired up (see getLiveScoresForSport below).
// The rest of LIVE_SPORTS still get odds display, just no live score/badge,
// game resolution, or auto-grading yet - add a key here (and a case below)
// once a free score source is wired up for it.
export const RESOLVABLE_SPORT_KEYS = [
  "baseball_mlb",
  "basketball_nba",
  "basketball_wnba",
  "americanfootball_nfl",
  "americanfootball_ncaaf",
  // NCAAB: FULL_GAME and FIRST_HALF grade; every other period stays PENDING
  // (resolveOutcome's NCAAB period guard in grading.ts).
  "basketball_ncaab",
  // MMA (UFC only): ESPN's free UFC scoreboard, one game per fight (getUfcLiveScores). Moneylines grade; every other
  // bet type stays PENDING (resolveOutcome's MMA guard in grading.ts).
  MMA_SPORT_KEY,
  // NHL: free score source (getNhlLiveScores) is confirmed live and has an
  // acceptance test; full-game grading needs no NHL-specific code (see
  // nhl-grading-acceptance-test.ts), and per-period grading (P1-P3) is wired
  // via getEspnGameSegments + GameResult.linescoreJson. Inert until the NHL
  // season window opens (SPORT_SEASON_CONFIG: 2026-10-07) - the season gate
  // in dispatchLiveScoresForSport returns [] before then.
  "icehockey_nhl",
];

// The score sources dispatchLiveScoresForSport below gates by season: off
// season it returns [] without fetching anything. Feed health's sync record
// (feed-syncs.ts) counts only runs that actually fetched, so it asks this.
// Keep in step with the isSportInSeason gates below.
const SEASON_GATED_SCORE_SPORT_KEYS: ReadonlySet<string> = new Set([
  "americanfootball_nfl",
  "americanfootball_ncaaf",
  "basketball_ncaab",
  "icehockey_nhl",
  "americanfootball_cfl",
]);
export function scoreFeedFetches(sportKey: string, now: Date = new Date()): boolean {
  return !SEASON_GATED_SCORE_SPORT_KEYS.has(sportKey) || isSportInSeason(sportKey, now);
}

// Dispatches to the right free score source for a sport. Add a case here
// (and a getXLiveScores() above) when wiring up a new sport.
async function dispatchLiveScoresForSport(sportKey: string): Promise<ScoreGame[]> {
  if (sportKey === "baseball_mlb") return getMlbLiveScores();
  if (sportKey === "basketball_nba") return getNbaLiveScores();
  if (sportKey === "basketball_wnba") return getWnbaLiveScores();
  if (sportKey === MMA_SPORT_KEY) return getUfcLiveScores();
  if (sportKey === "americanfootball_nfl") {
    // ESPN's scoreboard is free either way, but off-season it's just
    // preseason noise - gating it keeps preseason games out of live
    // display, catalog-import game resolution, and auto-grading alike,
    // not only the credit-costing Odds API side.
    if (!isSportInSeason(sportKey)) return [];
    return getNflLiveScores();
  }
  if (sportKey === "americanfootball_ncaaf") {
    // Same reasoning as NFL above - off-season (including spring games)
    // would otherwise leak into live display/game resolution/grading as
    // pure noise.
    if (!isSportInSeason(sportKey)) return [];
    return getNcaafLiveScores();
  }
  if (sportKey === "basketball_ncaab") {
    // Same season gate as NFL/NCAAF above - keeps exhibitions and the
    // off-season out of live display, game resolution and grading.
    if (!isSportInSeason(sportKey)) return [];
    return getNcaabLiveScores();
  }
  if (sportKey === "icehockey_nhl") {
    // Same season gate as NFL/NCAAF above - NHL preseason (late September)
    // is on ESPN's scoreboard too, and SPORT_SEASON_CONFIG's NHL window is
    // regular-season-only (starts Oct 7), so this keeps preseason games out
    // of live display and grading. Reachable only once icehockey_nhl is
    // added to RESOLVABLE_SPORT_KEYS - see getNhlLiveScores' note.
    if (!isSportInSeason(sportKey)) return [];
    return getNhlLiveScores();
  }
  if (sportKey === "americanfootball_cfl") {
    // Two gates, not one, because CFL scores are NOT free - each getCflLiveScores
    // call spends 2 Odds API credits (see its note). Season gate first (cheap,
    // and it short-circuits the whole thing in the dormant state since CFL has
    // no SPORT_SEASON_CONFIG entry yet); then the score-window gate, which reads
    // only the already-cached OddsSnapshot, so the paid /scores endpoint is hit
    // only while a CFL game is actually in progress or just finished. Reachable
    // only once americanfootball_cfl is added to RESOLVABLE_SPORT_KEYS.
    if (!isSportInSeason(sportKey)) return [];
    if (!(await cflGameWithinScoreWindow())) return [];
    return getCflLiveScores();
  }
  return [];
}

// Cross-instance layer: unstable_cache stores the parsed result in the
// Next.js Data Cache, which on Vercel is shared across every serverless
// instance - so one upstream fetch per sport per TTL serves the whole fleet.
// The result is small and the whole point is to be current-ish, so the TTL is
// short (LIVE_SCORES_TTL_SECONDS, default 15). Tagged so a manual purge is
// possible if ever needed.
//
// Outside a Next request/render context (bare scripts, the tsx acceptance
// tests) there is no incremental cache and unstable_cache rejects with an
// invariant - fall back to calling straight through in that case. Real
// traffic (route handlers, cron routes) always has the context.
//
// unstable_cache (Next 14.2) serves an EXPIRED entry as is and only refreshes it
// in the background; a failed refresh is swallowed and a failed Data Cache
// write is silent, so the entry can stay hours old. Every row carries fetchedAt
// for callers that must not act on old state (fresh-live-scores.ts).
function dataCachedLiveScores(sportKey: string): Promise<ScoreGame[]> {
  const run = unstable_cache(() => fetchLiveScoresUncached(sportKey), [cacheKeys.liveScores(sportKey)], {
    revalidate: LIVE_SCORES_TTL_SECONDS,
    tags: [cacheKeys.liveScores(sportKey)],
  });
  return run().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("incrementalCache")) return fetchLiveScoresUncached(sportKey);
    throw err;
  });
}

// One straight read of the sport's score feed, no cache layer, every row
// stamped with the time it was read.
export async function fetchLiveScoresUncached(sportKey: string): Promise<ScoreGame[]> {
  const games = await dispatchLiveScoresForSport(sportKey);
  const fetchedAt = new Date().toISOString();
  return games.map((g) => ({ ...g, fetchedAt }));
}

// Public entry point. memoizeWithTtl is the process-local layer in front of
// the Data Cache - see ttl-memo.ts for why both exist.
export async function getLiveScoresForSport(sportKey: string): Promise<ScoreGame[]> {
  return memoizeWithTtl(cacheKeys.liveScores(sportKey), () => dataCachedLiveScores(sportKey), {
    ttlMs: LIVE_SCORES_TTL_SECONDS * 1000,
  });
}

export type MlbEarlyInningScores = {
  firstInning: { home: number; away: number } | null;
  firstFive: { home: number; away: number } | null;
};

// Reads innings 1 and 1-5 from a finished game's linescore in a single
// fetch, for grading NRFI and F5/first-half picks respectively. Only call
// this once a game is Final - mid-game, a still-in-progress inning would
// report an incomplete (and misleading) score for whichever team hasn't
// batted yet. The schedule endpoint used by getMlbLiveScores() doesn't
// include inning-by-inning data, so this hits the heavier live-feed
// endpoint - only worth it for the one-time capture per game (both values
// share this one fetch rather than each needing their own).
export async function getMlbEarlyInningScores(gamePk: string): Promise<MlbEarlyInningScores> {
  const res = await fetch("https://statsapi.mlb.com/api/v1.1/game/" + gamePk + "/feed/live", {
    next: { revalidate: 3600 },
  });
  if (!res.ok) return { firstInning: null, firstFive: null };

  const data = await res.json();
  const innings = data.liveData?.linescore?.innings ?? [];

  const inning1 = innings.find((i: any) => i.num === 1);
  const firstInning = inning1 ? { home: inning1.home?.runs ?? 0, away: inning1.away?.runs ?? 0 } : null;

  const firstFiveInnings = innings.filter((i: any) => i.num <= 5);
  let firstFive: { home: number; away: number } | null = null;
  if (firstFiveInnings.length >= 5) {
    let home = 0;
    let away = 0;
    for (const inning of firstFiveInnings) {
      home += inning.home?.runs ?? 0;
      away += inning.away?.runs ?? 0;
    }
    firstFive = { home, away };
  }

  return { firstInning, firstFive };
}

export type NflGameFacts = {
  // Q1+Q2 summed - same value the old getNflFirstHalfScore returned, for
  // grading 1st-half Moneyline/Spread/Total picks.
  firstHalf: { home: number; away: number } | null;
  // Per-quarter {home, away} score array (Q1..Q4, plus any OT periods), in
  // order - feeds NFL Game Pulse's leadingAtHalftime and trailingEntering4th
  // questions (see nfl-game-pulse-situations.ts). Persisted as
  // GameResult.quartersJson.
  quarters: { home: number; away: number }[] | null;
  // Every scoring play in the game, in chronological order, as {home, away}
  // running score snapshots (the score immediately after that play) - which
  // team scored on a given play is derivable from which number increased,
  // so team identity doesn't need to be captured separately. Empty array
  // (not null) for a genuine scoreless game; null only when ESPN didn't
  // return this field at all. Feeds scoredFirst and ledByDoubleDigits.
  // Persisted as GameResult.scoringPlaysJson.
  scoringPlays: { home: number; away: number }[] | null;
  // Turnovers (interceptions thrown + fumbles lost) per team, from ESPN's
  // boxscore team statistics. Feeds wonTurnoverBattle. Persisted as
  // GameResult.homeTurnovers/awayTurnovers.
  turnovers: { home: number; away: number } | null;
};

// Single fetch to ESPN's NFL summary endpoint - replaces the old
// getNflFirstHalfScore (which hit this same URL for Q1+Q2 alone) with
// everything persistFinalScores needs to capture for a finished NFL game in
// one round trip: first-half score (unchanged grading behavior), the full
// per-quarter linescore and scoring-play margin trail for NFL Game Pulse,
// and each team's turnover count. getNflPlayerTdStats below stays a
// separate fetch to this same endpoint deliberately - it's called
// independently at touchdown-prop GRADING time (resolveTouchdownProp, once
// per pending prop pick), not at this capture-time step, so folding it in
// here wouldn't actually eliminate a redundant call. Only call this once a
// game is Final - a still-in-progress game would report incomplete
// quarters/scoring plays, same caution as getMlbEarlyInningScores.
export async function getNflGameFacts(eventId: string): Promise<NflGameFacts | null> {
  const res = await fetch("https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=" + eventId, {
    next: { revalidate: 3600 },
  });
  if (!res.ok) return null;

  const data = await res.json();
  const competitors = data.header?.competitions?.[0]?.competitors ?? [];
  const home = competitors.find((c: any) => c.homeAway === "home");
  const away = competitors.find((c: any) => c.homeAway === "away");
  if (!home || !away) return null;

  // Each competitor's `linescores` entries only carry a `displayValue`
  // string (confirmed against real final games), no numeric `value` field,
  // so this parses it. Missing/empty entirely -> null (no usable checkpoint
  // at all) - a real finished NFL game always has at least 4 linescores, so
  // there's no legitimate "empty but valid" case to preserve here, unlike
  // scoringPlays below.
  const parseQuarterValues = (linescores: any[] | undefined): number[] | null => {
    if (!linescores || linescores.length === 0) return null;
    const values = linescores.map((l: any) => parseFloat(l?.displayValue ?? ""));
    return values.some((v) => Number.isNaN(v)) ? null : values;
  };
  const homeQuarterValues = parseQuarterValues(home.linescores);
  const awayQuarterValues = parseQuarterValues(away.linescores);

  let quarters: { home: number; away: number }[] | null = null;
  if (homeQuarterValues && awayQuarterValues && homeQuarterValues.length === awayQuarterValues.length) {
    quarters = homeQuarterValues.map((h, i) => ({ home: h, away: awayQuarterValues[i] }));
  }

  const firstHalf =
    quarters && quarters.length >= 2
      ? { home: quarters[0].home + quarters[1].home, away: quarters[0].away + quarters[1].away }
      : null;

  // Array.isArray, not a length/truthiness check - a genuinely scoreless
  // game (0-0) legitimately has an empty scoringPlays array, distinct from
  // ESPN not returning the field at all (null, "we don't have this data").
  const scoringPlays: { home: number; away: number }[] | null = Array.isArray(data.scoringPlays)
    ? data.scoringPlays.map((p: any) => ({ home: p.homeScore ?? 0, away: p.awayScore ?? 0 }))
    : null;

  const boxscoreTeams = data.boxscore?.teams ?? [];
  const homeBox = boxscoreTeams.find((t: any) => t.homeAway === "home");
  const awayBox = boxscoreTeams.find((t: any) => t.homeAway === "away");
  const findTurnovers = (team: any): number | null => {
    const stat = team?.statistics?.find((s: any) => s.name === "turnovers");
    const parsed = stat ? parseInt(stat.displayValue, 10) : NaN;
    return Number.isNaN(parsed) ? null : parsed;
  };
  const homeTurnovers = findTurnovers(homeBox);
  const awayTurnovers = findTurnovers(awayBox);
  const turnovers = homeTurnovers !== null && awayTurnovers !== null ? { home: homeTurnovers, away: awayTurnovers } : null;

  return { firstHalf, quarters, scoringPlays, turnovers };
}

export type EspnGameSegments = {
  // Ordered per-quarter (football/basketball) or per-period (hockey)
  // {home, away} scores, straight from ESPN's summary-endpoint linescores.
  // Any overtime / shootout entries are left on the end (index >= 4 for
  // football/basketball, >= 2 for NCAAB halves, >= 3 for hockey), so a Q4 / P3 read never picks
  // them up. null if the linescores are missing or any entry is non-numeric.
  linescore: { home: number; away: number }[] | null;
  // Q1+Q2 sum - the first-half score for football/basketball, grading's
  // Period.FIRST_HALF source (same value getNflGameFacts.firstHalf returns).
  // null for hockey (no first-half market) and whenever linescore is null or
  // shorter than two entries.
  firstHalf: { home: number; away: number } | null;
};

// The ESPN summary-endpoint sport path for each sport whose per-segment
// linescore grading reads. Confirmed live for all five (NFL/NCAAF/NBA/WNBA
// via the earlier first-half work, NHL during this build): identical
// `header.competitions[0].competitors[].linescores[].displayValue` shape,
// string values only (no numeric `value` field). Football/basketball have 4
// quarter entries; NHL has 3 period entries, plus a 4th for OT and a 5th for
// a shootout on games that reach them. NCAAB (confirmed live 2026-11-09, 33
// regulation finals + 13 OT finals) has 2 HALF entries, plus one per OT on
// the end - a 4-entry NCAAB linescore is a double-OT game, not quarters.
const ESPN_SUMMARY_SPORT_PATH: Record<string, string> = {
  americanfootball_nfl: "football/nfl",
  americanfootball_ncaaf: "football/college-football",
  basketball_nba: "basketball/nba",
  basketball_wnba: "basketball/wnba",
  basketball_ncaab: "basketball/mens-college-basketball",
  icehockey_nhl: "hockey/nhl",
};

// The first-half score from a per-segment linescore. Quarter sports sum Q1+Q2;
// NCAAB's linescore[0] IS the first half (summing [0]+[1] there is all of
// regulation). Both need >= 2 entries so a truncated array never passes as
// final. NHL has no half. Exported pure for the acceptance test.
export function firstHalfFromLinescore(
  sportKey: string,
  linescore: { home: number; away: number }[] | null
): { home: number; away: number } | null {
  if (sportKey === "icehockey_nhl" || !linescore || linescore.length < 2) return null;
  if (sportKey === "basketball_ncaab") return { home: linescore[0].home, away: linescore[0].away };
  return { home: linescore[0].home + linescore[1].home, away: linescore[0].away + linescore[1].away };
}

function parseEspnLinescores(data: any): { home: number; away: number }[] | null {
  const competitors = data?.header?.competitions?.[0]?.competitors ?? [];
  const home = competitors.find((c: any) => c.homeAway === "home");
  const away = competitors.find((c: any) => c.homeAway === "away");
  const nums = (linescores: any[] | undefined): number[] | null => {
    if (!Array.isArray(linescores) || linescores.length === 0) return null;
    const v = linescores.map((l: any) => parseFloat(l?.displayValue ?? ""));
    return v.some((n) => Number.isNaN(n)) ? null : v;
  };
  const h = nums(home?.linescores);
  const a = nums(away?.linescores);
  if (!h || !a || h.length !== a.length) return null;
  return h.map((hv, i) => ({ home: hv, away: a[i] }));
}

// One fetch to ESPN's per-event summary endpoint for a FINAL game, returning
// its per-segment linescore (+ derived first-half sum). Replaces the old
// per-sport getNcaafFirstHalfScore / getNbaFirstHalfScore first-half-only
// helpers with one function covering NCAAF, NBA, WNBA and NHL - NFL keeps its
// own getNflGameFacts (which also pulls Game Pulse data from the same fetch).
// Only call once a game is Final: an in-progress game reports incomplete
// segments, same caution as getNflGameFacts / getMlbEarlyInningScores.
export async function getEspnGameSegments(sportKey: string, eventId: string): Promise<EspnGameSegments | null> {
  const path = ESPN_SUMMARY_SPORT_PATH[sportKey];
  if (!path) return null;
  const res = await fetch("https://site.api.espn.com/apis/site/v2/sports/" + path + "/summary?event=" + eventId, {
    next: { revalidate: 3600 },
  });
  if (!res.ok) return null;

  const data = await res.json();
  const linescore = parseEspnLinescores(data);
  return { linescore, firstHalf: firstHalfFromLinescore(sportKey, linescore) };
}

export type NflPlayerTdStats = {
  playerName: string;
  rushTds: number;
  recTds: number;
  // Passing-category fields, parsed the same way as rushTds/recTds but NOT
  // yet read by any grading path (PLAYER_PROP still means TD-prop only -
  // see resolveTouchdownProp in grading.ts). Added to prove the data is
  // extractable ahead of the passing-prop schema work; 0 for a player with
  // no passing line at all, same "present with zeros" convention as
  // rushTds/recTds.
  passTds: number;
  passYards: number;
  passAttempts: number;
  passCompletions: number;
};

// Every player who appears anywhere in a finished NFL game's box score, with
// their rushing and receiving TD counts (0 if they have a stat line in that
// category but no TD there; genuinely absent from the map entirely if they
// don't appear in the box score at all, e.g. a name that doesn't match
// anyone who played). Scans every statistics category (not just rushing/
// receiving) so a player is still present with rushTds/recTds both 0 if
// they only show up elsewhere (e.g. a QB who only has a passing line) -
// callers use "found in this map" vs "not found at all" to tell a confident
// 0-TD grade apart from a name that couldn't be matched to anyone in the
// game (see gradeTouchdownProp in grading.ts). Confirmed against a real
// final game's response shape: each category has its own `labels` array and
// a `TD` column isn't always at the same index across categories, so the
// index is looked up per-category rather than hardcoded.
//
// The passing category (confirmed against real Week 1 2026 box scores) uses
// labels ["C/ATT","YDS","AVG","TD","INT","SACKS","QBR","RTG"] - completions
// and attempts are NOT separate columns, they're one combined "20/29"
// string under "C/ATT" that has to be split on "/". Every other stat here
// (YDS, TD) is a plain per-column number same as rushing/receiving.
// Multi-QB games are common, not an edge case: a backup mopping up, a
// gadget-play pass from a non-QB, or a punter (seen for real in a Week 1
// game) can all produce a second passing-category athlete with 0-1
// attempts. Each such athlete still gets its own map entry keyed by name,
// same as any other stat category here - nothing about a backup or
// trick-play passer breaks this parsing, it just means a team can map to
// more than one passer for a given game.
export async function getNflPlayerTdStats(eventId: string): Promise<NflPlayerTdStats[] | null> {
  const res = await fetch("https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=" + eventId, {
    next: { revalidate: 3600 },
  });
  if (!res.ok) return null;

  const data = await res.json();
  const teams = data.boxscore?.players ?? [];
  if (teams.length === 0) return null;

  const byPlayer = new Map<string, NflPlayerTdStats>();

  for (const team of teams) {
    for (const category of team.statistics ?? []) {
      const labels: string[] = category.labels ?? [];
      const tdIndex = labels.indexOf("TD");
      const passYardsIndex = category.name === "passing" ? labels.indexOf("YDS") : -1;
      const passCAttIndex = category.name === "passing" ? labels.indexOf("C/ATT") : -1;
      for (const athlete of category.athletes ?? []) {
        const name = athlete.athlete?.displayName;
        if (!name) continue;

        const entry =
          byPlayer.get(name) ??
          { playerName: name, rushTds: 0, recTds: 0, passTds: 0, passYards: 0, passAttempts: 0, passCompletions: 0 };
        if (tdIndex !== -1) {
          const tdCount = parseInt(athlete.stats?.[tdIndex] ?? "0", 10) || 0;
          if (category.name === "rushing") entry.rushTds = tdCount;
          else if (category.name === "receiving") entry.recTds = tdCount;
          else if (category.name === "passing") entry.passTds = tdCount;
        }
        if (category.name === "passing") {
          if (passYardsIndex !== -1) entry.passYards = parseInt(athlete.stats?.[passYardsIndex] ?? "0", 10) || 0;
          if (passCAttIndex !== -1) {
            const [completions, attempts] = String(athlete.stats?.[passCAttIndex] ?? "0/0").split("/");
            entry.passCompletions = parseInt(completions, 10) || 0;
            entry.passAttempts = parseInt(attempts, 10) || 0;
          }
        }
        byPlayer.set(name, entry);
      }
    }
  }

  return Array.from(byPlayer.values());
}

// How many Eastern calendar days a candidate game may sit from `referenceTime`
// (import time, normally) and still be accepted as the game a pick refers to.
//
// This has to cover how weekly-sport cappers actually post: an NFL / NCAAF
// slate goes up 2-4 days before kickoff, often the whole upcoming week at
// once (Monday post -> that week's Thursday is +3, Sunday +6, Monday +7). A
// window of 7 does that. It stays a safe guardrail because it is still the
// FALLBACK odds feed (resolveScheduleGameFromFeeds below) that this bounds -
// two NFL / NCAAF teams never play twice inside 7 days, so a same-matchup
// mis-attach is impossible there; for the daily sports the score feed almost
// always has the near game already (so the odds fallback never runs), and
// when it does the same-day / closest-by-time preference still picks the
// soonest of any repeated series. Beyond 7 days a pick is far likelier a
// typo / wrong game than a genuine advance post, so it routes to "add
// manually" instead of guessing.
//
// Was 2 (added 2026-08-29 as a pure backstop, when import resolution only
// ever saw getLiveScoresForSport's yesterday..tomorrow feed): that silently
// dropped ~every pick in an advance-posted weekend slate.
const MAX_RESOLVE_DATE_DRIFT_DAYS = 7;
// How far ahead a line that names its day may reach (resolveTokenDayGameFromFeeds): bowl and holiday games are posted
// more than a week out. The far-future hold still asks about any game past its sport's limit.
const NAMED_DAY_MAX_DRIFT_DAYS = 21;

function withinResolveWindow(commenceTime: string, referenceTime: Date): boolean {
  return withinDateDriftDays(new Date(commenceTime), referenceTime, MAX_RESOLVE_DATE_DRIFT_DAYS);
}

// Game resolution's "slate day" is the Eastern calendar day: it rolls over at midnight ET (decided 2026-12-02,
// replacing #105's 6 a.m. rollover). The one exception lives in resolveTokenDayGameFromFeeds: between midnight and
// LATE_NIGHT_LIVE_HOUR_ET, a team's previous-day game that is still LIVE is the game (a West Coast game running past
// midnight); a previous-day game already final is not - the pick goes to the team's next game.
export const LATE_NIGHT_LIVE_HOUR_ET = 6;

// en-US + hour12:false can format midnight as "24" instead of "00"
// depending on the ICU/Node build - `% 24` normalizes either back to 0.
function easternHour(date: Date): number {
  const raw = new Intl.DateTimeFormat("en-US", {
    timeZone: APP_TIME_ZONE,
    hour: "2-digit",
    hour12: false,
  }).format(date);
  return Number(raw) % 24;
}

function sameSlateDay(a: Date, b: Date): boolean {
  return sameEasternDay(a, b);
}

// An OddsGame reshaped as the minimal schedule game the resolver and its
// callers read (id / teams / commenceTime / status). Odds-cache games are
// pregame by construction - getOddsForSportUncached drops anything already
// started before the snapshot was written - and the odds feed is only ever
// consulted here when nothing in the ~yesterday..tomorrow score feed matched,
// so "preview" is the correct status: a game far enough out to be odds-only
// has not kicked off. scores stay null (no live data on the odds side).
function oddsGameToScheduleGame(g: OddsGame): ScoreGame {
  return {
    id: g.id,
    homeTeam: g.homeTeam,
    awayTeam: g.awayTeam,
    status: "preview",
    scores: null,
    commenceTime: g.commenceTime,
    inningHalf: null,
    inningOrdinal: null,
    innings: null,
  };
}

// The tail of resolveGameForNickname / resolveGameForTeams, extracted so both
// share it and it can be unit-tested: from >=1 already-team-and-window-matched
// candidates, prefer one on the same slate day as `referenceTime` (see
// sameSlateDay above), then one that hasn't finished, then whichever started
// closest to `referenceTime`.
//
// Doubleheader guard: when the same-slate-day pool has 2+ candidates for this
// one matchup, a bare pick can't say which game it means on its own -
// `gameNumber` (from the pick's own "Game 2"/"G2"/... text, or a user's
// choice on a previously-flagged pick) resolves this directly:
//   - MLB's own gameNumber metadata (see ScoreGame's doubleHeaderStatus/
//     gameNumber comment) is trusted outright when present, even when it
//     disagrees with start-time order - expected and correct for a "Y"
//     (traditional) doubleheader, where the second game's listed start time
//     is often just a placeholder a few minutes after the first.
//   - Only when that metadata is absent (a non-MLB sport, or a row from
//     before this shipped) does this fall back to start-time order: sort the
//     pool ascending, take index gameNumber-1. Missing (gameNumber=2 but only
//     one game in the pool) returns null - never falls back to game 1.
// With no gameNumber at all, on a pool MLB's own feed marks as a real
// doubleheader (any candidate's doubleHeaderStatus is "Y" or "S"): default to
// the earliest leg that ISN'T final yet (one final + one not -> the not-final
// one; neither final -> the earliest, ordinarily Game 1) rather than refusing
// to guess - a bare "Cubs ML" on a doubleheader day is virtually always about
// whichever leg hasn't been decided yet. Only when EVERY leg is already final
// does this return null (doubleheaderBothLegsFinal: true - the caller shows
// its own "add manually" message, since there's no default left to apply). A
// same-day repeat fixture that ISN'T flagged as a doubleheader
// (doubleHeaderStatus "N", or no metadata for a non-MLB sport) keeps the
// original narrower behavior: flagged only on a genuine finished/not-finished
// split, since that's ambiguous same-team-rematch scheduling, not a
// doubleheader, and still needs a tiebreak rather than a default.
// A lone candidate (no second leg to compare against) is confirmed missing
// its doubleheader partner - by MLB's own metadata - only when it's itself
// tagged as one leg of a real doubleheader and that leg isn't the one asked
// for. A candidate with no doubleheader metadata at all (non-MLB sport, or
// truly just one game on the slate) can't be told apart from "this matchup
// only has one game today" - that residual ambiguity is inherent without an
// authoritative signal, and falls through to "ignore gameNumber, resolve
// normally" as Step 2's spec calls for.
function isConfirmedMissingPartnerLeg(only: ScoreGame, gameNumber: 1 | 2 | null): boolean {
  return (
    gameNumber !== null &&
    (only.doubleHeaderStatus === "Y" || only.doubleHeaderStatus === "S") &&
    only.gameNumber != null &&
    only.gameNumber !== gameNumber
  );
}

// Return shape for pickBestScheduleCandidate (and everything that simply
// passes its result through - resolveScheduleGameFromFeeds, resolveScheduleGame,
// resolveGameForNickname/Teams): `game` is the usual resolved-or-not result,
// and `doubleheaderBothLegsFinal` is true ONLY for the one case that gets its
// own caller-facing message instead of the generic "couldn't match" one - a
// confirmed doubleheader (MLB flags it) whose every leg is already final, so
// there is no "earliest not-final leg" default left to resolve to.
//
// `skippedCurrent` is diagnostics only (resolveGameAndOdds logs it; nothing decides on it): set when a game was
// matched but it is NOT the team's current score-feed game - the one in progress at referenceTime, else the latest
// one already final by then on the same slate day. That is the "the intended game was live or just finished and the
// matcher rolled to another one" case, logged so its frequency is visible.
export type ScheduleCandidateResult = {
  game: ScoreGame | null;
  doubleheaderBothLegsFinal: boolean;
  skippedCurrent?: { homeTeam: string; awayTeam: string; commenceTime: string; status: ScoreGame["status"] };
};

// A game in progress at `at`: the score feed says live, or still says preview although its start has passed (the
// feed lags a few minutes at first pitch / tip-off). Bounded so a stale preview row from hours ago never reads as
// live. Final, postponed and cancelled are never in progress.
const IN_PROGRESS_PREVIEW_GRACE_MS = 6 * 3600000;
export function isInProgressAt(g: { status?: string; commenceTime: string }, at: Date): boolean {
  if (g.status === "live") return true;
  if (g.status !== "preview") return false;
  const start = Date.parse(g.commenceTime);
  return start <= at.getTime() && at.getTime() - start <= IN_PROGRESS_PREVIEW_GRACE_MS;
}

// The team's current game in the score feed (see ScheduleCandidateResult.skippedCurrent): in progress at
// `referenceTime`, else the latest one already final by then on the same slate day (a final from an earlier day is
// the team's LAST game, and rolling past it to the next one is the normal case, not worth a log line). null when
// the team has neither.
function currentScoreGame(teamScores: ScoreGame[], referenceTime: Date): ScoreGame | null {
  const live = teamScores.find((g) => isInProgressAt(g, referenceTime));
  if (live) return live;
  const finals = teamScores
    .filter(
      (g) =>
        g.status === "final" &&
        Date.parse(g.commenceTime) <= referenceTime.getTime() &&
        sameSlateDay(new Date(g.commenceTime), referenceTime)
    )
    .sort((a, b) => Date.parse(b.commenceTime) - Date.parse(a.commenceTime));
  return finals[0] ?? null;
}

function withSkippedCurrent(r: ScheduleCandidateResult, teamScores: ScoreGame[], referenceTime: Date): ScheduleCandidateResult {
  if (!r.game) return r;
  const current = currentScoreGame(teamScores, referenceTime);
  if (!current || current === r.game || current.id === r.game.id) return r;
  return {
    ...r,
    skippedCurrent: { homeTeam: current.homeTeam, awayTeam: current.awayTeam, commenceTime: current.commenceTime, status: current.status },
  };
}

function noMatch(): ScheduleCandidateResult {
  return { game: null, doubleheaderBothLegsFinal: false };
}
function resolved(game: ScoreGame | null): ScheduleCandidateResult {
  return { game, doubleheaderBothLegsFinal: false };
}

export function pickBestScheduleCandidate(
  candidates: ScoreGame[],
  referenceTime: Date,
  gameNumber: 1 | 2 | null = null
): ScheduleCandidateResult {
  if (candidates.length === 0) return noMatch();
  if (candidates.length === 1) {
    return resolved(isConfirmedMissingPartnerLeg(candidates[0], gameNumber) ? null : candidates[0]);
  }

  const sameDay = candidates.filter((g) => sameSlateDay(new Date(g.commenceTime), referenceTime));
  const pool = sameDay.length > 0 ? sameDay : candidates;

  if (pool.length === 1) {
    // The wider `candidates` array had 2+ entries, but only one survived the
    // same-slate-day filter - same "confirmed missing partner leg" check as
    // the single-candidate case above, since gameNumber/doubleheader status
    // are never otherwise consulted for a pool this small.
    return resolved(isConfirmedMissingPartnerLeg(pool[0], gameNumber) ? null : pool[0]);
  }

  if (gameNumber !== null) {
    const byMlbGameNumber = pool.find((g) => g.gameNumber === gameNumber);
    if (byMlbGameNumber) return resolved(byMlbGameNumber);

    // No authoritative MLB gameNumber on any candidate - fall back to
    // start-time order. A missing index (Game 2 asked for but not present
    // in the pool - postponed, not yet loaded) is null, never game 1.
    const sorted = [...pool].sort((a, b) => new Date(a.commenceTime).getTime() - new Date(b.commenceTime).getTime());
    return resolved(sorted[gameNumber - 1] ?? null);
  }

  const doubleheaderFlagged = pool.some((g) => g.doubleHeaderStatus === "Y" || g.doubleHeaderStatus === "S");
  if (doubleheaderFlagged) {
    // No explicit gameNumber text - default to the earliest leg that ISN'T
    // final yet, rather than refusing to guess outright:
    //   - one leg final, the other not -> the not-final leg (the game that
    //     hasn't been played is virtually always the one still being bet)
    //   - neither final -> the earliest leg (ordinarily Game 1)
    //   - every leg already final -> nothing left to default to; flagged,
    //     with doubleheaderBothLegsFinal telling the caller to show its own
    //     "add manually" message instead of the generic unmatched one.
    const notFinalLegs = pool.filter((g) => g.status !== "final");
    if (notFinalLegs.length === 0) return { game: null, doubleheaderBothLegsFinal: true };

    const earliest = [...notFinalLegs].sort(
      (a, b) => new Date(a.commenceTime).getTime() - new Date(b.commenceTime).getTime()
    )[0];
    return resolved(earliest);
  }

  const hasFinal = pool.some((g) => g.status === "final");
  const hasNonFinal = pool.some((g) => g.status !== "final");
  if (hasFinal && hasNonFinal) return noMatch();

  const notFinal = pool.filter((g) => g.status !== "final");
  const finalPool = notFinal.length > 0 ? notFinal : pool;

  return resolved(closestByTime(finalPool, (g) => new Date(g.commenceTime).getTime(), referenceTime.getTime()));
}

// Pure core of catalog-import game resolution, over two feeds:
//   - score feed (~yesterday..tomorrow): authoritative for anything happening
//     now - live status, the ID the grading pipeline keys on, repeated-matchup
//     handling. A same-slate-day match here wins outright, INCLUDING one
//     that's already final - see sameSlateDay above. This is what keeps a
//     late import for an already-finished game attached to THAT game instead
//     of the next game in a series/back-to-back that also happens to be
//     sitting in the score feed's yesterday..tomorrow window (confirmed via
//     the acceptance test below - was previously excluded outright by a
//     finals-only prefilter, see git history of this comment for the bug).
//   - odds feed (full posted schedule): fills in only when the score feed has
//     no SAME-SLATE-DAY match at all AND no other UPCOMING match either -
//     either nothing at all (the normal advance-post case: a pick dropped
//     days before kickoff), or only a game that finished on some earlier day
//     with nothing upcoming near it (the capper means the team's NEXT game,
//     not the one that already ended). A finished score-feed game from an
//     earlier day is used only as the very last resort, so logging a pick
//     right after its game still works when nothing else is ahead.
// Deliberately a fallback, not a merge: a game happening now is in BOTH feeds
// with different IDs, and merging would double it in the candidate pool.
// Exported for the acceptance test; the async wrapper below supplies the feeds.
export function resolveScheduleGameFromFeeds(
  scoreGames: ScoreGame[],
  oddsGames: OddsGame[],
  teamMatches: (g: { homeTeam: string; awayTeam: string }) => boolean,
  referenceTime: Date,
  gameNumber: 1 | 2 | null = null,
  // Schedule-only games past the score feed's window: the stored 7-day schedule
  // (schedule-store.ts, today+2..today+6) and NCAAF's FCS games (see getNcaafUpcomingFcsGames). Same standing as the odds feed: consulted
  // only when the score feed has no same-day or upcoming match. A game the
  // odds feed also lists is taken from the odds feed, not doubled.
  scheduleGames: ScoreGame[] = [],
  // Kept for callers that still pass the league (unused since #447's excludeFinal was removed 2026-12-02).
  _rules: { sportKey?: string } = {}
): ScheduleCandidateResult {
  const inWindow = (g: { commenceTime: string }) => withinResolveWindow(g.commenceTime, referenceTime);

  // A postponed or cancelled slot is never a game to attach a pick to: the
  // makeup (a new entry, same gamePk for MLB) is, once the feed lists it.
  const teamScores = scoreGames.filter((g) => !isUnplayed(g.status) && teamMatches(g) && inWindow(g));
  const done = (r: ScheduleCandidateResult) => withSkippedCurrent(r, teamScores, referenceTime);

  const sameDayScores = teamScores.filter((g) => sameSlateDay(new Date(g.commenceTime), referenceTime));
  if (sameDayScores.length > 0) return done(pickBestScheduleCandidate(sameDayScores, referenceTime, gameNumber));

  const scoresUpcoming = teamScores.filter((g) => g.status !== "final");
  if (scoresUpcoming.length > 0) return done(pickBestScheduleCandidate(scoresUpcoming, referenceTime, gameNumber));

  const fromOdds = oddsGames.filter((g) => teamMatches(g) && inWindow(g)).map(oddsGameToScheduleGame);
  const fromSchedule = scheduleGames.filter((g) => teamMatches(g) && inWindow(g) && !fromOdds.some((o) => isListingTwin(o, g)));
  const ahead = [...fromOdds, ...fromSchedule];
  if (ahead.length > 0) return done(pickBestScheduleCandidate(ahead, referenceTime, gameNumber));

  return done(pickBestScheduleCandidate(teamScores, referenceTime, gameNumber));
}

// A schedule listing the odds feed already has: same teams AND a start within
// FINISHED_TWIN_DRIFT_MS. Teams alone used to be enough while the only schedule
// listings were FCS games (no odds line, no rematch within a week); the 7-day
// schedule store carries series (NHL / MLB play the same pair on back-to-back
// days), and game 2 must not be dropped as a copy of game 1.
function isListingTwin(o: { homeTeam: string; awayTeam: string; commenceTime: string }, g: { homeTeam: string; awayTeam: string; commenceTime: string }): boolean {
  return (
    teamNamesMatch(o.homeTeam, g.homeTeam) &&
    teamNamesMatch(o.awayTeam, g.awayTeam) &&
    Math.abs(Date.parse(o.commenceTime) - Date.parse(g.commenceTime)) <= FINISHED_TWIN_DRIFT_MS
  );
}

// How far apart an odds/schedule listing and a finished score-feed game may start and still be the same game (the
// two feeds' start times differ by minutes; a rematch is days away). Same bound grading uses (MAX_GAME_TIME_DRIFT_MS).
const FINISHED_TWIN_DRIFT_MS = 6 * 3600000;

// Rule 0 of resolveTokenDayGameFromFeeds: the team's previous-Eastern-day games still in progress at referenceTime,
// when referenceTime is between midnight and LATE_NIGHT_LIVE_HOUR_ET ET and the pick names no day. Empty otherwise.
function lateNightLiveGames(teamScores: ScoreGame[], referenceTime: Date, day: TokenDayMatch): ScoreGame[] {
  if (day.namedDay || easternHour(referenceTime) >= LATE_NIGHT_LIVE_HOUR_ET) return [];
  const prevDay = addDaysToDateKey(day.requestDay, -1);
  return teamScores.filter((g) => easternDateKey(new Date(g.commenceTime)) === prevDay && isInProgressAt(g, referenceTime));
}

// The day rule every import path matches by (ResolveGameOpts.day; resolveScheduleGame fills it in when unset).
//   requestDay: the Eastern calendar date the pick arrived (midnight ET cutoff - no 6 a.m. slate rollover).
//   namedDay:   the day the pick's own text names ("Thu", "11/27"), or null.
// namedDayTolerance: how many days either side of namedDay a game may be when none is on namedDay itself. Set only where
// the line names both teams (bulk-import-core.ts lookupGame), so the matchup confirms the game: a card's date can be
// a day off ("12/20" for a Dec 19 Eastern tip, 2026-12-19). Absent means the named day is exact, as before.
export type TokenDayMatch = { requestDay: string; namedDay: string | null; namedDayTolerance?: number };

// The one game-matching rule for every entry path (paste, screenshots, Telegram, bot API, review answers), over the
// score feed (yesterday..tomorrow, finished games included, every league) and the odds / schedule listings:
//   0. Late-night exception: between midnight and LATE_NIGHT_LIVE_HOUR_ET ET, with no named day, the team's game from
//      the previous Eastern day that is still IN PROGRESS is the game. A previous-day game already final is not.
//   1. The target day is namedDay when the pick names one, else requestDay (Eastern calendar dates).
//   2. The team's game on the target day is THE game - upcoming, live or already final (a final game is accepted and
//      graded normally; nothing here excludes it). The score feed is read first, then the odds / schedule listings.
//      Never a later game when the team plays that day.
//   3. No game on the target day: a pick that named the day matches nothing; otherwise the team's next game after
//      that day that is not final (an NFL pick sent on a Tuesday matches Sunday's game). Bounded by the same
//      MAX_RESOLVE_DATE_DRIFT_DAYS window as every other lookup.
// Several games on the target day (an MLB doubleheader, a same-day rematch) are settled by pickBestScheduleCandidate's
// doubleheader rules, exactly as elsewhere.
export function resolveTokenDayGameFromFeeds(
  scoreGames: ScoreGame[],
  oddsGames: OddsGame[],
  teamMatches: (g: { homeTeam: string; awayTeam: string }) => boolean,
  referenceTime: Date,
  gameNumber: 1 | 2 | null,
  day: TokenDayMatch,
  scheduleGames: ScoreGame[] = [],
  sportKey?: string
): ScheduleCandidateResult {
  const target = day.namedDay ?? day.requestDay;
  const dayOf = (g: { commenceTime: string }) => easternDateKey(new Date(g.commenceTime));
  // A game on the day the line names (within its tolerance) counts past the usual week, up to NAMED_DAY_MAX_DRIFT_DAYS:
  // a bowl game posted eight days out ("(vs Duke Blue Devils 12/28)" on Dec 20, 2026) was outside the window and refused.
  const namedNear = (g: { commenceTime: string }) =>
    day.namedDay !== null &&
    withinDateDriftDays(new Date(dayOf(g) + "T17:00:00Z"), new Date(day.namedDay + "T17:00:00Z"), day.namedDayTolerance ?? 0) &&
    withinDateDriftDays(new Date(g.commenceTime), referenceTime, NAMED_DAY_MAX_DRIFT_DAYS);
  const inWindow = (g: { commenceTime: string }) => withinResolveWindow(g.commenceTime, referenceTime) || namedNear(g);
  // pickBestScheduleCandidate's same-slate-day step compares against its reference time: the request time on the
  // request day, otherwise midday of the named day (every candidate passed in is already on that day).
  const dayReference = target === day.requestDay ? referenceTime : new Date(Date.parse(target + "T17:00:00Z"));

  const teamScores = scoreGames.filter((g) => !isUnplayed(g.status) && teamMatches(g) && inWindow(g));
  const lateLive = lateNightLiveGames(teamScores, referenceTime, day);
  if (lateLive.length > 0) return pickBestScheduleCandidate(lateLive, referenceTime, gameNumber);
  const scoreOnDay = teamScores.filter((g) => dayOf(g) === target);
  if (scoreOnDay.length > 0) return pickBestScheduleCandidate(scoreOnDay, dayReference, gameNumber);

  // An odds / schedule listing of a game the score feed already has (same teams, start within minutes) is that game.
  const isScoreTwin = (g: { homeTeam: string; awayTeam: string; commenceTime: string }) =>
    teamScores.some(
      (s) =>
        teamNamesMatch(s.homeTeam, g.homeTeam, sportKey) &&
        teamNamesMatch(s.awayTeam, g.awayTeam, sportKey) &&
        Math.abs(Date.parse(s.commenceTime) - Date.parse(g.commenceTime)) <= FINISHED_TWIN_DRIFT_MS
    );
  const fromOdds = oddsGames.filter((g) => teamMatches(g) && inWindow(g) && !isScoreTwin(g)).map(oddsGameToScheduleGame);
  const fromSchedule = scheduleGames.filter(
    (g) =>
      teamMatches(g) &&
      inWindow(g) &&
      !isScoreTwin(g) &&
      !fromOdds.some((o) => isListingTwin(o, g))
  );
  const listed = [...fromOdds, ...fromSchedule];
  const listedOnDay = listed.filter((g) => dayOf(g) === target);
  if (listedOnDay.length > 0) return pickBestScheduleCandidate(listedOnDay, dayReference, gameNumber);

  if (day.namedDay) {
    const tolerance = day.namedDayTolerance ?? 0;
    if (tolerance <= 0) return noMatch();
    // Nothing on the named day: the nearest day within the tolerance that has the game, when only one does.
    const all = [...teamScores, ...listed];
    for (let off = 1; off <= tolerance; off++) {
      const days = [addDaysToDateKey(day.namedDay, -off), addDaysToDateKey(day.namedDay, off)];
      const near = days.map((d) => all.filter((g) => dayOf(g) === d));
      const withGames = near.filter((list) => list.length > 0);
      if (withGames.length > 1) return noMatch();
      if (withGames.length === 1) return pickBestScheduleCandidate(withGames[0], new Date(Date.parse(dayOf(withGames[0][0]) + "T17:00:00Z")), gameNumber);
    }
    return noMatch();
  }

  const later = [...teamScores.filter((g) => g.status !== "final"), ...listed]
    .filter((g) => dayOf(g) > target)
    .sort((a, b) => Date.parse(a.commenceTime) - Date.parse(b.commenceTime));
  if (later.length === 0) return noMatch();
  // The next game's day only, so a doubleheader / same-day pair is still settled by the usual rules.
  const nextDay = dayOf(later[0]);
  return pickBestScheduleCandidate(
    later.filter((g) => dayOf(g) === nextDay),
    new Date(Date.parse(nextDay + "T17:00:00Z")),
    gameNumber
  );
}

// `nearTermOnly` skips the odds-feed fallback: it answers "does this team have
// a game in the ~yesterday..tomorrow score feed" rather than "anywhere in the
// posted schedule". The catalog-import disambiguation schedule check
// (checkAmbiguousTeamSchedules) needs the tight question - a daily-sport team
// with a game 5 days out is not "playing now" and must not out-vote a weekly
// team by default. Import game-MATCHING wants the wide question and leaves
// this off.
export type ResolveGameOpts = {
  referenceTime?: Date;
  nearTermOnly?: boolean;
  // From the pick's own "Game 2"/"G2"/... text, or a user's choice on a
  // previously-flagged doubleheader pick - see pickBestScheduleCandidate's
  // own comment for how this is used (and when it's ignored).
  gameNumber?: 1 | 2 | null;
  // Where the odds feed comes from - see createRequestOddsLoader. Defaults to
  // getOddsForSport.
  getOdds?: OddsLoader;
  // Only a game still to play or IN PROGRESS at referenceTime counts: a game
  // already final is out. The disambiguation check asks this for a shared
  // college school (ambiguous-hierarchy.ts step 2): Friday's final basketball
  // game does not make a Saturday-morning line basketball. A game in progress
  // still counts - a pick entered while a team is playing is about that game
  // (until 2026-11-23 a started game was excluded too, so an Oklahoma State
  // line entered during a live basketball game was filed as the football game).
  upcomingOnly?: boolean;
  // Only a game in progress at referenceTime counts (isInProgressAt). The
  // disambiguation hierarchy's in-progress check (step 2) asks this: a team
  // with a game going on right now is the team a pick entered now is about.
  inProgressOnly?: boolean;
  // The day rule (resolveTokenDayGameFromFeeds) - every game-matching lookup uses it. Unset: the Eastern day of
  // referenceTime and no named day. (#447's excludeFinal - Telegram never matching a finished game - was removed
  // 2026-12-02: a finished same-day game IS the game; the Telegram ingest holds it for review instead.)
  day?: TokenDayMatch;
  // Where the stored 7-day schedule comes from (schedule-store.ts getUpcomingScheduleGames: today+2..today+6,
  // past the score feed's window). Test seam; every production caller leaves it unset.
  getSchedule?: (sportKey: string) => Promise<ScoreGame[]>;
};

// upcomingOnly's rule: not final. A score-feed game is live or preview (postponed / cancelled never reach a pool -
// isUnplayed); an odds-feed game carries no status and is pregame by construction.
function notFinal(g: { status?: string }): boolean {
  return g.status !== "final";
}

// Async wrapper around resolveScheduleGameFromFeeds. The score feed is fetched
// first; the odds feed (a memoized OddsSnapshot read - already warm for most
// import batches, since resolveGameAndOdds reads it again for pricing) is
// fetched only when needed - never for nearTermOnly, and otherwise only when
// the score feed has no UPCOMING match, keeping the common "game is
// today/tomorrow" path a single fetch. A feed that throws (network blip) is
// treated as empty so the other one can still answer.
// A feed fetch is allowed to fail soft (empty array, so the other feed can
// still answer) ONLY for what it's actually meant to tolerate - a network
// blip against the external score/odds API. It must never silently swallow
// an unexpected error (a code bug, a DB/schema mismatch surfaced through a
// downstream call) into the exact same "no games" result a genuine empty
// feed produces - that turns a real bug into a false "couldn't match" for
// every caller, with no trace of what actually happened. Logged loudly here
// (not just caught) so a real error is visible even though resolution still
// degrades gracefully to "try the other feed" for it.
async function fetchFeedOrEmpty<T>(label: string, fetch: () => Promise<T[]>): Promise<T[]> {
  try {
    return await fetch();
  } catch (err) {
    console.error(
      `[resolveScheduleGame] ${label} fetch failed - treating as empty for this resolution attempt, but this is NOT expected to be silent`,
      JSON.stringify({ error: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined })
    );
    return [];
  }
}

async function resolveScheduleGame(
  sportKey: string,
  matchesTeam: (g: { homeTeam: string; awayTeam: string }) => boolean,
  {
    referenceTime = new Date(),
    nearTermOnly = false,
    gameNumber = null,
    getOdds = getOddsForSport,
    upcomingOnly = false,
    inProgressOnly = false,
    day: dayOpt,
    getSchedule = getUpcomingScheduleGames,
  }: ResolveGameOpts
): Promise<ScheduleCandidateResult> {
  // Schedule-only listings past the score feed's window: the stored 7-day schedule (every league it covers) plus,
  // for NCAAF, the FCS week-ahead fetch. Read only where the odds feed is - when the score feed has no match.
  const listings = async (): Promise<ScoreGame[]> => {
    const [stored, fcs] = await Promise.all([
      fetchFeedOrEmpty("stored schedule", () => getSchedule(sportKey)),
      sportKey === "americanfootball_ncaaf" ? fetchFeedOrEmpty("schedule", () => getNcaafUpcomingFcsGames()) : Promise.resolve([] as ScoreGame[]),
    ]);
    return mergeScoreGamesById(stored, fcs);
  };
  const teamMatches = (g: { homeTeam: string; awayTeam: string }) =>
    matchesTeam(g) &&
    (!upcomingOnly || notFinal(g as { status?: string })) &&
    // Every game handed in here (score, odds, schedule feeds) carries commenceTime; the parameter type is narrower.
    (!inProgressOnly || isInProgressAt(g as typeof g & { status?: string; commenceTime: string }, referenceTime));
  const scoreGames = await fetchFeedOrEmpty("score", () => getLiveScoresForSport(sportKey));

  // In progress means the score feed: the odds feed is pregame by construction.
  if (nearTermOnly || inProgressOnly) return resolveScheduleGameFromFeeds(scoreGames, [], teamMatches, referenceTime, gameNumber);

  const day: TokenDayMatch = dayOpt ?? { requestDay: easternDateKey(referenceTime), namedDay: null };
  // The listings are read only when the score feed has no game for the team on the target day (or a late-night live
  // game from the day before) - the common "game is today" path stays one cached score-feed read.
  const target = day.namedDay ?? day.requestDay;
  const teamScores = scoreGames.filter((g) => teamMatches(g) && !isUnplayed(g.status) && withinResolveWindow(g.commenceTime, referenceTime));
  const scoreHasDay =
    teamScores.some((g) => easternDateKey(new Date(g.commenceTime)) === target) || lateNightLiveGames(teamScores, referenceTime, day).length > 0;
  const dayOdds = scoreHasDay ? [] : await fetchFeedOrEmpty("odds", () => getOdds(sportKey));
  const daySchedule = scoreHasDay ? [] : await listings();
  return resolveTokenDayGameFromFeeds(scoreGames, dayOdds, teamMatches, referenceTime, gameNumber, day, daySchedule, sportKey);
}

// The team's game on Eastern day `dayKey` the score feed has as FINAL by `at` (the latest, for a doubleheader), or null.
export function teamFinalOnDayFromScores(
  scores: ScoreGame[],
  teamMatches: (g: { homeTeam: string; awayTeam: string }) => boolean,
  dayKey: string,
  at: Date
): ScoreGame | null {
  const finals = scores
    .filter((g) => g.status === "final" && teamMatches(g) && easternDateKey(new Date(g.commenceTime)) === dayKey && Date.parse(g.commenceTime) <= at.getTime())
    .sort((a, b) => Date.parse(b.commenceTime) - Date.parse(a.commenceTime));
  return finals[0] ?? null;
}

// A review-row candidate as the ScoreGame resolveGameAndOdds' forceGame takes (no live detail).
export function candidateToScoreGame(c: TeamCandidateGame): ScoreGame {
  return {
    id: c.id,
    homeTeam: c.homeTeam,
    awayTeam: c.awayTeam,
    status: c.status,
    scores: null,
    commenceTime: c.commenceTime,
    inningHalf: null,
    inningOrdinal: null,
    innings: null,
  };
}

// A game the review row offers (Needs review, "Log to" chips): one of the team's games, by start time.
export type TeamCandidateGame = {
  id: string;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
  status: "preview" | "live" | "final";
};

// Pure core of listTeamCandidateGames: every game for the team (teamMatches) from the start of `fromDay` (Eastern)
// through `throughTime`, from the score feed (finished games included) and the odds / schedule listings, each game
// once (a listing the score feed already has is that game), oldest first. Postponed / cancelled slots are left out.
export function teamCandidateGamesFromFeeds(
  scoreGames: ScoreGame[],
  oddsGames: OddsGame[],
  scheduleGames: ScoreGame[],
  teamMatches: (g: { homeTeam: string; awayTeam: string }) => boolean,
  fromDay: string,
  throughTime: Date,
  sportKey?: string
): TeamCandidateGame[] {
  const inRange = (g: { commenceTime: string }) =>
    easternDateKey(new Date(g.commenceTime)) >= fromDay && Date.parse(g.commenceTime) <= throughTime.getTime();
  const scores = scoreGames.filter((g) => !isUnplayed(g.status) && teamMatches(g) && inRange(g));
  const twinOf = (list: { homeTeam: string; awayTeam: string; commenceTime: string }[], g: { homeTeam: string; awayTeam: string; commenceTime: string }) =>
    list.some(
      (s) =>
        teamNamesMatch(s.homeTeam, g.homeTeam, sportKey) &&
        teamNamesMatch(s.awayTeam, g.awayTeam, sportKey) &&
        Math.abs(Date.parse(s.commenceTime) - Date.parse(g.commenceTime)) <= FINISHED_TWIN_DRIFT_MS
    );
  const out: TeamCandidateGame[] = scores.map((g) => ({
    id: g.id,
    homeTeam: g.homeTeam,
    awayTeam: g.awayTeam,
    commenceTime: g.commenceTime,
    status: g.status === "final" ? "final" : g.status === "live" ? "live" : "preview",
  }));
  for (const g of [...oddsGames.map(oddsGameToScheduleGame), ...scheduleGames]) {
    if (isUnplayed(g.status) || !teamMatches(g) || !inRange(g) || twinOf(out, g)) continue;
    out.push({ id: g.id, homeTeam: g.homeTeam, awayTeam: g.awayTeam, commenceTime: g.commenceTime, status: "preview" });
  }
  return out.sort((a, b) => Date.parse(a.commenceTime) - Date.parse(b.commenceTime));
}

// The review row's candidate games for one team (a nickname as resolveGameForNickname takes it): its games from the
// start of `fromDay` through `throughTime`. Reads only the cached feeds game matching reads (the score feed, the odds
// snapshot, the stored 7-day schedule) - called once when a pick is held, never on render.
export async function listTeamCandidateGames(
  sportKey: string,
  nickname: string,
  fromDay: string,
  throughTime: Date,
  { getOdds = getOddsListForSport, getSchedule = getUpcomingScheduleGames }: { getOdds?: OddsLoader; getSchedule?: (sportKey: string) => Promise<ScoreGame[]> } = {}
): Promise<TeamCandidateGame[]> {
  const matches = (g: { homeTeam: string; awayTeam: string }) =>
    teamNameEndsWith(g.homeTeam, nickname, sportKey) || teamNameEndsWith(g.awayTeam, nickname, sportKey);
  const [scores, odds, stored] = await Promise.all([
    fetchFeedOrEmpty("score", () => getLiveScoresForSport(sportKey)),
    fetchFeedOrEmpty("odds", () => getOdds(sportKey)),
    fetchFeedOrEmpty("stored schedule", () => getSchedule(sportKey)),
  ]);
  return teamCandidateGamesFromFeeds(scores, odds, stored, matches, fromDay, throughTime, sportKey);
}

// Every game of a league from the start of `fromDay` to the end of `toDay` (Eastern), for the review row's "Other
// game…" search: same cached feeds as listTeamCandidateGames, filtered by a free-text team query (matched against
// either team's full name, case-insensitive). At most `limit` games.
export async function searchLeagueGames(
  sportKey: string,
  query: string,
  fromDay: string,
  toDay: string,
  limit = 12
): Promise<TeamCandidateGame[]> {
  const q = query.trim().toLowerCase();
  const matches = (g: { homeTeam: string; awayTeam: string }) =>
    q.length === 0 || g.homeTeam.toLowerCase().includes(q) || g.awayTeam.toLowerCase().includes(q);
  const [scores, odds, stored] = await Promise.all([
    fetchFeedOrEmpty("score", () => getLiveScoresForSport(sportKey)),
    fetchFeedOrEmpty("odds", () => getOddsListForSport(sportKey)),
    fetchFeedOrEmpty("stored schedule", () => getUpcomingScheduleGames(sportKey)),
  ]);
  const end = new Date(Date.parse(addDaysToDateKey(toDay, 1) + "T12:00:00Z"));
  return teamCandidateGamesFromFeeds(scores, odds, stored, matches, fromDay, end, sportKey)
    .filter((g) => easternDateKey(new Date(g.commenceTime)) <= toDay)
    .slice(0, limit);
}

// Whether this league's slate for an Eastern calendar day (YYYY-MM-DD) is stored. The bot API asks only for a line
// that named a future day and matched no game: a stored slate means the team has no game that day (no_game_found);
// no stored slate means that day isn't scheduled with us yet (game_not_scheduled_yet: resend closer to game day).
//   1. The 7-day schedule store (today..today+6 ET) holds a row for the day - even an empty one: the slate is known.
//      So game_not_scheduled_yet applies only past the stored week, or to a day whose pull never landed.
//   2. Otherwise any game of the league on that day in the score feed, the odds listing, then (NCAAF) the FCS
//      schedule - the same cached feeds the matcher reads.
export async function leagueDaySlateStored(sportKey: string, dayKey: string, now: Date = new Date()): Promise<boolean> {
  if (scheduleWindowKeys(now).includes(dayKey)) {
    const rows = await fetchFeedOrEmpty("stored schedule", () => getStoredSchedule(sportKey, now));
    if (rows.some((r) => r.gameDate === dayKey)) return true;
  }
  const onDay = (g: { commenceTime: string }) => easternDateKey(new Date(g.commenceTime)) === dayKey;
  if ((await fetchFeedOrEmpty("score", () => getLiveScoresForSport(sportKey))).some(onDay)) return true;
  if ((await fetchFeedOrEmpty("odds", () => getOddsListForSport(sportKey))).some(onDay)) return true;
  if (sportKey === "americanfootball_ncaaf") return (await fetchFeedOrEmpty("schedule", () => getNcaafUpcomingFcsGames())).some(onDay);
  return false;
}

// Resolves a bare team nickname (e.g. "white sox", parsed from a capper's raw
// pick text) to the real game it refers to. The ~yesterday..tomorrow score
// feed is checked first; if nothing there matches, the full-schedule odds
// feed fills in (see resolveScheduleGame / resolveScheduleGameFromFeeds), so
// a pick posted days ahead of kickoff still resolves. Same-team matchups
// repeat within a season (series / weekly opponents), so when more than one
// game matches we prefer one on the same Eastern day as `referenceTime`,
// then one that hasn't finished, then whichever started closest to it. Every
// candidate is first constrained to MAX_RESOLVE_DATE_DRIFT_DAYS of
// `referenceTime` so a far-future game for the same team can't be attached to
// a pick whose game isn't in either feed.
export async function resolveGameForNickname(
  sportKey: string,
  nickname: string,
  opts: ResolveGameOpts = {}
): Promise<ScheduleCandidateResult> {
  // teamNameEndsWith, not a bare endsWith: the nickname is score-feed-spelled,
  // and the game may come from the odds feed (see team-name-match.ts).
  return resolveScheduleGame(
    sportKey,
    (g) => teamNameEndsWith(g.homeTeam, nickname, sportKey) || teamNameEndsWith(g.awayTeam, nickname, sportKey),
    opts
  );
}

// Same idea as resolveGameForNickname, but for picks that name both teams
// (e.g. "Dodgers Cubs under 8.5") - requiring both nicknames to match pins the
// exact matchup directly instead of leaning on time-proximity guessing, and
// naturally disambiguates cases a single nickname alone couldn't.
export async function resolveGameForTeams(
  sportKey: string,
  nicknameA: string,
  nicknameB: string,
  opts: ResolveGameOpts = {}
): Promise<ScheduleCandidateResult> {
  return resolveScheduleGame(
    sportKey,
    (g) => {
      const ends = (team: string, nickname: string) => teamNameEndsWith(team, nickname, sportKey);
      return (
        (ends(g.homeTeam, nicknameA) && ends(g.awayTeam, nicknameB)) ||
        (ends(g.homeTeam, nicknameB) && ends(g.awayTeam, nicknameA))
      );
    },
    opts
  );
}

// Matches a single odds-listed game to its live/final score by team pair,
// preferring whichever score candidate started closest to the odds game's
// commenceTime - same repeat-matchup problem resolveGameForNickname solves.
// teamNamesMatch, not ===: `scores` is score-source-spelled (ESPN) and `game`
// is odds-source-spelled (The Odds API), which disagree for a few teams (see
// team-name-match.ts). sportKey turns on that league's alias rows there; the
// client copy (live-scoreboard-ordering.ts) must stay identical to this one -
// live-matcher-parity-acceptance-test.ts fails if they drift.
export function matchScoreToGame(
  scores: ScoreGame[],
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  sportKey?: string
): ScoreGame | undefined {
  // Either orientation (neutral-site games: see score-orientation.ts); a reversed feed game comes
  // back mirrored so its home/away fields match the card's.
  return matchScoreEitherWay(scores, game, sportKey, (c, start) => closestByTime(c, (s) => new Date(s.commenceTime).getTime(), start));
}

// Shared by findMarketPrice, findMarketTotalLine, and (via nfl-prop-odds.ts)
// resolvePropOdds - resolves which odds-listed game (by team pair + closest
// commenceTime) a schedule-sourced game corresponds to, same repeat-matchup
// handling as matchScoreToGame. teamNamesMatch, not ===: `game` here is
// schedule/score-source-spelled while oddsGames is odds-source-spelled (see
// team-name-match.ts). Exported (not module-private) so nfl-prop-odds.ts's
// resolvePropOdds can match a pick to the same cached OddsGame findMarketPrice
// would, rather than re-implementing this resolution step.
//
// sportKey goes to teamNamesMatch so the league's alias rows and (NCAAB) the
// "state" -> "st" fold apply. Without it, every game with a team the two feeds
// spell differently ("LA Clippers" / "Los Angeles Clippers", "Michigan State
// Spartans" / "Michigan St Spartans") resolved to null here, and every
// ML/spread/total pick on it was stored at the -110 default (2026-11-10).
//
// Either orientation (neutral-site games, see score-orientation.ts): ESPN and the
// Odds API disagree on which team is home (Auburn/Notre Dame, UNLV/Rutgers 2026-11-19),
// and a strict home-to-home match left every pick on such a game at the -110 default.
// A game listed the other way round is returned MIRRORED (mirrorOddsGame): homeTeam /
// awayTeam swapped so they follow the caller's orientation, which is what every reader
// keys a side off (side "home" -> oddsGame.homeTeam -> the outcome with that name).
// Outcomes are keyed by team name, never by side, so a team's price and signed spread
// point stay with that team. Without the mirror, side "home" would read the other team.
// Nearest start wins across both orientations, the same rule as matchScoreToGame.
//
// Which day's snapshot: the game's own ET day once that day is over, else today's
// (pastSnapshotDateFor). A game that tipped before ET midnight is only in its own
// day's row, so a pick entered after midnight is priced from there, the same row a
// pregame import that night read. Every price lookup goes through here (market
// price, spread/total line, favored side, alt lines, props), so they all agree.
export async function resolveOddsGame(
  sportKey: string,
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  getOdds: OddsLoader = getOddsForSport
): Promise<OddsGame | null> {
  const pastFetchDate = pastSnapshotDateFor(game.commenceTime);
  const oddsGames = pastFetchDate === undefined ? await getOdds(sportKey) : await getOdds(sportKey, pastFetchDate);
  const picked = pickOddsCandidate(oddsGames, game, sportKey);
  if (!picked) return null;
  // A request loader lists stubs (no bookmakers): the picked game is read in full before anyone prices it, and only
  // then mirrored - the same object pickOddsGameEitherWay would have returned off the full board.
  const full = await hydrateOddsGame(picked.game);
  if (!full) return null;
  return picked.sameOrientation ? full : mirrorOddsGame(full);
}

function pickOddsCandidate(
  oddsGames: OddsGame[],
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  sportKey: string
): { game: OddsGame; sameOrientation: boolean } | null {
  const same: OddsGame[] = [];
  const reversed: OddsGame[] = [];
  for (const g of oddsGames) {
    const o = teamOrientation(g, game, sportKey);
    if (o === "same") same.push(g);
    else if (o === "reversed") reversed.push(g);
  }
  const candidates = [...same, ...reversed];
  if (candidates.length === 0) return null;

  const gameStart = new Date(game.commenceTime).getTime();
  const best = closestByTime(candidates, (g) => new Date(g.commenceTime).getTime(), gameStart);
  return { game: best, sameOrientation: same.includes(best) };
}

// The pure body of resolveOddsGame: the odds game for this team pair in either
// orientation, nearest start wins, returned in the caller's orientation. On a tie
// in start time the same-orientation listing is kept (closestByTime keeps the
// first, and same-orientation candidates are listed first).
export function pickOddsGameEitherWay(
  oddsGames: OddsGame[],
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  sportKey: string
): OddsGame | null {
  const picked = pickOddsCandidate(oddsGames, game, sportKey);
  if (!picked) return null;
  return picked.sameOrientation ? picked.game : mirrorOddsGame(picked.game);
}

// An odds game with home and away swapped. Only the two team fields move: every
// market outcome is keyed by its team's (or player's / Over / Under / Draw) name,
// so prices and signed spread points already belong to the right team.
export function mirrorOddsGame(g: OddsGame): OddsGame {
  return { ...g, homeTeam: g.awayTeam, awayTeam: g.homeTeam };
}

// The favored side of a game's head-to-head (moneyline) market: "HOME"/"AWAY"
// by comparing the two outcome prices (lower American price = more favored), or
// null when the h2h market is absent, a side's price is missing, or the two are
// exactly equal (a true pick'em has no favorite). Pure - the same
// homePrice < awayPrice comparison recomputeTeamTendencies already uses, just
// off a single OddsGame. First bookmaker that lists both sides wins, matching
// findMarketPrice's first-bookmaker-wins style.
export function favoredSideFromOddsGame(oddsGame: OddsGame): "HOME" | "AWAY" | null {
  for (const bookmaker of oddsGame.bookmakers) {
    const market = bookmaker.markets.find((m) => m.key === "h2h");
    if (!market) continue;
    const home = market.outcomes.find((o) => o.name === oddsGame.homeTeam);
    const away = market.outcomes.find((o) => o.name === oddsGame.awayTeam);
    if (home && away && home.price !== away.price) {
      return home.price < away.price ? "HOME" : "AWAY";
    }
  }
  return null;
}

// Resolves which odds-listed game a schedule game corresponds to (same team-pair
// + closest-commenceTime match findMarketPrice uses) and returns its h2h favored
// side. Null when the game isn't in the odds cache (e.g. it has already started -
// getOddsForSport drops in-progress games) or has no usable h2h market. Called
// once per bulk-imported MONEYLINE pick to stamp Pick.mlFavoredSide, so
// favoriteOrUnderdog can classify FAV_ML vs DOG_ML correctly even in a juiced
// near-pick'em where the odds sign alone can't.
export async function findFavoredSide(
  sportKey: string,
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  getOdds: OddsLoader = getOddsForSport
): Promise<"HOME" | "AWAY" | null> {
  const oddsGame = await resolveOddsGame(sportKey, game, getOdds);
  return oddsGame ? favoredSideFromOddsGame(oddsGame) : null;
}

// Looks up the real market price for a resolved game (see
// resolveGameForNickname), so bulk-imported picks that didn't state an
// explicit price can use the actual line instead of a hardcoded -110.
//
// Only ever the price of the bet the pick actually is - null otherwise, never
// a neighbouring market's price:
//   - h2h/spreads/totals are full-game markets, so a pick on any other period
//     (1H, a quarter, F5, ...) has no price here.
//   - SPREAD/TOTAL match the pick's own line exactly against the outcome's
//     point ("Over 35.5" is not priced off a 47.5 main total). Books don't all
//     hang the same number, so every bookmaker is checked for that exact line,
//     not just the first one listing the market. A pick with no line has no
//     price.
export async function findMarketPrice(
  sportKey: string,
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  betType: "SPREAD" | "MONEYLINE" | "TOTAL" | "PLAYER_PROP" | "NRFI",
  side: "home" | "away" | "over" | "under",
  // line: the pick's signed spread ("-3.5") or its total; ignored for MONEYLINE.
  pick: { line: number | null; period: string },
  getOdds: OddsLoader = getOddsForSport
): Promise<number | null> {
  return (await findMarketPricePoint(sportKey, game, betType, side, pick, getOdds))?.price ?? null;
}

// findMarketPrice, with where the price came from: the bookmaker key that listed it and the odds event it was read
// off (the posted-odds capture needs both - lib/odds-source.ts postedOddsCapture). Same rules, same price.
export async function findMarketPricePoint(
  sportKey: string,
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  betType: "SPREAD" | "MONEYLINE" | "TOTAL" | "PLAYER_PROP" | "NRFI",
  side: "home" | "away" | "over" | "under",
  // line: the pick's signed spread ("-3.5") or its total; ignored for MONEYLINE.
  pick: { line: number | null; period: string },
  getOdds: OddsLoader = getOddsForSport
): Promise<{ price: number; book: string; eventId: string } | null> {
  if (pick.period !== "FULL_GAME") return null;

  // No odds-API market exists for NRFI, so it falls through to null (default -110)
  // same as PLAYER_PROP - only h2h/spreads/totals have a real market to look up.
  const marketKey =
    betType === "MONEYLINE" ? "h2h" : betType === "SPREAD" ? "spreads" : betType === "TOTAL" ? "totals" : null;
  if (!marketKey) return null;

  const needsLine = marketKey !== "h2h";
  if (needsLine && pick.line === null) return null;

  const oddsGame = await resolveOddsGame(sportKey, game, getOdds);
  if (!oddsGame) return null;

  const outcomeName =
    side === "home" ? oddsGame.homeTeam : side === "away" ? oddsGame.awayTeam : side === "over" ? "Over" : "Under";

  for (const bookmaker of pricingBooks(oddsGame)) {
    const market = bookmaker.markets.find((m) => m.key === marketKey);
    const outcome = market?.outcomes.find((o) => o.name === outcomeName && (!needsLine || o.point === pick.line));
    if (outcome) return { price: outcome.price, book: bookmaker.key, eventId: oddsGame.id };
  }

  return null;
}

// Looks up the real market TOTAL LINE (the point number, e.g. 8.5 - not the
// price) for a resolved game, so a TOTAL pick whose raw bet text had no
// parseable number at all (missing or garbled, e.g. "Cubs under a") can have
// today's real line proposed for the user's confirmation instead of staying
// permanently ungradeable. Never used to override a number the capper
// actually specified - see previewMissingTotalLines, the only caller.
// Looks up the real market SPREAD LINE (the point number, e.g. -4.5 - not
// the price) for a resolved game. Unlike findMarketTotalLine, this is not
// gated on the capper's own text being missing/garbled - it exists for MLP
// (moneyline-parlay) legs, where the number written next to a leg is a
// label/shorthand pointing at a real pick, not the real line, so the actual
// current line must always be looked up live rather than trusted from text
// (see bulk-picks.ts's resolveLegAndOdds, the only caller).
export async function findMarketSpreadLine(
  sportKey: string,
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  side: "home" | "away",
  getOdds: OddsLoader = getOddsForSport
): Promise<number | null> {
  const oddsGame = await resolveOddsGame(sportKey, game, getOdds);
  if (!oddsGame) return null;

  const outcomeName = side === "home" ? oddsGame.homeTeam : oddsGame.awayTeam;

  for (const bookmaker of oddsGame.bookmakers) {
    const market = bookmaker.markets.find((m) => m.key === "spreads");
    const outcome = market?.outcomes.find((o) => o.name === outcomeName);
    if (outcome?.point !== undefined) return outcome.point;
  }

  return null;
}

// The market's spread for one team of a resolved game: the median of every book's main line for it
// (lib/spread-sign-check.ts consensusSpreadPoint), or null when the game or the market is not listed. Read off the
// odds the import already loaded (the request loader), for the import's wrong-sign check (bulk-import-core.ts).
export async function findMarketSpreadConsensus(
  sportKey: string,
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  side: "home" | "away",
  getOdds: OddsLoader = getOddsForSport
): Promise<number | null> {
  const oddsGame = await resolveOddsGame(sportKey, game, getOdds);
  if (!oddsGame) return null;
  const outcomeName = side === "home" ? oddsGame.homeTeam : oddsGame.awayTeam;
  const points: number[] = [];
  for (const bookmaker of oddsGame.bookmakers) {
    const market = bookmaker.markets.find((m) => m.key === "spreads");
    const outcome = market?.outcomes.find((o) => o.name === outcomeName);
    if (typeof outcome?.point === "number") points.push(outcome.point);
  }
  return consensusSpreadPoint(points);
}

export async function findMarketTotalLine(
  sportKey: string,
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  side: "over" | "under",
  getOdds: OddsLoader = getOddsForSport
): Promise<number | null> {
  const oddsGame = await resolveOddsGame(sportKey, game, getOdds);
  if (!oddsGame) return null;

  const outcomeName = side === "over" ? "Over" : "Under";

  for (const bookmaker of oddsGame.bookmakers) {
    const market = bookmaker.markets.find((m) => m.key === "totals");
    const outcome = market?.outcomes.find((o) => o.name === outcomeName);
    if (outcome?.point !== undefined) return outcome.point;
  }

  return null;
}


