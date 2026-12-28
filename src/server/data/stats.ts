import { prisma } from "@/lib/prisma";
import { unitsWonOnBet } from "@/lib/settle";
import type { OddsSource, Pick, PickStatus, PickedSide } from "@prisma/client";
import { favoriteOrUnderdog, extractLine, nrfiSide, totalSideFromText, oddsBucket, ODDS_BUCKET_LABELS, parsePlayerProp, betTypeLabel, type OddsBucketKey } from "@/lib/bet-line";
import { formatEastern, startOfEasternDay } from "@/lib/dates";
import { yesterdayRange } from "@/lib/cappers-panels";
import { comparePicksChronological, comparePicksChronologicalDesc } from "@/lib/pick-order";
import { PROP_CATEGORY_KEYS, PROP_CATEGORY_TEXT, propCategoryFor, propTileKeysForFamily, type PropCategoryKey } from "@/lib/prop-category";

// Re-exported for existing importers (betTypeLabel moved to lib/bet-line.ts
// so client components can use it without pulling in this file's
// module-level prisma import - see that function's own comment).
export { betTypeLabel };

// The columns the pure pick-series functions below (computeStats, currentStreak,
// computeMomentum, computeConsistency, computeBestOddsRange, computeUnitsChartData /
// computeCumulativeUnitsSeries) actually read - the sort key (gameTime, createdAt,
// id), the window gate (gradedAt) and the money inputs (status, units, odds). They
// are typed against this instead of the full Prisma Pick so the narrow decided-pick
// series (server/data/page-aggregate-fragments.ts) can feed the very same functions.
// Types only: every full Pick already satisfies it and no function's logic changed.
// (`Pick` here is the Prisma model imported above, which shadows TypeScript's utility
// type, hence the mapped type.)
export type SeriesPick = { [K in "id" | "createdAt" | "gameTime" | "gradedAt" | "status" | "units" | "odds"]: Pick[K] };

export type OverallStats = {
  wins: number;
  losses: number;
  pushes: number;
  winPct: number;
  unitsWon: number;
  unitsLost: number;
  netUnits: number;
  roi: number;
  currentStreak: { type: "WIN" | "LOSS" | "NONE"; count: number };
  longestWinStreak: number;
  longestLossStreak: number;
};

// Units returned on a win for units risked at American odds (+150: units * 1.5,
// -110: units * 100/110). One formula, client-safe, in lib/settle.ts -
// re-exported here so call sites stay as they are.
export { unitsWonOnBet };

/**
 * Computes overall record, ROI, units, and streaks for a set of picks.
 * This is called with all of a user's picks (dashboard) or a single
 * capper's picks (capper page) — same math, different scope.
 */
export function computeStats(picks: SeriesPick[]): OverallStats {
  // Streaks depend on chronological order, so sort oldest -> newest first.
  const sorted = [...picks].sort(comparePicksChronological);

  let wins = 0;
  let losses = 0;
  let pushes = 0;
  let unitsWon = 0;
  let unitsLost = 0;
  let unitsRisked = 0;

  let longestWinStreak = 0;
  let longestLossStreak = 0;
  let runningWin = 0;
  let runningLoss = 0;

  for (const pick of sorted) {
    if (pick.status === "PENDING" || pick.status === "CANCELLED") continue;

    unitsRisked += pick.units;

    if (pick.status === "WIN") {
      wins++;
      unitsWon += unitsWonOnBet(pick.units, pick.odds);
      runningWin++;
      runningLoss = 0;
      longestWinStreak = Math.max(longestWinStreak, runningWin);
    } else if (pick.status === "LOSS") {
      losses++;
      unitsLost += pick.units;
      runningLoss++;
      runningWin = 0;
      longestLossStreak = Math.max(longestLossStreak, runningLoss);
    } else if (pick.status === "PUSH") {
      pushes++;
      runningWin = 0;
      runningLoss = 0;
    }
  }

  return {
    ...recordStatsFromTotals({ wins, losses, pushes, unitsWon, unitsLost, unitsRisked }),
    currentStreak: currentStreak(sorted),
    longestWinStreak,
    longestLossStreak,
  };
}

// The order-independent half of OverallStats - everything except the longest-
// streak fields, which need the picks' full chronological sequence. The
// /cappers list page (which never reads longestWinStreak/longestLossStreak) is
// typed against this instead of the full OverallStats.
export type RecordStats = Omit<OverallStats, "longestWinStreak" | "longestLossStreak">;

export type RecordTotals = {
  wins: number;
  losses: number;
  pushes: number;
  unitsWon: number;
  unitsLost: number;
  // Units staked on every decided pick - WIN, LOSS *and* PUSH (computeStats
  // adds a pick's units here for anything but PENDING/CANCELLED). ROI's
  // denominator, so a push counts here even though it never moves netUnits.
  unitsRisked: number;
};

// The single place raw totals become the rounded/derived record fields. Shared
// by computeStats (which accumulates the totals from picks in JS) and by the
// /cappers SQL aggregation path (which receives the totals already summed by
// the database), so winPct/ROI/round2 and their zero-denominator handling can
// never drift between the two.
export function recordStatsFromTotals(t: RecordTotals): Omit<RecordStats, "currentStreak"> {
  const netUnits = t.unitsWon - t.unitsLost;
  return {
    wins: t.wins,
    losses: t.losses,
    pushes: t.pushes,
    winPct: winPctOf(t.wins, t.losses),
    unitsWon: round2(t.unitsWon),
    unitsLost: round2(t.unitsLost),
    netUnits: round2(netUnits),
    roi: t.unitsRisked > 0 ? round2((netUnits / t.unitsRisked) * 100) : 0,
  };
}

// wins / (wins + losses) as a percentage - pushes never enter the denominator.
export function winPctOf(wins: number, losses: number): number {
  const decided = wins + losses;
  return decided > 0 ? (wins / decided) * 100 : 0;
}

// Exported (not just used internally by computeStats) so computeMomentum
// below can call this exact same function repeatedly over successive
// prefixes of a capper's picks, rather than re-deriving streak logic of its
// own - see computeMomentum's comment for why that matters here specifically.
export function currentStreak(
  sortedOldestFirst: SeriesPick[]
): { type: "WIN" | "LOSS" | "NONE"; count: number } {
  const decided = sortedOldestFirst.filter(
    (p) => p.status === "WIN" || p.status === "LOSS"
  );
  if (decided.length === 0) return { type: "NONE", count: 0 };

  const last = decided[decided.length - 1];
  const type = last.status as "WIN" | "LOSS";
  let count = 0;

  for (let i = decided.length - 1; i >= 0; i--) {
    if (decided[i].status === type) count++;
    else break;
  }

  return { type, count };
}

export type MomentumStreakLength = "1" | "2" | "3" | "4+";

export type MomentumRow = {
  length: MomentumStreakLength;
  wins: number;
  losses: number;
  winPct: number;
  netUnits: number;
  sampleSize: number;
};

export type MomentumBreakdown = {
  afterLoss: MomentumRow[]; // fixed 4 rows, in order: "1", "2", "3", "4+"
  afterWin: MomentumRow[];
};

const MOMENTUM_LENGTHS: MomentumStreakLength[] = ["1", "2", "3", "4+"];

function momentumBucketKey(count: number): MomentumStreakLength {
  return count >= 4 ? "4+" : (String(count) as MomentumStreakLength);
}

// How a capper has performed on the pick immediately following a losing or
// winning streak of each length - "after 2L" means every decided pick that
// came right after exactly 2 consecutive losses (not 2+; a 3rd loss's
// following pick counts toward "after 3L" instead), with "4+" bucketing
// every streak of 4 or longer together.
//
// Reuses currentStreak() above directly rather than re-implementing streak
// tracking: for each pick, the streak "entering" it is exactly what
// currentStreak() would report for every pick strictly before it in
// chronological order, so this just calls that function once per pick
// against a growing prefix of the (already win/loss-filtered, chronologically
// sorted) picks array. That also means this automatically inherits
// currentStreak()'s own convention for pushes - they're filtered out before
// the scan even starts (same as currentStreak's own `decided` filter), so a
// push is invisible to streak tracking here exactly like it is for the
// "Current streak" stat card, not a streak-breaker and not itself a pick
// that gets bucketed as "after" anything. O(n^2) in the number of a
// capper's decided picks, which is trivial at realistic volumes (low
// hundreds at most) and far simpler/safer than a second streak
// implementation that could quietly drift from the displayed current streak.
export function computeMomentum(picks: SeriesPick[]): MomentumBreakdown {
  const decided = [...picks]
    .filter((p) => p.status === "WIN" || p.status === "LOSS")
    .sort(comparePicksChronological);

  const emptyBuckets = (): Record<MomentumStreakLength, { wins: number; losses: number; netUnits: number }> => ({
    "1": { wins: 0, losses: 0, netUnits: 0 },
    "2": { wins: 0, losses: 0, netUnits: 0 },
    "3": { wins: 0, losses: 0, netUnits: 0 },
    "4+": { wins: 0, losses: 0, netUnits: 0 },
  });
  const afterLossBuckets = emptyBuckets();
  const afterWinBuckets = emptyBuckets();

  for (let i = 1; i < decided.length; i++) {
    const preceding = currentStreak(decided.slice(0, i));
    if (preceding.type === "NONE") continue;

    const bucket = (preceding.type === "LOSS" ? afterLossBuckets : afterWinBuckets)[momentumBucketKey(preceding.count)];
    const pick = decided[i];
    if (pick.status === "WIN") {
      bucket.wins++;
      bucket.netUnits += unitsWonOnBet(pick.units, pick.odds);
    } else {
      bucket.losses++;
      bucket.netUnits -= pick.units;
    }
  }

  const toRows = (buckets: Record<MomentumStreakLength, { wins: number; losses: number; netUnits: number }>): MomentumRow[] =>
    MOMENTUM_LENGTHS.map((length) => {
      const b = buckets[length];
      const sampleSize = b.wins + b.losses;
      return {
        length,
        wins: b.wins,
        losses: b.losses,
        winPct: sampleSize > 0 ? (b.wins / sampleSize) * 100 : 0,
        netUnits: round2(b.netUnits),
        sampleSize,
      };
    });

  return { afterLoss: toRows(afterLossBuckets), afterWin: toRows(afterWinBuckets) };
}

