import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import type { GameResult, Pick, PickedSide, PropMarket } from "@prisma/client";
import {
  getLiveScoresForSport,
  getBoardOddsForSport,
  getYesterdayOddsForSport,
  yesterdayOddsDateKey,
  getMlbEarlyInningScores,
  getNflGameFacts,
  getEspnGameSegments,
  LIVE_SPORTS,
  type OddsGame,
  type ScoreGame,
} from "@/server/data/odds";
import { extractPasserRows, type PasserRow } from "@/server/data/nfl-passer-rows";
import { gradeNhlPlayerProp } from "@/server/data/nhl-prop-grading";
import { gradeMlbPlayerProp } from "@/server/data/mlb-prop-grading";
import { gradeNbaPlayerProp } from "@/server/data/nba-prop-grading";
import {
  extractRushingRows,
  extractReceivingRows,
  type RushingRow,
  type ReceivingRow,
} from "@/server/data/nfl-rushing-receiving-rows";
import { indexNflBoxScore, isOffensePlayer, matchNflPlayerName, type BoxPlayer } from "@/server/data/nfl-boxscore-match";
import { readFirstTouchdown } from "@/server/data/nfl-first-td";
import { normalizeName } from "@/lib/fuzzy-match";
import { stripNameSuffix } from "@/lib/player-roster-fallback";
import type { RosterPlayer } from "@/server/data/nfl-roster";
import { closestByTime, easternDateKey, sameEasternDay } from "@/lib/dates";
import { isPreseasonGame } from "@/lib/sport-seasons";
import { revalidateUserPickCaches } from "@/server/data/pick-cache-invalidation";
import { threeWayWording } from "@/lib/nhl-three-way";
import { settleOutcome, segmentFromLinescore, ncaabGradesPeriod, type SettleOutcome, type SettleSpec, type SegmentScore } from "@/lib/settle";
import { teamOrientation } from "@/lib/score-orientation";
import { MAX_GAME_TIME_DRIFT_MS } from "@/lib/game-time-drift";
import { mergedTimeWindows } from "@/lib/older-picks";
import {
  extractLine,
  parseTouchdownProp,
  parsePlayerProp,
  parsePlayerPropLine,
  nrfiSide,
  totalSideFromText,
  betScope,
  isQbOnlyPropMarket,
  type PlayerPropMarket,
} from "@/lib/bet-line";
import { NCAAB_CANONICAL_SUFFIX, NCAAF_CANONICAL_SUFFIX, stripTeamNamesFromPlayerName } from "@/lib/parse-catalog";
import { NCAAB_SPORT_KEY, PICK_GATED_SPORT_KEYS, finalsWithPicks, type PickTeamPair } from "@/lib/final-pick-gate";
import { MMA_SPORT_KEY, gradeFightTotal } from "@/lib/ufc-fights";
import {
  recordGradeFailures,
  clearGradeFailures,
  resetGradeFailuresForGames,
  noMatchReason,
  ungradeableReason,
  GRADE_NO_MATCH_AFTER_MS,
  type GradeFailure,
} from "@/server/data/grading-failures";
import { getSportIdByName } from "@/server/data/sport-ids";
import { teamAfterLeadingMatchup } from "@/lib/leading-matchup";

function findMarket(game: OddsGame, key: string) {
  for (const b of game.bookmakers) {
    const m = b.markets.find((m) => m.key === key);
    if (m) return m;
  }
  return undefined;
}

// Derives the team-trend ledger fields (see schema.prisma's GameResult
// comment) from the odds board of the game's own ET day - persistFinalScores passes
// getBoardOddsForSport's projection, or getYesterdayOddsForSport's for a game that
// started yesterday (ledgerSnapshotDay; both are /live's own cached reads): it
// keeps every game whole and the first book carrying h2h / totals, which is
// exactly what findMarket below reaches (ledger-board-odds-parity-acceptance-test.ts).
// Not a rigorous closing line (see the schema comment); still the best data
// this app captures today. Returns nulls when the game isn't in that
// snapshot at all (e.g. the day's fetch was missed), no candidate falls on
// the same Eastern day as referenceTime, or neither market has usable
// outcomes.
//
// oddsGames is no longer pre-narrowed to today/tomorrow by getOddsForSport
// (it can now hold a full week of NFL games) - so this does its own
// same-day scoping here, then closestByTime to disambiguate same-team
// rematches within that day, same disambiguation resolveOddsGame already
// uses. referenceTime should be the actual finished game's own commenceTime
// (what the caller has on hand), not "now" - grading can run well after the
// game itself.
export function deriveLedgerFields(
  oddsGames: OddsGame[],
  homeTeam: string,
  awayTeam: string,
  referenceTime: Date,
  // Turns on that league's cross-source alias rows (team-name-match.ts): "LA
  // Clippers" / "Los Angeles Clippers", NCAAB "State" / "St", the NCAAF FCS
  // spellings. Without it those games never matched and kept null ledger fields.
  sportKey: string
): { favTeam: string | null; totalLine: number | null } {
  // teamNamesMatch, not ===: homeTeam/awayTeam come from the score source
  // (ESPN), oddsGames from The Odds API, and the two disagree on a few names
  // (see team-name-match.ts). Either orientation: a neutral-site game has no
  // true home team and the two feeds pick differently (see score-orientation.ts).
  const feed = { homeTeam, awayTeam };
  const candidates = oddsGames.filter((g) => teamOrientation(feed, g, sportKey) !== null);
  const sameDay = candidates.filter((g) => sameEasternDay(new Date(g.commenceTime), referenceTime));
  if (sameDay.length === 0) return { favTeam: null, totalLine: null };
  const match = closestByTime(sameDay, (g) => new Date(g.commenceTime).getTime(), referenceTime.getTime());
  const reversed = teamOrientation(feed, match, sportKey) === "reversed";

  const h2h = findMarket(match, "h2h");
  const homeOutcome = h2h?.outcomes.find((o) => o.name === match.homeTeam);
  const awayOutcome = h2h?.outcomes.find((o) => o.name === match.awayTeam);
  // Return the caller's (score-source) spelling, not the odds game's - this
  // value is stored in GameResult.favTeam alongside GameResult.homeTeam/
  // awayTeam (also score-source), and downstream code (decay-delta-backtest,
  // team-tendencies) assumes favTeam is string-equal to one of them. When the
  // odds game is the reversed orientation its home side is the caller's away.
  const oddsHomeIsFav = homeOutcome && awayOutcome ? homeOutcome.price < awayOutcome.price : null;
  const favTeam = oddsHomeIsFav === null ? null : oddsHomeIsFav !== reversed ? homeTeam : awayTeam;

  const totals = findMarket(match, "totals");
  const totalLine = totals?.outcomes.find((o) => o.point !== undefined)?.point ?? null;

  return { favTeam, totalLine };
}

// Which day's board a final takes its ledger fields from, keyed on the game's own
// ET START day - never on when grading happens to run.
//
// Every snapshot write keeps only games that had not started yet, so a game is only
// ever in its own ET day's row. A game that tips at 22:00 ET and goes final at
// 00:40 ET is graded on the next ET day; reading "today's" board for it always found
// nothing, and it kept null favTeam / totalLine forever.
//
//   start ET day == todayKey      -> "today"      getBoardOddsForSport (unchanged)
//   start ET day == yesterdayKey  -> "yesterday"  getYesterdayOddsForSport: the same
//                                    getBoardGamesProjection, cached, and already kept
//                                    warm by /live
//   anything else (older, or an unparseable start) -> null: no read. Older rows are
//                                    a backfill's job, not the grading cron's.
//
// yesterdayKey must be yesterdayOddsDateKey() - the exact key getYesterdayOddsForSport
// reads - so a "yesterday" final is never matched against another day's row.
export type LedgerSnapshotDay = "today" | "yesterday" | null;

export function ledgerSnapshotDay(commenceTime: string, todayKey: string, yesterdayKey: string): LedgerSnapshotDay {
  const start = new Date(commenceTime);
  if (!Number.isFinite(start.getTime())) return null;
  const day = easternDateKey(start);
  if (day === todayKey) return "today";
  if (day === yesterdayKey) return "yesterday";
  return null;
}

// What persistFinalScores needs to know about a game's already-persisted
// GameResult row - only the columns its "still missing?" gates read. The
// JSON columns are only ever null-checked, so they come back as booleans
// (see fetchExistingResultState) instead of being transferred whole.
type ExistingResultState = {
  externalId: string;
  gameDate: Date;
  homeTeam: string;
  awayTeam: string;
  firstFiveHomeScore: number | null;
  firstInningHomeScore: number | null;
  homeTurnovers: number | null;
  favTeam: string | null;
  homeScore: number;
  awayScore: number;
  // Whether the stored inningsJson equals the feed's innings for this game
  // (see fetchExistingResultState's inningsById). Meaningless when the feed
  // sent no innings for the game.
  inningsCurrent: boolean;
  linescoreMissing: boolean;
  quartersMissing: boolean;
  scoringPlaysMissing: boolean;
};

