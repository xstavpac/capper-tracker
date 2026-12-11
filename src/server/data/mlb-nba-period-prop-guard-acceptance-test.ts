// MLB and NBA player props scoped to part of the game - the NHL period guard (PR #410, B3) for
// the other two leagues with their own prop graders.
//
// Both graders read the full-game box score only, with no per-quarter / per-inning player stats.
// A prop for a quarter, a half, F5 / first five innings, a single inning or F3 / F7 - by its stored
// Period, or by a row stored FULL_GAME whose text names the segment - stays PENDING with a clear
// reason instead of grading off full-game totals. A full-game prop grades exactly as before.
//
// The guard runs before the market is read: a stored propMarket used to skip the parser that
// declines scoped text, and some scoped shorthands ("H1", "FH", "2H") the parsers never declined.
//
// Pure: fixtures only. Run with:  npx tsx src/server/data/mlb-nba-period-prop-guard-acceptance-test.ts
import fs from "node:fs";
import path from "node:path";
import { pickPeriodFromText } from "@/lib/bet-line";
import { parseNbaProp } from "@/lib/nba-prop";
import { parseMlbPlayerProp } from "@/lib/mlb-prop";
import { extractNbaBoxScore } from "@/server/data/nba-boxscore";
import { extractMlbBoxScore } from "@/server/data/mlb-boxscore";
import { gradeNbaPlayerProp, type NbaPropPick } from "@/server/data/nba-prop-grading";
import { gradeMlbPlayerProp, type MlbPropPick } from "@/server/data/mlb-prop-grading";
import { resolvePlayerProp } from "@/server/data/grading";
import type { RosterPlayer } from "@/server/data/nfl-roster";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}
const fx = (name: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "__fixtures__", name), "utf8"));

const nbaBox = extractNbaBoxScore(fx("nba-boxscore-401898402-okc-atl-players.json"))!;
const NBA_ROSTER: RosterPlayer[] = fx("nba-league-roster-2026-10-13.json");
const NBA_GAME = { homeTeam: "Atlanta Hawks", awayTeam: "Oklahoma City Thunder" };
const mlbBox = extractMlbBoxScore(fx("mlb-boxscore-849845-atl-phi-wc.json"), true)!;
const MLB_GAME = { homeTeam: "Atlanta Braves", awayTeam: "Philadelphia Phillies" };

let boxReads = 0;
const nbaDeps = { fetchBox: async () => (boxReads++, nbaBox), getRoster: async () => NBA_ROSTER };
const mlbDeps = { fetchBox: async () => (boxReads++, mlbBox), getRoster: async () => [] as RosterPlayer[] };
const nba = (betDetail: string, extra: Partial<NbaPropPick> = {}) =>
  gradeNbaPlayerProp({ playerName: null, propMarket: null, betDetail, ...NBA_GAME, ...extra }, "t", nbaDeps);
const mlb = (betDetail: string, extra: Partial<MlbPropPick> = {}) =>
  gradeMlbPlayerProp({ playerName: null, propMarket: null, betDetail, ...MLB_GAME, ...extra }, "t", mlbDeps);
const held = (r: { outcome: unknown; reason?: string }) => r.outcome === null && !!r.reason?.startsWith("period player stats unavailable");
const reasonOf = (r: { outcome: unknown; reason?: string }) => (r.outcome === null ? r.reason : "graded " + r.outcome);