export function round2(n: number) {
  return Math.round(n * 100) / 100;
}

// Minimum decided (win+loss+push) picks before a capper gets a numbered rank
// on the main Cappers leaderboard - confirmed with the user alongside the
// weighted-ranking approach below. Below this, a capper's raw ROI is too
// noisy to rank on (a 1-0 capper "looks" better than a 40-10 one by ROI
// alone) - they're deliberately left off the main ranking and surfaced
// instead by the "Rising" panel, which is built for exactly this case.
export const RANKING_MIN_SAMPLE = 5;

// Shrinkage strength in "pseudo-picks", pulling a capper's weighted score
// toward a 0% (breakeven) prior until real volume outweighs it - a capper
// with only RANKING_MIN_SAMPLE picks has just 5/(5+10) = 1/3 of their raw
// ROI reflected in the score, while one with 50 picks has 50/60 = 5/6.
// Chosen (not derived) as a "modest" prior per the user's confirmed
// ROI-based Bayesian shrinkage approach - tune here if rankings feel too
// flat (raise) or too swingy on small samples (lower... within reason,
// samples below RANKING_MIN_SAMPLE never reach this function at all).
const RANKING_SHRINKAGE_K = 10;

// Confidence-weighted ranking score - the main leaderboard's default sort,
// so a small hot streak can't outrank a large real sample. The raw record/
// ROI is still shown alongside this for transparency; this only changes
// sort order, never displayed numbers.
export function weightedRoiScore(stats: { wins: number; losses: number; pushes: number; roi: number }): number {
  const n = stats.wins + stats.losses + stats.pushes;
  if (n === 0) return 0;
  return round2((stats.roi * n) / (n + RANKING_SHRINKAGE_K));
}

export type OddsRangeStat = {
  bucket: OddsBucketKey;
  label: string;
  wins: number;
  losses: number;
  pushes: number;
  winPct: number;
  count: number;
};

// Minimum decided picks a bucket needs before its win% is trusted enough to
// call it a capper's "best" range - same CATEGORY_LEADERBOARD_MIN_PICKS
// threshold used for the Live page's per-category leaderboards, reused here
// for the same "don't rank on 1-0" reason.
const ODDS_RANGE_MIN_SAMPLE = 3;

// The single odds band this capper performs best in, or null if no band has
// enough of a sample to trust. Ties (equal win%) break toward whichever
// bucket has more decided picks - more evidence behind the same number beats
// less.
export function computeBestOddsRange(picks: SeriesPick[]): OddsRangeStat | null {
  const byBucket = new Map<OddsBucketKey, SeriesPick[]>();
  for (const pick of picks) {
    if (pick.status !== "WIN" && pick.status !== "LOSS" && pick.status !== "PUSH") continue;
    const bucket = oddsBucket(pick.odds);
    const list = byBucket.get(bucket);
    if (list) list.push(pick);
    else byBucket.set(bucket, [pick]);
  }

  let best: OddsRangeStat | null = null;
  for (const [bucket, bucketPicks] of byBucket) {
    if (bucketPicks.length < ODDS_RANGE_MIN_SAMPLE) continue;
    const stats = computeStats(bucketPicks);
    const count = stats.wins + stats.losses + stats.pushes;
    const candidate: OddsRangeStat = {
      bucket,
      label: ODDS_BUCKET_LABELS[bucket],
      wins: stats.wins,
      losses: stats.losses,
      pushes: stats.pushes,
      winPct: stats.winPct,
      count,
    };
    if (!best || candidate.winPct > best.winPct || (candidate.winPct === best.winPct && count > best.count)) {
      best = candidate;
    }
  }
  return best;
}

export type ConsistencyLabel = "Steady" | "Volatile";

// Below this many decided picks, a variance measurement is itself too noisy
// to label anything - same RANKING_MIN_SAMPLE bar used for the main
// leaderboard's numbered rank, reused here for the same reason.
const CONSISTENCY_MIN_SAMPLE = RANKING_MIN_SAMPLE;

// "Steady" vs "Volatile" cutoff, expressed as a coefficient of variation
// (stdev of per-bet unit returns, divided by average units wagered) - not
// derived from any external benchmark, just a judgment call: a capper
// whose per-bet swings are on the same order as their typical bet size
// reads as consistent; one whose swings regularly dwarf their typical bet
// size (mixing -300 locks with +400 fliers) reads as volatile.
const CONSISTENCY_CV_THRESHOLD = 1.5;

