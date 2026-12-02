// The grade-picks cron's live snapshot value == the /picks page's Live value
// (computeLivePortfolio over every one of the slate's rows), for the same picks
// and the same scores. No database: the cron's SQL aggregate is mirrored here in
// JS, operation for operation (readSlateTotals); the SQL itself is checked against
// a real database by live-snapshot-cron-statements-acceptance-test.ts.
//
// Covers: graded WIN / LOSS / PUSH (fractional units, odd prices, a no-price win),
// live picks winning / losing / tied, a final awaiting its grade, a pick waiting on
// a grading retry (the due read skips it; the retry read brings it), a pick graded
// during this very run, a pick more than 6 h out, a league with no score feed, and
// the skip when the rows held are incomplete (the 500 cap). Plus a randomized sweep
// of prices and stakes, and the 6 AM America/Chicago cleanup gate across DST.
// Run: node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/live-snapshot-cron-parity-acceptance-test.ts
import { computeLivePortfolio, type LivePortfolio, type LivePortfolioRow } from "@/lib/live-portfolio";
import { cronSnapshotPortfolio, rowsAreComplete, type SlateTotals } from "@/lib/live-snapshot-value";
import { toLivePortfolioRows, type LivePortfolioSourcePick } from "@/server/data/live-portfolio-rows";
import { toClientScores, type ScoreGame } from "@/server/data/odds";
import { chicagoHour, cleanupDue, heldBySlateUser, type SportSnapshotInput } from "@/server/data/live-snapshot-cron";
import { DUE_PENDING_PICK_SELECT, FUZZY_REGRADE_PICK_SELECT, GRADING_PICK_SELECT, type DuePendingPick } from "@/server/data/grading";
import { easternDateRange, easternDefaultDayKey } from "@/lib/dates";
import { MAX_GAME_TIME_DRIFT_MS } from "@/lib/game-time-drift";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

const NBA = "basketball_nba";
const NBA_ID = "sport-nba";
const H = 3600_000;
// 2 PM ET on Nov 30: the default /picks day (and the slate) is 2026-11-30.
const NOW = new Date("2026-11-30T19:00:00.000Z");
const SLATE = easternDefaultDayKey(NOW);
const { start: SLATE_START, end: SLATE_END } = easternDateRange(SLATE, SLATE);
const DUE_END = new Date(NOW.getTime() + MAX_GAME_TIME_DRIFT_MS);

type Status = "PENDING" | "WIN" | "LOSS" | "PUSH";
type Fixture = DuePendingPick & { status: Status; sportName: string; sportId: string; retryWaiting?: boolean };

let seq = 0;
function pick(p: Partial<Fixture> & { homeTeam: string; awayTeam: string; gameTime: Date }): Fixture {
  seq++;
  return {
    id: "p" + seq,
    userId: "u1",
    betDetail: null,
    betType: "MONEYLINE",
    period: "FULL_GAME",
    line: null,
    pickedSide: "HOME",
    gameNumber: null,
    propMarket: null,
    playerName: null,
    units: 1,
    odds: -110,
    status: "PENDING",
    sportName: "NBA",
    sportId: NBA_ID,
    ...p,
  } as Fixture;
}

function game(id: string, home: string, away: string, startMs: number, status: ScoreGame["status"], hs: number, as: number): ScoreGame {
  return {
    id,
    homeTeam: home,
    awayTeam: away,
    status,
    scores: [{ name: home, score: String(hs) }, { name: away, score: String(as) }],
    commenceTime: new Date(startMs).toISOString(),
    inningHalf: null,
    inningOrdinal: null,
    innings: null,
    period: status === "live" ? 3 : 4,
    fetchedAt: NOW.toISOString(),
  } as unknown as ScoreGame;
}

