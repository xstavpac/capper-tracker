// One sport's grading for one grade-picks cron run (plus a fifth, My Parlays' own-graded legs: sent-parlay-grading.ts):
// the four passes the route
// used to call one by one (gradeAllPendingPicks, regradeAllFuzzyMatchedPicks,
// gradeAllPendingLegs, regradeAllFuzzyMatchedLegs), now sharing ONE candidate
// pool read. Each pass used to read its own pool, every run, each spanning
// its oldest pick - 2 days to its newest + 2 days.
//
// Order: the four sets are read first, then the pool (merged +-6 h windows
// around every pick and leg in them - candidatePoolWhere), then the passes run
// in the old order against it. Reading the fuzzy set before this run's grading
// pass only leaves out picks this pass grades fuzzy right now, and those can't
// be upgraded against the same pool anyway: grading already takes an exact
// match over a fuzzy one, so a pick graded fuzzy here has no exact candidate.
// The next run checks them, as it would have.
//
// Fuzzy-recheck gate (FuzzyRecheckGate below): the fuzzy re-grade only acts on
// an EXACT match, so a fuzzy-graded pick can only change when a final it could
// exactly match shows up within its +-6 h window - a newly stored final, or an
// existing one whose teams / start time were just corrected. The cron re-reads
// only those picks, not every fuzzy pick in the 14-day lookback every run.
import { prisma } from "@/lib/prisma";
import { getSportIdByName } from "@/server/data/sport-ids";
import {
  gradePickPool,
  loadCandidatePool,
  readDuePendingPicks,
  readFuzzyGradedPicks,
  readNewFinalTimes,
  regradeFuzzyPool,
  type DuePendingPick,
  type GameResultChange,
} from "@/server/data/grading";
import { gradeLegPool, readDuePendingLegs, readFuzzyGradedLegs, regradeFuzzyLegPool } from "@/server/data/parlay-grading";
import { gradeSentLegPool, readDueSentLegs } from "@/server/data/sent-parlay-grading";

// The batch caps gradeAllPendingPicks / gradeAllPendingLegs default to.
export const MAX_PICKS_PER_RUN = 500;
export const MAX_LEGS_PER_RUN = 500;

export type SportGradingRun = {
  grading: { graded: number; notMatched: number; remaining: number; changedUserIds: Set<string> };
  regrading: { checked: number; upgraded: number; changedUserIds: Set<string> };
  // changedUserIds: users whose MLP picks (lib/mlp.ts) a leg pass settled or re-settled.
  legGrading: { graded: number; notMatched: number; remaining: number; changedUserIds: Set<string> };
  legRegrading: { checked: number; upgraded: number; changedUserIds: Set<string> };
  // My Parlays legs graded on their own (sent-parlay-grading.ts): lineAdjusted and Hybrid legs.
  sentLegGrading: { graded: number; notMatched: number; remaining: number };
  // Per-phase wall-clock for the route's grade-picks-run log line. gradeMs
  // includes the four set reads and the shared pool read.
  timing: { gradeMs: number; regradeMs: number; legGradeMs: number; legRegradeMs: number; sentLegGradeMs: number };
  // What this run already holds, for the live snapshot (live-snapshot-cron.ts) - no extra read:
  // the sport's id, the due pending picks read above (before grading) and the ones this run graded.
  snapshot: { sportId: string | null; duePending: DuePendingPick[]; gradedIds: string[] };
};

// Which fuzzy picks this run re-checks.
//   "since": only picks with a final stored since `since` (game_results.createdAt,
//            set once by the DB on insert) within +-6 h of their game time, plus
//            finals this run's own score refresh corrected (teams / start time).
//   "all":   every fuzzy pick in the lookback (the old behaviour): the daily
//            sweep, and whenever there's no recent OK run to measure "since" from.
// createdAt can't see an in-place correction made OUTSIDE this run (the 06:55
// refresh-scores cron, page-load refreshes, repair scripts) or a user editing a
// fuzzy pick - the daily sweep re-checks those within a day.
export type FuzzyRecheckGate = { mode: "all"; why: "daily sweep" | "no recent OK run" } | { mode: "since"; since: Date };

// The first run at or after this UTC hour each day re-checks every fuzzy pick:
// just after refresh-scores (06:55 UTC), whose corrections createdAt can't see.
export const FUZZY_SWEEP_HOUR_UTC = 7;
// "since" reaches this far before the last OK run's start: clock skew between
// the function and the DB, and finals stored while that run was reading. An
// overlap only costs an extra check, never a missed one.
export const FUZZY_GATE_OVERLAP_MS = 5 * 60_000;
// No OK run for this long (an outage, failing runs): re-check everything.
export const FUZZY_GATE_MAX_GAP_MS = 2 * 3600_000;

// Pure: the gate for a run at `now`, given when the last OK grade-picks run started.
export function fuzzyRecheckGate(lastOkStart: Date | null, now: Date): FuzzyRecheckGate {
  if (!lastOkStart || now.getTime() - lastOkStart.getTime() > FUZZY_GATE_MAX_GAP_MS) return { mode: "all", why: "no recent OK run" };
  const sweepAt = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), FUZZY_SWEEP_HOUR_UTC);
  if (lastOkStart.getTime() < sweepAt && now.getTime() >= sweepAt) return { mode: "all", why: "daily sweep" };
  return { mode: "since", since: new Date(lastOkStart.getTime() - FUZZY_GATE_OVERLAP_MS) };
}