async function main() {
  // ---- NBA ----
  console.log("---- NBA ----");
  const NBA_BASE = "Bennett Stirtz over 20.5 points";
  const full = await nba(NBA_BASE);
  check("NBA full-game prop still grades (Stirtz 26 pts)", full, { outcome: "WIN" });
  check("NBA stored FULL_GAME grades the same", await nba(NBA_BASE, { period: "FULL_GAME" }), full);
  check("NBA stored propMarket, full game, grades the same", await nba(NBA_BASE, { propMarket: "POINTS", playerName: "Bennett Stirtz", period: "FULL_GAME" }), full);

  // Shorthands the NBA parser never declined: before this PR they graded off full-game points.
  for (const tok of ["H1", "FH"]) {
    const text = NBA_BASE + " " + tok;
    check(`NBA "${tok}": the parser reads it as plain points (why the grader needs its own guard)`, parseNbaProp(text)?.propMarket, "POINTS");
    check(`NBA "${tok}": PENDING as a 1st half prop`, reasonOf(await nba(text, { period: pickPeriodFromText(text, "NBA") })), "period player stats unavailable (1st half prop) - needs manual grading");
  }

  // A stored propMarket skips the parser's own scoped decline - every segment shape.
  const NBA_SHAPES: [string, string][] = [
    ["1Q", "1st quarter"], ["Q2", "2nd quarter"], ["3rd quarter", "3rd quarter"], ["4Q", "4th quarter"],
    ["1st Q", "1st quarter"], ["1qtr", "1st quarter"], ["quarter 1", "1st quarter"],
    ["1H", "1st half"], ["1st half", "1st half"], ["first half", "1st half"], ["1st-half", "1st half"], ["2H", "2nd half"], ["2nd half", "2nd half"],
  ];
  for (const [tok, label] of NBA_SHAPES) {
    const text = NBA_BASE + " " + tok;
    const r = await nba(text, { propMarket: "POINTS", playerName: "Bennett Stirtz", period: pickPeriodFromText(text, "NBA") });
    check(`NBA stored POINTS + "${tok}": PENDING (${label})`, reasonOf(r), `period player stats unavailable (${label} prop) - needs manual grading`);
  }
  // Legacy row: stored FULL_GAME but the text names the quarter.
  check("NBA legacy row stored FULL_GAME, text '1Q', stored POINTS: PENDING", held(await nba(NBA_BASE + " 1Q", { propMarket: "POINTS", period: "FULL_GAME" })), true);
  // Stored period with clean text (an importer that carried the scope only in the Period column).
  for (const period of ["FIRST_QUARTER", "FIRST_HALF", "SECOND_HALF"]) {
    check(`NBA stored ${period}, text names no segment: PENDING`, held(await nba(NBA_BASE, { period })), true);
  }
  // Double-double (yes/no market) is guarded too.
  check("NBA double-double 1H: PENDING", held(await nba("Bennett Stirtz double double 1H", { propMarket: "DOUBLE_DOUBLE", period: "FIRST_HALF" })), true);
  // "3P" is threes made in basketball, never a hockey period.
  const threes = await nba("Bennett Stirtz over 4.5 3PM");
  check("NBA '3PM' is still a full-game threes prop (graded)", threes.outcome !== null, true);

  // ---- MLB ----
  console.log("---- MLB ----");
  const MLB_BASE = "Chris Sale over 8.5 Ks";
  const mFull = await mlb(MLB_BASE);
  check("MLB full-game prop still grades (Sale 9 K)", mFull, { outcome: "WIN" });
  check("MLB stored FULL_GAME + propMarket grades the same", await mlb(MLB_BASE, { propMarket: "STRIKEOUTS", playerName: "Chris Sale", period: "FULL_GAME" }), mFull);

  // Shorthands the MLB parser never declined: before this PR they graded off full-game strikeouts.
  for (const [tok, label] of [["H1", "F5"], ["FH", "F5"], ["2H", "2nd half"]] as const) {
    const text = MLB_BASE + " " + tok;
    check(`MLB "${tok}": the parser reads it as plain strikeouts (why the grader needs its own guard)`, parseMlbPlayerProp(text)?.propMarket, "STRIKEOUTS");
    check(`MLB "${tok}": PENDING (${label})`, reasonOf(await mlb(text, { period: pickPeriodFromText(text, "MLB") })), `period player stats unavailable (${label} prop) - needs manual grading`);
  }

  const MLB_SHAPES: [string, string][] = [
    ["F5", "F5"], ["1st 5", "F5"], ["first 5 innings", "F5"], ["first five", "F5"], ["1H", "F5"], ["first half", "F5"],
    // Betting segments betScope stores as FULL_GAME: still never graded off full-game stats.
    ["F3", "inning-scoped"], ["F7", "inning-scoped"], ["first 3 innings", "inning-scoped"], ["1st inning", "inning-scoped"], ["first inning", "inning-scoped"],
  ];
  for (const [tok, label] of MLB_SHAPES) {
    const text = MLB_BASE + " " + tok;
    const r = await mlb(text, { propMarket: "STRIKEOUTS", playerName: "Chris Sale", period: pickPeriodFromText(text, "MLB") });
    check(`MLB stored STRIKEOUTS + "${tok}": PENDING (${label})`, reasonOf(r), `period player stats unavailable (${label} prop) - needs manual grading`);
  }
  check("MLB stored FIRST_HALF, text names no segment: PENDING", held(await mlb(MLB_BASE, { period: "FIRST_HALF" })), true);
  check("MLB legacy row stored FULL_GAME, text 'F5', stored STRIKEOUTS: PENDING", held(await mlb(MLB_BASE + " F5", { propMarket: "STRIKEOUTS", period: "FULL_GAME" })), true);

  // ---- Dispatcher ----
  console.log("---- dispatcher ----");
  boxReads = 0;
  const viaNba = await resolvePlayerProp({ playerName: "Bennett Stirtz", propMarket: "POINTS", betDetail: NBA_BASE + " 1Q", ...NBA_GAME, period: "FIRST_QUARTER" }, "t", "NBA");
  const viaMlb = await resolvePlayerProp({ playerName: "Chris Sale", propMarket: "STRIKEOUTS", betDetail: MLB_BASE + " F5", ...MLB_GAME, period: "FIRST_HALF" }, "t", "MLB");
  check("dispatcher: NBA 1Q and MLB F5 props are PENDING", [held(viaNba), held(viaMlb)], [true, true]);
  check("a held prop never reads a box score", boxReads, 0);

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}
main();
