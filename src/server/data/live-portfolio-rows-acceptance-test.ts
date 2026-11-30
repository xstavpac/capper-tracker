// toLivePortfolioRows + liveSettleSpec: what the /picks live portfolio is sent
// for today's picks. No database (the rows come from picks the page loaded).
// Run: npx tsx src/server/data/live-portfolio-rows-acceptance-test.ts
import { toLivePortfolioRows, type LivePortfolioSourcePick } from "@/server/data/live-portfolio-rows";
import { liveSettleSpec, MAX_GAME_TIME_DRIFT_MS as GRADING_DRIFT } from "@/server/data/grading";
import { MAX_GAME_TIME_DRIFT_MS } from "@/lib/game-time-drift";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

check("grading re-exports the shared 6-hour drift window", [GRADING_DRIFT, MAX_GAME_TIME_DRIFT_MS], [6 * 3600000, 6 * 3600000]);

const base: LivePortfolioSourcePick = {
  id: "p",
  units: 2,
  odds: 150,
  betType: "MONEYLINE",
  betDetail: "Lakers ML",
  line: null,
  period: "FULL_GAME",
  pickedSide: "HOME",
  homeTeam: "Los Angeles Lakers",
  awayTeam: "Boston Celtics",
  gameTime: new Date("2026-11-30T00:30:00.000Z"),
  gameNumber: null,
  status: "PENDING",
  sport: { name: "NBA" },
};

const rows = toLivePortfolioRows([
  base,
  { ...base, id: "w", status: "WIN" },
  { ...base, id: "l", status: "LOSS" },
  { ...base, id: "x", status: "CANCELLED" },
  { ...base, id: "t", betType: "TOTAL", betDetail: "Lakers/Celtics under 221.5", line: 221.5, pickedSide: null },
]);
check("cancelled picks aren't sent", rows.map((r) => r.id), ["p", "w", "l", "t"]);
check("pending ML: spec on the stored side", rows[0].spec, { betType: "MONEYLINE", period: "FULL_GAME", line: null, side: "HOME", totalSide: null, nrfi: null });
check("pending: no official net; sport key resolved", [rows[0].netUnits, rows[0].sportKey, rows[0].gameTimeIso], [null, "basketball_nba", "2026-11-30T00:30:00.000Z"]);
check("graded: official net units, no spec", [rows[1].netUnits, rows[1].spec, rows[2].netUnits], [3, null, -2]);
check("total: under read from the text on the server", [rows[3].spec?.totalSide, rows[3].spec?.line], ["UNDER", 221.5]);
check("only the fields the math needs", Object.keys(rows[0]).sort(), ["awayTeam", "betType", "gameNumber", "gameTimeIso", "homeTeam", "id", "line", "netUnits", "odds", "spec", "sportKey", "status", "units"]);
check("a league the feed doesn't carry: sportKey null", toLivePortfolioRows([{ ...base, sport: { name: "KBO" } }])[0].sportKey, null);

const spec = (p: Partial<Parameters<typeof liveSettleSpec>[0]>) =>
  liveSettleSpec({ betType: "MONEYLINE", period: "FULL_GAME", betDetail: "Lakers ML", homeTeam: "Los Angeles Lakers", awayTeam: "Boston Celtics", line: null, pickedSide: "HOME", sportKey: "basketball_nba", ...p });
check("NCAAB quarter isn't graded -> null", spec({ sportKey: "basketball_ncaab", period: "FIRST_QUARTER" }), null);
check("3-way draw pick -> DRAW spec", spec({ sportKey: "icehockey_nhl", period: "REGULATION", pickedSide: "DRAW", betDetail: "Draw 3-way" })?.side, "DRAW");
check("3-way on a non-moneyline -> null", spec({ sportKey: "icehockey_nhl", period: "REGULATION", betType: "TOTAL", betDetail: "over 5.5", line: 5.5, pickedSide: null }), null);
check("text naming a segment the pick wasn't stored with -> null", spec({ betDetail: "Lakers 1Q ML" }), null);
check("NRFI keeps its direction", spec({ sportKey: "baseball_mlb", betType: "NRFI", betDetail: "NRFI", pickedSide: null, homeTeam: "New York Yankees", awayTeam: "Boston Red Sox" })?.nrfi, "NO_RUN");
check("spread: stored line and side", [spec({ betType: "SPREAD", betDetail: "Celtics +4.5", line: 4.5, pickedSide: "AWAY" })?.side, spec({ betType: "SPREAD", betDetail: "Celtics +4.5", line: 4.5, pickedSide: "AWAY" })?.line], ["AWAY", 4.5]);

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll live portfolio row checks passed");