// One batched read for every final in the run (was one full-row findUnique
// per final, each dragging inningsJson / linescoreJson / quartersJson /
// scoringPlaysJson across the wire only to test them against null).
// "Missing" is `IS NULL OR = 'null'::jsonb` so it matches Prisma's own
// reading of a Json? column (SQL NULL and a stored JSON null both surface as
// null), keeping the gates below exactly as they were. The scores ride along
// so a final whose stored row is already identical can skip its write
// (finalScoreWriteNeeded), and so does a boolean for inningsJson: the feed's
// innings go in as one jsonb object keyed by externalId and are compared in
// SQL, so the stored blob never crosses the wire. Exported for
// persist-final-scores-lazy-odds-acceptance-test.ts.
export async function fetchExistingResultState(
  sportKey: string,
  externalIds: string[],
  inningsById: Record<string, unknown> = {}
): Promise<Map<string, ExistingResultState>> {
  if (externalIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<ExistingResultState[]>(Prisma.sql`
    SELECT "externalId",
           "gameDate",
           "homeTeam",
           "awayTeam",
           "firstFiveHomeScore",
           "firstInningHomeScore",
           "homeTurnovers",
           "favTeam",
           "homeScore",
           "awayScore",
           ("inningsJson" IS NOT DISTINCT FROM (${JSON.stringify(inningsById)}::jsonb -> "externalId")) AS "inningsCurrent",
           ("linescoreJson" IS NULL OR "linescoreJson" = 'null'::jsonb) AS "linescoreMissing",
           ("quartersJson" IS NULL OR "quartersJson" = 'null'::jsonb) AS "quartersMissing",
           ("scoringPlaysJson" IS NULL OR "scoringPlaysJson" = 'null'::jsonb) AS "scoringPlaysMissing"
    FROM game_results
    WHERE "sportKey" = ${sportKey} AND "externalId" = ANY(${externalIds}::text[])
  `);
  return new Map(rows.map((r) => [r.externalId, r]));
}

// Persists final scores for a sport's finished games into GameResult, so
// gradePendingPicks has something to grade against. Segment scores are only
// captured for sports with a free box-score source wired up:
//   - MLB           -> innings 1 and 1-5 (firstInning*, firstFive* columns)
//   - NFL/NCAAF/NBA/WNBA -> Q1+Q2 -> firstFive* columns; the full per-quarter
//                     linescore -> linescoreJson (grades Q1..Q4 + 2nd half)
//   - NHL           -> the full per-period linescore -> linescoreJson (grades
//                     P1..P3; NHL has no first-half market so firstFive stays
//                     null)
// A period=FIRST_HALF / SECOND_HALF / quarter / hockey-period pick in any
// sport without its source wired up just stays PENDING (resolveOutcome
// returns null) rather than grading wrong. The firstFive* columns are
// MLB-flavored by name only - resolveOutcome reads them generically.
// A change persistFinalScores made to an existing row's game identity: the
// feed moved the game's start time (an MLB makeup replayed under the
// postponed game's gamePk) or, rarer, renamed a side. Collected into the
// caller's `changes` array for the cron run log, and always console-logged.
export type GameResultChange = {
  sportKey: string;
  externalId: string;
  gameDate?: { from: string; to: string };
  teams?: { from: string; to: string };
};

// The identity fields of an existing row the feed now disagrees with, or null
// when the start time and both team names still match. Teams are compared as
// the pair the feed sends for this externalId, so home/away only ever flips
// when the feed itself changed them. Exported for
// game-result-reschedule-acceptance-test.ts.
export function gameResultIdentityChange(
  sportKey: string,
  existing: { externalId: string; gameDate: Date; homeTeam: string; awayTeam: string },
  feed: { homeTeam: string; awayTeam: string; commenceTime: string }
): GameResultChange | null {
  const feedStart = new Date(feed.commenceTime);
  const dateMoved = Number.isFinite(feedStart.getTime()) && feedStart.getTime() !== existing.gameDate.getTime();
  const teamsChanged = feed.homeTeam !== existing.homeTeam || feed.awayTeam !== existing.awayTeam;
  if (!dateMoved && !teamsChanged) return null;
  return {
    sportKey,
    externalId: existing.externalId,
    ...(dateMoved ? { gameDate: { from: existing.gameDate.toISOString(), to: feedStart.toISOString() } } : {}),
    ...(teamsChanged
      ? { teams: { from: existing.awayTeam + " @ " + existing.homeTeam, to: feed.awayTeam + " @ " + feed.homeTeam } }
      : {}),
  };
}

// Whether persisting a final needs a write at all. A row already in the table
// with these scores, no identity change, and nothing for the update to add
// (every optional field is unset when it wasn't fetched this run or the fetch
// had nothing) would be rewritten with the values it already holds - and the
// grade-picks cron meets the same finals on every run for as long as they sit
// in the yesterday..tomorrow feed window. Exported for
// final-score-write-needed-acceptance-test.ts.
export function finalScoreWriteNeeded(args: {
  existing: { homeScore: number; awayScore: number; inningsCurrent: boolean } | undefined;
  homeScore: number;
  awayScore: number;
  identityChange: GameResultChange | null;
  // True when the update would carry any of: first-half / first-inning
  // scores, quartersJson, linescoreJson, scoringPlaysJson, turnovers, or
  // ledger fields.
  hasBackfill: boolean;
  // The feed's innings for this game (MLB only); written when they differ
  // from the stored blob.
  feedInnings: unknown;
}): boolean {
  const { existing } = args;
  if (!existing) return true;
  if (existing.homeScore !== args.homeScore || existing.awayScore !== args.awayScore) return true;
  if (args.identityChange || args.hasBackfill) return true;
  if (args.feedInnings && !existing.inningsCurrent) return true;
  return false;
}

// The team pairs of every PENDING pick in `sportKey` whose game time falls in
// [fromMs, toMs): the one read behind PICK_GATED_SPORT_KEYS' "persist only
// games with a pick". DISTINCT in Postgres, two short strings per row, served
// by the (sportId, status, gameTime) index. Cross-user on purpose - a
// GameResult row is shared by every user's picks on the game.
export async function fetchPendingPickTeamPairs(sportKey: string, fromMs: number, toMs: number): Promise<PickTeamPair[]> {
  const sportName = LIVE_SPORTS.find((s) => s.key === sportKey)?.label;
  if (!sportName) return [];
  return prisma.$queryRaw<PickTeamPair[]>(Prisma.sql`
    SELECT DISTINCT p."homeTeam", p."awayTeam"
    FROM picks p
    JOIN sports s ON s.id = p."sportId"
    WHERE s.name = ${sportName}
      AND p.status = 'PENDING'
      AND p."gameTime" >= ${new Date(fromMs)}
      AND p."gameTime" < ${new Date(toMs)}
    UNION
    -- An MLP's legs (lib/mlp.ts) are graded off these same finals: a pending MLP leg keeps its game's final too.
    SELECT l."homeTeam", l."awayTeam"
    FROM legs l
    JOIN sports s ON s.id = l."sportId"
    WHERE s.name = ${sportName}
      AND l."pickId" IS NOT NULL
      AND l.status = 'PENDING'
      AND l."gameTime" >= ${new Date(fromMs)}
      AND l."gameTime" < ${new Date(toMs)}
  `);
}

// Drops the finals nobody has a pending pick on, for a pick-gated sport. No
// finals means no query at all, and this runs BEFORE the existing-row read
// below, so an unpicked final costs no DB read there either. A final persisted
// earlier (its pick since graded) is not refreshed - a score correction after
// grading changes nothing a user sees.
async function keepFinalsWithPicks<T extends PickTeamPair & { commenceTime: string }>(
  sportKey: string,
  finals: T[]
): Promise<T[]> {
  if (finals.length === 0) return [];
  const times = finals.map((g) => new Date(g.commenceTime).getTime()).filter(Number.isFinite);
  if (times.length === 0) return [];
  const DAY_MS = 86400000;
  const pairs = await fetchPendingPickTeamPairs(sportKey, Math.min(...times) - DAY_MS, Math.max(...times) + DAY_MS);
  return finalsWithPicks(finals, pairs, sportKey);
}

export async function persistFinalScores(sportKey: string, changes?: GameResultChange[]): Promise<number> {
  const games = await getLiveScoresForSport(sportKey);
  const allFinals = games.filter((g) => g.status === "final" && g.scores);
  const finals = PICK_GATED_SPORT_KEYS.has(sportKey) ? await keepFinalsWithPicks(sportKey, allFinals) : allFinals;
  const supportsFirstFive = sportKey === "baseball_mlb";
  const supportsFirstHalf =
    sportKey === "americanfootball_nfl" ||
    sportKey === "americanfootball_ncaaf" ||
    sportKey === "basketball_nba" ||
    sportKey === "basketball_wnba" ||
    // First half = linescore[0] for NCAAB (two halves) - see
    // firstHalfFromLinescore in odds.ts.
    sportKey === NCAAB_SPORT_KEY;
  // Football/basketball (quarters / NCAAB halves) plus NHL (periods) - every sport whose
  // per-segment linescore ESPN's summary endpoint exposes (see
  // getEspnGameSegments / getNflGameFacts).
  const supportsLinescore = supportsFirstHalf || sportKey === "icehockey_nhl";

  // A final the feed sent without a score (its display mapping shows "0" in
  // its place) is never written: that game wasn't played, it isn't a 0-0.
  const finalScores = (g: (typeof finals)[number]) => {
    if (g.scoreMissing) return null;
    const homeScore = g.scores!.find((s) => s.name === g.homeTeam)?.score;
    const awayScore = g.scores!.find((s) => s.name === g.awayTeam)?.score;
    return homeScore === undefined || awayScore === undefined ? null : { homeScore, awayScore };
  };
  const scoredFinals = finals.filter((g) => finalScores(g) !== null);
  const existingById = await fetchExistingResultState(
    sportKey,
    scoredFinals.map((g) => g.id),
    Object.fromEntries(scoredFinals.filter((g) => g.innings).map((g) => [g.id, g.innings]))
  );

  // The projected board (getBoardOddsForSport), not the full snapshot: the ledger
  // only needs each game's teams/start and its first h2h / totals market, which
  // the projection keeps byte-for-byte (~1/3 of the full row's bytes), and its
  // cache entry is the one /live already keeps warm. Fetched at
  // most once for this whole batch (not per-game) to derive the team-trend
  // ledger fields below, and ONLY when some final actually needs them (a row
  // that already has favTeam never consults the snapshot). A run with no
  // finals, or whose finals are all already ledgered, never reads the odds
  // blob at all. A cache hit costs nothing extra; a miss just means no
  // ledger fields for this batch, same as any other day the fetch failed.
  // Each final reads the board of its own ET start day (ledgerSnapshotDay): today's,
  // or yesterday's projection for a game that went final after ET midnight. Each
  // board is read at most once per run, and only when a final that needs a ledger
  // falls on that day; finals older than yesterday never trigger a read.
  const nowMs = Date.now();
  const todayKey = easternDateKey(new Date(nowMs));
  const yesterdayKey = yesterdayOddsDateKey(nowMs);
  const ledgerDayById = new Map(scoredFinals.map((g) => [g.id, ledgerSnapshotDay(g.commenceTime, todayKey, yesterdayKey)]));
  const ledgerDaysNeeded = new Set<LedgerSnapshotDay>();
  for (const g of scoredFinals) {
    const ex = existingById.get(g.id);
    if (!ex || ex.favTeam === null) ledgerDaysNeeded.add(ledgerDayById.get(g.id) ?? null);
  }
  const [todayOddsGames, yesterdayOddsGames] = await Promise.all([
    ledgerDaysNeeded.has("today") ? getBoardOddsForSport(sportKey) : Promise.resolve<OddsGame[]>([]),
    ledgerDaysNeeded.has("yesterday") ? getYesterdayOddsForSport(sportKey) : Promise.resolve<OddsGame[]>([]),
  ]);
  const ledgerOddsFor = (gameId: string): OddsGame[] => {
    const day = ledgerDayById.get(gameId) ?? null;
    return day === "today" ? todayOddsGames : day === "yesterday" ? yesterdayOddsGames : [];
  };

  // What this run changed, for resetGradeFailuresForGames below: existing rows
  // that were corrected or backfilled (their id), and newly created ones (their
  // start time).
  const changedResultIds: string[] = [];
  const newGameDates: Date[] = [];

  // Each game's persist is independent - was previously a sequential for-loop,
  // which meant a day with many newly-final games (each potentially needing a
  // first-five fetch against MLB's heavier live-feed endpoint) made every
  // Picks page load wait on the sum of all of them instead of the slowest one.
  const results = await Promise.all(
    finals.map(async (g) => {
      const scores = finalScores(g);
      if (!scores) return false;
      const { homeScore, awayScore } = scores;

      const existing = existingById.get(g.id);
      const identityChange = existing ? gameResultIdentityChange(sportKey, existing, g) : null;
      if (identityChange) {
        console.log(JSON.stringify({ tag: "game-result-identity-change", ...identityChange }));
        changes?.push(identityChange);
      }

      // Early-inning scores are immutable once captured, and fetching them hits the
      // heavier live-feed endpoint - only fetch what's still missing. Checking both
      // fields (not just firstFive) matters for GameResult rows persisted before
      // first-inning capture existed - those already have firstFive set, so a
      // firstFive-only check would skip them and leave firstInning null forever.
      const needsEarlyInnings =
        supportsFirstFive && (!existing || existing.firstFiveHomeScore === null || existing.firstInningHomeScore === null);
      const early = needsEarlyInnings ? await getMlbEarlyInningScores(g.id) : null;
      const firstInning = early?.firstInning ?? null;

      // Same "only fetch what's still missing, immutable once the game is
      // Final" reasoning as MLB's early innings. One gate covers the
      // first-half score AND the full per-segment linescore (same
      // summary-endpoint fetch). NHL has no first-half score, so for NHL this
      // keys off linescoreJson alone - otherwise every NHL row would look
      // "incomplete" forever and refetch on every cron run.
      const needsSegments =
        supportsLinescore &&
        (!existing ||
          existing.linescoreMissing ||
          (supportsFirstHalf && existing.firstFiveHomeScore === null));

      // NFL Game Pulse fields (see nfl-game-pulse-situations.ts) - gated
      // independently since a row captured before this shipped may already
      // have firstFiveHomeScore set but still be missing these. All three
      // come from the same getNflGameFacts fetch, so they're gated as one
      // bundle - "any still missing" justifies the one fetch.
      const needsNflGamePulseFacts =
        sportKey === "americanfootball_nfl" &&
        (!existing || existing.quartersMissing || existing.scoringPlaysMissing || existing.homeTurnovers === null);

      // NFL keeps its own getNflGameFacts (one fetch also pulls Game Pulse
      // data); every other sport uses the shared getEspnGameSegments. Both
      // return the per-segment linescore in the same {home,away}[] shape.
      const nflFacts =
        sportKey === "americanfootball_nfl" && (needsSegments || needsNflGamePulseFacts)
          ? await getNflGameFacts(g.id)
          : null;
      const otherSegments =
        needsSegments && sportKey !== "americanfootball_nfl" ? await getEspnGameSegments(sportKey, g.id) : null;

      const espnFirstHalf =
        sportKey === "americanfootball_nfl" ? nflFacts?.firstHalf ?? null : otherSegments?.firstHalf ?? null;
      const linescore =
        sportKey === "americanfootball_nfl" ? nflFacts?.quarters ?? null : otherSegments?.linescore ?? null;

      // MMA (UFC) has no halves: these two columns hold the fight's length and its scheduled length, in seconds
      // (firstFiveHomeScore / firstFiveAwayScore - see the schema), for round totals and goes the distance. Written
      // once, like the halves: only while the stored row has none.
      const fightClock =
        sportKey === MMA_SPORT_KEY && g.fightClock && (!existing || existing.firstFiveHomeScore === null) ? g.fightClock : null;
      const firstHalfHome = early?.firstFive?.home ?? espnFirstHalf?.home ?? fightClock?.elapsedSeconds ?? null;
      const firstHalfAway = early?.firstFive?.away ?? espnFirstHalf?.away ?? fightClock?.scheduledSeconds ?? null;
      // Written only when this run actually fetched a usable array (same
      // undefined-means-leave-untouched convention as quartersJson below).
      const linescoreJson = needsSegments ? linescore ?? undefined : undefined;

      // undefined (matching inningsJson's own convention just below, and
      // Prisma's JSON-field typing, which rejects a literal null here in
      // favor of Prisma.JsonNull/omission) when not fetched this run OR the
      // fetch didn't return usable data - the update spread only writes a
      // field when it has a real value, so an existing row's already-set
      // column is left untouched either way; a brand-new row with no value
      // yet gets an implicit NULL from omitting the key, and picks the data
      // up on a later run once ESPN has it.
      const quartersJson = needsNflGamePulseFacts ? (nflFacts?.quarters ?? undefined) : undefined;
      const scoringPlaysJson = needsNflGamePulseFacts ? (nflFacts?.scoringPlays ?? undefined) : undefined;
      // Turnovers is a plain Int, not an array/object - 0 is a common, valid
      // value (a team with a clean game), so the update-gate below checks
      // `!== null` rather than truthiness, unlike quartersJson/scoringPlaysJson.
      const homeTurnovers = needsNflGamePulseFacts ? (nflFacts?.turnovers?.home ?? null) : null;
      const awayTurnovers = needsNflGamePulseFacts ? (nflFacts?.turnovers?.away ?? null) : null;

      // g.innings already comes for free with the same schedule-API fetch
      // getLiveScoresForSport just made (see getMlbLiveScores) - no separate
      // "needs" gate or extra fetch required, unlike firstInning/firstHalf
      // above. MLB-only; g.innings is always null for every other sport.
      const inningsJson = g.innings ?? undefined;

      // Same immutable-once-set reasoning as the first-half fields above -
      // only derive when this row doesn't already have a favTeam.
      const needsLedgerFields = !existing || existing.favTeam === null;
      const ledger = needsLedgerFields
        ? deriveLedgerFields(ledgerOddsFor(g.id), g.homeTeam, g.awayTeam, new Date(g.commenceTime), sportKey)
        : null;
      const ledgerHasData = ledger && (ledger.favTeam !== null || ledger.totalLine !== null);

      // Nothing to write: the stored row already has these scores and the
      // fetches above had nothing new for it. Still counted as persisted - the
      // game's result is in the table, as it was before this run.
      const hasBackfill =
        firstHalfHome !== null ||
        !!firstInning ||
        !!quartersJson ||
        !!linescoreJson ||
        !!scoringPlaysJson ||
        homeTurnovers !== null ||
        !!ledgerHasData;
      const writeNeeded = finalScoreWriteNeeded({
        existing,
        homeScore: parseInt(homeScore, 10),
        awayScore: parseInt(awayScore, 10),
        identityChange,
        hasBackfill,
        feedInnings: inningsJson,
      });
      if (!writeNeeded) return true;

      // select: { id } - the result is never read, and the default RETURNING
      // ships every column (inningsJson / linescoreJson / quartersJson /
      // scoringPlaysJson included) back for every write.
      const written = await prisma.gameResult.upsert({
        select: { id: true },
        where: { sportKey_externalId: { sportKey, externalId: g.id } },
        update: {
          homeScore: parseInt(homeScore, 10),
          awayScore: parseInt(awayScore, 10),
          ...(identityChange?.gameDate ? { gameDate: new Date(identityChange.gameDate.to) } : {}),
          ...(identityChange?.teams ? { homeTeam: g.homeTeam, awayTeam: g.awayTeam } : {}),
          ...(firstHalfHome !== null ? { firstFiveHomeScore: firstHalfHome, firstFiveAwayScore: firstHalfAway } : {}),
          ...(firstInning
            ? { firstInningHomeScore: firstInning.home, firstInningAwayScore: firstInning.away }
            : {}),
          ...(inningsJson ? { inningsJson } : {}),
          ...(quartersJson ? { quartersJson } : {}),
          ...(linescoreJson ? { linescoreJson } : {}),
          ...(scoringPlaysJson ? { scoringPlaysJson } : {}),
          ...(homeTurnovers !== null ? { homeTurnovers, awayTurnovers } : {}),
          ...(ledgerHasData
            ? { favTeam: ledger!.favTeam, totalLine: ledger!.totalLine, lineSource: "odds_snapshot" }
            : {}),
        },
        create: {
          sportKey,
          externalId: g.id,
          homeTeam: g.homeTeam,
          awayTeam: g.awayTeam,
          homeScore: parseInt(homeScore, 10),
          awayScore: parseInt(awayScore, 10),
          firstFiveHomeScore: firstHalfHome,
          firstFiveAwayScore: firstHalfAway,
          firstInningHomeScore: firstInning?.home ?? null,
          firstInningAwayScore: firstInning?.away ?? null,
          inningsJson,
          quartersJson,
          linescoreJson,
          scoringPlaysJson,
          homeTurnovers,
          awayTurnovers,
          // MLB only (see ScoreGame's own comment) - captured once at CREATE
          // time, same "immutable, never backfilled onto an existing row"
          // treatment as isPreseason below, not the update branch above.
          gameNumber: g.gameNumber ?? null,
          gameDate: new Date(g.commenceTime),
          // Classified once, here, and never in the `update` branch above -
          // so flipping an already-counted game to preseason stays a
          // deliberate one-off, not a silent side effect of the next cron run.
          // ESPN's season type for the game when the feed sent it; the
          // configured date window (hand-updated once a year) only without it.
          isPreseason: g.preseason ?? isPreseasonGame(sportKey, new Date(g.commenceTime)),
          favTeam: ledger?.favTeam ?? null,
          totalLine: ledger?.totalLine ?? null,
          lineSource: ledgerHasData ? "odds_snapshot" : null,
        },
      });
      if (existing) {
        if (written?.id) changedResultIds.push(written.id);
      } else {
        newGameDates.push(new Date(g.commenceTime));
      }
      return true;
    })
  );

  // New or changed game data is a reason for picks that already missed to try
  // again, so it ends their retry backoff (see resetGradeFailuresForGames).
  if (changedResultIds.length > 0 || newGameDates.length > 0) {
    const sportName = LIVE_SPORTS.find((s) => s.key === sportKey)?.label;
    const sportId = newGameDates.length > 0 && sportName ? await getSportIdByName(sportName) : null;
    await resetGradeFailuresForGames({ sportId, gameResultIds: changedResultIds, newGameDates });
  }

  return results.filter(Boolean).length;
}

function teamNickname(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  return parts[parts.length - 1].toLowerCase();
}

// Reverse of NCAAF_CANONICAL_SUFFIX and NCAAB_CANONICAL_SUFFIX (parse-catalog.ts):
// real full team name ("alabama crimson tide") -> EVERY school key a capper might
// have typed for it (["alabama", "bama"], ["east carolina", "ecu"]) - empty for any
// team outside those lists. One table for both sports: ESPN spells a school the
// same in each, and a game only ever asks about its own two teams, so a
// basketball-only key can never reach a football game. teamNickname() above (the
// mascot / last word) is
// what a capper types for every other sport, but NCAAF bettors just as often
// name the SCHOOL ("Alabama ML", "Bama ML", "Ohio State -7") - a real gap
// found during the pre-launch grading investigation: identical bet,
// identical game, "Crimson Tide ML" graded fine while "Alabama ML" stayed
// ungraded forever, since the text-match fallback below only ever checked
// the mascot. A canonical with several keys (a school with an abbreviation
// or slang form) must return ALL of them - a single reverse entry would
// silently only grade whichever spelling happened to be listed last.
const COLLEGE_SCHOOL_KEYS_BY_CANONICAL: Record<string, string[]> = (() => {
  const map: Record<string, Set<string>> = {};
  for (const [school, canonical] of [...Object.entries(NCAAF_CANONICAL_SUFFIX), ...Object.entries(NCAAB_CANONICAL_SUFFIX)]) {
    const keys = (map[canonical] ??= new Set());
    keys.add(school);
    // The import reads "St" for "State" and an optional period or apostrophe
    // (feed-teams.ts). The text match below is a plain word match, so it gets
    // those spellings written out.
    const plain = school.replace(/['.]/g, "");
    keys.add(plain);
    if (/ state\b/.test(plain)) keys.add(plain.replace(/ state\b/, " st"));
  }
  return Object.fromEntries(Object.entries(map).map(([canonical, keys]) => [canonical, [...keys]]));
})();

function collegeSchoolKeys(fullName: string): string[] {
  return COLLEGE_SCHOOL_KEYS_BY_CANONICAL[fullName.trim().toLowerCase()] ?? [];
}

// Whether `detail` names any of `schools` (this team's keys), guarding
// against the same nested-name problem parse-catalog.ts's detectSport already
// solves for import parsing (e.g. "arizona" is a whole word inside "arizona
// state", "virginia" inside "west virginia") - scoped here to just this one
// pick's two actual teams rather than all 138 schools, since gradePick only
// ever has two candidates to tell apart. A key match is discarded when one of
// the OTHER team's keys is a longer name that contains it and is ALSO present
// in the text - e.g. "Arizona State ML" must resolve to Arizona State only,
// never spuriously flag Arizona too just because "arizona" is a substring.
function matchesSchoolName(detail: string, schools: string[], otherSchools: string[]): boolean {
  return schools.some((school) => {
    const re = new RegExp("\\b" + school.replace(/ /g, "\\s+") + "\\b");
    if (!re.test(detail)) return false;
    for (const other of otherSchools) {
      if (other.length > school.length && other.includes(school)) {
        const otherRe = new RegExp("\\b" + other.replace(/ /g, "\\s+") + "\\b");
        if (otherRe.test(detail)) return false;
      }
    }
    return true;
  });
}

export type GradeOutcome = SettleOutcome;

// Which side of a game a pick's own text names - the fallback for a pick with
// no stored pickedSide. `ambiguous` is true when the text answers to BOTH
// teams; such a pick is never graded on a side (see gradePick).
//
// Each team is looked for by the last word of its name (its mascot):
//   1. as a whole word. "Hornets ML" in a Nets - Hornets game names the
//      Hornets only: "nets" sits inside "hornets" but is not a word there.
//   2. only when neither team's is found as a whole word, anywhere in the
//      text - a capper writing it flush ("RedSox ML", "BlueJays -1.5").
// A same-mascot matchup (Clemson Tigers @ LSU Tigers) has no mascot signal at
// all. An NCAAF school name ("Duke ML") counts for its side either way.
//
// Text that opens with the game's matchup and then names the team bet on
// ("Pistons @ Thunder Thunder -1.5") answers to both teams as a whole, but the
// matchup is only the game: the team named after it is the side
// (lib/leading-matchup.ts). Anything else naming both stays ambiguous.
export function textPickedSide(
  betDetail: string,
  homeTeam: string,
  awayTeam: string
): { home: boolean; away: boolean; ambiguous: boolean } {
  // Read first, not only when the whole text is ambiguous: a school name inside
  // the other's ("Arizona State @ Arizona Arizona +3") hides the shorter one
  // from the whole-text read, which then names the opening team alone.
  const side = teamAfterLeadingMatchup(betDetail, (phrase) => {
    const named = textTeamsNamed(phrase, homeTeam, awayTeam);
    return [...(named.home ? (["HOME"] as const) : []), ...(named.away ? (["AWAY"] as const) : [])];
  });
  if (side === "HOME") return { home: true, away: false, ambiguous: false };
  if (side === "AWAY") return { home: false, away: true, ambiguous: false };
  return textTeamsNamed(betDetail, homeTeam, awayTeam);
}

function textTeamsNamed(
  betDetail: string,
  homeTeam: string,
  awayTeam: string
): { home: boolean; away: boolean; ambiguous: boolean } {
  const detail = betDetail.toLowerCase();
  const homeNick = teamNickname(homeTeam);
  const awayNick = teamNickname(awayTeam);

  let homeMascot = false;
  let awayMascot = false;
  // Same-mascot matchup: homeNick and awayNick are identical, so any text
  // match would be both sides at once. That is a same-mascot NCAAF matchup
  // (Clemson Tigers @ LSU Tigers), where the school-name match below is the
  // only way to tell the sides apart, or Red Sox - White Sox (both end in
  // "sox"), where nothing in the text is.
  if (homeNick !== awayNick) {
    const asWord = (nick: string) =>
      new RegExp("(?<![\\p{L}\\p{N}])" + nick.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\p{L}\\p{N}])", "u").test(detail);
    homeMascot = asWord(homeNick);
    awayMascot = asWord(awayNick);
    if (!homeMascot && !awayMascot) {
      homeMascot = detail.includes(homeNick);
      awayMascot = detail.includes(awayNick);
    }
  }

  // School-name match is independent of the mascot (and must stay that way):
  // Duke Blue Devils and Arizona State Sun Devils share a mascot ("Devils"),
  // but their SCHOOL names ("duke"/"arizona state") don't collide at all, so
  // "Duke ML" can - and should - still grade correctly even though "Devils
  // ML" correctly can't. Empty for every non-college team, so this is a no-op
  // everywhere else.
  const homeSchools = collegeSchoolKeys(homeTeam);
  const awaySchools = collegeSchoolKeys(awayTeam);
  const home = homeMascot || (homeSchools.length > 0 && matchesSchoolName(detail, homeSchools, awaySchools));
  const away = awayMascot || (awaySchools.length > 0 && matchesSchoolName(detail, awaySchools, homeSchools));
  return { home, away, ambiguous: home && away };
}

// The bet types graded on one team's side of the game.
const SIDE_BET_TYPES = ["MONEYLINE", "SPREAD", "TEAM_TOTAL"];

// True when a pick has no stored side and its text answers to both teams, so
// gradePick leaves it PENDING. For the pending-picks page's reason text.
export function isTextSideAmbiguous(
  betType: string,
  betDetail: string,
  homeTeam: string,
  awayTeam: string,
  pickedSide?: PickedSide | null
): boolean {
  return !pickedSide && SIDE_BET_TYPES.includes(betType) && textPickedSide(betDetail, homeTeam, awayTeam).ambiguous;
}

export function gradePick(
  betType: string,
  betDetail: string,
  line: number | null,
  homeTeam: string,
  awayTeam: string,
  homeScore: number,
  awayScore: number,
  // Which side this pick landed on, captured once at import time (see
  // schema.prisma's Pick.pickedSide comment) - authoritative when present,
  // since resolveGameAndOdds already refused to set it for anything
  // ambiguous. Falls back to the text-match heuristic below only for picks
  // that predate this field (pickedSide null/undefined).
  pickedSide?: PickedSide | null
): GradeOutcome {
  const spec = settleSpecForPick(betType, betDetail, line, homeTeam, awayTeam, pickedSide);
  return spec ? settleOutcome(spec, homeScore, awayScore) : null;
}

// gradePick's side / line / direction resolution, without the arithmetic: the
// SettleSpec settleOutcome (lib/settle.ts) settles, or null when the pick can't
// be graded at all - its text scopes it to a game segment with no score source,
// or it is a bet graded on a side whose text answers to both teams. Server-side
// because the text match (textPickedSide) needs the college school tables.
// `period` only matters for REGULATION (hockey 3-way); resolveOutcome passes it,
// a bare gradePick call settles a two-way bet.
export function settleSpecForPick(
  betType: string,
  betDetail: string,
  line: number | null,
  homeTeam: string,
  awayTeam: string,
  pickedSide?: PickedSide | null,
  period: string = "FULL_GAME"
): SettleSpec | null {
  const detail = betDetail.toLowerCase();

  // Last-resort guard: a pick whose text scopes it to a game segment with no
  // score source at all (a lone inning outside MLB's F5 path) must not be
  // graded against whatever score pair the caller passed. resolveOutcome
  // already handles this (and picks the right segment's scores for quarters /
  // periods / halves); this keeps a direct gradePick call safe too. NRFI is
  // first-inning-scoped and exempt.
  if (betType !== "NRFI" && betScope(betDetail) === "UNSUPPORTED_SEGMENT") return null;

  let side: "HOME" | "AWAY" | null;
  if (pickedSide) {
    // A stored DRAW is no team: only resolveOutcome's 3-way path settles it.
    side = pickedSide === "HOME" || pickedSide === "AWAY" ? pickedSide : null;
  } else {
    // No side on record: read it from the text (textPickedSide). Text that
    // answers to both teams is not a side - settling it would credit one team
    // with the other's result - so a bet graded on a side stays PENDING for a
    // manual grade instead.
    const fromText = textPickedSide(betDetail, homeTeam, awayTeam);
    if (fromText.ambiguous && SIDE_BET_TYPES.includes(betType)) return null;
    side = fromText.home ? "HOME" : fromText.away ? "AWAY" : null;
  }

  // Prefer the line stored at pick-creation time; older picks fall back to
  // regex-parsing it out of the free-text betDetail.
  const lined = betType === "SPREAD" || betType === "TOTAL" || betType === "TEAM_TOTAL";
  return {
    betType,
    period,
    line: lined ? (line ?? extractLine(betType, detail)) : line,
    side,
    totalSide: betType === "TOTAL" || betType === "TEAM_TOTAL" ? totalSideFromText(detail) : null,
    nrfi: betType === "NRFI" ? nrfiSide(detail) : null,
  };
}

function closestByDate<T extends { gameDate: Date }>(items: T[], reference: Date): T {
  return closestByTime(items, (item) => item.gameDate.getTime(), reference.getTime());
}

type GameMatch<T> = { game: T; matchType: "exact" | "fuzzy" };

// MAX_GAME_TIME_DRIFT_MS (how close a game's start must be to a pick's
// gameTime to be the same game, within the ±2-day candidate window below)
// lives in lib/game-time-drift.ts, client-safe, so the /picks live portfolio's
// feed matcher uses the identical window. Re-exported for existing importers
// (matchPicksToGame in picks.ts, bulk import, tests).
export { MAX_GAME_TIME_DRIFT_MS };

function withinDrift<T extends { gameDate: Date }>(candidates: T[], reference: Date): T[] {
  return candidates.filter((c) => Math.abs(c.gameDate.getTime() - reference.getTime()) <= MAX_GAME_TIME_DRIFT_MS);
}

// MATCHER <-> GATE: any new matching path must also be added to the finals-first
// SQL gate in grading.ts (finalsFirstSql / matchingFinalSql) and its pair test
// (finals-first-gate-acceptance-test.ts), or the cron will not read the picks
// that path would grade until the next sweep.
//
// Pure (no DB I/O) matching core, shared by findMatchingGameResult (single pick,
// fetches its own ±2-day candidate pool) and gradeAllPendingPicks (many picks
// against one pre-fetched pool spanning all of them) - same exact/fuzzy logic
// either way, just filtered from a wider in-memory array instead of a per-pick
// query, so a bulk grading run can't silently match differently than a single
// page-load grade would have.
// Sports where a 0-0 final can't happen: a 0-0 row there is a game that was
// never played (postponed/cancelled, written as "final" before the feed
// status fix), never something to grade from.
const NO_SCORELESS_FINALS = new Set(["baseball_mlb", "icehockey_nhl"]);

function inPickWindow<T extends { gameDate: Date }>(candidates: T[], gameTime: Date): T[] {
  const windowStart = gameTime.getTime() - 2 * 86400000;
  const windowEnd = gameTime.getTime() + 2 * 86400000;
  return candidates.filter((c) => {
    const t = c.gameDate.getTime();
    return t >= windowStart && t < windowEnd;
  });
}

// How many candidates sit inside this pick's own +-2-day window - the number
// a no-match reason reports (the shared pool spans every pick in the run).
export function candidatesInPickWindow(candidates: { gameDate: Date }[], pick: { gameTime: Date }): number {
  return inPickWindow(candidates, pick.gameTime).length;
}

export function matchGameResult<
  T extends {
    gameDate: Date;
    homeTeam: string;
    awayTeam: string;
    gameNumber?: number | null;
    homeScore?: number;
    awayScore?: number;
  }
>(
  candidates: T[],
  pick: {
    gameTime: Date;
    homeTeam: string;
    awayTeam: string;
    betDetail: string | null;
    // Set only for a pick whose game was actually resolved as a leg of a real
    // MLB doubleheader (see schema.prisma's Pick.gameNumber comment). When
    // set, both the exact and fuzzy pools below are additionally filtered to
    // GameResult rows sharing this same gameNumber, BEFORE the closest-date
    // tiebreak runs - a traditional ("Y") doubleheader's two games can start
    // minutes apart, well inside MAX_GAME_TIME_DRIFT_MS, so without this a
    // pick could grade against its own doubleheader's OTHER leg. No match
    // with the right gameNumber (a GameResult row predating this column, or
    // genuinely the wrong pool) returns null - stays PENDING rather than
    // falling back to the closest-time guess this field exists to prevent.
    gameNumber?: number | null;
  },
  // The candidates' sport. For MLB/NHL a 0-0 row is dropped before matching
  // (see NO_SCORELESS_FINALS); omitted, every candidate is kept.
  sportKey?: string
): GameMatch<T> | null {
  const refuseScoreless = sportKey !== undefined && NO_SCORELESS_FINALS.has(sportKey);
  const inWindow = inPickWindow(candidates, pick.gameTime).filter(
    (c) => !(refuseScoreless && c.homeScore === 0 && c.awayScore === 0)
  );
  if (inWindow.length === 0) return null;

  const byGameNumber = (pool: T[]) =>
    pick.gameNumber != null ? pool.filter((c) => c.gameNumber === pick.gameNumber) : pool;

  // Picks resolved to a real game on import (see resolveGameForNickname) carry the
  // exact team names, so prefer an exact match over the fuzzy text search below.
  // Also requires the matched game to actually be THIS game, not just the same
  // two teams on some other day within the window - see MAX_GAME_TIME_DRIFT_MS.
  const exact = withinDrift(
    byGameNumber(inWindow.filter((c) => c.homeTeam === pick.homeTeam && c.awayTeam === pick.awayTeam)),
    pick.gameTime
  );
  if (exact.length > 0) return { game: closestByDate(exact, pick.gameTime), matchType: "exact" };

  // Legacy/manual picks may only have raw text in homeTeam/betDetail - fall back to
  // matching by team nickname substring. Requires BOTH teams' nicknames to appear,
  // not just one - matching on a single side let this latch onto a candidate that
  // shares one team but is actually a different matchup entirely (e.g. a pick's own
  // game result hasn't been persisted yet, so this fell through to some other game
  // that same team played on an adjacent day, against a different opponent, and
  // silently graded against that instead). Requiring both sides keeps the fallback
  // scoped to "this exact matchup, just spelled differently" the way it was intended.
  //
  // The nickname test only NARROWS: it never decides. A row is this pick's game only when BOTH of the pick's teams
  // are the row's two teams by full identity (teamNamesMatch, sport-scoped: aliases, "St"/"State", accents), in
  // either orientation. Nicknames alone let a pick whose own final wasn't stored yet grade off another game whose
  // mascots collide - prod 2026-11: "LSU Tigers / Louisiana Tech Bulldogs" graded off "Mississippi State Bulldogs /
  // Jackson State Tigers" (both nicknames in the text). With no such row the pick stays PENDING, which is also
  // what keeps the pick-gated sports (NCAAB) persisting the real final on the next run (finalsWithPicks).
  const searchText = ((pick.betDetail ?? "") + " " + pick.homeTeam + " " + pick.awayTeam).toLowerCase();
  const fuzzy = withinDrift(
    byGameNumber(
      inWindow.filter(
        (c) =>
          searchText.includes(teamNickname(c.homeTeam)) &&
          searchText.includes(teamNickname(c.awayTeam)) &&
          teamOrientation(pick, c, sportKey) !== null
      )
    ),
    pick.gameTime
  );
  if (fuzzy.length === 0) return null;
  // A series game with the sides flipped can land in the same 6h window: prefer the row listing the pick's teams in
  // the pick's own orientation; a reversed one is only a fallback, inside that same window.
  const sameOrientation = fuzzy.filter((c) => teamOrientation(pick, c, sportKey) === "same");
  return { game: closestByDate(sameOrientation.length > 0 ? sameOrientation : fuzzy, pick.gameTime), matchType: "fuzzy" };
}

// Why a pick with no matched game is still PENDING, when a row in its window shares both nicknames but not both teams
// (another game whose mascots collide): the pending-picks page says so instead of "no matching game found".
export function nicknameOnlyCandidate<T extends { gameDate: Date; homeTeam: string; awayTeam: string }>(
  candidates: T[],
  pick: { gameTime: Date; homeTeam: string; awayTeam: string; betDetail: string | null },
  sportKey: string | undefined
): T | null {
  const searchText = ((pick.betDetail ?? "") + " " + pick.homeTeam + " " + pick.awayTeam).toLowerCase();
  const near = withinDrift(inPickWindow(candidates, pick.gameTime), pick.gameTime).filter(
    (c) => searchText.includes(teamNickname(c.homeTeam)) && searchText.includes(teamNickname(c.awayTeam)) && teamOrientation(pick, c, sportKey) === null
  );
  return near.length > 0 ? closestByDate(near, pick.gameTime) : null;
}

export const NICKNAME_ONLY_REASON = (row: { homeTeam: string; awayTeam: string }) =>
  "no final stored for this game yet - the only nearby final with the same nicknames is a different game (" +
  row.awayTeam +
  " @ " +
  row.homeTeam +
  "), which is never used to grade it";

export async function findMatchingGameResult(
  sportKey: string,
  pick: {
    gameTime: Date;
    homeTeam: string;
    awayTeam: string;
    betDetail: string | null;
    gameNumber?: number | null;
    // The pick's period: a non-FULL_GAME match gets its linescoreJson loaded,
    // so a caller's resolveOutcome sees the same row the grader does. Left out
    // (scripts that only read the matched game's id), no linescore is loaded.
    period?: string;
  }
): Promise<GameMatch<CandidateGameResult> | null> {
  // The same narrow, +-6 h candidate read the grading passes use (it used to be
  // a full-row read, every JSON column included, over +-2 days).
  const pool = await loadCandidatePool(sportKey, [pick.gameTime.getTime()]);
  if (pool.rows.length === 0) return null;
  const item = { ...pick, period: pick.period ?? "FULL_GAME" };
  return (await matchAgainstPool([item], pool)).get(item) ?? null;
}

// The pending-picks page's reason for a pick findMatchingGameResult found nothing for: names the colliding other
// game when that is why (NICKNAME_ONLY_REASON), else null. Three small columns over the same +-2-day window.
export async function nicknameOnlyNoMatchReason(
  sportKey: string,
  pick: { gameTime: Date; homeTeam: string; awayTeam: string; betDetail: string | null }
): Promise<string | null> {
  const rows = await prisma.gameResult.findMany({
    where: { sportKey, gameDate: { gte: new Date(pick.gameTime.getTime() - 2 * 86400000), lt: new Date(pick.gameTime.getTime() + 2 * 86400000) } },
    select: { homeTeam: true, awayTeam: true, gameDate: true },
  });
  const other = nicknameOnlyCandidate(rows, pick, sportKey);
  return other ? NICKNAME_ONLY_REASON(other) : null;
}


// The {home, away} score for one slice of a finished game, or null when that
// slice's data isn't available for THIS game (linescore array came back
// short, first-half score was never captured) - null means the pick stays
// PENDING, never a guessed grade. FULL_GAME and FIRST_HALF are unchanged from
// before; SECOND_HALF is derived (final minus first half, so it includes OT
// the way books grade a 2nd-half bet); quarters and hockey periods read the
// per-segment linescoreJson array persistFinalScores captures.
// The exact GameResult fields resolveOutcome/segmentScore/gradePick ever read
// - deliberately narrower than the full GameResult model so the bulk cron
// grading path (fetchCandidatePool below) can select only these columns
// instead of transferring every row in full, including the Game-Pulse-only
// JSON blobs (inningsJson/quartersJson/scoringPlaysJson) and turnover/ledger
// fields those functions never touch. Structurally compatible with a full
// GameResult, so every other caller (findMatchingGameResult, picks.ts,
// parlay-grading.ts, the acceptance tests) keeps passing a real GameResult
// here unchanged.
type GradableGameResult = {
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
  firstFiveHomeScore: number | null;
  firstFiveAwayScore: number | null;
  firstInningHomeScore: number | null;
  firstInningAwayScore: number | null;
  linescoreJson: GameResult["linescoreJson"];
  // The game's sport. A full GameResult has it; the candidate pools attach it
  // (withSportKey). Only resolveOutcome's NCAAB guard reads it.
  sportKey?: string;
};

// Candidate pools are selected for ONE sport, so the key is known without a
// column: attached here (no DB cost) so resolveOutcome can see which sport a
// row belongs to.
export function withSportKey<T extends object>(rows: T[], sportKey: string): (T & { sportKey: string })[] {
  return rows.map((r) => ({ ...r, sportKey }));
}

function segmentScore(period: string, game: GradableGameResult): SegmentScore | null {
  const firstHalf =
    game.firstFiveHomeScore !== null && game.firstFiveAwayScore !== null
      ? { home: game.firstFiveHomeScore, away: game.firstFiveAwayScore }
      : null;
  return segmentFromLinescore(
    period,
    game.sportKey,
    game.linescoreJson as unknown as SegmentScore[] | null,
    { home: game.homeScore, away: game.awayScore },
    firstHalf
  );
}

// How a score row lists the pick's two teams, by NAME: "same" home/away, "reversed", or null when the names don't
// settle it. Neutral-site games have no true home team and the feeds disagree (ESPN vs the Odds API), so a pick
// stored in one orientation can be matched (matchGameResult's fuzzy fallback) to a score row in the other.
// Strict first: teamNamesMatch, sport-scoped (teamOrientation) - the only way a row is ever called "reversed".
// Failing that, the nickname test matchGameResult's fuzzy fallback matched the row with may say "same" (graded as
// before this fix), but never "reversed": a nickname-only reversal is as likely a DIFFERENT game whose mascots
// collide (prod 2026-11: "LSU Tigers / Louisiana Tech Bulldogs" fuzzy-matched to "Mississippi State Bulldogs /
// Jackson State Tigers") as the same game the other way round, so it is null and the pick stays PENDING.
export function scoreRowOrientation(
  pick: { homeTeam: string; awayTeam: string },
  game: { homeTeam: string; awayTeam: string; sportKey?: string }
): "same" | "reversed" | null {
  const strict = teamOrientation(pick, game, game.sportKey);
  if (strict) return strict;
  const named = (pickName: string, gameName: string) => pickName.toLowerCase().includes(teamNickname(gameName));
  const same = named(pick.homeTeam, game.homeTeam) && named(pick.awayTeam, game.awayTeam);
  const reversed = named(pick.homeTeam, game.awayTeam) && named(pick.awayTeam, game.homeTeam);
  return same && !reversed ? "same" : null;
}

// The bet types whose grade depends on which team was picked.
const TEAM_SIDE_BET_TYPES = new Set(["MONEYLINE", "SPREAD", "TEAM_TOTAL"]);

// The stored pickedSide, moved onto the score row. pickedSide is recorded against the PICK ROW's own home/away, so it
// is first a team (the row's homeTeam or awayTeam), and that team is then found on the score row by name.
//   - no stored side, or DRAW: unchanged (the text fallback in gradePick already reads the score row's own teams)
//   - a team bet whose team can't be found on exactly one side of the score row: "UNMATCHED" - never graded
export function pickedSideOnScoreRow(
  pick: { betType: string; homeTeam: string; awayTeam: string; pickedSide?: PickedSide | null },
  game: { homeTeam: string; awayTeam: string; sportKey?: string }
): PickedSide | null | "UNMATCHED" {
  if (pick.pickedSide !== "HOME" && pick.pickedSide !== "AWAY") return pick.pickedSide ?? null;
  if (!TEAM_SIDE_BET_TYPES.has(pick.betType)) return pick.pickedSide;
  const orientation = scoreRowOrientation(pick, game);
  if (orientation === null) return "UNMATCHED";
  if (orientation === "same") return pick.pickedSide;
  return pick.pickedSide === "HOME" ? "AWAY" : "HOME";
}

export const SIDE_UNMATCHED_ON_SCORE_REASON =
  "matched game, but the picked team can't be found on exactly one side of the final score (home/away listed differently) - needs manual grading";

// Shared by gradePendingPicks and regradeFuzzyMatchedPicks - picks the right score
// pair for the bet (final / half / quarter / period / first-inning) and runs
// gradePick. Also exported for getPendingPicksForUser (picks.ts), which uses a
// null result here (game matched, but nothing gradable came out) to tell
// "waiting on a game to finish" apart from "matched fine, but the bet text
// itself can't be graded".
export function resolveOutcome(
  pick: {
    betType: string;
    period: string;
    betDetail: string | null;
    homeTeam: string;
    awayTeam: string;
    line: number | null;
    pickedSide?: PickedSide | null;
  },
  game: GradableGameResult
): GradeOutcome {
  // By team, never by position: the score row may list the pick's teams the other way round (a neutral site).
  const side = pickedSideOnScoreRow(pick, game);
  if (side === "UNMATCHED") return null;
  const runGrade = (home: number, away: number): GradeOutcome =>
    gradePick(pick.betType, pick.betDetail ?? pick.homeTeam, pick.line, game.homeTeam, game.awayTeam, home, away, side);

  // NCAAB plays two halves: its stored linescoreJson is [1H, 2H, OT...], and
  // firstFive* holds linescore[0] (firstHalfFromLinescore, odds.ts). Only
  // FULL_GAME, FIRST_HALF and SECOND_HALF grade. SECOND_HALF is final - 1H, so
  // OT is folded in exactly as for NFL/NCAAF/NBA/WNBA (and as books settle a
  // 2nd-half bet). Every other period stays PENDING: segmentScore's quarter
  // slots would read the halves as quarters (Q1 = 1H, Q3/Q4 = OT). Mirrored in
  // segmentUnmatchedReason (lib/pending-pick-reason.ts).
  if (
    game.sportKey === NCAAB_SPORT_KEY &&
    !ncaabGradesPeriod(pick.period)
  )
    return null;

  // MMA (UFC fights): a fight's stored score is 1-0 for the winner (lib/ufc-fights.ts), which only a full-fight
  // moneyline reads. A round total or goes the distance (a full-fight TOTAL) grades from the fight's length, stored in
  // firstFiveHomeScore / firstFiveAwayScore (elapsed / scheduled seconds). Every other fight bet stays PENDING.
  if (game.sportKey === MMA_SPORT_KEY) {
    if (pick.period !== "FULL_GAME") return null;
    if (pick.betType === "TOTAL") {
      return gradeFightTotal(pick.betDetail ?? "", pick.line, {
        homeScore: game.homeScore,
        awayScore: game.awayScore,
        elapsedSeconds: game.firstFiveHomeScore,
        scheduledSeconds: game.firstFiveAwayScore,
      });
    }
    if (pick.betType !== "MONEYLINE") return null;
  }

  // NRFI has its own dedicated first-inning score source and ignores period.
  if (pick.betType === "NRFI") {
    if (game.firstInningHomeScore === null || game.firstInningAwayScore === null) return null;
    return runGrade(game.firstInningHomeScore, game.firstInningAwayScore);
  }

  // Re-derive the pick's game-segment scope from its text (bet-line.ts's
  // betScope, the same "always re-read from betDetail" pattern) and reconcile
  // it with the stored Period:
  //  - UNSUPPORTED_SEGMENT (a lone inning outside MLB's F5 path, etc.): no
  //    score source exists at all -> null, stays PENDING.
  //  - the text names a segment the pick wasn't stored with (an old pick from
  //    before quarter/period Periods existed, or an importer miss): don't
  //    grade off a slice the importer never assigned -> null. New picks carry
  //    the right Period, so this only ever hits legacy rows.
  // With the game's sport, so an NHL pick's bare "1P"/"2P"/"3P" reads as the
  // period it names (bet-line.ts). A legacy NHL row stored FULL_GAME with that
  // text now hits the mismatch below and stays PENDING instead of grading off
  // the full-game score; rows already graded are never re-read here.
  const scope = betScope(pick.betDetail, LIVE_SPORTS.find((s) => s.key === game.sportKey)?.label);
  if (scope === "UNSUPPORTED_SEGMENT") return null;

  // Hockey 3-way moneyline (lib/nhl-three-way.ts): graded on the regulation
  // score alone, and a level score is a result, not a push - the draw wins and
  // both teams lose. Only ever a MONEYLINE; anything else stored with this
  // period, or text that also names a single period, is left PENDING.
  if (pick.period === "REGULATION") {
    if (pick.betType !== "MONEYLINE" || scope !== "FULL_GAME") return null;
    const reg = segmentScore("REGULATION", game);
    if (!reg) return null;
    const onDraw = side === "DRAW" || (!side && threeWayWording(pick.betDetail) === "DRAW");
    if (onDraw) return settleOutcome({ betType: "MONEYLINE", period: "REGULATION", line: pick.line, side: "DRAW", totalSide: null, nrfi: null }, reg.home, reg.away);
    // A team pick: gradePick's own side resolution (the stored pickedSide, or
    // its text match for a row without one), then a level score is a LOSS.
    const spec = settleSpecForPick("MONEYLINE", pick.betDetail ?? pick.homeTeam, pick.line, game.homeTeam, game.awayTeam, side, "REGULATION");
    return spec ? settleOutcome(spec, reg.home, reg.away) : null;
  }

  if (scope !== "FULL_GAME" && scope !== pick.period) return null;

  const seg = segmentScore(pick.period, game);
  if (!seg) return null;
  return runGrade(seg.home, seg.away);
}

// resolveOutcome's SettleSpec, built ahead of any score row, for the /picks live
// portfolio (lib/live-portfolio.ts): the browser settles it on the live feed's
// scores, flipped into the pick's own home/away first, so side / totalSide
// resolution stays here on the server. Same gates as resolveOutcome: an NCAAB
// period it doesn't grade, a segment the text scopes with no score source, text
// naming a segment the pick wasn't stored with, and a 3-way bet that isn't a
// plain moneyline all return null (the pick reads Pending). Bet types
// settleOutcome doesn't settle (player props) come back too; it returns null
// for them, which reads Pending the same way.
export function liveSettleSpec(pick: {
  betType: string;
  period: string;
  betDetail: string | null;
  homeTeam: string;
  awayTeam: string;
  line: number | null;
  pickedSide?: PickedSide | null;
  sportKey: string | null;
}): SettleSpec | null {
  if (pick.sportKey === NCAAB_SPORT_KEY && !ncaabGradesPeriod(pick.period)) return null;
  const text = pick.betDetail ?? pick.homeTeam;
  const side = pick.pickedSide ?? null;
  if (pick.betType === "NRFI") return settleSpecForPick(pick.betType, text, pick.line, pick.homeTeam, pick.awayTeam, side, pick.period);
  const scope = betScope(pick.betDetail, LIVE_SPORTS.find((s) => s.key === pick.sportKey)?.label);
  if (scope === "UNSUPPORTED_SEGMENT") return null;
  if (pick.period === "REGULATION") {
    if (pick.betType !== "MONEYLINE" || scope !== "FULL_GAME") return null;
    const onDraw = side === "DRAW" || (!side && threeWayWording(pick.betDetail) === "DRAW");
    if (onDraw) return { betType: "MONEYLINE", period: "REGULATION", line: pick.line, side: "DRAW", totalSide: null, nrfi: null };
    return settleSpecForPick("MONEYLINE", text, pick.line, pick.homeTeam, pick.awayTeam, side, "REGULATION");
  }
  if (scope !== "FULL_GAME" && scope !== pick.period) return null;
  return settleSpecForPick(pick.betType, text, pick.line, pick.homeTeam, pick.awayTeam, side, pick.period);
}

export type TouchdownPropResolution =
  | { outcome: "WIN" | "LOSS" | "PUSH" }
  // Mirrors resolveOutcome/gradePick's "matched the game fine, but couldn't
  // confidently grade the bet itself" null - `reason` is the specific why,
  // for getPendingPicksForUser's triage view (picks.ts), which otherwise has
  // no way to tell "not a recognized TD prop" apart from "matched fine, box
  // score just isn't posted yet" apart from "couldn't find this player."
  | { outcome: null; reason: string };

// Test seams for the NFL box-score grading path (same idea as NhlPropDeps):
// production passes nothing and gets the live ESPN fetch + cached roster;
// tests inject saved fixtures so nothing touches the network or prisma.
export type NflPropDeps = {
  fetchSummary?: (eventId: string) => Promise<unknown | null>;
  getRoster?: () => Promise<RosterPlayer[]>;
};

async function fetchNflSummary(eventId: string): Promise<unknown | null> {
  const res = await fetch("https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=" + eventId, {
    next: { revalidate: 3600 },
  });
  if (!res.ok) return null;
  return res.json();
}

type NflStatLine = { passing: PasserRow | null; rushing: RushingRow | null; receiving: ReceivingRow | null };
type NflLocateResult =
  | { ok: true; stats: NflStatLine; player: BoxPlayer }
  | { ok: false; resolution: { outcome: null; reason: string } | { outcome: "PUSH" } };

function rowFor<T extends { espnPlayerId: string | null; playerName: string; team: string }>(rows: T[], p: BoxPlayer): T | null {
  return (
    rows.find((r) =>
      p.espnPlayerId && r.espnPlayerId
        ? r.espnPlayerId === p.espnPlayerId && r.team === p.team
        : r.playerName === p.playerName && r.team === p.team
    ) ?? null
  );
}

// Finds the player a pick is about inside one NFL game's box score and pulls
// their passing/rushing/receiving rows (each null when the player has no row
// in that group - callers treat that as a real 0, see below).
//
// Matching is name-tiered (suffix-insensitive, bare-surname within the game's
// two teams; see nfl-boxscore-match.ts) and never guesses: an ambiguous name
// stays PENDING. `pool` is where full-name matching looks - "offense" for the
// yardage/reception markets (a defender can't be the subject), "all" for the
// anytime-TD market (kept as broad as it always was: any player with any
// stat line is gradeable).
//
// A name that matches nobody in the box score and 2+ players on the cached
// roster (a bare shared surname) stays PENDING with a reason naming them.
// Otherwise a name that matches nobody in the box score is not automatically "not found":
// if the cached roster resolves it (exact or bare-surname only - never a fuzzy
// hit) to EXACTLY ONE real ESPN id, that player is on one of this game's two
// teams, the game is explicitly final with a complete box score, and that id
// has no row in ANY stat group, the player did not play and the pick PUSHes
// (same did-not-play policy as NHL, nhl-prop-grading.ts). If that one id IS in
// the box score, in any group at all (a kick return, a fumble, a coverage
// tackle), he played: his missing rows are real 0s. Anything short of all of
// that stays PENDING.
async function locateNflPlayer(
  playerName: string,
  eventId: string,
  pool: "offense" | "all" | "passers",
  deps: NflPropDeps
): Promise<NflLocateResult> {
  const fail = (reason: string): NflLocateResult => ({ ok: false, resolution: { outcome: null, reason } });
  const notFound = () => fail('couldn\'t find "' + playerName + '" in the box score');

  const data = await (deps.fetchSummary ?? fetchNflSummary)(eventId);
  const index = data ? indexNflBoxScore(data) : null;
  if (!data || !index) return fail("the box score isn't available yet for this game");
  if (!index.isFinal) return fail("the box score isn't final yet for this game");

  const offense = index.players.filter(isOffensePlayer);
  // "passers" (passing TDs / attempts / completions / interceptions, QB-only): names match against the players with a passing row, so a
  // WR sharing the surname ("Watson" in a game with Deshaun and Christian) can never collide. A QB who
  // is in the box score without a passing row is still found through the roster path below (real 0).
  const passers = index.players.filter((p) => p.groups.includes("passing"));
  const candidates = pool === "offense" ? offense : pool === "passers" ? passers : index.players;
  const hit = matchNflPlayerName(
    playerName,
    candidates,
    (p) => p.playerName,
    (p) => p.espnPlayerId,
    { surnamePool: pool === "passers" ? passers : offense }
  );
  if (hit.status === "many") return fail('"' + playerName + '" matches more than one player in this game\'s box score');

  let player: BoxPlayer | null = hit.status === "one" ? hit.item : null;

  if (!player) {
    let roster: RosterPlayer[] = [];
    try {
      const loadRoster = deps.getRoster ?? (async () => (await import("@/server/data/nfl-roster-cache")).getCachedNflGradingRoster());
      roster = await loadRoster();
    } catch (err) {
      console.error("resolveNflPlayerProp: NFL roster read failed", err);
      return notFound();
    }
    const rosterHit = matchNflPlayerName(
      playerName,
      pool === "passers" ? roster.filter((r) => r.position === "QB") : roster,
      (r) => r.playerName,
      (r) => r.externalPlayerId,
      { getLastName: (r) => r.lastName, allowFuzzy: false }
    );
    // A name 2+ rostered players share (a bare "McCaffrey") that this game's
    // own box score didn't settle: never pick one, and say why it's stuck.
    if (rosterHit.status === "many") {
      return fail(
        '"' +
          playerName +
          '" matches more than one rostered player (' +
          rosterHit.items.map((r) => r.playerName + ", " + r.team + " " + r.position).join("; ") +
          ") and this game's box score doesn't settle which - grade it manually"
      );
    }
    if (rosterHit.status !== "one" || !rosterHit.item.externalPlayerId) return notFound();
    const rp = rosterHit.item;

    const inBox = index.players.find((p) => p.espnPlayerId === rp.externalPlayerId);
    if (inBox) {
      // The roster tied the typed name to exactly this ESPN id, and that id is
      // in this game's box score - in ANY group. That proves he played, so a
      // missing row in this market's group is a real 0 (below), never a
      // "couldn't find". This is the skill player whose only line is a kick
      // return, a fumble or a special-teams tackle (a blocking TE with zero
      // catches but one coverage tackle): he's not in the offense pool the
      // name match above searched, and he used to fall through to the manual
      // queue here. No defender can reach this branch - the cached roster is
      // QB/RB/WR/TE only, and the passing markets search its QBs alone.
      player = inBox;
    } else {
      if (!index.teams.includes(rp.team) || !index.explicitlyFinal || !index.isComplete) return notFound();
      return { ok: false, resolution: { outcome: "PUSH" } };
    }
  }

  return {
    ok: true,
    player,
    stats: {
      passing: rowFor(extractPasserRows(eventId, data), player),
      rushing: rowFor(extractRushingRows(eventId, data), player),
      receiving: rowFor(extractReceivingRows(eventId, data), player),
    },
  };
}

// NFL touchdown-prop grading - a different shape than resolveOutcome above
// (async and reads player-level box-score data instead of GameResult's team
// scores), so it's a separate path rather than a new case inside gradePick/
// resolveOutcome. Anytime-TD resolves WIN/LOSS, or PUSH only for a verified
// did-not-play (see locateNflPlayer); otherwise unresolved (stays PENDING for
// manual review). The single source of truth for both the actual grading
// (gradeTouchdownProp below) and the triage page's reason text
// (getPendingPicksForUser, picks.ts) - both call this, neither re-implements
// the parsing/matching steps.
export async function resolveTouchdownProp(
  pick: { betDetail: string | null; homeTeam: string; awayTeam: string },
  eventId: string,
  sportName: string,
  deps: NflPropDeps = {},
  // The pick's stored propMarket, when the caller has it (resolvePlayerProp does). It keeps a count pick
  // and an anytime pick from ever being graded as each other - see the two checks below.
  storedMarket: PropMarket | null = null
): Promise<TouchdownPropResolution> {
  // The box-score reads below hit ESPN's football/nfl summary endpoint
  // specifically - there's no per-sport dispatch here the way getEspnScores
  // has for live scores, so calling it with an eventId sourced from any other
  // sport's GameResult would hit the wrong endpoint entirely (NFL summary
  // data for a numeric ID that actually identifies some other sport's game).
  // Gated here, first, before any of the NFL-specific team-nickname stripping
  // below even runs - the whole rest of this function assumes NFL.
  if (sportName !== "NFL") {
    // Not "...yet" - player-prop grading is NFL-only by design (it reads
    // ESPN's NFL box-score endpoint), not a roadmap gap. A non-NFL
    // player-prop pick needs manual grading.
    return { outcome: null, reason: "player-prop grading is NFL-only; this " + sportName + " pick needs manual grading" };
  }

  const parsed = pick.betDetail ? parseTouchdownProp(pick.betDetail) : null;
  if (!parsed) {
    return { outcome: null, reason: "this bet text isn't a recognized touchdown prop" };
  }

  // Text parseTouchdownProp recognizes as a TD prop but can't read (a count
  // with no usable threshold) - decline before any box-score fetch, so it can
  // never be silently graded as the anytime-TD market it isn't.
  if (parsed.unsupported) {
    return { outcome: null, reason: parsed.unsupported };
  }

  // The stored market and the text must agree on anytime-vs-count. A row stored TD whose text is a count
  // bet (the one "2+ touchdowns" pick imported before TD_COUNT existed) would otherwise be graded - and
  // recorded - as an anytime-TD pick; one stored TD_COUNT with no threshold in its text would be graded
  // as anytime. Either way: manual, with the reason.
  if (storedMarket === "TD" && parsed.count) {
    return { outcome: null, reason: "this pick is stored as an anytime-TD bet but its text is a touchdown-count bet - needs manual grading" };
  }
  if (storedMarket === "TD_COUNT" && !parsed.count) {
    return { outcome: null, reason: "couldn't find a touchdown-count line (2+ / Over / Under) in this bet text" };
  }

  // Strip a leading/trailing team nickname if the capper included one - see
  // stripTeamNamesFromPlayerName (parse-catalog.ts), shared with
  // resolvePropOdds's caller (bulk-picks.ts) for the same reason.
  const playerName = stripTeamNamesFromPlayerName(parsed.playerName, [pick.homeTeam, pick.awayTeam], "NFL");
  if (!playerName) {
    return { outcome: null, reason: "couldn't identify a player name in the bet text" };
  }

  // First-TD scorer: graded from the game's scoring plays, never from the
  // box-score TD count below (see resolveFirstTouchdown).
  if (parsed.firstTd) return resolveFirstTouchdown(pick.betDetail ?? "", playerName, eventId, deps);

  const located = await locateNflPlayer(playerName, eventId, "all", deps);
  if (!located.ok) return located.resolution;

  // A player with a stat line in only one of rushing/receiving has a real 0
  // TDs in the other.
  const rushTds = located.stats.rushing?.touchdowns ?? 0;
  const recTds = located.stats.receiving?.touchdowns ?? 0;
  const tds = parsed.propType === "RUSHING" ? rushTds : parsed.propType === "RECEIVING" ? recTds : rushTds + recTds;

  // TD count ("2+", "3+", "Over/Under x"): rushing + receiving TDs against the threshold. "N+" is OVER
  // N - 0.5, so it can never push; a whole-number Over/Under line pushes on equal (gradeAgainstLine).
  // Return, defensive and passing TDs are not counted - the same columns anytime-TD has always read.
  if (parsed.count) return { outcome: gradeAgainstLine(tds, parsed.count.line, parsed.count.direction) };

  return { outcome: tds > 0 ? "WIN" : "LOSS" };
}

// "<player> first TD scorer": WIN when the pick's player scored the game's
// first touchdown, LOSS when someone else did - defensive and special-teams
// touchdowns included, overtime included (ESPN lists OT scores last) - and
// LOSS when the game ended with no touchdown at all (the market's "no
// touchdown scorer" side won). PUSH only when the player didn't play, the same
// verified did-not-play rule as anytime-TD (locateNflPlayer), which is how
// books void a first-TD bet on an inactive player.
//
// Reads the one ESPN summary the box-score props already fetch (same URL,
// same 1-hour cache): the pick's player is found in its box score exactly as
// anytime-TD finds them, the scorer comes from its scoringPlays
// (nfl-first-td.ts). Stays PENDING, with the reason, when the scoring plays
// aren't there, the scorer can't be read or matched to one player, or the
// pick's own player can't be (an ambiguous name is never guessed).
async function resolveFirstTouchdown(
  betDetail: string,
  playerName: string,
  eventId: string,
  deps: NflPropDeps
): Promise<TouchdownPropResolution> {
  // "first TD of the 2nd half" / "1H first TD" is a different market.
  if (betScope(betDetail, "NFL") !== "FULL_GAME") {
    return { outcome: null, reason: "a first-touchdown bet scoped to a half or quarter isn't graded automatically - needs manual grading" };
  }

  const data = await (deps.fetchSummary ?? fetchNflSummary)(eventId);
  const index = data ? indexNflBoxScore(data) : null;
  if (!data || !index) return { outcome: null, reason: "the box score isn't available yet for this game" };
  if (!index.isFinal) return { outcome: null, reason: "the box score isn't final yet for this game" };

  // Same player lookup (and did-not-play PUSH) as anytime-TD, on the summary
  // already in hand - no second fetch.
  const located = await locateNflPlayer(playerName, eventId, "all", { ...deps, fetchSummary: async () => data });
  if (!located.ok) return located.resolution;
  const picked = located.player;

  const first = readFirstTouchdown(data);
  if (first.kind === "unavailable") {
    return { outcome: null, reason: "this game's scoring plays aren't available yet, so the first touchdown can't be read" };
  }
  if (first.kind === "none") {
    // Only on an explicit final: a touchdown can't still be coming.
    if (!index.explicitlyFinal) return { outcome: null, reason: "the box score isn't final yet for this game" };
    return { outcome: "LOSS" };
  }
  if (first.kind === "unreadable") {
    return { outcome: null, reason: 'couldn\'t read who scored the first touchdown from ESPN\'s play "' + first.text.slice(0, 120) + '"' };
  }

  // The scorer, among the scoring team's players in the same box score.
  const play = first.play;
  const teamPool = play.teamName && index.teams.includes(play.teamName) ? index.players.filter((p) => p.team === play.teamName) : index.players;
  const scorer = matchNflPlayerName(play.scorerName, teamPool, (p) => p.playerName, (p) => p.espnPlayerId);
  if (scorer.status === "many") {
    return { outcome: null, reason: 'the first touchdown\'s scorer "' + play.scorerName + '" matches more than one player in this game\'s box score' };
  }
  if (scorer.status === "one") {
    const s = scorer.item;
    const same = s.espnPlayerId && picked.espnPlayerId ? s.espnPlayerId === picked.espnPlayerId : s.playerName === picked.playerName && s.team === picked.team;
    return { outcome: same ? "WIN" : "LOSS" };
  }
  // The scorer has no box-score row (rare). Decide on the names alone, and only
  // when they settle it: the same name is a WIN, a different surname a LOSS.
  const key = (n: string) => normalizeName(stripNameSuffix(n));
  const surname = (n: string) => normalizeName(stripNameSuffix(n).split(/\s+/).pop() ?? "");
  if (key(play.scorerName) === key(picked.playerName)) return { outcome: "WIN" };
  if (surname(play.scorerName) !== surname(picked.playerName)) return { outcome: "LOSS" };
  return { outcome: null, reason: 'couldn\'t tell whether the first touchdown\'s scorer "' + play.scorerName + '" is ' + picked.playerName };
}

export async function gradeTouchdownProp(
  pick: { betDetail: string | null; homeTeam: string; awayTeam: string },
  eventId: string,
  sportName: string,
  deps: NflPropDeps = {}
): Promise<GradeOutcome> {
  return (await resolveTouchdownProp(pick, eventId, sportName, deps)).outcome;
}

type PlayerPropPick = {
  playerName: string | null;
  propMarket: PropMarket | null;
  betDetail: string | null;
  homeTeam: string;
  awayTeam: string;
  period?: string | null;
};

// Which of the 5 markets (TD, or one of the 4 new structured ones) a
// PLAYER_PROP pick is about - structured-with-fallback, the same pattern
// pickCategory (stats.ts) already uses for this exact propMarket/betDetail
// pair: propMarket, when set (every pick imported since #73), is trusted
// directly; when null (every row predating that PR, and any manually-
// entered PLAYER_PROP pick, which never runs through parsePlayerProp at
// import) it's re-derived from betDetail via the same shared parser import
// time itself uses. Returns null only when neither source identifies any of
// the 5 known markets at all (malformed/manual text) - resolvePlayerProp
// below treats that the same as a TD prop that failed to parse, matching
// this app's PLAYER_PROP behavior before this PR existed.
function resolvedPropMarket(pick: PlayerPropPick): PlayerPropMarket | null {
  return (pick.propMarket as PlayerPropMarket | null) ?? parsePlayerProp(pick.betDetail ?? "")?.propMarket ?? null;
}

// Same structured-with-fallback split, for the player's name.
function resolvedPlayerName(pick: PlayerPropPick): string | null {
  return pick.playerName ?? parsePlayerProp(pick.betDetail ?? "")?.playerName ?? null;
}

// WIN/LOSS/PUSH for a real stat value against a pick's line/direction. PUSH
// is only reachable when the line is a whole number: real sportsbook
// player-prop lines are almost always posted as X.5 specifically to prevent
// a push, but Pick.betDetail is free text a capper typed by hand, so a
// whole-number line ("Over 46 Rushing Yards") is possible and does need to
// push when the actual stat lands exactly on it. No separate "is this a
// .5 line" branch is needed to make that safe: every stat this file compares
// here (yards, receptions) is always a whole number, so it can never equal a
// genuine X.5 line in the first place - confirmed by inspection of
// PasserRow/RushingRow/ReceivingRow (nfl-passer-rows.ts,
// nfl-rushing-receiving-rows.ts), which store passingYards/rushingYards/
// receivingYards/receptions as integers. RUSH_REC_YDS/PASS_RUSH_YDS actual
// values are a sum of two of these integers, still always a whole number, so
// the same reasoning holds without a separate check. PASS_TDS (a TD count) is
// an integer too: o0.5/o1.5 can never push, a whole-number line ("over 2")
// pushes on equal. Same for the attempts / completions / interceptions counts.
function gradeAgainstLine(actual: number, line: number, direction: "OVER" | "UNDER"): "WIN" | "LOSS" | "PUSH" {
  if (actual === line) return "PUSH";
  return actual > line === (direction === "OVER") ? "WIN" : "LOSS";
}

export type PlayerPropResolution =
  | { outcome: "WIN" | "LOSS" | "PUSH" }
  | { outcome: null; reason: string };

type YardageOrReceptionsMarket = Exclude<PlayerPropMarket, "TD" | "TD_COUNT">;

// Passing/rushing/receiving-yardage and receptions prop grading. Same
// "matched the game fine, but couldn't confidently grade the bet itself"
// null+reason shape resolveTouchdownProp uses, but its own resolution type
// (PlayerPropResolution, not TouchdownPropResolution) since these markets -
// unlike anytime-TD - have a real, if rare, PUSH outcome (see
// gradeAgainstLine above).
async function resolveYardageOrReceptionsProp(
  pick: PlayerPropPick,
  eventId: string,
  sportName: string,
  market: YardageOrReceptionsMarket,
  deps: NflPropDeps
): Promise<PlayerPropResolution> {
  // Same NFL-only gate resolveTouchdownProp uses and for the same reason:
  // these markets are graded from ESPN's NFL box-score endpoint specifically.
  if (sportName !== "NFL") {
    return { outcome: null, reason: "player-prop grading is NFL-only; this " + sportName + " pick needs manual grading" };
  }

  const lineInfo = parsePlayerPropLine(pick.betDetail ?? "");
  if (!lineInfo) {
    return { outcome: null, reason: "couldn't find an Over/Under line in this bet text" };
  }

  const rawName = resolvedPlayerName(pick);
  const playerName = rawName ? stripTeamNamesFromPlayerName(rawName, [pick.homeTeam, pick.awayTeam], "NFL") : "";
  if (!playerName) {
    return { outcome: null, reason: "couldn't identify a player name in the bet text" };
  }

  // Passing TDs / attempts / completions / interceptions are QB-only markets: names match the players
  // with a passing row, so a WR sharing the QB's surname can never collide.
  const located = await locateNflPlayer(playerName, eventId, isQbOnlyPropMarket(market) ? "passers" : "offense", deps);
  if (!located.ok) return located.resolution;

  // A player present in the box score but with no row in this market's stat
  // group has a real 0 there (a QB with zero carries, an RB who rushed but
  // caught nothing, a receiver with no carries) - never a "couldn't find".
  // Same rule PASS_RUSH_YDS/RUSH_REC_YDS have always applied to their two halves.
  const { passing, rushing, receiving } = located.stats;
  const passYds = passing?.passingYards ?? 0;
  const rushYds = rushing?.rushingYards ?? 0;
  const recYds = receiving?.receivingYards ?? 0;
  const actual =
    market === "PASS_YDS"
      ? passYds
      : market === "PASS_RUSH_YDS"
        ? passYds + rushYds
        : market === "RUSH_YDS"
          ? rushYds
          : market === "REC_YDS"
            ? recYds
            : market === "RECEPTIONS"
              ? (receiving?.receptions ?? 0)
              : market === "PASS_TDS"
                ? (passing?.touchdowns ?? 0)
                : market === "PASS_ATTEMPTS"
                  ? (passing?.attempts ?? 0)
                  : market === "PASS_COMPLETIONS"
                    ? (passing?.completions ?? 0)
                    : market === "PASS_INTERCEPTIONS"
                      ? (passing?.interceptions ?? 0)
                      : market === "RUSH_ATTEMPTS"
                        ? (rushing?.carries ?? 0)
                        : rushYds + recYds; // RUSH_REC_YDS

  return { outcome: gradeAgainstLine(actual, lineInfo.line, lineInfo.direction) };
}

// The single dispatcher for every PLAYER_PROP pick, structured or legacy -
// the source of truth for both the real grader (gradePlayerProp below, used
// by gradePickPool/regradeFuzzyPool) and the pending-picks triage view
// (picks.ts's getPendingPicksForUser), same dual-purpose role
// resolveTouchdownProp itself used to play alone before
// the 4 structured markets existed. TD routes to
// resolveTouchdownProp completely unchanged, including when no market can be
// determined at all - that falls through to resolveTouchdownProp's own "not
// a recognized touchdown prop" text, exactly matching this app's PLAYER_PROP
// behavior before this PR existed (a malformed/manual PLAYER_PROP pick with
// no recognizable market already only ever got that message).
export async function resolvePlayerProp(
  pick: PlayerPropPick,
  eventId: string,
  sportName: string,
  deps: NflPropDeps = {}
): Promise<PlayerPropResolution> {
  // NHL props are graded from ESPN's NHL summary (nhl-prop-grading.ts). Every
  // sport without its own grader here - including NFL - falls through to the
  // untouched NFL path below, which still declines non-NFL sports with its
  // existing "NFL-only" reason.
  if (sportName === "NHL") return gradeNhlPlayerProp(pick, eventId);
  // MLB props are graded from the MLB Stats API box score (mlb-prop-grading.ts); eventId is the gamePk.
  if (sportName === "MLB") return gradeMlbPlayerProp(pick, eventId);
  // NBA props are graded from ESPN's NBA summary (nba-prop-grading.ts). POINTS and ASSISTS are
  // enum values the NHL shares, so the pick's sport - never its market - picks the grader.
  if (sportName === "NBA") return gradeNbaPlayerProp(pick, eventId);

  const market = resolvedPropMarket(pick);
  if (market === null || market === "TD" || market === "TD_COUNT") {
    return resolveTouchdownProp(pick, eventId, sportName, deps, pick.propMarket);
  }
  return resolveYardageOrReceptionsProp(pick, eventId, sportName, market, deps);
}

export async function gradePlayerProp(pick: PlayerPropPick, eventId: string, sportName: string): Promise<GradeOutcome> {
  return (await resolvePlayerProp(pick, eventId, sportName)).outcome;
}

// The columns the grading pass reads from a pick - exactly the ones
// gradePickPool and everything it calls (matchGameResult, resolveOutcome,
// resolvePlayerProp, the failure reasons) take, traced through their parameter
// types. The candidate reads select these instead of every column.
export const GRADING_PICK_SELECT = {
  id: true,
  userId: true,
  gameTime: true,
  homeTeam: true,
  awayTeam: true,
  betDetail: true,
  betType: true,
  period: true,
  line: true,
  pickedSide: true,
  gameNumber: true,
  propMarket: true,
  playerName: true,
} satisfies Prisma.PickSelect;

export type GradingPick = Prisma.PickGetPayload<{ select: typeof GRADING_PICK_SELECT }>;

// Which PENDING picks the grading pass looks at this run, on top of the sport
// / user each caller adds:
//   - a game inside the regrade lookback that has started, or starts within
//     MAX_GAME_TIME_DRIFT_MS (the same gate page grading applies) - a pick for a game days away can't have
//     a final yet, and used to be read, matched and written up as a miss on
//     every 15-minute run until it did;
//   - not inside a retry backoff (see gradeRetryDelaySeconds): no failure row,
//     or one whose nextAttemptAt has passed (NULL = due, for rows written
//     before the column existed).
// betType not MLP: an MLP pick (lib/mlp.ts) has no game of its own - its legs are graded by the leg pass
// (parlay-grading.ts gradeLegPool), which settles the pick.
//
// SQL over `picks p`, not a Prisma where: Prisma expands the relation filter
// "no failure row OR a due one" into two LEFT JOINs of pick_grade_failures.
// Here the backoff is one NOT EXISTS probe on its primary key, with the same
// meaning - a pick is left out only when its failure row has a nextAttemptAt
// still ahead (a NULL nextAttemptAt is never > now, so it stays due).
// Timestamps go in as UTC wall time (the columns are timestamp without zone).
const utc = (d: Date) => Prisma.sql`${d.toISOString()}::timestamp`;
export function dueCandidateSql(now: Date = new Date()): Prisma.Sql {
  return Prisma.sql`p.status = 'PENDING'
      AND p."gameTime" >= ${utc(regradeLookbackCutoff(now))}
      AND p."gameTime" <= ${utc(new Date(now.getTime() + MAX_GAME_TIME_DRIFT_MS))}
      AND p."betType" <> 'MLP'
      AND NOT EXISTS (SELECT 1 FROM pick_grade_failures f WHERE f."pickId" = p.id AND f."nextAttemptAt" > ${utc(now)})`;
}

// ---- Finals-first gate (the cron's pending read) ----
// Most due picks are for games with no final yet; reading them every 15
// minutes only to miss was most of this read's rows. The gate keeps a pick
// only when a stored final could be its game, or when it is old enough that its
// miss has to be recorded (GRADE_NO_MATCH_AFTER_MS - so failure rows are
// written exactly as before). A full ungated sweep every few hours
// (grading-run.ts) is the safety net.
//
// The gate must stay a SUPERSET of matchGameResult: every (pick, final) the
// matcher accepts must pass it (finals-first-gate-acceptance-test.ts). It
// mirrors matchGameResult's two paths - exact team names, or both of the
// final's nicknames in the pick's text - within the same +-6 h
// (MAX_GAME_TIME_DRIFT_MS). The matcher's further conditions (gameNumber,
// teamOrientation, scoreless MLB/NHL rows) only narrow, so they stay out.
//
// teamNickname() in SQL: the last run of non-whitespace, lowercased. The class
// is JavaScript's \s spelled out - Postgres's own \s misses the no-break
// spaces, which would make its nickname longer than the matcher's.
// Written as code points (single, or [from, to]) and sent as escapes, so no
// invisible character sits in this file or in the statement.
const JS_SPACE_CODES: (number | [number, number])[] = [
  [0x9, 0xd], 0x20, 0xa0, 0x1680, [0x2000, 0x200a], 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
];
const sqlEscape = (code: number) => "\\" + "u" + code.toString(16).padStart(4, "0");
const JS_SPACE = JS_SPACE_CODES.map((c) => (Array.isArray(c) ? sqlEscape(c[0]) + "-" + sqlEscape(c[1]) : sqlEscape(c))).join("");
const LAST_WORD = Prisma.raw(`E'([^${JS_SPACE}]+)[${JS_SPACE}]*$'`);
const nicknameSql = (column: Prisma.Sql) => Prisma.sql`lower(coalesce(substring(${column} from ${LAST_WORD}), ''))`;
const SEARCH_TEXT = Prisma.sql`lower(coalesce(p."betDetail", '') || ' ' || p."homeTeam" || ' ' || p."awayTeam")`;

// Whether `p` has a stored final that matchGameResult could match it to.
// Served by game_results' (sportKey, gameDate) index.
export function matchingFinalSql(sportKey: string): Prisma.Sql {
  return Prisma.sql`EXISTS (SELECT 1 FROM game_results r WHERE r."sportKey" = ${sportKey}
        AND r."gameDate" BETWEEN p."gameTime" - interval '6 hours' AND p."gameTime" + interval '6 hours'
        AND ((r."homeTeam" = p."homeTeam" AND r."awayTeam" = p."awayTeam")
          OR (strpos(${SEARCH_TEXT}, ${nicknameSql(Prisma.sql`r."homeTeam"`)}) > 0
              AND strpos(${SEARCH_TEXT}, ${nicknameSql(Prisma.sql`r."awayTeam"`)}) > 0)))`;
}

export function finalsFirstSql(sportKey: string, now: Date): Prisma.Sql {
  return Prisma.sql`(${matchingFinalSql(sportKey)}
      OR p."gameTime" <= ${utc(new Date(now.getTime() - GRADE_NO_MATCH_AFTER_MS))})`;
}

// The due PENDING picks matching `scope` (a condition on `p`), with exactly the
// GRADING_PICK_SELECT columns (enums as text, as Prisma returns them).
// finalsFirst: a sport key turns the gate above on (the cron, outside its
// sweeps); left out, every due pick is read (sweeps and page-load grading).
// limit set: oldest gameTime first, at most `limit` rows. The statements are
// exported for db-monitor-fixtures.ts; the read for
// grading-failures-backoff-acceptance-test.ts.
const gateClause = (finalsFirst: string | undefined, now: Date) =>
  finalsFirst === undefined ? Prisma.empty : Prisma.sql` AND ${finalsFirstSql(finalsFirst, now)}`;
export function dueCandidateReadSql(scope: Prisma.Sql, now: Date, limit?: number, finalsFirst?: string): Prisma.Sql {
  return Prisma.sql`
    SELECT p.id, p."userId", p."gameTime", p."homeTeam", p."awayTeam", p."betDetail", p."betType"::text AS "betType",
           p.period::text AS period, p.line, p."pickedSide"::text AS "pickedSide", p."gameNumber",
           p."propMarket"::text AS "propMarket", p."playerName"
    FROM picks p
    WHERE ${scope} AND ${dueCandidateSql(now)}${gateClause(finalsFirst, now)}
    ${limit === undefined ? Prisma.empty : Prisma.sql`ORDER BY p."gameTime" ASC LIMIT ${limit}`}
  `;
}
export function dueCandidateCountSql(scope: Prisma.Sql, now: Date, finalsFirst?: string): Prisma.Sql {
  return Prisma.sql`SELECT count(*)::int AS n FROM picks p WHERE ${scope} AND ${dueCandidateSql(now)}${gateClause(finalsFirst, now)}`;
}
export async function readDueCandidatePicks(scope: Prisma.Sql, now: Date, limit?: number, finalsFirst?: string): Promise<GradingPick[]> {
  return prisma.$queryRaw<GradingPick[]>(dueCandidateReadSql(scope, now, limit, finalsFirst));
}

// Per-user counterpart of gradeAllPendingPicks, run opportunistically when a
// user loads /picks or /live/[gameId]. Same one-pool-plus-chunked-writes path
// (gradePickPool) - not a per-pick query loop.
export async function gradePendingPicks(
  userId: string,
  sportName: string,
  sportKey: string
): Promise<{ graded: number; notMatched: number }> {
  const sportId = await getSportIdByName(sportName);
  if (!sportId) return { graded: 0, notMatched: 0 };
  const pendingPicks = await readDueCandidatePicks(Prisma.sql`p."userId" = ${userId} AND p."sportId" = ${sportId}`, new Date());
  const { graded, notMatched } = await gradePickPool(pendingPicks, sportKey, sportName);
  return { graded, notMatched };
}

// A fuzzy match is the best information available at grading time, but it's still a
// guess scoped to "this team, roughly this date" rather than a confirmed same-game
// match. Once a real exact-team-name GameResult shows up for the game, re-grade
// against that instead - this is what let the Tigers/Giants mis-grades go
// undetected: they were graded fuzzy, then never looked at again even after the
// correct game result was persisted. Only picks currently flagged fuzzy are
// checked - exact matches are already the highest-confidence result there is, and
// manually-graded picks (gradedViaFuzzyMatch null) are intentionally never touched.
export async function regradeFuzzyMatchedPicks(
  userId: string,
  sportName: string,
  sportKey: string
): Promise<{ checked: number; upgraded: number }> {
  const fuzzyGraded = await prisma.pick.findMany({
    where: {
      userId,
      sport: { name: sportName },
      status: { in: ["WIN", "LOSS", "PUSH"] },
      gradedViaFuzzyMatch: true,
      gameTime: { gte: regradeLookbackCutoff() },
    },
    orderBy: { gameTime: "desc" },
    take: REGRADE_MAX_ROWS,
  });
  const { checked, upgraded } = await regradeFuzzyPool(fuzzyGraded, sportKey, sportName);
  return { checked, upgraded };
}

// Concurrency cap for the bulk write passes below - bounds how many
// simultaneous pick.update calls hit the DB per chunk. Not tuned against a
// measured ceiling, just a conservative middle ground between "one at a time"
// and "however many happen to be pending."
const BULK_GRADE_CONCURRENCY = 50;

// ---- Regrade-job bounds (see regradeFuzzyMatchedPicks /
// regradeAllFuzzyMatchedPicks / regradeAllFuzzyMatchedLegs) ----
//
// The regrade pass only exists to upgrade a fuzzy-matched grade to an exact
// one once a better GameResult row appears. Exact rows are persisted by
// persistFinalScores, which the grade-picks cron runs every 15 minutes (plus the
// daily refresh-scores cron and the throttled page-load path) - so the correct
// exact result for a finished game almost always lands within 24-48h. A pick
// still fuzzy after two weeks either already got upgraded on an earlier pass
// or never will (a team-name mismatch that won't resolve), so re-scanning it
// every 15 minutes forever is pure waste and, unbounded, eventually blows the
// grade-picks function's time limit.
//
// 14 days (not 3/7): comfortably covers weather postponements, a multi-day
// cron/deploy outage, and a stale catalog imported last week, while capping
// every run's scan at ~2 weeks of one sport's fuzzy picks regardless of total
// history. REGRADE_MAX_ROWS is a hard per-run ceiling so a burst can't blow
// the time limit either - leftovers are picked up on the next run. Both are
// env-overridable: each regrade logs checked/upgraded, so if a genuine
// late upgrade ever shows up in the logs, bump REGRADE_LOOKBACK_DAYS without
// a deploy.
export const REGRADE_LOOKBACK_DAYS = clampPositiveInt(process.env.REGRADE_LOOKBACK_DAYS, 14);
export const REGRADE_MAX_ROWS = clampPositiveInt(process.env.REGRADE_MAX_ROWS, 2000);

function clampPositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

// The earliest gameTime a regrade pass will look back to.
export function regradeLookbackCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - REGRADE_LOOKBACK_DAYS * 86400000);
}