const T = NOW.getTime();
const G1 = ["Los Angeles Lakers", "Boston Celtics"] as const; // live, Lakers 50-40
const G2 = ["Denver Nuggets", "Utah Jazz"] as const; // final, Nuggets 101-99
const G3 = ["New York Knicks", "Miami Heat"] as const; // live, tied 60-60
const G4 = ["Chicago Bulls", "Detroit Pistons"] as const; // live, Q1 6:00 left, Bulls 4-0
const games: ScoreGame[] = [
  game("g1", G1[0], G1[1], T - H, "live", 50, 40),
  game("g2", G2[0], G2[1], T - 3 * H, "final", 101, 99),
  game("g3", G3[0], G3[1], T - 0.5 * H, "live", 60, 60),
  { ...game("g4", G4[0], G4[1], T - 0.1 * H, "live", 4, 0), period: 1, clock: "6:00" },
];
const at = (g: readonly [string, string], startMs: number) => ({ homeTeam: g[0], awayTeam: g[1], gameTime: new Date(startMs) });

// The client's row for any fixture, as /picks builds it (toLivePortfolioRows).
const clientRow = (f: Fixture): LivePortfolioRow =>
  toLivePortfolioRows([{ ...f, sport: { name: f.sportName } } as unknown as LivePortfolioSourcePick])[0];

// The cron's SQL aggregate, operation for operation (readSlateTotals): each WIN is
// floor(units * (odds / 100 | 100 / |odds|) * 100 + 0.5) on float8, summed as cents.
function sqlTotals(all: Fixture[], feedSportIds: string[]): SlateTotals {
  const t: SlateTotals = { settled: 0, winCents: 0, lossUnits: 0, settledRisk: 0, pendingDue: 0, pendingOther: 0, retryWaiting: 0, pendingLater: 0 };
  for (const f of all) {
    if (f.gameTime < SLATE_START || f.gameTime >= SLATE_END) continue;
    if (f.status !== "PENDING") {
      t.settled++;
      t.settledRisk += f.units;
      if (f.status === "WIN" && f.odds !== 0) t.winCents += Math.floor(f.units * (f.odds > 0 ? f.odds / 100 : 100 / Math.abs(f.odds)) * 100 + 0.5);
      if (f.status === "LOSS") t.lossUnits += f.units;
      continue;
    }
    if (f.gameTime > DUE_END) {
      t.pendingLater++;
      continue;
    }
    t.pendingDue++;
    if (!feedSportIds.includes(f.sportId)) t.pendingOther++;
    else if (f.retryWaiting) t.retryWaiting++;
  }
  return t;
}

const view = (p: LivePortfolio) => ({ net: p.netUnits, risk: p.unitsAtRisk, roi: p.roiPct, counts: p.counts });

// The whole path: what the client computes vs what the cron computes.
function bothWays(all: Fixture[], gradedThisRun: string[] = [], opts: { capped?: boolean; dropFromDueRead?: string[] } = {}) {
  // The browser: every non-cancelled slate pick, scores through toClientScores (the API's shape).
  const slate = all.filter((f) => f.gameTime >= SLATE_START && f.gameTime < SLATE_END);
  const client = computeLivePortfolio(slate.map(clientRow), { [NBA]: toClientScores(games) }, NOW);

  // The cron: the due read held what was PENDING when it ran (before grading), skipping
  // retry-waiting picks, picks over 6 h out and leagues outside the feed.
  const duePending = all
    .filter((f) => (f.status === "PENDING" || gradedThisRun.includes(f.id)) && f.sportId === NBA_ID && f.gameTime <= DUE_END && !f.retryWaiting)
    .filter((f) => !(opts.dropFromDueRead ?? []).includes(f.id));
  const input: SportSnapshotInput = { sportKey: NBA, sportName: "NBA", sportId: NBA_ID, games, duePending, gradedIds: gradedThisRun, capped: !!opts.capped };
  const held = heldBySlateUser([input], SLATE_START, SLATE_END, NOW).get("u1");
  const totals = sqlTotals(all, [NBA_ID]);
  const rows = [...(held?.rows ?? [])];
  // The retry read: retry-waiting slate picks in a feed league, not already held.
  for (const f of all) if (f.retryWaiting && f.status === "PENDING" && f.gameTime >= SLATE_START && f.gameTime < SLATE_END && !rows.some((r) => r.id === f.id)) rows.push(clientRow(f));
  const complete = rowsAreComplete(rows, totals);
  const cron = cronSnapshotPortfolio(rows, totals, { [NBA]: toClientScores(games) }, NOW);
  return { client, cron, complete, live: held?.live ?? false, capped: held?.capped ?? false };
}

