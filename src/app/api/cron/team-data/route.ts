import { revalidateTag } from "next/cache";
import { runCronLogged } from "@/server/data/cron-runs";
import { isAuthorizedCronRequest } from "@/server/data/refresh-rosters";
import { getCurrentUser } from "@/server/auth";
import { isFeatureEnabledForUser, ADMIN_OPS_CONSOLE_FLAG_KEY } from "@/server/data/feature-flags";
import { cacheKeys } from "@/lib/cache-keys";
import { seedTeams } from "@/server/data/team-seed";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Team data from ESPN's core API (see vercel.json for the nightly schedule): the pro `teams` table
// (team-seed.ts). Idempotent - a run with nothing new writes nothing.
//
// Two ways in, both fail closed:
//   GET  - the Vercel cron, Authorization: Bearer CRON_SECRET (rejected when CRON_SECRET is unset).
//   POST - an ops-console admin's own signed-in session (the admin_ops_console flag, same gate as /admin),
//          for running it on demand in production without a local script or the cron secret. Same-origin
//          POST only, so a cross-site link can't trigger it.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }
  return runCronLogged("team-data", run);
}

export async function POST(req: Request) {
  const viaSecret = isAuthorizedCronRequest(req.headers.get("authorization"), process.env.CRON_SECRET);
  if (!viaSecret) {
    const user = await getCurrentUser();
    if (!user || !(await isFeatureEnabledForUser(ADMIN_OPS_CONSOLE_FLAG_KEY, user.id))) {
      return new Response("Not found", { status: 404 });
    }
  }
  return runCronLogged("team-data", run);
}

async function run(): Promise<Response> {
  const start = Date.now();
  const teams = await seedTeams();
  if (teams.wrote) revalidateTag(cacheKeys.teams());
  for (const l of teams.leagues) console.log(`[team-data] teams ${l.league}: ${l.status} ${l.teams} fetched, +${l.created} ~${l.updated}${l.error ? " (" + l.error + ")" : ""}`);
  return Response.json({
    ok: teams.leagues.every((l) => l.status === "ok"),
    ms: Date.now() - start,
    teams,
  });
}
