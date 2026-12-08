// The /picks live portfolio's poll guards, staleness rule and Live-line points
// (lib/live-portfolio.ts, lib/live-points.ts), plus source checks that the component
// refreshes the page only through FinalRefreshGate, keeps nothing on the device and
// reads snapshots only on load / tab shown, and that only the Live chart is linear.
// Run: npx tsx src/lib/live-portfolio-poll-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  FinalRefreshGate,
  gameStatusesForRows,
  oldestLiveFetchedAt,
  pollPlan,
  scoresAreStale,
  shouldStopPoll,
  STALE_SCORES_MS,
  type LivePortfolioRow,
} from "@/lib/live-portfolio";
import { MAX_LIVE_POINTS, mergeLivePoints, mergeServerAndLocal, newestT, pointsFromSnapshotRows, recordTick, SNAPSHOT_OFFSET_MS, SNAPSHOT_SOURCE, SNAPSHOT_STEP_MS, tickSlot } from "@/lib/live-points";
import type { ScoreGame } from "@/server/data/odds";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

const NBA = "basketball_nba";
const NHL = "icehockey_nhl";
const START = Date.parse("2026-11-30T00:30:00.000Z");
const at = (minutes: number) => new Date(START + minutes * 60_000);

function row(id: string, r: Partial<LivePortfolioRow> = {}): LivePortfolioRow {
  return {
    id,
    units: 1,
    odds: -110,
    betType: "MONEYLINE",
    line: null,
    sportKey: NBA,
    homeTeam: "Los Angeles Lakers",
    awayTeam: "Boston Celtics",
    gameTimeIso: new Date(START).toISOString(),
    gameNumber: null,
    status: "PENDING",
    netUnits: null,
    spec: { betType: "MONEYLINE", period: "FULL_GAME", line: null, side: "HOME", totalSide: null, nrfi: null },
    ...r,
  };
}
function game(status: ScoreGame["status"], g: Partial<ScoreGame> = {}): ScoreGame {
  return {
    id: "g1",
    homeTeam: "Los Angeles Lakers",
    awayTeam: "Boston Celtics",
    status,
    scores: [{ name: "Los Angeles Lakers", score: "50" }, { name: "Boston Celtics", score: "40" }],
    commenceTime: new Date(START).toISOString(),
    inningHalf: null,
    inningOrdinal: null,
    innings: null,
    ...g,
  };
}

// --- no poll before the first game starts (a local timer instead)
{
  const rows = [row("a"), row("b", { sportKey: NHL, homeTeam: "Boston Bruins", awayTeam: "Toronto Maple Leafs", gameTimeIso: at(60).toISOString() })];
  const before = pollPlan(rows, at(-10));
  check("before the first start: no sports to poll", before.sportKeys, []);
  check("before the first start: the timer wakes at the first start", before.nextStartAt, START);
  const after = pollPlan(rows, at(5));
  check("after the first start: only that game's sport", after.sportKeys, [NBA]);
  check("after the first start: timer aims at the next start", after.nextStartAt, START + 60 * 60_000);
  const both = pollPlan(rows, at(65));
  check("both started: both sports, sorted", both.sportKeys, [NBA, NHL]);
  check("poll key changes when another game starts (restarts a stopped poll)", after.key !== both.key, true);
  check("graded picks and unsupported leagues never poll", pollPlan([row("w", { status: "WIN" }), row("x", { sportKey: null })], at(5)).sportKeys, []);
  check("past the 8h live window: no poll", pollPlan([row("a")], at(8 * 60 + 1)).sportKeys, []);
}

