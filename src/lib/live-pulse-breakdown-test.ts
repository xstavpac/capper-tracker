// Market Pulse's League Breakdown and run strip (lib/live-portfolio.ts byLeague / gamesLive, lib/live-pulse-chart.ts
// runStats): pure functions, no network.
// Run: npx tsx src/lib/live-pulse-breakdown-test.ts
import { computeLivePortfolio, type LivePortfolioRow } from "@/lib/live-portfolio";
import { netChip, runStats, type ChartModel, type Slate } from "@/lib/live-pulse-chart";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  console.log(`${a === e ? "PASS" : "FAIL"}: ${label}${a === e ? "" : `  got ${a}, expected ${e}`}`);
  if (a !== e) failures++;
}

const NOW = new Date("2026-12-07T01:00:00.000Z");
const base = (id: string, sportKey: string | null, status: string, netUnits: number | null, home = "A", away = "B"): LivePortfolioRow => ({
  id,
  units: 1,
  odds: -110,
  betType: "MONEYLINE",
  line: null,
  sportKey,
  homeTeam: home,
  awayTeam: away,
  gameTimeIso: new Date(NOW.getTime() - 5 * 3600_000).toISOString(),
  gameNumber: null,
  status,
  netUnits,
  spec: null,
});

const p = computeLivePortfolio(
  [
    base("1", "basketball_nba", "WIN", 0.91),
    base("2", "basketball_nba", "LOSS", -1),
    base("3", "icehockey_nhl", "WIN", 0.91),
    base("4", null, "WIN", 0.91),
  ],
  {},
  NOW
);
expect("byLeague: leagues in order, null league left out", p.byLeague.map((l) => l.sportKey), ["basketball_nba", "icehockey_nhl"]);
expect("...NBA: 2 picks, 1-1, net -0.09", [p.byLeague[0].picks, p.byLeague[0].won, p.byLeague[0].lost, p.byLeague[0].net], [2, 1, 1, -0.09]);
expect("...NHL: 1 pick, 1-0, net +0.91", [p.byLeague[1].picks, p.byLeague[1].won, p.byLeague[1].lost, p.byLeague[1].net], [1, 1, 0, 0.91]);
expect("...the leagues and the null one add up to the total net", Math.round((p.byLeague.reduce((s, l) => s + l.net, 0) + 0.91) * 100) / 100, p.netUnits);
expect("...nothing in play: no games live", p.gamesLive, 0);

const model = (vs: number[]): ChartModel => ({
  xMin: 0,
  xMax: vs.length - 1,
  yMin: -5,
  yMax: 5,
  yTicks: [],
  xTicks: [],
  dividers: [],
  dayLabels: [],
  breaks: [],
  lines: [{ key: "main", tone: "main", dot: true, pts: vs.map((v, x) => ({ x, v, t: x })) }],
});
expect("runStats: best rise from a low, worst fall from a high, the end", runStats(model([0, 2, -1.5, 3, 1])), { best: 4.5, worst: -3.5, current: 1 });
expect("...only rising: no drawdown", runStats(model([0, 1, 2])), { best: 2, worst: 0, current: 2 });
expect("...no model: nothing", runStats(null), null);

// The net card's chip.
{
  const sl = (day: string, settled: number): Slate => ({ day, points: [], settled });
  const base = { todayKey: "2026-12-07", slates: null as Slate[] | null };
  expect("chip: today's ROI, rounded to a tenth", netChip({ ...base, view: "today", mode: "continuous", roiPct: 14.24 }), { text: "14.2% ROI", dir: "up" });
  expect("chip: a losing ROI reads down, without the minus", netChip({ ...base, view: "today", mode: "continuous", roiPct: -7.5 }), { text: "7.5% ROI", dir: "down" });
  expect("chip: no ROI yet, no chip", netChip({ ...base, view: "today", mode: "continuous", roiPct: null }), null);
  expect("chip: Overlay keeps today's ROI", netChip({ ...base, view: "3d", mode: "overlay", roiPct: 0 }), { text: "0.0% ROI", dir: "flat" });
  const three = [sl("2026-12-05", 2.1), sl("2026-12-06", -1.3), sl("2026-12-07", 8.4)];
  expect("chip: Continuous, today against yesterday in units", netChip({ ...base, view: "3d", mode: "continuous", roiPct: 10, slates: three }), { text: "9.70u vs yesterday", dir: "up" });
  expect("chip: a gap day names the weekday instead", netChip({ ...base, view: "3d", mode: "continuous", roiPct: 10, slates: [sl("2026-12-04", 1), sl("2026-12-07", -2)] }), { text: "3.00u vs Fri", dir: "down" });
  expect("chip: Continuous with no slate for today, no chip", netChip({ ...base, view: "3d", mode: "continuous", roiPct: 10, slates: [sl("2026-12-05", 1), sl("2026-12-06", 2)] }), null);
  expect("chip: Continuous before the 3 days load, no chip", netChip({ ...base, view: "3d", mode: "continuous", roiPct: 10 }), null);
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