// ---- the mixed slate
const slate: Fixture[] = [
  // graded earlier today
  pick({ ...at(G2, T - 3 * H), status: "WIN", odds: -110, units: 1 }),
  pick({ ...at(G2, T - 3 * H), status: "WIN", odds: 150, units: 1.5, pickedSide: "AWAY" }),
  pick({ ...at(G2, T - 3 * H), status: "WIN", odds: -137, units: 0.75 }),
  pick({ ...at(G2, T - 3 * H), status: "WIN", odds: 0, units: 1 }), // no real price: pays nothing
  pick({ ...at(G2, T - 3 * H), status: "LOSS", odds: -120, units: 2 }),
  pick({ ...at(G2, T - 3 * H), status: "PUSH", odds: -110, units: 1, betType: "SPREAD", betDetail: "Nuggets -2", line: -2 }),
  // live
  pick({ ...at(G1, T - H), odds: -145, units: 1.25 }), // Lakers ML, up 10: winning
  pick({ ...at(G1, T - H), odds: 125, units: 1, pickedSide: "AWAY" }), // Celtics ML: losing
  pick({ ...at(G1, T - H), betType: "TOTAL", betDetail: "Over 180.5", line: 180.5, pickedSide: null, odds: -110, units: 1 }), // 90 so far, not past the line: pending (an open over/under)
  pick({ ...at(G1, T - H), betType: "TOTAL", betDetail: "Under 85.5", line: 85.5, pickedSide: null, odds: -110, units: 1 }), // 90 already past 85.5: losing, on both sides
  pick({ ...at(G3, T - 0.5 * H), odds: -105, units: 2 }), // tied
  pick({ ...at(G1, T - H), betType: "SPREAD", betDetail: "Lakers -5.5", line: -5.5, odds: -110, units: 1 }), // Q3, up 10: winning
  pick({ ...at(G4, T - 0.1 * H), betType: "SPREAD", betDetail: "Bulls -5.5", line: -5.5, odds: -110, units: 1 }), // Q1: pending (was losing)
  pick({ ...at(G4, T - 0.1 * H), betType: "SPREAD", betDetail: "Pistons +5.5", line: 5.5, pickedSide: "AWAY", odds: -110, units: 1 }), // Q1: pending (was winning)
  // final, not graded yet: awaiting grade (Nuggets won 101-99)
  pick({ ...at(G2, T - 3 * H), odds: -160, units: 1.6 }),
  // waiting on a grading retry: the due read skips it; valued on the final like the browser does
  pick({ ...at(G2, T - 3 * H), odds: 110, units: 1, pickedSide: "AWAY", retryWaiting: true }),
  // more than 6 h out: Pending, counted only
  pick({ homeTeam: "Phoenix Suns", awayTeam: "Portland Trail Blazers", gameTime: new Date(T + 7 * H), odds: -110 }),
  // a league with no score feed: Pending, counted only
  pick({ homeTeam: "Arsenal", awayTeam: "Chelsea", gameTime: new Date(T - H), sportName: "EPL", sportId: "sport-epl", odds: 120 }),
  // tomorrow's slate (outside the window): in neither
  pick({ homeTeam: "Phoenix Suns", awayTeam: "Portland Trail Blazers", gameTime: new Date(SLATE_END.getTime() + H), odds: -110 }),
];
{
  const r = bothWays(slate);
  check("mixed slate: cron value == client value (net, at risk, ROI, every count)", view(r.cron), view(r.client));
  check("...the rows held are complete", r.complete, true);
  check("...the user counts as live", r.live, true);
  check("...sanity: the client's counts", r.client.counts, { winning: 2, losing: 2, tied: 1, pending: 5, awaitingGrade: 2, settled: 6 });
}

// ---- a pick graded during this very run: read as PENDING before grading, WIN by the aggregate
{
  const gradedNow = pick({ ...at(G2, T - 3 * H), odds: -125, units: 1.1, status: "WIN" });
  const r = bothWays([...slate, gradedNow], [gradedNow.id]);
  check("graded this run: dropped from the held rows, counted once as graded", view(r.cron), view(r.client));
  check("...still complete", r.complete, true);
}

