import { revalidateTag } from "next/cache";
import { persistFinalScores, type GameResultChange } from "@/server/data/grading";
import { gradeSportRun, loadFuzzyRecheckGate } from "@/server/data/grading-run";
import { RESOLVABLE_SPORT_KEYS, LIVE_SPORTS, scoreFeedFetches, type ScoreGame } from "@/server/data/odds";
import { trackScoreSync, withFeedSyncs } from "@/server/data/feed-syncs";
import { cacheKeys } from "@/lib/cache-keys";
import { runCronLogged } from "@/server/data/cron-runs";
import { cleanupLiveSnapshots, writeCronLiveSnapshots, type SportSnapshotInput } from "@/server/data/live-snapshot-cron";
import { cleanupSettledParlays, stampSettledParlays } from "@/server/data/sent-parlay-settle";

export const dynamic = "force-dynamic";
// Pro plan default (15s) isn't enough headroom for a sport with a large
// pending backlog (score fetch + GameResult query + up to 500 picks' worth
// of matching/writes). Bounded well under Pro's 300s ceiling - if a run ever
// needs longer than this, that's a signal to lower maxPicks per gradeAllPendingPicks
// call, not to keep raising this.
export const maxDuration = 60;

// Runs every 15 minutes, at :07 / :22 / :37 / :52 (see vercel.json: off :00 / :30, so the live
// snapshot it writes never samples the moment games tip off) - the automatic counterpart to the
// page-load grading /picks and /live/[gameId] already do. Those two remain
// in place as a fast path (nobody waits 15 minutes to see a pick they just
// watched finish); this route is what grades everyone else's picks even when
// no one happens to be looking at those two pages. Every sport in
// RESOLVABLE_SPORT_KEYS gets its scores refreshed and its pending picks
// (across ALL users, not just whoever's browsing) graded in the same run.
// Parlay legs are the one exception to the page-load fast path - they have
// no page-load-triggered grading yet, so this cron is the only place they
// get graded at all (see parlay-grading.ts). Each leg grade/regrade pass
// also recomputes any ParlayBet it may have just resolved.
//
// Instrumentation: this route emits one structured console.log line tagged
// "grade-picks-run" per invocation - total wall-clock, per-sport per-phase
// durations, and the graded / not-matched / remaining counts already
// computed by the grading functions. It is measurement only: no query, no
// write, no locking, no retry, no branching on the captured values, and the
// HTTP response body is unchanged. See docs/c4-grading-throughput.md for why
// (we measure before deciding whether to tune the cron or move to a queue).

// Awaits `fn` and returns its value alongside the elapsed milliseconds. Pure
// timing wrapper - preserves the original sequential await order.
async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const start = Date.now();
  const value = await fn();
  return [value, Date.now() - start];
}

export async function GET(req: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const authHeader = req.headers.get("authorization");
    if (authHeader !== "Bearer " + cronSecret) {
      return new Response("Unauthorized", { status: 401 });
    }
  }
  return runCronLogged("grade-picks", run);
}