// ---- Shared grading passes ----
// The cron (all users) and page-load (one user) paths both funnel into these,
// so match-and-write has exactly one implementation - no parallel logic to
// drift. Each caller runs its own query for the pick set (by sportId for the
// cron, by userId for the page), then hands the rows here. The GameResult
// candidate pool is fetched once for the whole set (window = oldest gameTime
// - 2d .. newest + 2d, the same window findMatchingGameResult applies per
// pick), matched in memory via the pure matchGameResult, and writes go out in
// BULK_GRADE_CONCURRENCY-sized concurrent chunks - never one await per pick.
// changedUserIds is returned so the grade-picks cron can hand every pass's set
// to invalidateGradedUserCaches (below) once per run. The page-load path
// (gradeDuePicksAction -> gradeUserPagePicks) runs in a Server Action, after
// paint, and busts the viewer's own tags there when it graded anything.

// Cache-invalidation hook for a grading run. Takes the changedUserIds of every
// pass in the run (all sports, pick and leg passes alike), and busts
// picks:<u> + dashboard:<u> ONCE per distinct user - never per pick, never per
// sport. Only users whose stored pick rows actually changed are in those sets,
// so no other user's entries are touched. Returns the union (the run's
// invalidatedUsers). A no-op outside a Next route context (scripts, tsx tests).
export function invalidateGradedUserCaches(changedUserIdSets: Iterable<Iterable<string>>): Set<string> {
  const users = new Set<string>();
  for (const set of changedUserIdSets) for (const u of set) users.add(u);
  revalidateUserPickCaches(users);
  return users;
}

