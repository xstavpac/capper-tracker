// The Live line's server + local merge (live-points.ts mergeServerAndLocal) and the grade-picks
// cron's off-the-hour schedule. Pure - no DB. Run with:
//   npx tsx src/lib/live-points-merge-acceptance-test.ts
import { readFileSync } from "fs";
import { join } from "path";
import { LOCAL_NEAR_SERVER_MS, mergeLivePoints, mergeServerAndLocal } from "@/lib/live-points";
import { chicagoHour, cleanupCutoffDayKey, cleanupDue, RETENTION_DAYS } from "@/server/data/live-snapshot-cron";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const M = 60 * 1000;
const T0 = Date.parse("2026-12-02T01:07:00Z");

check("window is half a cron tick", LOCAL_NEAR_SERVER_MS, 2.5 * M);

// Server rows at :07 and :22 (cron), local points around them.
const server = [{ t: T0, v: -24 }, { t: T0 + 15 * M, v: -30 }];
{
  const local = [
    { t: T0 - 10 * M, v: -10 }, // far from any server row: kept
    { t: T0 - 2 * M, v: -38 }, // 2 min before the :07 row: dropped (the -38 vs -24 stack)
    { t: T0 + 1 * M, v: -25 }, // 1 min after: dropped
    { t: T0 + 2.5 * M, v: -26 }, // exactly 2.5 min: dropped
    { t: T0 + 2.5 * M + 1, v: -27 }, // just past: kept
    { t: T0 + 8 * M, v: -28 }, // kept
  ];
  check(
    "local points within +-2.5 min of a server row are dropped, the rest kept, sorted with the server rows",
    mergeServerAndLocal(server, local).map((p) => p.v),
    [-10, -24, -27, -28, -30]
  );
}
{
  // A tick's server row wins over the tab's point for it, the newest included: the header's number is the
  // chart's own "now" point (withCurrent), not a stored one.
  const local = [{ t: T0 + 10 * M, v: -29 }, { t: T0 + 16 * M, v: -31 }];
  check("a newest local point near a server row is that tick's: dropped", mergeServerAndLocal(server, local).map((p) => p.v), [-24, -29, -30]);
  // Nor when a server row is newer (a device clock running behind).
  const behind = [{ t: T0 + 14 * M, v: -31 }];
  check("a newest local point older than the newest server row is dropped near it", mergeServerAndLocal(server, behind).map((p) => p.v), [-24, -30]);
}
check("no server rows: the local points as they are", mergeServerAndLocal([], [{ t: 2, v: 2 }, { t: 1, v: 1 }]), mergeLivePoints([], [{ t: 2, v: 2 }, { t: 1, v: 1 }]));
check("no local points: the server rows", mergeServerAndLocal(server, []), server);

// The provider draws the merged line through mergeServerAndLocal.
const provider = readFileSync(join(__dirname, "..", "components", "picks", "live-portfolio.tsx"), "utf8");
check("provider: the line is mergeServerAndLocal(serverPoints, localPoints)", /mergeServerAndLocal\(serverPoints, localPoints\)/.test(provider), true);

// The cron fires at :07 / :22 / :37 / :52 - never :00 / :30 - and the 6 AM CT cleanup still has its hour.
const vercel = JSON.parse(readFileSync(join(__dirname, "..", "..", "vercel.json"), "utf8")) as { crons: { path: string; schedule: string }[] };
check("vercel.json grade-picks schedule", vercel.crons.find((c) => c.path === "/api/cron/grade-picks")?.schedule, "7,22,37,52 * * * *");
// 6:07 AM CST = 12:07 UTC (December); 6:07 AM CDT = 11:07 UTC (July).
check("cleanup: the 6:07 CT run (winter) is in the 6 AM CT hour", [chicagoHour(new Date("2026-12-02T12:07:00Z")), cleanupDue(new Date("2026-12-02T12:07:00Z"))], [6, true]);
check("cleanup: the 6:07 CT run (summer) is in the 6 AM CT hour", cleanupDue(new Date("2026-07-02T11:07:00Z")), true);
check("cleanup: the 5:52 CT run is not", cleanupDue(new Date("2026-12-02T11:52:00Z")), false);
// 30-day retention: the oldest slate kept is today's default /picks day minus 30 (across a month boundary).
check("cleanup keeps 30 days", RETENTION_DAYS, 30);
check("cleanup cutoff: the 2026-12-07 6:07 CT run keeps 2026-11-07 on", cleanupCutoffDayKey(new Date("2026-12-07T12:07:00Z")), "2026-11-07");
check("cleanup cutoff: counted from the default day (before 4 AM ET it is still yesterday's)", cleanupCutoffDayKey(new Date("2026-12-07T08:00:00Z")), "2026-11-06");

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll live points merge checks passed.");