// The run itself, logged to cron_runs (start, end, status, rows touched) by
// runCronLogged - only after the auth check above passes.
async function run(): Promise<Response> {
  const runStart = Date.now();
  // Each sport's part of the run, for the live snapshots after it (live-snapshot-cron.ts).
  const snapshotInputs: SportSnapshotInput[] = [];

  // Each league's score pull is recorded in feed_syncs (one statement after
  // the batch) for the ops console's Feed health tab.
  // Which fuzzy-graded picks this run re-checks (grading-run.ts): one
  // cron_runs read for the whole run, before any sport.
  const fuzzyGate = await loadFuzzyRecheckGate();

  const results = await withFeedSyncs("scores", (scoreSyncs) => Promise.all(
    RESOLVABLE_SPORT_KEYS.map(async (sportKey) => {
      const sportName = LIVE_SPORTS.find((s) => s.key === sportKey)?.label;
      if (!sportName) return { sport: sportKey, skipped: true, changedUserIds: new Set<string>(), timing: null };

      // Every start-time / team change persistFinalScores makes to an existing
      // row, old -> new, so it lands in this run's cron_runs summary.
      const gameResultChanges: GameResultChange[] = [];
      // The feed persistFinalScores reads anyway (live games too): the live snapshot's scores.
      const games: ScoreGame[] = [];
      const [persisted, persistMs] = await timed(() =>
        trackScoreSync(sportKey, scoreSyncs, scoreFeedFetches(sportKey), () => persistFinalScores(sportKey, gameResultChanges, games))
      );
      // The four grading passes against one shared candidate pool read (grading-run.ts).
      const {
        grading,
        regrading,
        legGrading,
        legRegrading,
        sentLegGrading,
        timing: { gradeMs, regradeMs, legGradeMs, legRegradeMs, sentLegGradeMs },
        snapshot,
      } = await gradeSportRun(sportKey, sportName, { fuzzyGate, changes: gameResultChanges });
      snapshotInputs.push({ sportKey, sportName, games, capped: grading.remaining > 0, ...snapshot });

      return {
        sport: sportKey,
        persisted,
        gameResultChanges,
        grading,
        regrading,
        legGrading,
        legRegrading,
        sentLegGrading,
        changedUserIds: new Set([
          ...grading.changedUserIds,
          ...regrading.changedUserIds,
          ...legGrading.changedUserIds,
          ...legRegrading.changedUserIds,
        ]),
        timing: {
          persistMs,
          gradeMs,
          regradeMs,
          legGradeMs,
          legRegradeMs,
          graded: grading.graded,
          notMatched: grading.notMatched,
          remaining: grading.remaining,
          legRemaining: legGrading.remaining,
          sentLegGradeMs,
          sentLegsGraded: sentLegGrading.graded,
        },
      };
    })
  ));

  // Only the users whose pick status actually changed this run get their
  // Dashboard cache busted - never a global flush. Leg grading is
  // deliberately not included: that cached surface reads only Pick rows
  // (parlay stats are a separate uncached query).
  // Live snapshots (source 1) for every user with a live pick, then the 6 AM CT cleanup.
  // Never allowed to fail the grading run: an error is logged and the run carries on.
  const liveSnapshots = await timed(async () => {
    try {
      const written = await writeCronLiveSnapshots(snapshotInputs, new Date());
      const cleanedUp = await cleanupLiveSnapshots(new Date());
      return { ...written, cleanedUp };
    } catch (err) {
      console.error("[live-snapshots] cron snapshot failed:", err);
      return { error: err instanceof Error ? err.message : String(err) };
    }
  });
  console.log(JSON.stringify({ tag: "live-snapshots-run", ms: liveSnapshots[1], ...liveSnapshots[0] }));

  // My Parlays (sent-parlay-settle.ts): stamp settledAt on the parlays this run's grades (or the clock) settled, then,
  // in the 6 AM CT hour, delete the ones settled more than 24 h ago. Never allowed to fail the grading run.
  const sentParlays = await timed(async () => {
    try {
      const settled = await stampSettledParlays(new Date());
      const deleted = await cleanupSettledParlays(new Date());
      return { settled, deleted };
    } catch (err) {
      console.error("[sent-parlays] settle / cleanup failed:", err);
      return { error: err instanceof Error ? err.message : String(err) };
    }
  });
  console.log(JSON.stringify({ tag: "sent-parlays-settle", ms: sentParlays[1], ...sentParlays[0] }));

  const changedUserIds = new Set<string>(results.flatMap((r) => [...r.changedUserIds]));
  for (const userId of changedUserIds) {
    revalidateTag(cacheKeys.dashboard(userId));
  }

  // Measurement only (see docs/c4-grading-throughput.md). One line per run so
  // run duration, per-phase timing, and `remaining` (backlog left after the
  // run) are queryable from Vercel runtime logs without opening each response
  // body.
  console.log(
    JSON.stringify({
      tag: "grade-picks-run",
      totalMs: Date.now() - runStart,
      invalidatedUsers: changedUserIds.size,
      sports: results.map((r) => (r.timing ? { sport: r.sport, ...r.timing } : { sport: r.sport, skipped: true })),
    })
  );

  return Response.json({
    ok: true,
    invalidatedUsers: changedUserIds.size,
    results: results.map(({ changedUserIds: _o, timing: _t, grading, regrading, legGrading, legRegrading, ...rest }) => ({
      ...rest,
      ...(grading ? { grading: { graded: grading.graded, notMatched: grading.notMatched, remaining: grading.remaining } } : {}),
      ...(regrading ? { regrading: { checked: regrading.checked, upgraded: regrading.upgraded } } : {}),
      ...(legGrading ? { legGrading: { graded: legGrading.graded, notMatched: legGrading.notMatched, remaining: legGrading.remaining } } : {}),
      ...(legRegrading ? { legRegrading: { checked: legRegrading.checked, upgraded: legRegrading.upgraded } } : {}),
    })),
  });
}