// ---- a push graded this run (Nuggets -2 won by 2)
{
  const pushNow = pick({ ...at(G2, T - 3 * H), status: "PUSH", betType: "SPREAD", betDetail: "Nuggets -2", line: -2, odds: -110, units: 3 });
  const r = bothWays([...slate, pushNow], [pushNow.id]);
  check("push graded this run: 0 net, units still at risk, same as the client", view(r.cron), view(r.client));
}

// ---- incomplete rows are skipped, never guessed
{
  const missing = slate.find((f) => f.status === "PENDING" && f.gameTime.getTime() === T - H && f.sportId === NBA_ID)!;
  const r = bothWays(slate, [], { dropFromDueRead: [missing.id], capped: true });
  check("a pick the capped due read didn't reach: rows incomplete -> skip", r.complete, false);
  check("...and the user is flagged capped", r.capped, true);
}

// ---- randomized: prices, stakes and outcomes; the cron value always equals the client's
{
  let rnd = 12345;
  const rand = () => ((rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648);
  const odds = () => (rand() < 0.5 ? -Math.round(100 + rand() * 400) : Math.round(100 + rand() * 600));
  const units = () => Math.round((0.1 + rand() * 4.9) * 100) / 100;
  let mismatches = 0;
  for (let i = 0; i < 2000; i++) {
    const n = 5 + Math.floor(rand() * 40);
    const fs: Fixture[] = [];
    for (let k = 0; k < n; k++) {
      const x = rand();
      const status: Status = x < 0.3 ? "WIN" : x < 0.5 ? "LOSS" : x < 0.55 ? "PUSH" : "PENDING";
      const g = rand() < 0.4 ? G1 : rand() < 0.5 ? G2 : G3;
      const startMs = g === G1 ? T - H : g === G2 ? T - 3 * H : T - 0.5 * H;
      fs.push(pick({ ...at(g, startMs), status, odds: odds(), units: units(), pickedSide: rand() < 0.5 ? "HOME" : "AWAY", retryWaiting: status === "PENDING" && g === G2 && rand() < 0.2 }));
    }
    const r = bothWays(fs);
    if (JSON.stringify(view(r.cron)) !== JSON.stringify(view(r.client)) || !r.complete) mismatches++;
  }
  check("2,000 random slates: cron value == client value every time", mismatches, 0);
}

// ---- the wider select is the cron's due read alone
check(
  "GRADING_PICK_SELECT (page-load grading) is main's 13 columns, unchanged",
  Object.keys(GRADING_PICK_SELECT),
  ["id", "userId", "gameTime", "homeTeam", "awayTeam", "betDetail", "betType", "period", "line", "pickedSide", "gameNumber", "propMarket", "playerName"]
);
check("FUZZY_REGRADE_PICK_SELECT is still the grading columns + status (no units / odds)", Object.keys(FUZZY_REGRADE_PICK_SELECT), [...Object.keys(GRADING_PICK_SELECT), "status"]);
check("DUE_PENDING_PICK_SELECT (the cron's due read) = the grading columns + units + odds", Object.keys(DUE_PENDING_PICK_SELECT), [...Object.keys(GRADING_PICK_SELECT), "units", "odds"]);

// ---- the 6 AM America/Chicago cleanup gate (DST-safe)
check("6:00 CST (12:00Z, Dec) is the cleanup hour", [chicagoHour(new Date("2026-12-01T12:00:00Z")), cleanupDue(new Date("2026-12-01T12:00:00Z"))], [6, true]);
check("5:45 CST: not yet", cleanupDue(new Date("2026-12-01T11:45:00Z")), false);
check("6:45 CST: still the cleanup hour (its later runs find nothing)", cleanupDue(new Date("2026-12-01T12:45:00Z")), true);
check("7:00 CST: done for the day", cleanupDue(new Date("2026-12-01T13:00:00Z")), false);
check("6:00 CDT (11:00Z, July) is the cleanup hour", cleanupDue(new Date("2026-07-01T11:00:00Z")), true);
check("midnight CT is never the cut", cleanupDue(new Date("2026-12-01T06:00:00Z")), false);
check("at the cleanup hour the default day has already rolled over (4 AM ET)", easternDefaultDayKey(new Date("2026-12-01T12:00:00Z")), "2026-12-01");

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nALL CHECKS PASSED");
