// The /picks live portfolio's poll guards, staleness rule and chart storage
// (lib/live-portfolio.ts, lib/live-portfolio-store.ts), plus a source check that
// the component refreshes the page only through FinalRefreshGate.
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
import { appendLivePoint, livePointsKey, loadLivePoints, MAX_LIVE_POINTS, pruneLivePoints, saveLivePoints } from "@/lib/live-portfolio-store";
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

// --- the component refreshes the page only through the gate
{
  const src = readFileSync(join(__dirname, "..", "components", "picks", "live-portfolio.tsx"), "utf8");
  const calls = src.match(/router\.refresh\(\)/g) ?? [];
  check("live-portfolio.tsx calls router.refresh() exactly once", calls.length, 1);
  check("...and that call is the FinalRefreshGate callback", /new FinalRefreshGate\(\(\) => router\.refresh\(\)\)/.test(src), true);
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

// --- localStorage
class MemStorage implements Storage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  clear() {
    this.m.clear();
  }
  getItem(k: string) {
    return this.m.has(k) ? (this.m.get(k) as string) : null;
  }
  key(i: number) {
    return Array.from(this.m.keys())[i] ?? null;
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
}
const throwing = {
  get length(): number {
    throw new Error("denied");
  },
  getItem() {
    throw new Error("denied");
  },
  setItem() {
    throw new Error("quota");
  },
  removeItem() {
    throw new Error("denied");
  },
  key() {
    throw new Error("denied");
  },
  clear() {},
} as unknown as Storage;
{
  const s = new MemStorage();
  const key = livePointsKey("u1", "2026-11-30", "|||");
  check("missing key -> []", loadLivePoints(s, key), []);
  s.setItem(key, "{not json");
  check("corrupt JSON -> []", loadLivePoints(s, key), []);
  s.setItem(key, JSON.stringify({ t: 1, v: 2 }));
  check("not an array -> []", loadLivePoints(s, key), []);
  s.setItem(key, JSON.stringify([{ t: 1, v: 2 }, { t: "x", v: 1 }, null, { t: 3, v: -1 }]));
  check("bad entries dropped, good kept", loadLivePoints(s, key), [{ t: 1, v: 2 }, { t: 3, v: -1 }]);
  check("no storage at all -> []", loadLivePoints(null, key), []);
  check("throwing storage: load -> []", loadLivePoints(throwing, key), []);
  let threw = false;
  try {
    saveLivePoints(throwing, key, [{ t: 1, v: 1 }]);
    pruneLivePoints(throwing, "2026-11-30");
  } catch {
    threw = true;
  }
  check("throwing storage: save and prune don't throw", threw, false);

  saveLivePoints(s, key, [{ t: 1, v: 1 }]);
  saveLivePoints(s, livePointsKey("u1", "2026-11-29", "|||"), [{ t: 1, v: 1 }]);
  saveLivePoints(s, livePointsKey("u2", "2026-11-28", "c1|||"), [{ t: 1, v: 1 }]);
  s.setItem("unrelated", "keep");
  pruneLivePoints(s, "2026-11-30");
  check("prune keeps today", s.getItem(key) !== null, true);
  check("prune drops prior days (any user / filter)", [s.getItem(livePointsKey("u1", "2026-11-29", "|||")), s.getItem(livePointsKey("u2", "2026-11-28", "c1|||"))], [null, null]);
  check("prune leaves other keys alone", s.getItem("unrelated"), "keep");
}
{
  let pts = appendLivePoint([], 1, 0);
  check("initial point", pts, [{ t: 1, v: 0 }]);
  const same = appendLivePoint(pts, 2, 0.001);
  check("unchanged net (to the cent) appends nothing", same === pts, true);
  pts = appendLivePoint(pts, 3, 1.5);
  check("changed net appends", pts.length, 2);
  let big: { t: number; v: number }[] = [];
  for (let i = 0; i < MAX_LIVE_POINTS + 50; i++) big = appendLivePoint(big, i, i % 2);
  check("capped at MAX_LIVE_POINTS, oldest dropped", [big.length, big[0].t], [MAX_LIVE_POINTS, 50]);
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll live portfolio poll / storage checks passed");