// Exactly the GameResult columns matchGameResult/resolveOutcome/gradePlayerProp
// read for a pick or leg in this pool-based path (see GradableGameResult above
// and matchGameResult's own field use: gameDate/homeTeam/awayTeam). externalId
// is the one field neither of those needs directly - it's read separately, as
// result.game.externalId, to pass as the eventId for PLAYER_PROP grading
// (gradePlayerProp/gradeTouchdownProp fetch their own box-score data by id;
// they never receive the GameResult row itself). Deliberately excludes the
// Game-Pulse-only JSON blobs (inningsJson/quartersJson/scoringPlaysJson) and
// turnover/isPreseason/ledger fields - confirmed by tracing every consumer
// reachable from gradePickPool/regradeFuzzyPool that none of this file's
// grading logic ever reads them; they're written by persistFinalScores and
// read only by the separate Game Pulse / team-tendencies queries.
//
// linescoreJson (the per-quarter / per-period array) is not in the pool read
// either: only segmentScore reads it, for a pick whose period isn't FULL_GAME,
// so CandidatePool.loadLinescores fetches it by id for just those matched games
// (it was ~55% of the pool's bytes, for picks that are nearly all full-game).
export const CANDIDATE_GAME_RESULT_SELECT = {
  // id + createdAt: which final a pick that still can't be graded matched, and
  // when the feed first showed it final (pick_grade_failures, admin Grading tab).
  id: true,
  createdAt: true,
  gameDate: true,
  homeTeam: true,
  awayTeam: true,
  externalId: true,
  homeScore: true,
  awayScore: true,
  firstFiveHomeScore: true,
  firstFiveAwayScore: true,
  firstInningHomeScore: true,
  firstInningAwayScore: true,
  gameNumber: true,
} satisfies Prisma.GameResultSelect;

