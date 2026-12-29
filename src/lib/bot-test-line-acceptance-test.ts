// The Set up my bot walk-through's test line: the next unstarted game, written so the real parser reads it.
//   npx tsx src/lib/bot-test-line-acceptance-test.ts
import { parseCatalog } from "./parse-catalog";
import { BOT_TEST_FALLBACK, BOT_TEST_LEAD_MS, botTestLine } from "./bot-test-line";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const now = Date.parse("2026-12-29T18:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const g = (home: string, away: string, startMs: number, status: "preview" | "live" | "final" = "preview") => ({ id: home, home, away, start: iso(startMs), status });

const leagues = [
  { code: "NBA", rows: [{ games: [g("Boston Celtics", "Miami Heat", now + 5 * 3600e3), g("Denver Nuggets", "Utah Jazz", now - 3600e3, "live")] }] },
  { code: "NHL", rows: [{ games: [g("Boston Bruins", "Toronto Maple Leafs", now + 2 * 3600e3)] }] },
  { code: "NCAAB", rows: [{ games: [g("Duke Blue Devils", "UNC Tar Heels", now + 10 * 60e3)] }] }, // too soon
];
const picked = botTestLine(leagues, now);
check("earliest game that starts at least the lead time from now", picked, { text: "NHL Boston Bruins ML", startsAt: iso(now + 2 * 3600e3) });
check("lead time is 30 minutes", BOT_TEST_LEAD_MS, 30 * 60e3);
check("a started or too-soon game is never picked", botTestLine([leagues[0]].map((l) => ({ ...l, rows: [{ games: [l.rows[0].games[1]] }] })), now).text, BOT_TEST_FALLBACK);
check("no schedule at all -> fallback", botTestLine([], now), { text: BOT_TEST_FALLBACK, startsAt: null });

// Every line the walk-through can hand out reads as one moneyline pick in the right league.
for (const text of [picked.text, "NBA Boston Celtics ML", BOT_TEST_FALLBACK]) {
  const { picks } = parseCatalog("Bot test\n" + text);
  check(`"${text}" parses as one ML pick`, [picks.length, picks[0]?.sportName, picks[0]?.betType], [1, text.split(" ")[0], "MONEYLINE"]);
}

if (failures) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
