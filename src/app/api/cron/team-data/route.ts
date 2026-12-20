import { revalidateTag } from "next/cache";
import { runCronLogged } from "@/server/data/cron-runs";
import { isAuthorizedCronRequest } from "@/server/data/refresh-rosters";
import { getCurrentUser } from "@/server/auth";
import { isFeatureEnabledForUser, ADMIN_OPS_CONSOLE_FLAG_KEY } from "@/server/data/feature-flags";
import { cacheKeys } from "@/lib/cache-keys";
import { seedTeams } from "@/server/data/team-seed";
import { ingestTeamLines, type TeamLinesLeagueOutcome } from "@/server/data/team-lines";
import { writeTeamProfiles } from "@/server/data/team-profiles";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Team data from ESPN's core API (see vercel.json for the nightly schedule), in order:
//   teams - the `teams` table, pro leagues then NCAAF / NCAAB (team-seed.ts). Idempotent; writes only changed rows.
//   lines - team_game_lines (team-lines.ts): resumes the current season's backfill / nightly top-up where it
//           left off and stops at LINES_BUDGET_MS, well inside maxDuration. A run that ends "partial" just
//           continues on the next run.
// `?steps=lines` (comma list) runs a subset - used to drive the backfill on demand.
//
// Two ways in, both fail closed:
//   GET  - the Vercel cron, Authorization: Bearer CRON_SECRET (rejected when CRON_SECRET is unset).
//   POST - an ops-console admin's own signed-in session (the admin_ops_console flag, same gate as /admin),
//          for running it on demand in production without a local script or the cron secret. Same-origin
//          POST only, so a cross-site link can't trigger it.
//   profiles - team_profile_snapshots (team-profiles.ts), after lines: one overwritten row per team, for the
//           leagues whose lines changed this run (every league when run without the lines step); then the
//           profiles cache tag is busted once.
const STEPS = ["teams", "lines", "profiles"] as const;
type Step = (typeof STEPS)[number];
// Measured from the run's start: leaves ~150 s of maxDuration for the profiles step (~280 pro + ~1,250 college
// ESPN reads, 8 in flight) plus slack. Only a backfill ever reaches it: a normal nightly run takes seconds.
const LINES_BUDGET_MS = 150_000;

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const run = runSteps(stepsOf(req));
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
  const run = runSteps(stepsOf(req));
  return runCronLogged("team-data", run);
}

function stepsOf(req: Request): Set<Step> {
  const raw = new URL(req.url).searchParams.get("steps");
  if (!raw) return new Set(STEPS);
  return new Set(raw.split(",").filter((s): s is Step => (STEPS as readonly string[]).includes(s)));
}

const runSteps = (steps: Set<Step>) => () => run(steps);

async function run(steps: Set<Step>): Promise<Response> {
  const start = Date.now();
  const body: Record<string, unknown> = { steps: [...steps] };
  let ok = true;
  let linesOutcomes: TeamLinesLeagueOutcome[] | null = null;

  if (steps.has("teams")) {
    const teams = await seedTeams();
    if (teams.wrote) revalidateTag(cacheKeys.teams());
    for (const l of teams.leagues) console.log(`[team-data] teams ${l.league}: ${l.status} ${l.teams} fetched, +${l.created} ~${l.updated}${l.error ? " (" + l.error + ")" : ""}`);
    body.teams = teams;
    ok &&= teams.leagues.every((l) => l.status === "ok");
  }

  if (steps.has("lines")) {
    const lines = await ingestTeamLines({ deadline: start + LINES_BUDGET_MS });
    for (const l of lines) {
      console.log(
        `[team-data] lines ${l.league} ${l.season ?? "-"}: ${l.status} ${l.fromDay ?? ""}..${l.throughDay ?? ""} days=${l.daysScanned} written=${l.gamesWritten} finals=${l.finalsWritten} noOdds=${l.finalsWithoutLine} skipped=${l.skippedDone} pruned=${l.prunedNonTeam}${l.error ? " (" + l.error + ")" : ""}`
      );
    }
    body.lines = { leagues: lines };
    ok &&= lines.every((l) => l.status !== "failed");
    linesOutcomes = lines;
  }

  if (steps.has("profiles")) {
    const profiles = await writeTeamProfiles({
      force: !steps.has("lines"),
      finalsWrittenByLeague: Object.fromEntries((linesOutcomes ?? []).map((l) => [l.league, l.finalsWritten])),
    });
    if (profiles.some((p) => p.written > 0)) revalidateTag(cacheKeys.teamProfilesTag());
    for (const p of profiles) console.log(`[team-data] profiles ${p.league}: ${p.status} written=${p.written} failed=${p.failedTeams}${p.noRecord ? " noRecord=" + p.noRecord : ""}${p.reason ? " (" + p.reason + ")" : ""}`);
    body.profiles = { leagues: profiles };
    ok &&= profiles.every((p) => p.status !== "failed");
  }

  return Response.json({ ok, ms: Date.now() - start, ...body });
}