// A pool row: the selected columns, the pool's sport (withSportKey's stamp, so
// resolveOutcome's NCAAB guard sees it) and linescoreJson - null until
// loadLinescores fills it in for a game whose pick needs a period score.
export type CandidateGameResult = Prisma.GameResultGetPayload<{ select: typeof CANDIDATE_GAME_RESULT_SELECT }> & {
  sportKey: string;
  linescoreJson: GameResult["linescoreJson"];
};

// One sport's candidate finals for a set of picks/legs: what every grading pass
// matches against. The grade-picks cron reads it ONCE per sport per run and
// shares it across its four passes (grading-run.ts).
export type CandidatePool = {
  sportKey: string;
  rows: CandidateGameResult[];
  // Fills linescoreJson in on these rows (pool rows, mutated in place) with one
  // by-id read for those not loaded yet; no read when all are.
  loadLinescores(rows: CandidateGameResult[]): Promise<void>;
};

// The pool's read: every final within MAX_GAME_TIME_DRIFT_MS (6 h) of some
// pick's game time - merged windows, inclusive at both ends like withinDrift.
// That is exactly the set matchGameResult can return a game from: it accepts
// an exact or fuzzy candidate only within the drift of the pick's own time, so
// no row outside these windows can ever be matched. The old read spanned the
// oldest pick - 2 days to the newest + 2 days, so one stale pick dragged in
// every final in between. null when there are no times (no read at all).
export function candidatePoolWhere(sportKey: string, times: number[]): Prisma.GameResultWhereInput | null {
  const windows = mergedTimeWindows(times, MAX_GAME_TIME_DRIFT_MS);
  if (windows.length === 0) return null;
  return { sportKey, OR: windows.map((w) => ({ gameDate: { gte: new Date(w.start), lte: new Date(w.end) } })) };
}

