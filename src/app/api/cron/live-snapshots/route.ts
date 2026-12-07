import { isAuthorizedCronRequest } from "@/server/data/refresh-rosters";
import { runLiveSnapshots } from "@/server/data/live-snapshot-cron";

export const dynamic = "force-dynamic";
// A live run is a gate read, the cached score feeds, one key read and one INSERT ... SELECT: seconds
// at 10k users (live-snapshot-cron.ts). Half of this is the budget it must stay under.
export const maxDuration = 60;

// Every 5 minutes, at :02, :07, ... (vercel.json: off :00 / :30, so a row never samples the moment
// games tip off). live_snapshots' only writer; see server/data/live-snapshot-cron.ts. Grades nothing.
// Fails closed like ev-check: with CRON_SECRET unset every request is rejected.
//
// One JSON log line per run, tagged "live-snapshots-cron" (the fields are LiveSnapshotRunSummary).
// Not logged to cron_runs: like ev-check, most runs are idle (one gate read), and two cron_runs
// writes per 5-minute run would cost more than the run.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }
  try {
    const summary = await runLiveSnapshots(new Date());
    console.log(JSON.stringify({ tag: "live-snapshots-cron", ...summary }));
    return Response.json(summary);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ tag: "live-snapshots-cron", error }));
    return Response.json({ error }, { status: 500 });
  }
}
