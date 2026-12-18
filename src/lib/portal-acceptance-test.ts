// Private client portal rules (lib/portal.ts) and the shape of its shared reads (server/data/portal.ts). Pure, no DB.
//   npx tsx src/lib/portal-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { portalDayList, portalDayToShow, portalRollupFromKey, portalTotalsFrom, type PortalDayRow } from "@/lib/portal";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

function row(day: string, w: number, l: number, p: number, pending: number, won: number, lost: number, risked: number): PortalDayRow {
  return { day, wins: w, losses: l, pushes: p, pending, unitsWon: won, unitsLost: lost, unitsRisked: risked };
}

// 2026-12-18 15:00 UTC = 10:00 Eastern on Dec 18.
const NOW = new Date("2026-12-18T15:00:00.000Z");
const ROWS = [
  row("2026-10-01", 5, 5, 0, 0, 4.5, 5, 10),
  row("2026-12-01", 3, 1, 1, 0, 2.7, 1, 5),
  row("2026-12-17", 2, 2, 0, 0, 1.8, 2, 4),
  row("2026-12-18", 1, 0, 0, 4, 0.9, 0, 1),
  row("2026-12-19", 0, 0, 0, 6, 0, 0, 0),
  row("2026-12-30", 0, 0, 0, 2, 0, 0, 0),
];

expect(
  "totals start at the client's history start",
  portalTotalsFrom(ROWS, "2026-12-01"),
  { wins: 6, losses: 3, pushes: 1, unitsWon: 2.7 + 1.8 + 0.9, unitsLost: 3, unitsRisked: 10 }
);
expect("an earlier start takes in more days", portalTotalsFrom(ROWS, "2026-09-01").wins, 11);
expect("a start after every day gives an empty record", portalTotalsFrom(ROWS, "2027-01-01"), { wins: 0, losses: 0, pushes: 0, unitsWon: 0, unitsLost: 0, unitsRisked: 0 });

expect(
  "day list: from the start to a week ahead, newest first",
  portalDayList(ROWS, "2026-12-01", NOW),
  ["2026-12-19", "2026-12-18", "2026-12-17", "2026-12-01"]
);
expect("day list skips days before the start", portalDayList(ROWS, "2026-12-18", NOW), ["2026-12-19", "2026-12-18"]);
expect("day list leaves out empty days", portalDayList([row("2026-12-17", 0, 0, 0, 0, 0, 0, 0)], "2026-12-01", NOW), []);

const DAYS = portalDayList(ROWS, "2026-12-01", NOW);
expect("a listed ?day= is shown", portalDayToShow("2026-12-01", DAYS, NOW), "2026-12-01");
expect("no ?day= shows today", portalDayToShow(null, DAYS, NOW), "2026-12-18");
expect("an unlisted ?day= falls back to today", portalDayToShow("2026-10-01", DAYS, NOW), "2026-12-18");
expect("junk ?day= falls back too", portalDayToShow("drop table", DAYS, NOW), "2026-12-18");
expect("with no picks today, the newest earlier day", portalDayToShow(null, ["2026-12-19", "2026-12-16"], NOW), "2026-12-16");
expect("with only upcoming days, the soonest", portalDayToShow(null, ["2026-12-21", "2026-12-19"], NOW), "2026-12-19");
expect("no days, nothing to show", portalDayToShow(null, [], NOW), null);

expect("rollup start is the earliest client start", portalRollupFromKey(["2026-11-01", "2026-10-15"], "2026-11-20"), "2026-10-15");
expect("rollup start with an empty list is the client's own", portalRollupFromKey([], "2026-11-20"), "2026-11-20");

// The shared reads: no capper name ever selected, both carry the source account's dashboard tag (so pick writes
// and grading refresh them), and neither is keyed by the client.
const src = readFileSync(join(process.cwd(), "src/server/data/portal.ts"), "utf8");
expect("no capper name is read", [/c\.name/.test(src), /capperName/.test(src)], [false, false]);
expect("both reads carry the dashboard tag", (src.match(/\[cacheKeys\.dashboard\(userId\)\]/g) ?? []).length, 2);
expect("cache keys hold no client id or email", /portal-(daily|day):v1:\$\{userId\}/.test(src) && !/email|clientId/.test(src.slice(src.indexOf("getPortalDailyRollup"))), true);
expect("test cappers and recipient copies are left out", [/NOT c\."isTest"/.test(src), /NOT p\."isRecipientCopy"/.test(src)], [true, true]);

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nAll checks passed.");