export async function loadCandidatePool(sportKey: string, times: number[]): Promise<CandidatePool> {
  const where = candidatePoolWhere(sportKey, times);
  const rows: CandidateGameResult[] = where
    ? (await prisma.gameResult.findMany({ where, select: CANDIDATE_GAME_RESULT_SELECT })).map((r) => ({
        ...r,
        sportKey,
        linescoreJson: null,
      }))
    : [];
  const loaded = new Set<string>();
  return {
    sportKey,
    rows,
    async loadLinescores(want) {
      const ids = Array.from(new Set(want.map((r) => r.id))).filter((id) => !loaded.has(id));
      if (ids.length === 0) return;
      const found = await prisma.gameResult.findMany({ where: { id: { in: ids } }, select: { id: true, linescoreJson: true } });
      const byId = new Map(found.map((f) => [f.id, f.linescoreJson]));
      for (const row of rows) if (byId.has(row.id)) row.linescoreJson = byId.get(row.id) ?? null;
      for (const row of want) if (byId.has(row.id)) row.linescoreJson = byId.get(row.id) ?? null;
      for (const id of ids) loaded.add(id);
    },
  };
}

// Whether resolveOutcome can read this pick's linescoreJson: segmentScore is
// its only reader, and FULL_GAME never gets there through it (halves read the
// firstFive columns; quarters, periods and REGULATION read the linescore). Any
// other period counts, a superset that costs a few extra by-id rows at most.
export function readsLinescore(pick: { period: string }): boolean {
  return pick.period !== "FULL_GAME";
}

