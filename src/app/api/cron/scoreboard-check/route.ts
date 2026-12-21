import { isAuthorizedCronRequest } from "@/server/data/refresh-rosters";
import { runCronLogged } from "@/server/data/cron-runs";
import { checkAndRepairScoreboard } from "@/server/data/capper-day-records";

export const dynamic = "force-dynamic";
// One recount of the scoreboard from picks (a few seconds on prod), plus a repair only when it found drift.
export const maxDuration = 60;

// Daily at 08:30 UTC (3:30 am Eastern; see vercel.json), after db-stats-snapshot (08:15), off-peak. Checks that the
// daily scoreboard (capper_day_records) still matches the picks and repairs it if not - see checkAndRepairScoreboard.
// Drift means some write reached picks without the triggers, so a run that found any is logged as a WARNING even
// though it repaired it.
//
// Fails closed like refresh-rosters: with CRON_SECRET unset every request is rejected.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }
  return runCronLogged("scoreboard-check", run);
}

async function run(): Promise<Response> {
  return Response.json(await checkAndRepairScoreboard());
}