// The route's gate for this run: one cron_runs read per run (this run's own row
// is still RUNNING, so the latest OK row is the previous run).
export async function loadFuzzyRecheckGate(now: Date = new Date(Date.now())): Promise<FuzzyRecheckGate> {
  const last = await prisma.cronRun.findFirst({
    where: { name: "grade-picks", status: "OK", startedAt: { lt: now } },
    orderBy: { startedAt: "desc" },
    select: { startedAt: true },
  });
  return fuzzyRecheckGate(last?.startedAt ?? null, now);
}

// The game times the gate re-checks fuzzy picks around, or undefined = all.
async function fuzzyRecheckTimes(sportKey: string, gate: FuzzyRecheckGate | undefined, changes: GameResultChange[]): Promise<number[] | undefined> {
  if (!gate || gate.mode === "all") return undefined;
  const times = await readNewFinalTimes(sportKey, gate.since);
  // Finals this run's persistFinalScores corrected in place: their start time
  // now and before, read by externalId (a teams-only change doesn't carry it).
  const mine = changes.filter((c) => c.sportKey === sportKey);
  for (const c of mine) if (c.gameDate) times.push(Date.parse(c.gameDate.from), Date.parse(c.gameDate.to));
  if (mine.length > 0) {
    const rows = await prisma.gameResult.findMany({
      where: { sportKey, externalId: { in: mine.map((c) => c.externalId) } },
      select: { gameDate: true },
    });
    for (const r of rows) times.push(r.gameDate.getTime());
  }
  return times.filter((t) => Number.isFinite(t));
}

export async function gradeSportRun(
  sportKey: string,
  sportName: string,
  // The route passes the run's fuzzy gate and this sport's score-refresh
  // changes. Without a gate every fuzzy pick is re-checked.
  opts: { fuzzyGate?: FuzzyRecheckGate; changes?: GameResultChange[] } = {}
): Promise<SportGradingRun> {
  let t = Date.now();
  const lap = () => {
    const now = Date.now();
    const ms = now - t;
    t = now;
    return ms;
  };

  const sportId = await getSportIdByName(sportName);
  if (!sportId) {
    return {
      grading: { graded: 0, notMatched: 0, remaining: 0, changedUserIds: new Set() },
      regrading: { checked: 0, upgraded: 0, changedUserIds: new Set() },
      legGrading: { graded: 0, notMatched: 0, remaining: 0, changedUserIds: new Set() },
      legRegrading: { checked: 0, upgraded: 0, changedUserIds: new Set() },
      sentLegGrading: { graded: 0, notMatched: 0, remaining: 0 },
      timing: { gradeMs: lap(), regradeMs: 0, legGradeMs: 0, legRegradeMs: 0, sentLegGradeMs: 0 },
      snapshot: { sportId: null, duePending: [], gradedIds: [] },
    };
  }

  const pending = await readDuePendingPicks(sportId, MAX_PICKS_PER_RUN);
  const fuzzy = await readFuzzyGradedPicks(sportId, await fuzzyRecheckTimes(sportKey, opts.fuzzyGate, opts.changes ?? []));
  const pendingLegs = await readDuePendingLegs(sportId, MAX_LEGS_PER_RUN);
  const fuzzyLegs = await readFuzzyGradedLegs(sportId);
  const sentLegs = await readDueSentLegs(sportName);
  const times = [...pending.toProcess, ...fuzzy, ...pendingLegs.toProcess, ...fuzzyLegs, ...sentLegs.toProcess].map((r) => r.gameTime.getTime());
  // One read for every pass; none when the sport has nothing to grade.
  const pool = await loadCandidatePool(sportKey, times);

  const graded = await gradePickPool(pending.toProcess, sportKey, sportName, pool);
  const gradeMs = lap();
  const regrading = await regradeFuzzyPool(fuzzy, sportKey, sportName, pool);
  const regradeMs = lap();
  const legGraded = await gradeLegPool(pendingLegs.toProcess, sportKey, sportName, pool);
  const legGradeMs = lap();
  const legRegrading = await regradeFuzzyLegPool(fuzzyLegs, sportKey, sportName, pool);
  const legRegradeMs = lap();
  const sentLegGraded = await gradeSentLegPool(sentLegs.toProcess, sportKey, sportName, pool);
  const sentLegGradeMs = lap();

  return {
    grading: { ...graded, remaining: pending.remaining },
    regrading,
    legGrading: { ...legGraded, remaining: pendingLegs.remaining },
    legRegrading,
    sentLegGrading: { ...sentLegGraded, remaining: sentLegs.remaining },
    timing: { gradeMs, regradeMs, legGradeMs, legRegradeMs, sentLegGradeMs },
    snapshot: { sportId, duePending: pending.toProcess, gradedIds: graded.gradedIds },
  };
}