// Matches every item against the pool (pure, in memory), then loads
// linescoreJson for the matched games whose item reads a period score - in one
// statement. `exactOnly`: the fuzzy-regrade passes only ever resolve an exact
// match, so a fuzzy one needs no linescore.
export async function matchAgainstPool<P extends { gameTime: Date; homeTeam: string; awayTeam: string; betDetail: string | null; gameNumber?: number | null; period: string }>(
  items: P[],
  pool: CandidatePool,
  opts: { exactOnly?: boolean } = {}
): Promise<Map<P, GameMatch<CandidateGameResult> | null>> {
  const out = new Map<P, GameMatch<CandidateGameResult> | null>();
  const needLinescore: CandidateGameResult[] = [];
  for (const item of items) {
    const m = matchGameResult(pool.rows, item, pool.sportKey);
    out.set(item, m);
    if (m && readsLinescore(item) && (!opts.exactOnly || m.matchType === "exact")) needLinescore.push(m.game);
  }
  await pool.loadLinescores(needLinescore);
  return out;
}

// How many finals sit within this pick's own matching window (+-6 h, the drift
// matchGameResult allows) - the number a no-match reason reports.
export function candidatesNearPick(candidates: { gameDate: Date }[], pick: { gameTime: Date }): number {
  return withinDrift(candidates, pick.gameTime).length;
}

