// Proof for the finals-first safety sweep (grading-run.ts):
//   1. The schedule: over a real day of :07/:22/:37/:52 runs, exactly the :07
//      runs of ET hours 0, 3, ... 21 sweep; a failed or missed one is made up
//      by the next run; DST days keep one sweep per block.
//   2. A pick the gate skips is left alone by a finals-first run and graded by
//      the sweep.
//
// No database: prisma is faked. Run with:
//   npx tsx src/server/data/finals-first-sweep-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import { gradeSportRun, loadGradeRunGates, pendingReadFor } from "@/server/data/grading-run";
import { fakeDuePickReads, type DueRead } from "@/server/data/__fixtures__/fake-due-pick-reads";
import { fakeGameResultFindMany } from "@/server/data/__fixtures__/fake-game-result-reads";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

// "model.method", or a client method such as "$queryRaw".
function patch(path: string, impl: unknown) {
  const parts = path.split(".");
  const target = parts.length === 1 ? prisma : (prisma as unknown as Record<string, unknown>)[parts[0]];
  Object.defineProperty(target as object, parts[parts.length - 1], { value: impl, configurable: true, writable: true });
}

const etClock = (d: Date) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

// The cron's fire times in [from, to); `skip` = runs that never fire or fail,
// so they never become the "last OK run". Returns the ET clock of each sweep.
function sweeps(fromIso: string, toIso: string, skip: string[] = []): string[] {
  const skipped = new Set(skip.map((s) => Date.parse(s)));
  const out: string[] = [];
  let lastOk: Date | null = new Date(Date.parse(fromIso) - 8 * 60_000);
  for (let hour = Date.parse(fromIso); hour < Date.parse(toIso); hour += 3600_000) {
    for (const minute of [7, 22, 37, 52]) {
      const at = new Date(hour + minute * 60_000);
      if (skipped.has(at.getTime())) continue;
      if (pendingReadFor(lastOk, at) === "sweep") out.push(etClock(at));
      lastOk = at;
    }
  }
  return out;
}

async function main() {
  // ---- 1. Schedule. 2026-12-08 is EST (UTC-5): the ET day is 05:00Z..05:00Z. ----
  const day = ["00:07", "03:07", "06:07", "09:07", "12:07", "15:07", "18:07", "21:07"];
  expect("a normal day: 8 sweeps, the :07 run of every third ET hour", sweeps("2026-12-08T05:00:00Z", "2026-12-09T05:00:00Z"), day);
  expect(
    "the 03:07 ET run never fires or fails: 03:22 sweeps instead, once",
    sweeps("2026-12-08T05:00:00Z", "2026-12-09T05:00:00Z", ["2026-12-08T08:07:00Z"]),
    ["00:07", "03:22", ...day.slice(2)]
  );
  expect("summer (EDT, UTC-4): the same ET times", sweeps("2026-07-10T04:00:00Z", "2026-07-11T04:00:00Z"), day);
  expect("spring-forward day (23 h): still 8", sweeps("2027-03-14T05:00:00Z", "2027-03-15T04:00:00Z"), day);
  expect("fall-back day (25 h, 01:00 twice): still 8", sweeps("2027-11-07T04:00:00Z", "2027-11-08T05:00:00Z"), day);
  expect("no previous OK run at all: sweep", pendingReadFor(null, new Date("2026-12-08T12:22:00Z")), "sweep");

  const cronReads: unknown[] = [];
  patch("cronRun.findFirst", async (args: unknown) => {
    cronReads.push(args);
    return { startedAt: new Date("2026-12-08T07:52:00Z") };
  });
  const gates = await loadGradeRunGates(new Date("2026-12-08T08:07:00Z"));
  expect("the route's gates: this run sweeps (03:07 ET), off one cron_runs read", [gates.pendingRead, cronReads.length], ["sweep", 1]);

  // ---- 2. A pick the gate skips is graded by the sweep ----
  const NBA = "basketball_nba";
  const gameTime = new Date(Date.now() - 3 * 3600_000);
  const pending = {
    id: "p1",
    userId: "u1",
    sportId: "s1",
    status: "PENDING",
    betType: "MONEYLINE",
    period: "FULL_GAME",
    betDetail: null,
    line: null,
    homeTeam: "Boston Celtics",
    awayTeam: "Miami Heat",
    gameTime,
    pickedSide: "HOME",
    gameNumber: null,
    propMarket: null,
    playerName: null,
  };
  const final = {
    id: "g1",
    sportKey: NBA,
    externalId: "ext-g1",
    createdAt: gameTime,
    gameDate: gameTime,
    homeTeam: "Boston Celtics",
    awayTeam: "Miami Heat",
    homeScore: 110,
    awayScore: 100,
    firstFiveHomeScore: null,
    firstFiveAwayScore: null,
    firstInningHomeScore: null,
    firstInningAwayScore: null,
    linescoreJson: null,
    gameNumber: null,
  };
  const writes: string[] = [];
  const dueReads: DueRead[] = [];
  patch("sport.findUnique", async () => ({ id: "s1" }));
  patch("pick.findMany", async () => []);
  patch("leg.findMany", async () => []);
  patch("sentParlayLeg.findMany", async () => []);
  patch("gameResult.findMany", fakeGameResultFindMany(() => [final] as never, []));
  patch("pick.updateMany", async (a: { where: { id: string }; data: { status: string } }) => {
    writes.push(a.where.id + ":" + a.data.status);
    return { count: 1 };
  });
  patch("$executeRaw", async () => 0);
  // A gate that misses this pick although its final is stored (the drift the sweep is there for).
  patch("$queryRaw", fakeDuePickReads(() => [pending], dueReads, () => new Map(), () => false));

  const gated = await gradeSportRun(NBA, "NBA", { pendingRead: "finals-first" });
  expect("finals-first run: the skipped pick is not graded", [gated.grading.graded, writes], [0, []]);
  const swept = await gradeSportRun(NBA, "NBA", { pendingRead: "sweep" });
  expect("sweep run: it is graded", [swept.grading.graded, writes], [1, ["p1:WIN"]]);
  expect(
    "the finals-first read carried the gate for this sport, the sweep none",
    dueReads.map((r) => r.gateSportKey ?? null),
    [NBA, null]
  );
  expect(
    "the gate's fallback: games that started 8 h or more ago",
    dueReads[0].now.getTime() - dueReads[0].fallbackLte!.getTime(),
    8 * 3600_000
  );
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(() => {
    console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
    process.exit(failures === 0 ? 0 : 1);
  });
