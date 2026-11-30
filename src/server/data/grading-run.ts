// One sport's grading for one grade-picks cron run: the four passes the route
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
import { getSportIdByName } from "@/server/data/sport-ids";
import { gradePickPool, loadCandidatePool, readDuePendingPicks, readFuzzyGradedPicks, regradeFuzzyPool } from "@/server/data/grading";
import { gradeLegPool, readDuePendingLegs, readFuzzyGradedLegs, regradeFuzzyLegPool } from "@/server/data/parlay-grading";

// The batch caps gradeAllPendingPicks / gradeAllPendingLegs default to.
export const MAX_PICKS_PER_RUN = 500;
export const MAX_LEGS_PER_RUN = 500;

export type SportGradingRun = {
  grading: { graded: number; notMatched: number; remaining: number; changedUserIds: Set<string> };
  regrading: { checked: number; upgraded: number; changedUserIds: Set<string> };
  legGrading: { graded: number; notMatched: number; remaining: number };
  legRegrading: { checked: number; upgraded: number };
  // Per-phase wall-clock for the route's grade-picks-run log line. gradeMs
  // includes the four set reads and the shared pool read.
  timing: { gradeMs: number; regradeMs: number; legGradeMs: number; legRegradeMs: number };
};

export async function gradeSportRun(sportKey: string, sportName: string): Promise<SportGradingRun> {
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
      legGrading: { graded: 0, notMatched: 0, remaining: 0 },
      legRegrading: { checked: 0, upgraded: 0 },
      timing: { gradeMs: lap(), regradeMs: 0, legGradeMs: 0, legRegradeMs: 0 },
    };
  }

  const pending = await readDuePendingPicks(sportId, MAX_PICKS_PER_RUN);
  const fuzzy = await readFuzzyGradedPicks(sportId);
  const pendingLegs = await readDuePendingLegs(sportId, MAX_LEGS_PER_RUN);
  const fuzzyLegs = await readFuzzyGradedLegs(sportId);
  const times = [...pending.toProcess, ...fuzzy, ...pendingLegs.toProcess, ...fuzzyLegs].map((r) => r.gameTime.getTime());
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

  return {
    grading: { ...graded, remaining: pending.remaining },
    regrading,
    legGrading: { ...legGraded, remaining: pendingLegs.remaining },
    legRegrading,
    timing: { gradeMs, regradeMs, legGradeMs, legRegradeMs },
  };
}