async function inChunks<T>(items: T[], fn: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += BULK_GRADE_CONCURRENCY) {
    await Promise.all(items.slice(i, i + BULK_GRADE_CONCURRENCY).map(fn));
  }
}

// Exported for grading-idempotency-acceptance-test.ts (the conditional-write
// behavior). Not a public API - gradeAllPendingPicks / gradePendingPicks are.
export async function gradePickPool(
  picks: GradingPick[],
  sportKey: string,
  sportName: string,
  // The cron passes the sport's shared pool (grading-run.ts); other callers
  // (page-load grading, tests) get one read for these picks alone.
  sharedPool?: CandidatePool
  // gradedIds: the picks this pass moved out of PENDING (their grade failures are cleared below).
): Promise<{ graded: number; notMatched: number; changedUserIds: Set<string>; gradedIds: string[] }> {
  const changedUserIds = new Set<string>();
  if (picks.length === 0) return { graded: 0, notMatched: 0, changedUserIds, gradedIds: [] };

  const pool = sharedPool ?? (await loadCandidatePool(sportKey, picks.map((p) => p.gameTime.getTime())));
  const matches = await matchAgainstPool(picks, pool);
  let graded = 0;
  let notMatched = 0;
  // Every miss with its reason, recorded once at the end (recordGradeFailures).
  const failures: GradeFailure[] = [];
  // Picks this pass graded, whose failure rows (if any) are dropped at the end.
  const gradedIds: string[] = [];
  const nowMs = Date.now();

  await inChunks(picks, async (pick) => {
    const result = matches.get(pick) ?? null;
    if (!result) {
      notMatched++;
      // Not a failure until the game has had time to finish and its score to
      // land (GRADE_NO_MATCH_AFTER_MS): before that the pick is just waiting,
      // and counting it would spend the retry backoff before a final exists.
      if (nowMs >= pick.gameTime.getTime() + GRADE_NO_MATCH_AFTER_MS) {
        failures.push({ pickId: pick.id, reason: noMatchReason(candidatesNearPick(pool.rows, pick)), gameResultId: null, finalSeenAt: null });
      }
      return;
    }
    // resolvePlayerProp, not gradePlayerProp: same outcome, plus the reason
    // when there isn't one (e.g. the player isn't in the box score).
    const resolved =
      pick.betType === "PLAYER_PROP"
        ? await resolvePlayerProp(pick, result.game.externalId, sportName)
        : { outcome: resolveOutcome(pick, result.game) };
    const outcome = resolved.outcome;
    if (!outcome) {
      notMatched++;
      failures.push({
        pickId: pick.id,
        reason: "reason" in resolved ? resolved.reason : ungradeableReason(pick),
        gameResultId: result.game.id,
        finalSeenAt: result.game.createdAt,
      });
      return;
    }
    // updateMany with a status:PENDING guard, not update({ where: { id } }):
    //  - if the pick was already graded (page-load fast path, a concurrent
    //    grading pass, or a duplicate queue delivery) this matches 0 rows and
    //    is a clean no-op - the other writer computed the identical
    //    deterministic outcome from the same GameResult, so nothing is lost.
    //  - if the pick was DELETED mid-run (the /picks delete feature),
    //    update({ where: { id } }) throws P2025, which propagates out of
    //    Promise.all and 500s the whole cron run with no retry. updateMany
    //    returns { count: 0 } and the run carries on.
    const { count } = await prisma.pick.updateMany({
      where: { id: pick.id, status: "PENDING" },
      data: { status: outcome, gradedAt: new Date(), gradedViaFuzzyMatch: result.matchType === "fuzzy" },
    });
    if (count === 1) {
      graded++;
      changedUserIds.add(pick.userId);
      gradedIds.push(pick.id);
    }
  });

  await recordGradeFailures(failures);
  await clearGradeFailures(gradedIds);
  return { graded, notMatched, changedUserIds, gradedIds };
}

// Exported for grading-idempotency-acceptance-test.ts, same as gradePickPool.
export async function regradeFuzzyPool(
  picks: FuzzyRegradePick[],
  sportKey: string,
  sportName: string,
  sharedPool?: CandidatePool
): Promise<{ checked: number; upgraded: number; changedUserIds: Set<string> }> {
  const changedUserIds = new Set<string>();
  if (picks.length === 0) return { checked: 0, upgraded: 0, changedUserIds };

  const pool = sharedPool ?? (await loadCandidatePool(sportKey, picks.map((p) => p.gameTime.getTime())));
  const matches = await matchAgainstPool(picks, pool, { exactOnly: true });
  let upgraded = 0;

  await inChunks(picks, async (pick) => {
    const result = matches.get(pick) ?? null;
    if (!result || result.matchType !== "exact") return;
    const outcome =
      pick.betType === "PLAYER_PROP"
        ? await gradePlayerProp(pick, result.game.externalId, sportName)
        : resolveOutcome(pick, result.game);
    if (!outcome) return;
    const changed = outcome !== pick.status;
    // gradedAt intentionally untouched - a correction, not a new grading event.
    // Guard on gradedViaFuzzyMatch (not status - regrade targets already-graded
    // WIN/LOSS/PUSH picks): if another pass already upgraded this pick to an
    // exact match, or it was deleted mid-run, this matches 0 rows instead of
    // throwing P2025. count === 0 also short-circuits the stale-`pick.status`
    // comparison above.
    const { count } = await prisma.pick.updateMany({
      where: { id: pick.id, gradedViaFuzzyMatch: true },
      data: { status: outcome, gradedViaFuzzyMatch: false },
    });
    if (count === 1 && changed) {
      upgraded++;
      changedUserIds.add(pick.userId);
    }
  });

  return { checked: picks.length, upgraded, changedUserIds };
}

// Global counterpart to gradePendingPicks - grades every user's pending picks
// for a sport in one pass, instead of requiring each user to load /picks or
// /live/[gameId] themselves before their own picks get graded (see the cron
// route this backs: grading was otherwise entirely page-load-triggered, so a
// finished game's picks could sit PENDING for as long as nobody happened to
// visit those two pages).
//
// Two things make this scale where a per-user loop wouldn't: the GameResult
// candidate pool is fetched once for the whole batch (not once per pick, and
// not once per user) and matched in memory via matchGameResult - the exact
// same matching logic findMatchingGameResult uses, just fed a pre-filtered
// array instead of issuing its own query; and writes go out in bounded
// concurrent chunks instead of one sequential await per pick.
//
// maxPicks caps how many picks one invocation will touch, oldest-gameTime-first,
// so a pathological backlog can't blow a function's execution time limit in a
// single run - each write is independent and PENDING-gated, so anything left
// over just gets picked up whole by the next scheduled run.
export async function gradeAllPendingPicks(
  sportKey: string,
  sportName: string,
  maxPicks = 500
): Promise<{ graded: number; notMatched: number; remaining: number; changedUserIds: Set<string> }> {
  const sportId = await getSportIdByName(sportName);
  if (!sportId) return { graded: 0, notMatched: 0, remaining: 0, changedUserIds: new Set() };
  const { toProcess, remaining } = await readDuePendingPicks(sportId, maxPicks);
  if (toProcess.length === 0) return { graded: 0, notMatched: 0, remaining: 0, changedUserIds: new Set() };
  const { graded, notMatched, changedUserIds } = await gradePickPool(toProcess, sportKey, sportName);
  return { graded, notMatched, remaining, changedUserIds };
}

// The cron's pick set: one sport's due PENDING picks, oldest first, at most
// maxPicks, plus the backlog left over. With finalsFirst (the sport's key) both
// are gated (finalsFirstSql), so `remaining` is the GRADEABLE backlog; without
// it (a sweep run) both cover every due pick.
export async function readDuePendingPicks(
  sportId: string,
  maxPicks: number,
  finalsFirst?: string
): Promise<{ toProcess: GradingPick[]; remaining: number }> {
  // Picks older than the lookback are excluded from auto-grading: they stay
  // PENDING (visible, and manually gradeable via updatePickStatus), but an
  // unmatchable one (bad import: no game, gameTime = import time) can no
  // longer take a queue slot or stretch fetchCandidatePool's window back to
  // its own date on every run.
  // Only picks due a grading attempt this run (dueCandidateSql): a game
  // that has started, outside any retry backoff - so `remaining` counts the
  // due backlog, not picks waiting on a later game or a backoff.
  //
  // One read of up to maxPicks + 1 rows: a batch that fits leaves nothing due
  // (remaining = 0, exact), so the count runs only when the backlog overflows.
  // It used to run unconditionally, once per sport per 15-minute run, only to
  // feed `remaining` (DB Monitor 2026-11-30: 22.8k calls, the top exec time).
  const now = new Date();
  const scope = Prisma.sql`p."sportId" = ${sportId}`;
  const fetched = await readDueCandidatePicks(scope, now, maxPicks + 1, finalsFirst);
  if (fetched.length === 0) return { toProcess: [], remaining: 0 };
  const toProcess = fetched.slice(0, maxPicks);
  const remaining = await remainingAfterBatch(fetched.length, maxPicks, async () => {
    const [{ n }] = await prisma.$queryRaw<{ n: number }[]>(dueCandidateCountSql(scope, now, finalsFirst));
    return n;
  });
  return { toProcess, remaining };
}

// The due backlog a capped batch leaves, given a read of up to cap + 1 rows:
// 0 when the batch fit (every due row was read, so this is exact), otherwise
// the real total minus the batch, which takes a count. Shared by
// gradeAllPendingPicks and gradeAllPendingLegs.
export async function remainingAfterBatch(readLength: number, cap: number, count: () => Promise<number>): Promise<number> {
  if (readLength <= cap) return 0;
  return Math.max((await count()) - cap, 0);
}

// Global counterpart to regradeFuzzyMatchedPicks - same "upgrade a fuzzy match
// to an exact one once a better GameResult shows up" logic, across every
// user's fuzzy-graded picks for a sport instead of one user's. Same
// pre-fetched-pool-plus-in-memory-match and bounded-concurrent-write shape as
// gradeAllPendingPicks above, for the same reason.
export async function regradeAllFuzzyMatchedPicks(
  sportKey: string,
  sportName: string
): Promise<{ checked: number; upgraded: number; changedUserIds: Set<string> }> {
  const sportId = await getSportIdByName(sportName);
  if (!sportId) return { checked: 0, upgraded: 0, changedUserIds: new Set() };
  return regradeFuzzyPool(await readFuzzyGradedPicks(sportId), sportKey, sportName);
}

// The columns the fuzzy re-grade reads: everything a grading pass reads
// (GRADING_PICK_SELECT - matching, resolveOutcome, gradePlayerProp) plus the
// stored status it compares the re-grade against. It used to read every column.
export const FUZZY_REGRADE_PICK_SELECT = { ...GRADING_PICK_SELECT, status: true } satisfies Prisma.PickSelect;
export type FuzzyRegradePick = Prisma.PickGetPayload<{ select: typeof FUZZY_REGRADE_PICK_SELECT }>;

// regradeAllFuzzyMatchedPicks' pick set: one sport's fuzzy-graded picks inside
// the regrade lookback, newest first, at most REGRADE_MAX_ROWS.
//
// recheckNear (the cron's fuzzy-recheck gate, grading-run.ts): only the picks
// whose game time is within +-6 h (MAX_GAME_TIME_DRIFT_MS, the matching window)
// of one of these times - the game times of finals that are new since the last
// check. A pick with no such final can't have gained an exact match, which is
// the only thing the re-grade acts on. An empty list reads nothing.
// Left out: every fuzzy pick in the lookback, as before.
export async function readFuzzyGradedPicks(sportId: string, recheckNear?: number[]): Promise<FuzzyRegradePick[]> {
  const windows = recheckNear ? mergedTimeWindows(recheckNear, MAX_GAME_TIME_DRIFT_MS) : null;
  if (windows && windows.length === 0) return [];
  return prisma.pick.findMany({
    where: {
      sportId,
      status: { in: ["WIN", "LOSS", "PUSH"] },
      gradedViaFuzzyMatch: true,
      gameTime: { gte: regradeLookbackCutoff(new Date(Date.now())) },
      ...(windows ? { OR: windows.map((w) => ({ gameTime: { gte: new Date(w.start), lte: new Date(w.end) } })) } : {}),
    },
    select: FUZZY_REGRADE_PICK_SELECT,
    orderBy: { gameTime: "desc" },
    take: REGRADE_MAX_ROWS,
  });
}

// The game times of finals stored for this sport since `since` (createdAt is
// set once, on insert, by the DB) that can matter to a fuzzy pick in the
// lookback - for the fuzzy-recheck gate. Only gameDate is read.
export async function readNewFinalTimes(sportKey: string, since: Date): Promise<number[]> {
  const rows = await prisma.gameResult.findMany({
    where: {
      sportKey,
      createdAt: { gte: since },
      gameDate: { gte: new Date(regradeLookbackCutoff(new Date(Date.now())).getTime() - MAX_GAME_TIME_DRIFT_MS) },
    },
    select: { gameDate: true },
  });
  return rows.map((r) => r.gameDate.getTime());
}

