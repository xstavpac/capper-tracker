import { seedOddsSnapshot, LIVE_SPORTS } from "@/server/data/odds";
import { seedNflPropOddsForToday } from "@/server/data/nfl-prop-odds";
import { seedNhlGoalScorerOddsForToday } from "@/server/data/nhl-goal-scorer-odds";
import { classifyRefreshOddsRun } from "@/lib/odds-cron-status";
import { runCronLogged } from "@/server/data/cron-runs";
import { oddsSyncOutcome, recordFeedSyncs, type FeedSyncOutcome } from "@/server/data/feed-syncs";

export const dynamic = "force-dynamic";

// Vercel Cron hits this once daily at 05:05 UTC - 00:05 ET in winter (EST),
// 01:05 ET in summer (EDT) - early enough that none of that day's games have
// started yet. The snapshot row is keyed by Eastern date, so it does not exist
// from midnight ET until something seeds it; running just after midnight keeps
// that gap to minutes (it was 4 hours when this ran at 08:00 UTC), and the
// claim in odds-seed-claim.ts covers a page load that still gets there first.
// One run a day on purpose: seedNflPropOddsForToday below has no "already done
// today" guard, so a second run would buy the NFL prop odds twice.
// This seeds the day's OddsSnapshot cache (see
// getOddsForSport) with pregame lines, instead of letting whoever visits
// /live first - possibly after games are already underway - capture
// in-play pricing that then stays cached for the rest of the day.
//
// Response contract: `ok`/`status` reflect what actually happened, not a
// blanket success. A real Odds API failure (fetch_failed / no_api_key) is an
// "error" and returns HTTP 500 so a cron/uptime monitor trips on it - this is
// the failure mode that silently blanked the Live/odds board for stretches of
// late 2026. Every in-season sport coming back with zero games and no
// explicit failure is a softer "warning" (usually a real outage, occasionally
// a genuinely gameless day) - ok:false in the body, still HTTP 200.
export async function GET(req: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const authHeader = req.headers.get("authorization");
    if (authHeader !== "Bearer " + cronSecret) {
      return new Response("Unauthorized", { status: 401 });
    }
  }
  return runCronLogged("refresh-odds", run);
}

// The run itself, logged to cron_runs (start, end, status, rows touched) by
// runCronLogged - only after the auth check above passes.
async function run(): Promise<Response> {
  const results = await Promise.all(LIVE_SPORTS.map((sport) => seedOddsSnapshot(sport.key)));
  // One feed_syncs statement for the Feed health tab (best-effort, never throws).
  await recordFeedSyncs(
    "odds",
    results.map((r) => oddsSyncOutcome(r.sportKey, r.status)).filter((o): o is FeedSyncOutcome => o !== null)
  );

  const { ok, status, httpStatus } = classifyRefreshOddsRun(results);
  const creditsRemaining = results.map((r) => r.creditsRemaining).find((c) => c !== null) ?? null;
  const perSport = results.map((r) => ({ sport: r.sportKey, status: r.status, games: r.games }));

  console.log(
    "[refresh-odds-run]",
    JSON.stringify({
      status,
      creditsRemaining,
      failed: results.filter((r) => r.status === "fetch_failed" || r.status === "no_api_key").map((r) => r.sportKey),
      results: perSport,
    })
  );

  // The games each sport's seed just wrote (null when it wrote nothing - the row was already there, off season, a
  // failed fetch): handed to the prop steps below so they never read the row back. Without them a step reads the
  // ~5 KB summary instead (nfl-prop-odds.ts gamesForPropSeed).
  const written = (sportKey: string) => results.find((r) => r.sportKey === sportKey)?.written ?? undefined;

  // NFL player-prop odds - a follow-up step on the SAME cron run, not a
  // separate poll cycle. Uses the NFL games the bulk seed above just wrote
  // (no_snapshot/no_games_to_fetch if there's nothing to attach props to -
  // off-season, no API key, or the bulk fetch itself failed, all already
  // reflected in `results` above). Deliberately never affects `ok`/
  // `httpStatus`: this is the lower-priority market by design (see the
  // 95% credit gate in nfl-prop-odds.ts) and its own failure/skip modes are
  // informational, not cron-health signals the way the core game-lines
  // fetch's are.
  const nflProps = await seedNflPropOddsForToday(written("americanfootball_nfl"));
  console.log(
    "[refresh-odds-run] nfl-props",
    JSON.stringify({
      status: nflProps.status,
      eventsFetched: nflProps.eventsFetched,
      eventsSkippedCreditGate: nflProps.eventsSkippedCreditGate,
      eventsFailed: nflProps.eventsFailed,
    })
  );

  // NHL event-level odds (anytime goal scorer + the 3-way moneyline) - same
  // kind of follow-up step, for today's games only (see nhl-goal-scorer-odds.ts). Never affects
  // `ok`/`httpStatus` either, including when it throws: the game-lines seed
  // above has already succeeded or failed on its own.
  let nhlGoalScorer: { status: string; eventsFetched: number; eventsSkippedCreditGate: number; eventsFailed: number };
  try {
    const seeded = await seedNhlGoalScorerOddsForToday(written("icehockey_nhl"));
    nhlGoalScorer = {
      status: seeded.status,
      eventsFetched: seeded.eventsFetched,
      eventsSkippedCreditGate: seeded.eventsSkippedCreditGate,
      eventsFailed: seeded.eventsFailed,
    };
  } catch (err) {
    console.error("[refresh-odds-run] nhl-goal-scorer threw", JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    nhlGoalScorer = { status: "error", eventsFetched: 0, eventsSkippedCreditGate: 0, eventsFailed: 0 };
  }
  console.log("[refresh-odds-run] nhl-goal-scorer", JSON.stringify(nhlGoalScorer));

  return Response.json(
    {
      ok,
      status,
      creditsRemaining,
      results: perSport,
      nhlGoalScorer,
      nflProps: {
        status: nflProps.status,
        eventsFetched: nflProps.eventsFetched,
        eventsSkippedCreditGate: nflProps.eventsSkippedCreditGate,
        eventsFailed: nflProps.eventsFailed,
      },
    },
    { status: httpStatus }
  );
}