function standardDeviation(values: number[]): number {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

// null below CONSISTENCY_MIN_SAMPLE decided picks, or if average units
// wagered is 0 (can't compute a coefficient of variation against a zero
// denominator - shouldn't happen in practice since units > 0 is required at
// pick-creation time, but stay defensive rather than divide by zero).
export function computeConsistency(picks: SeriesPick[]): { label: ConsistencyLabel; cv: number } | null {
  const decided = picks.filter((p) => p.status === "WIN" || p.status === "LOSS" || p.status === "PUSH");
  if (decided.length < CONSISTENCY_MIN_SAMPLE) return null;

  const returns = decided.map((p) => {
    if (p.status === "WIN") return unitsWonOnBet(p.units, p.odds);
    if (p.status === "LOSS") return -p.units;
    return 0;
  });
  const avgUnits = decided.reduce((sum, p) => sum + p.units, 0) / decided.length;
  if (avgUnits === 0) return null;

  const cv = standardDeviation(returns) / avgUnits;
  return { label: cv >= CONSISTENCY_CV_THRESHOLD ? "Volatile" : "Steady", cv: round2(cv) };
}

// A capper's record broken down by bet category, so "good overall" and "good
// at the specific bet they just gave you" can be told apart at a glance.
export type ScorecardBucketKey =
  | "MONEYLINE"
  | "SPREAD_MINUS"
  | "SPREAD_PLUS"
  | "SPREAD"
  | "TOTAL"
  // A team total (one team's own score vs a line) is a distinct market from
  // TOTAL and must never be summed into it - the same reason it's a distinct
  // BetType and a distinct pickCategory key. Was silently dropped from the
  // scorecard before this: bucketKeyForPick fell through to
  // `pick.betType as ScorecardBucketKey`, and "TEAM_TOTAL" wasn't a real key.
  | "TEAM_TOTAL"
  | "PLAYER_PROP"
  | "F5"
  // Every quarter / 2nd-half / hockey-period pick, any bet type, in one
  // bucket - same "graded against a different score, keep it out of the
  // full-game record" reasoning as F5, one step further.
  | "SEGMENT"
  | "NRFI"
  | "YRFI";
export type ScorecardBucket = {
  key: ScorecardBucketKey;
  label: string;
  wins: number;
  losses: number;
  pushes: number;
  winPct: number;
  count: number; // decided picks: wins + losses + pushes
};

// -110 breakeven (110/210) - NOT the color threshold (see getRecordColor
// below, which every color-coded record/win% in the app now goes through).
// Still used as a shrinkage prior for ranking small-sample panels (Best/
// Worst Last-20) toward a realistic baseline instead of raw win%.
export const SCORECARD_WIN_THRESHOLD = 52.4;

// The single color threshold for every win%-coded record in the app - flat
// 50/50 split, no neutral/gray zone and no sample-size gating. Previously
// different components used their own thresholds (52.4% breakeven in the
// scorecard, a 60%/50% split with a gray middle band on the Live page's
// picks section) - this replaces all of them.
export function getRecordColor(winPct: number): "green" | "red" {
  return winPct >= 50 ? "green" : "red";
}

const SCORECARD_BUCKET_ORDER: ScorecardBucketKey[] = [
  "MONEYLINE",
  "SPREAD_MINUS",
  "SPREAD_PLUS",
  "SPREAD",
  "TOTAL",
  "TEAM_TOTAL",
  "PLAYER_PROP",
  "F5",
  "SEGMENT",
  "NRFI",
  "YRFI",
];
const SCORECARD_BUCKET_LABELS: Record<ScorecardBucketKey, string> = {
  MONEYLINE: "Moneyline",
  SPREAD_MINUS: "Spread -",
  SPREAD_PLUS: "Spread +",
  SPREAD: "Spread",
  TOTAL: "Total",
  TEAM_TOTAL: "Team Total",
  PLAYER_PROP: "Player Prop",
  F5: "F5",
  SEGMENT: "Quarter / period",
  NRFI: "NRFI",
  YRFI: "YRFI",
};

// Favorite/underdog for a spread pick, falling back to parsing the line out
// of betDetail when the structured `line` column is empty - same fallback
// grading.ts already uses for older picks that predate that column. Without
// this, picks with no stored line (common for anything logged before the
// bulk-import parser started capturing it) can't be classified at all and
// would silently disappear from both the scorecard and category breakdown.
function spreadSide(pick: {
  odds: number;
  line: number | null;
  betDetail: string | null;
}): "FAVORITE" | "UNDERDOG" | null {
  const line = pick.line ?? extractLine("SPREAD", pick.betDetail ?? "");
  return favoriteOrUnderdog({ betType: "SPREAD", odds: pick.odds, line });
}

// F5 (first half) picks form their own bucket regardless of bet type - a
// first-half spread pick is grouped with other F5 picks, not the full-game
// spread record, since it's graded against a different score entirely.
//
// Full-game spread picks split by which side of the line they're on, same
// favorite/underdog signal pickCategory() uses for Fav ML/Dog ML below - a
// capper's spread record on favorites and dogs isn't the same bet. The plain
// "SPREAD" bucket stays as a fallback for the rare pick with no usable line
// (missing or pick-em/0), so those still get one, rather than being dropped.
function bucketKeyForPick(pick: Pick): ScorecardBucketKey {
  // Team total is its own bucket regardless of period (same as pickCategory's
  // TEAM_TOTAL key and betTypeFilterCategory) - checked first so a first-half
  // or quarter team total doesn't land in F5 / SEGMENT instead.
  if (pick.betType === "TEAM_TOTAL") return "TEAM_TOTAL";
  if (pick.period === "FIRST_HALF") return "F5";
  // Every non-full-game, non-first-half period (quarters, 2nd half, hockey
  // periods) shares one bucket, same as F5 - keeps the Moneyline/Spread/Total
  // records full-game-only.
  if (segmentCategoryPeriod(pick.period)) return "SEGMENT";
  if (pick.betType === "SPREAD") {
    const side = spreadSide(pick);
    if (side === "FAVORITE") return "SPREAD_MINUS";
    if (side === "UNDERDOG") return "SPREAD_PLUS";
    return "SPREAD";
  }
  if (pick.betType === "NRFI") {
    return nrfiSide(pick.betDetail) === "YES_RUN" ? "YRFI" : "NRFI";
  }
  return pick.betType as ScorecardBucketKey;
}

export function computeScorecard(picks: Pick[]): ScorecardBucket[] {
  const byBucket = new Map<ScorecardBucketKey, Pick[]>();
  for (const pick of picks) {
    const key = bucketKeyForPick(pick);
    const existing = byBucket.get(key);
    if (existing) existing.push(pick);
    else byBucket.set(key, [pick]);
  }

  return SCORECARD_BUCKET_ORDER.filter((key) => byBucket.has(key))
    .map((key) => {
      const stats = computeStats(byBucket.get(key)!);
      const count = stats.wins + stats.losses + stats.pushes;
      return {
        key,
        label: SCORECARD_BUCKET_LABELS[key],
        wins: stats.wins,
        losses: stats.losses,
        pushes: stats.pushes,
        winPct: stats.winPct,
        count,
      };
    })
    // Only surface a bucket once it has a real record - a bet type the capper
    // has placed picks in but none graded yet would otherwise render as a dead
    // "0-0 / 0%" tile. Same rule computeCategoryBreakdown applies.
    .filter((b) => b.count > 0);
}

export type ScorecardWindow = "TODAY" | "YESTERDAY" | "LAST_7" | "LAST_30" | "LAST_60" | "ALL";

export const SCORECARD_WINDOW_LABELS: Record<ScorecardWindow, string> = {
  TODAY: "Today",
  YESTERDAY: "Yesterday",
  LAST_7: "Last 7 days",
  LAST_30: "Last 30 days",
  LAST_60: "60 Day",
  ALL: "All time",
};

export const SCORECARD_WINDOWS: ScorecardWindow[] = ["TODAY", "YESTERDAY", "LAST_7", "LAST_30", "LAST_60", "ALL"];

// Every window besides TODAY/YESTERDAY (which pin to Eastern day boundaries
// instead) is just "N days back from now" - kept as a lookup here so adding
// another rolling window is a one-line addition, not another branch.
const WINDOW_DAYS_BACK: Partial<Record<ScorecardWindow, number>> = {
  LAST_7: 7,
  LAST_30: 30,
  LAST_60: 60,
};

// ALL is the one window meant to represent the full roster - every other
// window (TODAY/YESTERDAY and the rolling LAST_N windows alike) scopes the
// leaderboard to "who actually had picks in this period," so a capper with
// zero picks in it is meaningfully absent, not a real 0% entry. Used by
// getCapperLeaderboardTable to exclude 0-pick cappers everywhere but ALL.
export const ALL_TIME_WINDOW: ScorecardWindow = "ALL";

// Scopes the scorecard to picks whose GAME fell within a window, so "am I
// good at spread bets" can be answered for "lately" as well as all-time.
// Windows on gameTime (when the game actually happened), not gradedAt - a
// game's picks can finish grading on either side of an Eastern midnight
// boundary depending on when the async grading cron happens to catch them
// (see grading.ts), which would otherwise split one game's picks across
// Today and Yesterday. Still requires gradedAt to be set, so a pick posted
// today for a game next week (not graded yet) has no place in any window
// but ALL (where it's excluded anyway, same as everywhere else that derives
// records from decided picks only) - that guarantee doesn't require
// gradedAt to be the window's date anchor, just a non-null gate.
export function filterPicksByGameWindow<T extends { gameTime: Date; gradedAt: Date | null }>(
  picks: T[],
  window: ScorecardWindow,
  // Defaults to the current instant. Passed explicitly by the capper-detail page (so its SQL
  // windows and these JS filters use ONE instant) and by the parity harness (pinned instants).
  now: Date = new Date()
): T[] {
  const range = scorecardWindowRange(window, now);
  if (!range) return picks;
  const { start, end } = range;
  return picks.filter((p) => p.gradedAt && p.gameTime >= start && p.gameTime < end);
}

// The [start, end) gameTime range of a window, or null for ALL (no bound and,
// deliberately, no gradedAt gate either - see filterPicksByGameWindow). The one
// definition of the window boundaries: filterPicksByGameWindow above filters
// in JS with it, and the /cappers SQL aggregation binds the very same instants
// as query parameters, so the two can't disagree on what "Last 7 days" or
// "Yesterday" (Eastern day boundaries, dates.ts) means. `now` is passed in so
// a caller building several windows uses one instant for all of them.
// YESTERDAY is the previous Eastern calendar day (yesterdayRange, the same
// range the /cappers panel cards use), not the 24 hours before today's
// midnight: the day a clock change falls on is 23 or 25 hours long.
export function scorecardWindowRange(window: ScorecardWindow, now: Date): { start: Date; end: Date } | null {
  if (window === "ALL") return null;

  const startOfToday = startOfEasternDay(now);
  if (window === "TODAY") return { start: startOfToday, end: now };
  if (window === "YESTERDAY") return yesterdayRange(now);
  return { start: new Date(now.getTime() - WINDOW_DAYS_BACK[window]! * 86400000), end: now };
}

// The capper detail page's "Recent picks" list is always scoped to whatever
// sport the "record by category" section is currently showing - including
// that section's DEFAULT sport on first load, not just after an explicit tab
// click. The two sections never disagree: if the stats above read "NCAAF
// record by category", this list reads "recent NCAAF picks". Pass
// `selectedCategorySport` (the already-resolved value, which the page derives
// from the categorySport param falling back to the capper's primary sport).
// It is undefined only when the capper has no category-eligible picks at all
// (no category section renders) - then this falls back to all-sport, since
// there is no sport to be consistent with.
//
// `picks` must be gameTime-ascending ((gameTime, createdAt, id) order); the
// result is the `limit` most recent, newest first, and the limit applies to
// the SCOPED set (10 recent NCAAF picks, not "NCAAF picks that survive the
// top 10 overall"). `scopedSport` is echoed back for the section heading.
export function selectCapperRecentPicks<T extends { sport: { name: string } }>(
  picks: T[],
  selectedCategorySport: string | undefined,
  limit = 10
): { picks: T[]; scopedSport: string | null } {
  const scopedSport = selectedCategorySport ?? null;
  const base = scopedSport ? picks.filter((p) => p.sport.name === scopedSport) : picks;
  return { picks: [...base].reverse().slice(0, limit), scopedSport };
}

// A finer split than ScorecardBucketKey, built for the Cappers-page
// league/bet-type filter chips - e.g. "Fav ML" and "Dog ML" are both
// MONEYLINE picks but represent opposite sides, so they can't share a
// bucket the way the scorecard (which only cares about bet type + F5) does.
export type PickCategoryKey =
  | "FAV_ML"
  | "DOG_ML"
  | "SPREAD_MINUS"
  | "SPREAD_PLUS"
  // Plain "SPREAD" is the fallback for a full-game / MLB-F5 spread pick whose
  // side can't be read (line is pick'em/0, or missing and unparseable from
  // betDetail) - it used to return null and vanish from every category stat.
  // Mirrors the scorecard's own SPREAD fallback bucket. Not in any chip set.
  | "SPREAD"
  | "OVER"
  | "UNDER"
  | "F5_ML"
  | "FIRST_HALF_ML"
  | "FIRST_HALF_OVER"
  | "FIRST_HALF_UNDER"
  // Non-MLB first-half spread. Single key (no favorite/underdog split), same
  // as FIRST_HALF_ML - a first-half spread pick used to return null here
  // ("no category yet"), silently dropping out of every category stat; it's
  // gradable now (persistFinalScores' first-half score sources), so it gets a
  // real home. MLB first-half spread stays F5_SPREAD_MINUS/PLUS below.
  | "FIRST_HALF_SPREAD"
  // Legacy (version <= 4) blended "Player Props" key: every prop outside the 10
  // football stat markets. Nothing stamps it from version 5 on and no chip set
  // shows it (the --props backfill restamped every row). Kept in the type for
  // historical fixtures and ALL_CATEGORY_KEYS lookups.
  | "TD_PROP"
  // Player props: one permanent key per market per sport family, plus
  // OTHER_PROP (lib/prop-category.ts; see pickCategory's PLAYER_PROP branch).
  | PropCategoryKey
  | "NRFI"
  | "YRFI"
  | "F5_SPREAD_MINUS"
  | "F5_SPREAD_PLUS"
  | "F5_OVER"
  | "F5_UNDER"
  // One tile per sport, combining every period (full game, F5, 1st half,
  // quarters, ...) into a single record - unlike OVER/UNDER, which split by
  // period (F5_OVER vs FIRST_HALF_OVER vs OVER). Backed by BetType.TEAM_TOTAL
  // (schema.prisma), a distinct value from TOTAL - a team total (one team's
  // own score vs a line) is a different market than a game total (both teams
  // combined) and must never be conflated with it, confirmed as a real,
  // already-happened mis-grading bug during the pre-launch Team Total
  // investigation. Only picks tagged TEAM_TOTAL at import time (see
  // parsePickText's isTeamTotalText) land here - existing TOTAL rows are
  // never reclassified retroactively by this category logic.
  | "TEAM_TOTAL"
  // Segment-scoped categories: a Q1 / 2nd-half / hockey-period pick is graded
  // against a different score than the full game (grading.ts resolveOutcome),
  // so its record must never be summed into the plain FAV_ML / OVER / UNDER
  // numbers - the same reasoning FIRST_HALF_ML / FIRST_HALF_OVER already
  // apply, one step further. Key is `<Pick.period>_<side>`. SPREAD stays
  // uncategorized for a segment pick, exactly as a non-MLB first-half spread
  // already is (a consistent gap, not this change's concern). These are
  // deliberately absent from every sport chip set (MLB_CHIP_SET etc.) so the
  // capper "Record by category" tiles stay full-game-only, but they ARE in
  // ALL_CATEGORY_KEYS, so the /live game-card snippet shows a segment pick
  // its own record instead of a conflated one.
  | SegmentCategoryKey
  // A capper's MLP (BetType MLP, lib/mlp.ts): one bet in the capper's OVERALL record only. In no chip set and not in
  // ALL_CATEGORY_KEYS, so no category tile, card or per-category record ever counts it.
  | "MLP";

// Player-prop category text (label / noun / specialist), from the one table in
// lib/prop-category.ts.
function propText(field: "label" | "noun" | "specialist"): Record<PropCategoryKey, string> {
  const out = {} as Record<PropCategoryKey, string>;
  for (const k of PROP_CATEGORY_KEYS) out[k] = PROP_CATEGORY_TEXT[k][field];
  return out;
}

export const SEGMENT_CATEGORY_PERIODS = [
  "SECOND_HALF",
  "FIRST_QUARTER",
  "SECOND_QUARTER",
  "THIRD_QUARTER",
  "FOURTH_QUARTER",
  "FIRST_PERIOD",
  "SECOND_PERIOD",
  "THIRD_PERIOD",
  // Hockey 3-way moneyline. Only REGULATION_ML is ever assigned; a 3-way
  // record must not be summed into the 2-way FAV_ML / DOG_ML numbers.
  "REGULATION",
] as const;
export type SegmentCategoryPeriod = (typeof SEGMENT_CATEGORY_PERIODS)[number];
type SegmentCategorySide = "ML" | "OVER" | "UNDER" | "SPREAD";
export type SegmentCategoryKey = `${SegmentCategoryPeriod}_${SegmentCategorySide}`;

const SEGMENT_CATEGORY_SIDES: SegmentCategorySide[] = ["ML", "OVER", "UNDER", "SPREAD"];
const SEGMENT_CATEGORY_SIDE_SET = new Set<string>(SEGMENT_CATEGORY_SIDES);

export const SEGMENT_CATEGORY_KEYS: SegmentCategoryKey[] = SEGMENT_CATEGORY_PERIODS.flatMap((p) =>
  SEGMENT_CATEGORY_SIDES.map((s) => `${p}_${s}` as SegmentCategoryKey)
);

const SEGMENT_CATEGORY_PERIOD_SET = new Set<string>(SEGMENT_CATEGORY_PERIODS);

// Narrows a raw Pick.period to a SegmentCategoryPeriod (or null for
// FULL_GAME / FIRST_HALF, which have their own category paths).
function segmentCategoryPeriod(period: string): SegmentCategoryPeriod | null {
  return SEGMENT_CATEGORY_PERIOD_SET.has(period) ? (period as SegmentCategoryPeriod) : null;
}

// Short label for a segment period, matching the F5 / 1st-Half chip style
// ("Q1 Over", "2H ML", "P1 Under").
const SEGMENT_PERIOD_SHORT: Record<SegmentCategoryPeriod, string> = {
  SECOND_HALF: "2H",
  FIRST_QUARTER: "Q1",
  SECOND_QUARTER: "Q2",
  THIRD_QUARTER: "Q3",
  FOURTH_QUARTER: "Q4",
  FIRST_PERIOD: "P1",
  SECOND_PERIOD: "P2",
  THIRD_PERIOD: "P3",
  REGULATION: "3-Way",
};
// Sentence phrasing for the "specialist" tag ("2nd quarter overs specialist").
const SEGMENT_PERIOD_LONG: Record<SegmentCategoryPeriod, string> = {
  SECOND_HALF: "2nd half",
  FIRST_QUARTER: "1st quarter",
  SECOND_QUARTER: "2nd quarter",
  THIRD_QUARTER: "3rd quarter",
  FOURTH_QUARTER: "4th quarter",
  FIRST_PERIOD: "1st period",
  SECOND_PERIOD: "2nd period",
  THIRD_PERIOD: "3rd period",
  REGULATION: "regulation",
};
const SEGMENT_SIDE_CHIP: Record<SegmentCategorySide, string> = { ML: "ML", OVER: "Over", UNDER: "Under", SPREAD: "Spread" };

function buildSegmentCategoryMap<T>(
  fn: (period: SegmentCategoryPeriod, side: SegmentCategorySide) => T
): Record<SegmentCategoryKey, T> {
  const out = {} as Record<SegmentCategoryKey, T>;
  for (const period of SEGMENT_CATEGORY_PERIODS) {
    for (const side of SEGMENT_CATEGORY_SIDES) {
      out[`${period}_${side}` as SegmentCategoryKey] = fn(period, side);
    }
  }
  return out;
}

// Split "FIRST_QUARTER_OVER" -> { period: "FIRST_QUARTER", side: "OVER" }, or
// null for a non-segment key. Exported for the /live game-card snippet, which
// renders its own sentence-fragment phrasing off it.
export function splitSegmentCategoryKey(
  key: PickCategoryKey
): { period: SegmentCategoryPeriod; side: SegmentCategorySide } | null {
  const i = key.lastIndexOf("_");
  if (i < 0) return null;
  const period = key.slice(0, i);
  const side = key.slice(i + 1);
  if (!SEGMENT_CATEGORY_PERIOD_SET.has(period) || !SEGMENT_CATEGORY_SIDE_SET.has(side)) return null;
  return { period: period as SegmentCategoryPeriod, side: side as SegmentCategorySide };
}

export const PICK_CATEGORY_LABELS: Record<PickCategoryKey, string> = {
  MLP: "MLP",
  FAV_ML: "Fav ML",
  DOG_ML: "Dog ML",
  SPREAD_MINUS: "Spread -",
  SPREAD_PLUS: "Spread +",
  SPREAD: "Spread",
  OVER: "Over",
  UNDER: "Under",
  F5_ML: "F5 ML",
  FIRST_HALF_ML: "1st Half ML",
  FIRST_HALF_OVER: "1st Half Over",
  FIRST_HALF_UNDER: "1st Half Under",
  FIRST_HALF_SPREAD: "1st Half Spread",
  TD_PROP: "Player Props",
  ...propText("label"),
  NRFI: "NRFI",
  YRFI: "YRFI",
  F5_SPREAD_MINUS: "F5 Spread -",
  F5_SPREAD_PLUS: "F5 Spread +",
  F5_OVER: "F5 Over",
  F5_UNDER: "F5 Under",
  TEAM_TOTAL: "Team Total",
  ...buildSegmentCategoryMap((period, side) => `${SEGMENT_PERIOD_SHORT[period]} ${SEGMENT_SIDE_CHIP[side]}`),
};

// The category a pick belongs to, phrased as a noun that slots into
// "N% (W-L) All-Time ___ Picks" - the /live game-card record block (see
// game-card-record-line.ts).
//
// The record shown is that ONE category's record, so the phrase must name the
// category precisely enough that two categories which are opposite sides of a
// bet - and which the capper detail page already shows as separate tiles -
// never read as the same thing. PR #33 introduced this map with a "side
// dropped" rule that collapsed every such pair onto one noun; that proved
// genuinely confusing in live use and is undone here:
//   - favorite vs underdog moneyline  -> "favorite moneyline" / "underdog moneyline"
//   - favorite vs underdog spread      -> "favorite spread" / "underdog spread"
//   - over vs under (every period)     -> "over" / "under" (period-prefixed)
//   - NRFI vs YRFI                     -> "NRFI" / "YRFI" (the bettor-facing terms)
//
// Period-scoped keys keep their period prefix so a 1st-half / F5 / quarter
// record is never read as a full-game one. Keys that are genuinely a single
// category with no opposite-side sibling get a plain noun: SPREAD (side
// unreadable), F5_ML / FIRST_HALF_ML / FIRST_HALF_SPREAD / segment *_ML /
// segment *_SPREAD (no favorite/underdog split in the category system), and
// TEAM_TOTAL / TD_PROP (one key each - the category itself already blends
// over/under, independent of this map).
const SEGMENT_MARKET_NOUN: Record<SegmentCategorySide, string> = {
  ML: "moneyline",
  OVER: "over",
  UNDER: "under",
  SPREAD: "spread",
};
export const PICK_CATEGORY_MARKET_NOUN: Record<PickCategoryKey, string> = {
  MLP: "MLP",
  FAV_ML: "favorite moneyline",
  DOG_ML: "underdog moneyline",
  SPREAD_MINUS: "favorite spread",
  SPREAD_PLUS: "underdog spread",
  SPREAD: "spread",
  OVER: "over",
  UNDER: "under",
  F5_ML: "first-5 moneyline",
  FIRST_HALF_ML: "first-half moneyline",
  FIRST_HALF_OVER: "first-half over",
  FIRST_HALF_UNDER: "first-half under",
  FIRST_HALF_SPREAD: "first-half spread",
  TD_PROP: "player prop",
  ...propText("noun"),
  NRFI: "NRFI",
  YRFI: "YRFI",
  F5_SPREAD_MINUS: "first-5 favorite spread",
  F5_SPREAD_PLUS: "first-5 underdog spread",
  F5_OVER: "first-5 over",
  F5_UNDER: "first-5 under",
  TEAM_TOTAL: "team total",
  ...buildSegmentCategoryMap((period, side) => `${SEGMENT_PERIOD_LONG[period]} ${SEGMENT_MARKET_NOUN[side]}`),
};

// F5 and NRFI/YRFI are MLB-only chips for now, even though Period/BetType
// could technically represent a first-half bet in another sport - other
// leagues intentionally don't surface those categories yet. Non-MLB
// first-half moneyline picks get their own FIRST_HALF_ML key instead (see
// pickCategory) rather than sharing F5_ML - the two must never be summed
// together, since a capper who bets both MLB and another sport would
// otherwise have their first-half moneyline records silently blended into
// one misleading number. Non-MLB first-half spread/total picks have no
// category key at all yet (same as F5_ML's non-MLB carve-out, just not
// given a FIRST_HALF_ML-style home of their own since nothing needs it today).
export const MLB_CHIP_SET: PickCategoryKey[] = [
  "FAV_ML",
  "DOG_ML",
  "SPREAD_MINUS",
  "SPREAD_PLUS",
  "OVER",
  "UNDER",
  "F5_ML",
  "F5_SPREAD_MINUS",
  "F5_SPREAD_PLUS",
  "F5_OVER",
  "F5_UNDER",
  "NRFI",
  "YRFI",
  "TEAM_TOTAL",
  // One tile per baseball prop market, then Other props (lib/prop-category.ts).
  ...propTileKeysForFamily("BASEBALL"),
];
export const DEFAULT_CHIP_SET: PickCategoryKey[] = ["FAV_ML", "DOG_ML", "SPREAD_MINUS", "SPREAD_PLUS", "OVER", "UNDER"];

// Quarter (Q1-Q4) + 2nd-half segment categories, each split ML / Over / Under
// / Spread - the same four-tile shape as the FIRST_HALF_* keys, so a capper
// who bets Q1 totals and Q4 moneylines differently keeps a distinct record
// for each. Football and basketball only: NFL / NCAAF / NBA / WNBA are the
// leagues with a per-quarter and 2nd-half score source (grading.ts's
// supportsLinescore / segmentScore); every other sport's quarter/half pick
// stays PENDING, so a tile for it would never fill in. These live only in
// the per-league "record by category" section, never the all-sports summary.
// Only non-empty tiles render (computeCategoryBreakdown drops any category
// with no graded pick), so a real capper sees the two or three they bet.
const QUARTER_SECOND_HALF_CATEGORY_KEYS: PickCategoryKey[] = (
  ["FIRST_QUARTER", "SECOND_QUARTER", "THIRD_QUARTER", "FOURTH_QUARTER", "SECOND_HALF"] as const
).flatMap((p) => [`${p}_ML`, `${p}_OVER`, `${p}_UNDER`, `${p}_SPREAD`] as PickCategoryKey[]);

// Hockey has periods, not quarters or halves - P1/P2/P3, same four sides.
// NHL is the one league with a hockey-period score source.
const HOCKEY_PERIOD_CATEGORY_KEYS: PickCategoryKey[] = (
  ["FIRST_PERIOD", "SECOND_PERIOD", "THIRD_PERIOD"] as const
)
  .flatMap((p) => [`${p}_ML`, `${p}_OVER`, `${p}_UNDER`, `${p}_SPREAD`] as PickCategoryKey[])
  // The 3-way (regulation-time) moneyline: one tile, moneyline only.
  .concat(["REGULATION_ML"]);

// NFL's own chip set, same idea as MLB_CHIP_SET - first-half ML/over/under
// (real box-score data, see persistFinalScores' supportsFirstHalf) plus
// touchdown-prop (resolveTouchdownProp, NFL-only grading) get their own
// tiles instead of falling back to DEFAULT_CHIP_SET's universal six.
export const NFL_CHIP_SET: PickCategoryKey[] = [
  "FAV_ML",
  "DOG_ML",
  "SPREAD_MINUS",
  "SPREAD_PLUS",
  "OVER",
  "UNDER",
  "FIRST_HALF_ML",
  "FIRST_HALF_OVER",
  "FIRST_HALF_UNDER",
  "FIRST_HALF_SPREAD",
  ...QUARTER_SECOND_HALF_CATEGORY_KEYS,
  // One tile per football prop market, then Other props (lib/prop-category.ts).
  ...propTileKeysForFamily("FOOTBALL"),
  // No TD_PROP tile: the version 5 --props backfill restamped every legacy row
  // (prod verified 0 TD_PROP picks, 2026-11-11), so the alias tile is gone.
  "TEAM_TOTAL",
];

// Same as NFL_CHIP_SET minus TD_PROP - NCAAF has its own first-half score
// source now (getNcaafFirstHalfScore, wired into persistFinalScores'
// supportsFirstHalf) so FIRST_HALF_ML/OVER/UNDER are real, gradable
// categories here too, but touchdown-prop grading is explicitly NFL-only
// (resolveTouchdownProp) - confirmed not being built for NCAAF, so TD_PROP
// is deliberately left out rather than added as a category that could never
// leave PENDING.
export const NCAAF_CHIP_SET: PickCategoryKey[] = [
  "FAV_ML",
  "DOG_ML",
  "SPREAD_MINUS",
  "SPREAD_PLUS",
  "OVER",
  "UNDER",
  "FIRST_HALF_ML",
  "FIRST_HALF_OVER",
  "FIRST_HALF_UNDER",
  "FIRST_HALF_SPREAD",
  ...QUARTER_SECOND_HALF_CATEGORY_KEYS,
  "TEAM_TOTAL",
];

// NBA's own chip set, same idea as NFL_CHIP_SET (minus TD_PROP - touchdown
// props obviously don't apply to basketball) - first-half ML/Spread/Over/
// Under get their own tiles instead of falling back to DEFAULT_CHIP_SET's
// universal six, now that NBA has its own first-half score source
// (getNbaFirstHalfScore, wired into persistFinalScores' supportsFirstHalf,
// same ESPN summary-endpoint pattern NCAAF's fetcher already uses).
export const NBA_CHIP_SET: PickCategoryKey[] = [
  "FAV_ML",
  "DOG_ML",
  "SPREAD_MINUS",
  "SPREAD_PLUS",
  "OVER",
  "UNDER",
  "FIRST_HALF_ML",
  "FIRST_HALF_OVER",
  "FIRST_HALF_UNDER",
  "FIRST_HALF_SPREAD",
  ...QUARTER_SECOND_HALF_CATEGORY_KEYS,
  "TEAM_TOTAL",
  // One tile per basketball prop market, then Other props (lib/prop-category.ts).
  ...propTileKeysForFamily("BASKETBALL"),
];

// NCAAB and KBO have no segment score source at all, so they just get
// DEFAULT_CHIP_SET plus TEAM_TOTAL - same "a map entry, not a new branch"
// reasoning CHIP_SET_BY_SPORT's own comment gives. (NBA used to be here too,
// until it got its own first-half source - see NBA_CHIP_SET above.)
const NCAAB_CHIP_SET: PickCategoryKey[] = [...DEFAULT_CHIP_SET, "TEAM_TOTAL"];
const KBO_CHIP_SET: PickCategoryKey[] = [...DEFAULT_CHIP_SET, "TEAM_TOTAL"];
// NHL has no "half" (hockey is period-based, not in supportsFirstHalf) but it
// does have a per-period linescore source, so it gets the P1/P2/P3 segment
// categories plus TEAM_TOTAL - no first-half keys.
// Plus one tile per hockey prop market, then Other props (lib/prop-category.ts).
const NHL_CHIP_SET: PickCategoryKey[] = [...DEFAULT_CHIP_SET, ...HOCKEY_PERIOD_CATEGORY_KEYS, "TEAM_TOTAL", ...propTileKeysForFamily("HOCKEY")];
// WNBA has a first-half score source (persistFinalScores' supportsFirstHalf)
// and a per-quarter one, so its first-half and quarter/2nd-half ML/Over/Under/
// Spread picks are real gradable categories - same chip set as NBA (no
// TD_PROP, basketball).
const WNBA_CHIP_SET: PickCategoryKey[] = [
  "FAV_ML",
  "DOG_ML",
  "SPREAD_MINUS",
  "SPREAD_PLUS",
  "OVER",
  "UNDER",
  "FIRST_HALF_ML",
  "FIRST_HALF_OVER",
  "FIRST_HALF_UNDER",
  "FIRST_HALF_SPREAD",
  ...QUARTER_SECOND_HALF_CATEGORY_KEYS,
  "TEAM_TOTAL",
  // Same basketball prop tiles as NBA (the family shares keys).
  ...propTileKeysForFamily("BASKETBALL"),
];

// Sport-specific chip sets, keyed by the sport's display label (uppercased)
// - chipSetForLeague looks this up and falls back to DEFAULT_CHIP_SET for
// every sport not listed here. A map instead of a growing ternary/switch so
// adding another sport's own set is one entry, not a new branch.
const CHIP_SET_BY_SPORT: Record<string, PickCategoryKey[]> = {
  MLB: MLB_CHIP_SET,
  NFL: NFL_CHIP_SET,
  NCAAF: NCAAF_CHIP_SET,
  NBA: NBA_CHIP_SET,
  NCAAB: NCAAB_CHIP_SET,
  NHL: NHL_CHIP_SET,
  WNBA: WNBA_CHIP_SET,
  KBO: KBO_CHIP_SET,
  // UFC fights: moneylines and round totals (grading.ts's MMA branch). No spreads.
  MMA: ["FAV_ML", "DOG_ML", "OVER", "UNDER"],
};

// The full universe of every PickCategoryKey value, independent of any one
// sport's own display chip set - getCapperCategoryRecord (picks.ts) relies
// on this to look up an arbitrary single category (which might be F5 ML,
// 1st Half ML, NRFI, or a segment category like Q1 Over) without it being
// filtered out by a sport-specific list like MLB_CHIP_SET, which deliberately
// does NOT include FIRST_HALF_ML (or NFL_CHIP_SET's FIRST_HALF_OVER/
// FIRST_HALF_UNDER/TD_PROP, or any segment category).
// Deduped: MLB_CHIP_SET already carries the baseball prop keys and OTHER_PROP.
export const ALL_CATEGORY_KEYS: PickCategoryKey[] = Array.from(
  new Set<PickCategoryKey>([
    ...MLB_CHIP_SET,
    "SPREAD",
    "FIRST_HALF_ML",
    "FIRST_HALF_OVER",
    "FIRST_HALF_UNDER",
    "FIRST_HALF_SPREAD",
    "TD_PROP",
    ...PROP_CATEGORY_KEYS,
    ...SEGMENT_CATEGORY_KEYS,
  ])
);

export function chipSetForLeague(sportName: string): PickCategoryKey[] {
  return CHIP_SET_BY_SPORT[sportName.toUpperCase()] ?? DEFAULT_CHIP_SET;
}

// Every sport with its own chip set (upper-case sport name -> keys); any other
// sport gets DEFAULT_CHIP_SET. For SQL that filters tile rows per sport in one
// statement (page-aggregate-fragments.ts's tileSetFilter).
export function chipSetsBySport(): Readonly<Record<string, readonly PickCategoryKey[]>> {
  return CHIP_SET_BY_SPORT;
}

type PickCategoryInput = {
  betType: Pick["betType"];
  period: Pick["period"];
  betDetail: string | null;
  odds: number;
  line: number | null;
  // Required (not optional) so every call site is forced to supply a real
  // value - a first-half moneyline pick's category depends on it (F5_ML vs
  // FIRST_HALF_ML below), and a forgotten/wrong value would silently blend
  // two different sports' first-half records together again.
  sportName: string;
  // Optional - only the MONEYLINE FAV_ML/DOG_ML split reads these, and only
  // when both are present (see favoriteOrUnderdog). Every real call site spreads
  // a full Pick row so they flow through automatically; the few that build a
  // partial object by hand simply fall back to the odds-sign heuristic.
  pickedSide?: PickedSide | null;
  mlFavoredSide?: PickedSide | null;
  // Required (null = a legacy row): the MONEYLINE odds-sign fallback only trusts a
  // STATED / MARKET price (see favoriteOrUnderdog), so a call site that forgot it
  // would silently file every unresolved moneyline as no category.
  oddsSource: OddsSource | null;
  // Optional for the same reason - only the PLAYER_PROP branch reads it, and
  // only real Pick rows created after PR #72's schema migration have it; a
  // hand-built partial object (e.g. the pre-insert duplicate check in
  // bulk-picks.ts, checked before any row exists to have a propMarket) omits
  // it and falls back to re-parsing betDetail, same as a legacy null row.
  propMarket?: Pick["propMarket"];
};

// Stamped next to every stored Pick.category (see createPicksWithEntitlementCheck
// and scripts/backfill-pick-category.ts). Bump it whenever pickCategory's output
// can change for an existing input, then re-run the backfill to restamp existing
// picks (it selects rows below this version). Nothing falls back to computing the
// category in JS - the /cappers specialist tags and category panel read the stored
// value - so until that backfill runs they reflect the old classification.
// pick-category-version-acceptance-test.ts pins pickCategory's outputs so changing
// them without bumping this fails a test.
// Version 5: every player prop gets its family's per-market key or OTHER_PROP
// (lib/prop-category.ts) instead of the blended TD_PROP - restamped by the
// backfill's --props scope.
export const PICK_CATEGORY_VERSION = 5;

export function pickCategory(pick: PickCategoryInput): PickCategoryKey | null {
  if (pick.betType === "MLP") return "MLP";
  if (pick.betType === "NRFI") {
    // NRFI and YRFI share one BetType (see nrfiSide's own comment for why -
    // side is derived from betDetail, never a separate stored value), but
    // they're opposite bets and must never be summed into one record.
    return nrfiSide(pick.betDetail) === "YES_RUN" ? "YRFI" : "NRFI";
  }

  if (pick.betType === "MONEYLINE") {
    if (pick.period === "FIRST_HALF") {
      // F5 ("first 5 innings") is MLB-only terminology - every other sport's
      // first-half moneyline pick gets its own FIRST_HALF_ML key instead of
      // sharing F5_ML, so an NFL capper's 1st-half ML record is never summed
      // together with an MLB capper's F5 ML record for someone who bets both.
      return pick.sportName.toUpperCase() === "MLB" ? "F5_ML" : "FIRST_HALF_ML";
    }
    const seg = segmentCategoryPeriod(pick.period);
    if (seg) return `${seg}_ML`;
    const side = favoriteOrUnderdog(pick);
    return side === "FAVORITE" ? "FAV_ML" : side === "UNDERDOG" ? "DOG_ML" : null;
  }

  if (pick.betType === "SPREAD") {
    // Quarter / 2nd-half / period spread: its own single <period>_SPREAD key
    // (no favorite/underdog split, same as the segment ML key). Never folded
    // into the full-game SPREAD_MINUS/PLUS record, and - unlike before -
    // never dropped as null.
    const seg = segmentCategoryPeriod(pick.period);
    if (seg) return `${seg}_SPREAD`;
    const side = spreadSide(pick);
    if (pick.period === "FIRST_HALF") {
      // Non-MLB first-half spread gets its own single FIRST_HALF_SPREAD key
      // (it's gradable now - persistFinalScores' first-half score sources -
      // and used to return null, silently vanishing from category stats).
      // MLB first-half spread keeps its favorite/underdog split, falling back
      // to plain SPREAD (not null) when the side can't be read.
      if (pick.sportName.toUpperCase() !== "MLB") return "FIRST_HALF_SPREAD";
      return side === "FAVORITE" ? "F5_SPREAD_MINUS" : side === "UNDERDOG" ? "F5_SPREAD_PLUS" : "SPREAD";
    }
    // Plain "SPREAD" (not null) when the pick is pick'em / has no usable line -
    // mirrors bucketKeyForPick's own SPREAD fallback bucket.
    return side === "FAVORITE" ? "SPREAD_MINUS" : side === "UNDERDOG" ? "SPREAD_PLUS" : "SPREAD";
  }

  if (pick.betType === "TEAM_TOTAL") {
    // One tile per sport regardless of period (see TEAM_TOTAL's own
    // comment) - unlike TOTAL below, which splits OVER/UNDER by period
    // (F5_OVER vs FIRST_HALF_OVER vs OVER), a team total's period doesn't
    // fork into a separate category at all.
    return "TEAM_TOTAL";
  }

  if (pick.betType === "TOTAL") {
    // The same reader grading uses (totalSideFromText), so the tile a total counts
    // toward is always the side it was graded on: "o/u 5.5 under" is an under,
    // "o5.5" / "u5.5" are read, and a sideless "Over/Under 8.5" has no side.
    const totalSide = totalSideFromText(pick.betDetail);
    const isOver = totalSide === "OVER";
    const isUnder = totalSide === "UNDER";
    if (pick.period === "FIRST_HALF") {
      // Same MLB-only vs everyone-else split as F5_ML/FIRST_HALF_ML above -
      // F5 is baseball-only terminology, every other sport's first-half
      // total gets its own FIRST_HALF_OVER/FIRST_HALF_UNDER key instead.
      // Unlike F5_ML's carve-out, this key isn't graded for every sport that
      // reaches it yet (see persistFinalScores' supportsFirstHalf - only
      // NFL/NCAAF/NBA have a first-half score source so far); any other
      // sport's first-half total pick gets a real category here but will
      // just sit ungraded (PENDING) until that sport gets its own score
      // source too.
      if (pick.sportName.toUpperCase() === "MLB") {
        if (isOver) return "F5_OVER";
        if (isUnder) return "F5_UNDER";
        return null;
      }
      if (isOver) return "FIRST_HALF_OVER";
      if (isUnder) return "FIRST_HALF_UNDER";
      return null;
    }
    const seg = segmentCategoryPeriod(pick.period);
    if (seg) {
      if (isOver) return `${seg}_OVER`;
      if (isUnder) return `${seg}_UNDER`;
      return null;
    }
    if (isOver) return "OVER";
    if (isUnder) return "UNDER";
    return null;
  }

  if (pick.betType === "PLAYER_PROP") {
    // Every market has its own key per sport family (lib/prop-category.ts):
    // "Joe Burrow Over 250 Passing Yards" is PASS_YDS_PROP, "Puka Nacua Anytime
    // TD" ANYTIME_TD_PROP, an NHL anytime goal ANYTIME_GOAL_PROP - never one
    // blended record, since their typical prices differ (~+150 vs ~-110). A
    // market the family has no key for, or a sport with no family, is OTHER_PROP.
    // propMarket, when set, is trusted directly. When it's null (rows
    // predating the column, and any manually-entered PLAYER_PROP pick, which
    // never runs through parsePlayerProp at all), betDetail is re-parsed with
    // the same shared football parser as import time, so legacy TD text still
    // resolves ANYTIME_TD_PROP and legacy yardage text its own key.
    // Malformed/unparseable PLAYER_PROP text returns null.
    // Version 5: the market's own key in the pick's sport family, else
    // OTHER_PROP (lib/prop-category.ts) - never the old blended TD_PROP.
    const market = pick.propMarket ?? parsePlayerProp(pick.betDetail ?? "")?.propMarket;
    return market ? propCategoryFor(pick.sportName, market) : null;
  }

  return null;
}

// Friendlier phrasing than PICK_CATEGORY_LABELS for a tag that reads as a
// sentence fragment next to a capper's name ("Underdog specialist") rather
// than a terse filter-chip label ("Dog ML").
const SPECIALIST_LABELS: Record<PickCategoryKey, string> = {
  MLP: "MLP specialist",
  FAV_ML: "Favorite specialist",
  DOG_ML: "Underdog specialist",
  SPREAD_MINUS: "Favorite spread specialist",
  SPREAD_PLUS: "Underdog spread specialist",
  SPREAD: "Spread specialist",
  OVER: "Overs specialist",
  UNDER: "Unders specialist",
  F5_ML: "First-half specialist",
  FIRST_HALF_ML: "First-half specialist",
  FIRST_HALF_OVER: "First-half overs specialist",
  FIRST_HALF_UNDER: "First-half unders specialist",
  FIRST_HALF_SPREAD: "First-half spread specialist",
  TD_PROP: "Player-prop specialist",
  ...propText("specialist"),
  NRFI: "NRFI specialist",
  YRFI: "YRFI specialist",
  F5_SPREAD_MINUS: "F5 favorite spread specialist",
  F5_SPREAD_PLUS: "F5 underdog spread specialist",
  F5_OVER: "F5 overs specialist",
  F5_UNDER: "F5 unders specialist",
  TEAM_TOTAL: "Team-total specialist",
  ...buildSegmentCategoryMap((period, side) => {
    const noun =
      side === "ML"
        ? "moneyline specialist"
        : side === "OVER"
          ? "overs specialist"
          : side === "UNDER"
            ? "unders specialist"
            : "spread specialist";
    return `${SEGMENT_PERIOD_LONG[period]} ${noun}`;
  }),
};

// A category holding at least this share of a capper's decided volume is a
// real concentration, not incidental - confirmed with the user alongside
// the win%-floor and RANKING_MIN_SAMPLE sample-floor below.
export const SPECIALIST_CONCENTRATION_THRESHOLD = 0.5;

export type SpecialistTag = { category: PickCategoryKey; label: string };

// Tags a capper as a specialist in one category when that category holds
// >=50% of their decided volume, has >=RANKING_MIN_SAMPLE decided picks of
// its own, AND its win% is at or above their overall win% - concentration
// alone isn't enough (that's just what they mostly bet, not what they're
// good at); this also requires it to actually be working. If more than one
// category clears all three bars, the one with the larger share wins.
export function computeSpecialistTag(picks: (Pick & { sport: { name: string } })[]): SpecialistTag | null {
  const decided = picks.filter((p) => p.status === "WIN" || p.status === "LOSS" || p.status === "PUSH");
  if (decided.length === 0) return null;

  const overall = { wins: 0, losses: 0 };
  const byCategory = new Map<PickCategoryKey, CategoryDecidedTotals>();
  for (const pick of decided) {
    if (pick.status === "WIN") overall.wins++;
    else if (pick.status === "LOSS") overall.losses++;

    const category = pickCategory({ ...pick, sportName: pick.sport.name });
    if (!category) continue;
    const totals = byCategory.get(category) ?? { wins: 0, losses: 0, pushes: 0 };
    if (pick.status === "WIN") totals.wins++;
    else if (pick.status === "LOSS") totals.losses++;
    else totals.pushes++;
    byCategory.set(category, totals);
  }

  return specialistFromCategoryTotals(decided.length, overall, byCategory);
}

export type CategoryDecidedTotals = { wins: number; losses: number; pushes: number };

// The specialist decision itself, over per-category decided totals instead of
// the picks - so the /cappers SQL path (which gets those totals from a GROUP BY)
// and computeSpecialistTag above share one implementation. `decidedTotal` counts
// every decided (W/L/P) pick including ones whose category is null, and
// `overall` is those same picks' wins/losses. `byCategory` must iterate in
// tie-break order (the category whose first decided pick is earlier by
// createdAt, id comes first): two categories can each hold exactly 50%, and the
// earlier one wins that tie.
export function specialistFromCategoryTotals(
  decidedTotal: number,
  overall: { wins: number; losses: number },
  byCategory: Iterable<[PickCategoryKey, CategoryDecidedTotals]>
): SpecialistTag | null {
  if (decidedTotal === 0) return null;
  const overallWinPct = winPctOf(overall.wins, overall.losses);

  let best: { category: PickCategoryKey; share: number } | null = null;
  for (const [category, totals] of byCategory) {
    const n = totals.wins + totals.losses + totals.pushes;
    const share = n / decidedTotal;
    if (share < SPECIALIST_CONCENTRATION_THRESHOLD) continue;
    if (n < RANKING_MIN_SAMPLE) continue;
    if (winPctOf(totals.wins, totals.losses) < overallWinPct) continue;
    if (!best || share > best.share) best = { category, share };
  }

  return best ? { category: best.category, label: SPECIALIST_LABELS[best.category] } : null;
}

// A capper's record over just their most recent N decided picks in one
// category - a "recent form" signal alongside the all-time record. Same
// winPct convention as everywhere else (wins / (wins + losses); pushes shown
// in the W-L-P string but not the %).
export type CategoryRecentForm = { wins: number; losses: number; pushes: number; winPct: number; count: number };

export type CategoryBreakdownItem = {
  key: PickCategoryKey;
  label: string;
  wins: number;
  losses: number;
  pushes: number;
  winPct: number;
  count: number; // decided picks: wins + losses + pushes
  // Populated ONLY when computeCategoryBreakdown is called with a recentForm
  // option AND this category has at least `minSample` decided picks - the
  // staleness-guard threshold below which "all-time" is still the honest
  // signal and no partial recent-form teaser is shown. Undefined for every
  // caller that doesn't ask for it (Dashboard / Reports / Cappers page).
  recent?: CategoryRecentForm | null;
};

// The /live and /cappers "category panel" shape: a per-sport breakdown plus
// each category's top-cappers leaderboard. Shared between
// pick-aggregates-cappers-adapter.ts's SQL getSportCategoryPanelData
// (production) and sport-category-panel-legacy.ts's raw-pick original (the
// parity-test/T2-harness-only reference it's compared against) - both
// deliberately produce this exact shape, so the type lives here rather than
// in either implementation, letting production code depend on the shape
// without depending on the legacy reference module itself.
export type CategoryLeaderboardEntry = {
  capperId: string;
  name: string;
  wins: number;
  losses: number;
  pushes: number;
  winPct: number;
};

export type SportCategoryPanelData = {
  breakdown: CategoryBreakdownItem[];
  // Keyed by PickCategoryKey, but sparse (a category with zero cappers past
  // the leaderboard's minimum-picks threshold just won't have an entry) -
  // Partial is the honest type for that rather than claiming every key is
  // always present.
  leaderboards: Partial<Record<PickCategoryKey, CategoryLeaderboardEntry[]>>;
};

// The two thresholds the /live game-card expander uses for the recent-form
// indicator (see game-picks-expander.tsx): only surface "last 20" once a
// capper has enough category volume for all-time to plausibly be stale.
export const CATEGORY_RECENT_FORM_MIN_SAMPLE = 100;
export const CATEGORY_RECENT_FORM_WINDOW = 20;

// The shared "most recent N decided picks" slice, newest-first by gameTime -
// the one implementation behind every recent-form readout. Feed it whatever
// slice the caller has already grouped: a single category's picks
// (computeCategoryBreakdown's per-category `recent`, below), or a capper's
// ENTIRE cross-category / cross-league history (the /live game card's
// capper-wide "Last 20 picks" row, via getCapperLeagueRecords -> the gated
// wrapper). winPct follows the house convention (wins / (wins + losses);
// pushes land in `count` and the W-L-P string but never the %). No
// sample-size gate here - the caller owns that decision.
export function recentRecordColumn(picks: Pick[], window: number): CategoryRecentForm {
  const lastN = picks
    .filter((p) => p.status === "WIN" || p.status === "LOSS" || p.status === "PUSH")
    .sort(comparePicksChronologicalDesc)
    .slice(0, window);
  const rs = computeStats(lastN);
  return {
    wins: rs.wins,
    losses: rs.losses,
    pushes: rs.pushes,
    winPct: rs.winPct,
    count: rs.wins + rs.losses + rs.pushes,
  };
}

// recentRecordColumn plus a minimum-graded-pick gate: the recent-`window`
// record, but only once `picks` holds at least `minGraded` decided
// (WIN/LOSS/PUSH) picks - otherwise null, so the caller shows nothing rather
// than a partial "last N". The /live "Last 20 picks" row passes
// window === minGraded === LEAGUE_RECORD_LAST_N.
export function recentPicksRecord(
  picks: Pick[],
  window: number,
  minGraded: number
): CategoryRecentForm | null {
  const decided = picks.filter(
    (p) => p.status === "WIN" || p.status === "LOSS" || p.status === "PUSH"
  );
  if (decided.length < minGraded) return null;
  return recentRecordColumn(decided, window);
}

// All-time record split by pickCategory (the same favorite/underdog,
// over/under classifier the Cappers-page filter chips use) - answers "am I
// better off following favorites or dogs, overs or unders" at a glance.
// Same shape as computeScorecard, just a different grouping key. `order`
// controls which categories appear and in what sequence - callers covering
// multiple sports at once (the Dashboard) must pass DEFAULT_CHIP_SET, since
// F5 ML and NRFI only mean anything for MLB; a single-sport view can pass
// chipSetForLeague(sportName) to get those back.
//
// `recentForm`, when given, additionally attaches item.recent: the record
// over that category's most recent `window` decided picks (by gameTime desc -
// the same axis computeMomentum uses for "recent"), but only for categories
// with >= `minSample` total decided picks. It's one recentRecordColumn() call
// on a slice of an already-grouped list, not a second classification pass -
// the same helper the /live game card's capper-wide "Last 20 picks" row uses.
export function computeCategoryBreakdown(
  picks: (Pick & { sport: { name: string } })[],
  order: PickCategoryKey[],
  recentForm?: { window: number; minSample: number }
): CategoryBreakdownItem[] {
  const byCategory = new Map<PickCategoryKey, Pick[]>();
  for (const pick of picks) {
    const key = pickCategory({ ...pick, sportName: pick.sport.name });
    if (!key) continue;
    const existing = byCategory.get(key);
    if (existing) existing.push(pick);
    else byCategory.set(key, [pick]);
  }

  const counts = order
    .filter((key) => byCategory.has(key))
    .map((key) => {
      const stats = computeStats(byCategory.get(key)!);
      return { category: key, wins: stats.wins, losses: stats.losses, pushes: stats.pushes };
    });
  const items = categoryBreakdownFromCounts(counts, order);
  if (!recentForm) return items;
  return items.map((item) => ({
    ...item,
    recent:
      item.count >= recentForm.minSample
        ? recentRecordColumn(byCategory.get(item.key)!, recentForm.window)
        : null,
  }));
}

// The single place per-category win/loss/push counts become tiles: label, winPct
// (pushes never enter the denominator), decided count, the caller's `order`, and
// the drop of any category with no decided pick. Shared by computeCategoryBreakdown
// (counts accumulated from picks in JS) and the SQL tile fragment
// (page-aggregate-fragments.ts categoryTilesSelect, counts grouped by the database),
// so legacy and SQL share one mapping. Rows for the same category are summed (the
// capper page sums a category's per-sport rows), keys outside `order` are ignored,
// and tiles carry no money field.
export function categoryBreakdownFromCounts(
  rows: { category: string; wins: number; losses: number; pushes: number }[],
  order: PickCategoryKey[]
): CategoryBreakdownItem[] {
  const byKey = new Map<string, { wins: number; losses: number; pushes: number }>();
  for (const r of rows) {
    const t = byKey.get(r.category);
    if (t) {
      t.wins += r.wins;
      t.losses += r.losses;
      t.pushes += r.pushes;
    } else byKey.set(r.category, { wins: r.wins, losses: r.losses, pushes: r.pushes });
  }
  return order
    .filter((key) => byKey.has(key))
    .map((key) => {
      const t = byKey.get(key)!;
      return {
        key,
        label: PICK_CATEGORY_LABELS[key],
        wins: t.wins,
        losses: t.losses,
        pushes: t.pushes,
        winPct: winPctOf(t.wins, t.losses),
        count: t.wins + t.losses + t.pushes,
      };
    })
    // A category the capper has placed picks in but has no graded pick in yet
    // (every pick still PENDING) would otherwise render as a dead "0-0 / 0%"
    // tile. Drop it so a tile only ever appears once there's a real record -
    // consistently across every surface this feeds: the capper page's two tile
    // sections, the Dashboard breakdown, the /live sport panel, and (via
    // computeLeagueRecordCards) the /live game-card record line.
    .filter((item) => item.count > 0);
}

// The "league-specific record card": for ONE bet-type category, a capper's
// record shown two ways - Overall (all leagues) and the current league only.
// Both come from the SAME pipeline as the category tiles
// (computeCategoryBreakdown -> computeStats), just fed different slices:
//   - category-scoped to `key`. A segment pick (Q1 / 2nd half / period)
//     classifies under its own <period>_<side> key, so a full-game key's card
//     never counts it; whether the segment key itself gets a card depends on
//     `categories` (ALL_CATEGORY_KEYS and the football/basketball/hockey chip
//     sets include the segment keys; DEFAULT_CHIP_SET and MLB do not).
//   - PENDING / CANCELLED excluded (computeStats)
//   - winPct always derived from that slice's own W-L count, never averaged
// Overall and League have NO minimum sample - one graded pick is enough (a
// category with zero graded picks gets no card at all, see
// computeCategoryBreakdown's count>0 filter).
//
// The /live game card's third record row, "Last 20 Picks", is NOT part of
// this card: it is capper-wide (every category, every league, segment
// picks included), computed once per capper in getCapperLeagueRecords via
// recentPicksRecord and gated at LEAGUE_RECORD_LAST_N graded picks.
export const LEAGUE_RECORD_LAST_N = 20;

export type LeagueRecordColumn = { wins: number; losses: number; pushes: number; winPct: number; count: number };
// A record's picks with a real price (priceOf, lib/parlay/scoring.ts), pushes out, and the sum of their
// break-evens: wins - impliedSum is the record's total edge.
export type PricedColumn = { wins: number; losses: number; impliedSum: number };
export type LeagueRecordCard = {
  category: PickCategoryKey;
  label: string;
  overall: LeagueRecordColumn;
  league: LeagueRecordColumn;
  // Only when the bundle was asked for pricing (CapperRecordBundleRequest.includePricing).
  priced?: { overall: PricedColumn; league: PricedColumn };
};

const EMPTY_LEAGUE_RECORD_COLUMN: LeagueRecordColumn = { wins: 0, losses: 0, pushes: 0, winPct: 0, count: 0 };

function toLeagueRecordColumn(item: {
  wins: number;
  losses: number;
  pushes: number;
  winPct: number;
  count: number;
}): LeagueRecordColumn {
  return { wins: item.wins, losses: item.losses, pushes: item.pushes, winPct: item.winPct, count: item.count };
}

// `categories` is the chip set the caller wants cards for (chipSetForLeague
// or ALL_CATEGORY_KEYS); a card is returned for every one the capper has at
// least one GRADED pick in. Order follows `categories`.
export function computeLeagueRecordCards(
  picks: (Pick & { sport: { name: string } })[],
  leagueSportName: string,
  categories: PickCategoryKey[]
): LeagueRecordCard[] {
  const overall = new Map(
    computeCategoryBreakdown(picks, categories).map((item) => [item.key, item] as const)
  );
  const league = new Map(
    computeCategoryBreakdown(
      picks.filter((p) => p.sport.name === leagueSportName),
      categories
    ).map((item) => [item.key, item] as const)
  );

  return categories
    .filter((key) => overall.has(key))
    .map((key) => {
      const o = overall.get(key)!;
      const l = league.get(key);
      return {
        category: key,
        label: o.label,
        overall: toLeagueRecordColumn(o),
        league: l ? toLeagueRecordColumn(l) : EMPTY_LEAGUE_RECORD_COLUMN,
      };
    });
}

// Dashboard/Reports read only Pick rows, so their caches are invalidated
// purely by pick mutations (see cacheKeys + the revalidateTag calls in the
// pick/capper server actions and the grade-picks cron). revalidate is the
// backstop for the one path that can't tag - opportunistic page-load grading,
// which runs during render where revalidateTag is illegal.
export const DASHBOARD_REPORTS_CACHE_TTL_SECONDS = 60;

// The stats pages (Dashboard summary and panels, /cappers, a capper's page) are tagged statsPages(userId), which
// background changes (grading, imports, copies) never clear: they catch up through the TTL above, which serves the
// last copy and rebuilds behind it. This caps how old that copy may be when it is shown: a visit within 5 minutes of
// the copy is served it at once; a later one (the first after a quiet stretch) waits for the rebuild that is already
// running and sees current numbers (cachedByTag maxStaleSeconds). No extra database read either way.
export const STATS_PAGES_MAX_STALE_SECONDS = 300;

export type UnitsChartPoint = { date: string; cumulativeUnits: number };
export type PickNumberChartPoint = { pickNumber: number; cumulativeUnits: number };

type CumulativeUnitsPoint<T extends SeriesPick = SeriesPick> = { pick: T; cumulativeUnits: number };

// The actual profit-curve math, shared by every consumer that needs a
// running cumulative-units total in chronological order - computeUnitsChartData
// (below, date-labeled x-axis) and computeUnitsChartByPickNumber /
// computeMaxDrawdown (index-labeled x-axis, for the capper comparison tool,
// which can't use calendar dates since two cappers' picks won't share
// days). One accumulation pass, two label projections - a date and a pick
// count are just two different names for the same position in this same
// series, not two different calculations.
// Exported only so units-series-parity.ts can check the dashboard's SQL series
// against it; generic so the parity check can carry extra fields through. Types only.
export function computeCumulativeUnitsSeries<T extends SeriesPick>(picks: T[]): CumulativeUnitsPoint<T>[] {
  const settled = [...picks]
    .filter((p) => p.status === "WIN" || p.status === "LOSS" || p.status === "PUSH")
    .sort(comparePicksChronological);

  let running = 0;
  return settled.map((pick) => {
    if (pick.status === "WIN") {
      running += unitsWonOnBet(pick.units, pick.odds);
    } else if (pick.status === "LOSS") {
      running -= pick.units;
    }
    return { pick, cumulativeUnits: round2(running) };
  });
}

export function computeUnitsChartData(picks: SeriesPick[]): UnitsChartPoint[] {
  return computeCumulativeUnitsSeries(picks).map((p) => ({
    date: formatEastern(p.pick.gameTime, { month: "short", day: "numeric" }),
    cumulativeUnits: p.cumulativeUnits,
  }));
}

// Same series as computeUnitsChartData, x-axis relabeled to "pick 1, 2,
// 3..." instead of calendar date - what the capper comparison tool's
// Overlay view plots both cappers on, so trajectory SHAPE is comparable
// regardless of how many picks each capper has logged or over what real
// date range.
export function computeUnitsChartByPickNumber(picks: SeriesPick[]): PickNumberChartPoint[] {
  return computeCumulativeUnitsSeries(picks).map((p, i) => ({
    pickNumber: i + 1,
    cumulativeUnits: p.cumulativeUnits,
  }));
}

// Largest peak-to-trough decline in cumulative units ever observed, walking
// the same chronological series computeUnitsChartData/
// computeUnitsChartByPickNumber use - the standard drawdown definition
// (running peak, not just "lowest point reached"), so a capper who went
// +10u then fell to +4u shows a 6u drawdown even though they're still up
// overall, not 0 just because they never went negative. Peak starts at 0
// (before any picks are placed, cumulative units is 0 by definition), so a
// capper's very first pick being a loss already counts as a real drawdown
// from that starting point, not a value waiting to be established. Returns
// 0 for a capper with no settled picks (or one whose picks only ever went
// up) - never negative.
export function computeMaxDrawdown(picks: SeriesPick[]): number {
  const series = computeCumulativeUnitsSeries(picks);
  let peak = 0;
  let maxDrawdown = 0;
  for (const point of series) {
    if (point.cumulativeUnits > peak) peak = point.cumulativeUnits;
    const drawdown = peak - point.cumulativeUnits;
    if (drawdown > maxDrawdown) maxDrawdown = drawdown;
  }
  return round2(maxDrawdown);
}