// --- stop condition
{
  const rows = [row("a"), row("b", { homeTeam: "Denver Nuggets", awayTeam: "Utah Jazz" })];
  const g2 = (s: ScoreGame["status"]) => game(s, { id: "g2", homeTeam: "Denver Nuggets", awayTeam: "Utah Jazz", scores: null });
  check("one game still live -> keep polling", shouldStopPoll(rows, { [NBA]: [game("final"), g2("live")] }, at(90)), false);
  check("every matched game final -> stop", shouldStopPoll(rows, { [NBA]: [game("final"), g2("final")] }, at(150)), true);
  check("postponed counts as over", shouldStopPoll(rows, { [NBA]: [game("final"), g2("postponed")] }, at(150)), true);
  check("nothing matched yet -> keep polling", shouldStopPoll(rows, { [NBA]: [] }, at(5)), false);
  check("no picks remain live (all graded) -> stop", shouldStopPoll([row("a", { status: "WIN" })], { [NBA]: [game("live")] }, at(30)), true);
}

// --- router.refresh: never on a tick, once per game going final (debounced)
{
  let refreshes = 0;
  const pending: (() => void)[] = [];
  const gate = new FinalRefreshGate(
    () => refreshes++,
    3000,
    (fn) => {
      pending.length = 0;
      pending.push(fn);
      return 1 as unknown as ReturnType<typeof setTimeout>;
    },
    () => {
      pending.length = 0;
    }
  );
  const flush = () => {
    const fns = pending.splice(0);
    fns.forEach((f) => f());
  };
  const rowsAB = [row("a"), row("b", { homeTeam: "Denver Nuggets", awayTeam: "Utah Jazz" })];
  const tick = (a: ScoreGame["status"], b: ScoreGame["status"]) =>
    gate.observe(gameStatusesForRows(rowsAB, { [NBA]: [game(a), game(b, { id: "g2", homeTeam: "Denver Nuggets", awayTeam: "Utah Jazz" })] }));

  for (let i = 0; i < 5; i++) tick("live", "live");
  flush();
  check("five live ticks: no refresh", refreshes, 0);
  check("game going final is reported", tick("final", "live"), [NBA + ":g1"]);
  tick("final", "live");
  flush();
  check("one refresh for the final transition (debounced)", refreshes, 1);
  tick("final", "live");
  tick("final", "live");
  flush();
  check("later ticks on the same final game: no more refreshes", refreshes, 1);
  tick("final", "final");
  flush();
  check("the second game going final: one more refresh", refreshes, 2);

  let r2 = 0;
  const q: (() => void)[] = [];
  const g2 = new FinalRefreshGate(() => r2++, 3000, (fn) => (q.splice(0), q.push(fn), 1 as unknown as ReturnType<typeof setTimeout>), () => q.splice(0));
  g2.observe(new Map([["x:1", "live"], ["x:2", "live"]] as [string, ScoreGame["status"]][]));
  g2.observe(new Map([["x:1", "final"], ["x:2", "final"]] as [string, ScoreGame["status"]][]));
  q.splice(0).forEach((f) => f());
  check("two games final on the same tick: a single refresh", r2, 1);
  g2.observe(new Map([["x:3", "final"]] as [string, ScoreGame["status"]][]));
  q.splice(0).forEach((f) => f());
  check("a game first seen already final is not a transition (GradeDuePicks grades it)", r2, 1);
}

// --- the component refreshes the page only through the gate, and once when the snapshot rows show new grading
{
  const src = readFileSync(join(__dirname, "..", "components", "picks", "live-portfolio.tsx"), "utf8");
  const calls = src.match(/router\.refresh\(\)/g) ?? [];
  check("live-portfolio.tsx calls router.refresh() in exactly two places", calls.length, 2);
  check("...one only for a graded count the page doesn't have yet, once per count", /if \(graded > settledRef\.current && graded > refreshedForRef\.current\) \{\s*refreshedForRef\.current = graded;\s*router\.refresh\(\);\s*\}/.test(src), true);
  check("...the other the FinalRefreshGate callback", /new FinalRefreshGate\(\(\) => \{\s*if \(refreshOnFinal\) router\.refresh\(\);\s*\}\)/.test(src), true);
  check("...and polls only through useSafePoll", /useSafePoll</.test(src) && !/setInterval\([^)]*fetch/.test(src), true);
}

// --- staleness
{
  const now = Date.parse("2026-11-30T02:00:00.000Z");
  check("no fetchedAt -> not stale", scoresAreStale(null, now), false);
  check("119 s old -> fresh", scoresAreStale(now - 119_000, now), false);
  check("121 s old -> stale", scoresAreStale(now - 121_000, now), true);
  check("threshold is ~2 minutes", STALE_SCORES_MS, 120_000);
  const old = new Date(now - 300_000).toISOString();
  const recent = new Date(now - 10_000).toISOString();
  const rows = [row("a"), row("b", { homeTeam: "Denver Nuggets", awayTeam: "Utah Jazz" })];
  const other = (s: ScoreGame["status"], f: string) => game(s, { id: "g2", homeTeam: "Denver Nuggets", awayTeam: "Utah Jazz", fetchedAt: f });
  check("oldest fetchedAt among live games", oldestLiveFetchedAt(rows, { [NBA]: [game("live", { fetchedAt: recent }), other("live", old)] }), Date.parse(old));
  check("a final game's age doesn't make the panel stale", oldestLiveFetchedAt(rows, { [NBA]: [game("live", { fetchedAt: recent }), other("final", old)] }), Date.parse(recent));
}

// --- the Live line's points (lib/live-points.ts)
{
  // This tab's points are the cron's ticks (:02, :07, ...) under the cron's write rule.
  const tick = Date.parse("2026-12-07T19:17:00.000Z");
  check("the tick at or before now", [tickSlot(tick), tickSlot(tick + 299_000), tickSlot(tick - 1)], [tick, tick, tick - SNAPSHOT_STEP_MS]);
  const cron = JSON.parse(readFileSync(join(__dirname, "..", "..", "vercel.json"), "utf8")).crons.find((c: { path: string }) => c.path === "/api/cron/live-snapshots");
  check("...the same minutes as the cron's schedule", cron.schedule.split(" ")[0], Array.from({ length: 12 }, (_, i) => String((SNAPSHOT_OFFSET_MS + i * SNAPSHOT_STEP_MS) / 60_000)).join(","));
  const opts = { movable: true, on: true, since: tick, lastV: null as number | null };
  let pts = recordTick([], tick + 10_000, -1, opts);
  check("one point at the tick", pts, [{ t: tick, v: -1, on: true }]);
  check("a change inside the same tick adds nothing (the cron wouldn't have it)", recordTick(pts, tick + 100_000, 1.03, opts) === pts, true);
  pts = recordTick(pts, tick + SNAPSHOT_STEP_MS + 5_000, -1, opts);
  check("the next tick while a pick can move: a point even if unchanged", pts.length, 2);
  check("nothing can move and the value stands: no point", recordTick(pts, tick + 2 * SNAPSHOT_STEP_MS, -1, { ...opts, movable: false, lastV: -1 }) === pts, true);
  check("...the value moved (a final): one point", recordTick(pts, tick + 2 * SNAPSHOT_STEP_MS, 2.21, { ...opts, movable: false, lastV: -1 }).length, 3);
  check("a tick that began before the tab was watching is the server's, not this tab's", recordTick([], tick + 10_000, -1, { ...opts, since: tick + 1 }), []);
  let big: { t: number; v: number }[] = [];
  for (let i = 0; i < MAX_LIVE_POINTS + 50; i++) big = recordTick(big, tick + i * SNAPSHOT_STEP_MS, i % 2, opts);
  check("capped at MAX_LIVE_POINTS, oldest dropped", [big.length, big[0].t], [MAX_LIVE_POINTS, tick + 50 * SNAPSHOT_STEP_MS]);
  // Refresh vs live update: the rows the cron wrote and the ticks an open tab took are the same points.
  const values = [0, -1, 1.03, -1, -0.49, 2.21];
  let own: { t: number; v: number }[] = [];
  values.forEach((v, i) => (own = recordTick(own, tick + i * SNAPSHOT_STEP_MS + 12_000, v, opts)));
  const rows = values.map((v, i) => [tick + i * SNAPSHOT_STEP_MS + 31_000, Math.round(v * 100), 1, 0] as [number, number, number, number]);
  check("open tab == reload: same values, same ticks", own.map((p) => [tickSlot(p.t), p.v]), pointsFromSnapshotRows(rows).map((p) => [tickSlot(p.t), p.v]));
  check("...and once the rows arrive they replace the tab's points one for one", mergeServerAndLocal(pointsFromSnapshotRows(rows), own), pointsFromSnapshotRows(rows));
}
{
  check("server rows -> points (cents to units)", pointsFromSnapshotRows([[10, 125], [20, -340]]), [{ t: 10, v: 1.25 }, { t: 20, v: -3.4 }]);
  const server = [{ t: 10, v: 1 }, { t: 30, v: 3 }];
  const local = [{ t: 20, v: 2 }, { t: 30, v: 9 }, { t: 40, v: 4 }];
  check("merge: sorted by time, one per ts, second set wins a tie", mergeLivePoints(local, server), [{ t: 10, v: 1 }, { t: 20, v: 2 }, { t: 30, v: 3 }, { t: 40, v: 4 }]);
  check("merge of a refetch's newer rows onto held rows", mergeLivePoints(server, [{ t: 50, v: 5 }]), [...server, { t: 50, v: 5 }]);
  check("newest ts held, or null", [newestT(server), newestT([])], [30, null]);
  check("sources: 1 cron live, 4 cron final (2 / 3, the browser's writes, retired)", SNAPSHOT_SOURCE, { live: 1, final: 4 });
}

// --- nothing on the device; snapshots read on load / tab shown only; Live alone draws straight segments
{
  const src = readFileSync(join(__dirname, "..", "components", "picks", "live-portfolio.tsx"), "utf8");
  check("live-portfolio.tsx never touches localStorage", /localStorage|sessionStorage/.test(src), false);
  check("...reads snapshots only on load and on visibilitychange (no timer around the fetch)", /addEventListener\("visibilitychange"/.test(src) && !/set(Interval|Timeout)\([^)]*fetchSnapshotRows/.test(src), true);
  check("...fetchSnapshotRows: defined once, called from one place (the load)", (src.match(/fetchSnapshotRows\(/g) ?? []).length, 2);
  check("...reads only on today's page that draws the line (the Live tab's chart; /picks reads none)", /const snapshots = available && chart;/.test(src), true);
  check("...never writes a snapshot: no POST, no postSnapshot, no write request state", /method:\s*"POST"|postSnapshot|setWriteReq|SNAPSHOT_SOURCE/.test(src), false);
  check("...the only /api/live/snapshots call is the GET in fetchSnapshotRows", (src.match(/\/api\/live\/snapshots/g) ?? []).length, 1);
  check("...a game going final still goes through FinalRefreshGate (the page refresh the chips depend on)", /gateRef\.current\?\.observe\(gameStatusesForRows\(rowsRef\.current, data\)\)/.test(src), true);
  check("...and the portfolio the /picks chips read is still computed every tick", /computeLivePortfolio\(rows, scores \?\? \{\}, new Date\(now\)\)/.test(src), true);
  const card = readFileSync(join(__dirname, "..", "components", "picks", "momentum-card.tsx"), "utf8");
  // The live line moved to the Live tab's Picks Pulse card (live-pulse-chart.tsx): the Momentum card is settled only.
  check("momentum-card: the settled curve is monotone", /type="monotone"/.test(card), true);
  check("...and it has no live line, tail or linear curve any more", /buildLiveMomentum|curve="linear"|m\.tail/.test(card), false);
  const pulse = readFileSync(join(__dirname, "..", "components", "live", "live-pulse-chart.tsx"), "utf8");
  check("the Live tab's card draws today's line from the provider's points, current net and game windows", /buildTodayModel\(\{ points: todayPoints, now, current, busy, live, tz \}\)/.test(pulse), true);
  check("...and polls nothing itself (no interval or timer around a fetch)", /set(Interval|Timeout)\(/.test(pulse), false);
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll live portfolio poll / point checks passed");
