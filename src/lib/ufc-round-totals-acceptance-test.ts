// Proof for UFC round totals and goes the distance (lib/ufc-fights.ts: finishedFightClock, matchFightPropLine,
// gradeFightTotal; the recovery pass; grading.ts's MMA branch) - run with:
//   npx tsx src/lib/ufc-round-totals-acceptance-test.ts
//
// Fight clocks are shaped like ESPN's real finished fights: Makhachev vs Moicano ended round 1 at "4:05" of a
// 5-round fight; Dawson vs Ferreira went "5:00" of round 3 of 3 (a decision).
import { finishedFightClock, fightDistanceSide, gradeFightTotal, matchFightPropLine, ufcCompetitionToGame, MMA_SPORT_KEY, type FightOnSlate } from "@/lib/ufc-fights";
import { recoverUnresolvedLines } from "@/lib/recover-unresolved-lines";
import { extractLine } from "@/lib/bet-line";
import { resolveOutcome } from "@/server/data/grading";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}${ok ? "" : ` - expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}

// --- The fight clock ----------------------------------------------------------------------------------------------
const finished = (period: number, displayClock: string, rounds: number) => ({
  status: { period, displayClock, type: { name: "STATUS_FINAL", state: "post", completed: true, description: "Final" } },
  format: { regulation: { periods: rounds } },
});
check("round 1 at 4:05 of 5 rounds -> 245s of 1500s", finishedFightClock(finished(1, "4:05", 5)), { elapsedSeconds: 245, scheduledSeconds: 1500 });
check("decision: round 3 at 5:00 of 3 -> 900s of 900s", finishedFightClock(finished(3, "5:00", 3)), { elapsedSeconds: 900, scheduledSeconds: 900 });
check("no scheduled rounds -> no clock", finishedFightClock({ status: { period: 1, displayClock: "4:05" } }), null);
check("round past the scheduled rounds -> no clock", finishedFightClock(finished(4, "1:00", 3)), null);
check("no time -> no clock", finishedFightClock(finished(2, "0:00", 3)), null);
const now = new Date("2026-12-13T12:00:00Z");
const comp = {
  id: "1",
  date: "2026-12-13T03:00Z",
  ...finished(2, "1:30", 3),
  competitors: [
    { order: 1, winner: true, athlete: { displayName: "Alex Pereira" } },
    { order: 2, winner: false, athlete: { displayName: "Sergei Pavlovich" } },
  ],
};
check("a finished fight row carries its clock", ufcCompetitionToGame(comp, undefined, now)?.fightClock, { elapsedSeconds: 390, scheduledSeconds: 900 });
check(
  "a held-back final (no winner) carries no clock",
  ufcCompetitionToGame({ ...comp, competitors: comp.competitors.map((c) => ({ ...c, winner: false })) }, undefined, now)?.fightClock,
  undefined
);

// --- Goes the distance wording -------------------------------------------------------------------------------------
check("'goes the distance' -> YES", fightDistanceSide("Moreno vs Johnson goes the distance"), "YES");
check("'GTD' -> YES", fightDistanceSide("Moreno/Johnson GTD"), "YES");
check("'doesn't go the distance' -> NO", fightDistanceSide("Moreno vs Johnson doesn't go the distance"), "NO");
check("'won't go the distance' -> NO", fightDistanceSide("Pereira fight won't go the distance"), "NO");
check("'inside the distance' / 'ITD' -> NO", [fightDistanceSide("Pereira inside the distance"), fightDistanceSide("Pereira ITD")], ["NO", "NO"]);
check("'GTD: No' -> NO", fightDistanceSide("Moreno vs Johnson GTD: No"), "NO");
check("a round total is not a distance bet", fightDistanceSide("Pereira Over 1.5 rounds"), null);

// --- Matching a line to its fight -----------------------------------------------------------------------------------
const SLATE: FightOnSlate[] = [
  ["Charles Oliveira", "Diego Lopes"],
  ["Alex Pereira", "Sergei Pavlovich"],
  ["Brandon Moreno", "Charles Johnson"],
  ["Tom Johnson", "Pat Green"],
].flatMap(([a, b]) => [{ fighter: a, opponent: b }, { fighter: b, opponent: a }]);
const m = (line: string) => matchFightPropLine(line, SLATE);
check("'Oliveira/Lopes O2.5'", m("Oliveira/Lopes O2.5"), { status: "resolved", fighter: "Charles Oliveira", opponent: "Diego Lopes", bet: { kind: "total", direction: "OVER", line: 2.5 } });
check("'Pereira fight under 1.5 rounds (2u)'", m("Pereira fight under 1.5 rounds (2u)"), { status: "resolved", fighter: "Alex Pereira", opponent: "Sergei Pavlovich", bet: { kind: "total", direction: "UNDER", line: 1.5 } });
// A fight bet has no side: which fighter is listed first doesn't matter.
check("'Moreno vs Charles Johnson goes the distance'", m("Moreno vs Charles Johnson goes the distance"), { status: "resolved", fighter: "Charles Johnson", opponent: "Brandon Moreno", bet: { kind: "distance", side: "YES" } });
const amb = m("Johnson U2.5");
check("'Johnson U2.5' -> which fight?", [amb.status, amb.status === "ambiguous" ? amb.candidates.map((c) => c.fighter) : null], ["ambiguous", ["Charles Johnson", "Tom Johnson"]]);
check("two fighters from two fights -> none", m("Pereira vs Lopes Over 1.5").status, "none");
check("method of victory is out of scope", m("Pereira by KO").status, "none");
check("a 41.5 total is never a fight total", m("Pereira Over 41.5").status, "none");
check("a team total stays a team line", m("Green Bay Over 24.5").status, "none");

// --- Recovery ---------------------------------------------------------------------------------------------------------
const LIVE = SLATE.map((f) => ({ sport: "MMA", name: f.fighter, opponent: f.opponent, commenceTime: "2026-12-13T03:00Z" }));
const rec = recoverUnresolvedLines(["Oliveira/Lopes O2.5 -120", "Moreno vs Charles Johnson goes the distance"], ["Capper", "Capper"], LIVE, []);
const total = rec.recovered[0];
check("recovered round total: MMA TOTAL on Oliveira vs Lopes", total && [total.sportName, total.betType, total.period, total.teamNicknames, total.totalSide], ["MMA", "TOTAL", "FULL_GAME", ["charles oliveira", "diego lopes"], "over"]);
check("its stored text keeps the line (2.5)", total && extractLine("TOTAL", total.description), 2.5);
check("its odds read", total?.odds, -120);
const gtd = rec.recovered[1];
check("recovered goes the distance: MMA TOTAL, no line", gtd && [gtd.betType, gtd.description, extractLine("TOTAL", gtd.description)], ["TOTAL", "Charles Johnson vs Brandon Moreno goes the distance", null]);

// --- Grading -------------------------------------------------------------------------------------------------------
const fight = (elapsed: number | null, scheduled: number | null, home = 1, away = 0) => ({ homeScore: home, awayScore: away, elapsedSeconds: elapsed, scheduledSeconds: scheduled });
check("Over 1.5 wins once the fight passes 2:30 of round 2 (round 2 at 3:20 = 500s)", gradeFightTotal("Over 1.5 rounds", 1.5, fight(500, 900)), "WIN");
check("Over 1.5 loses at round 2, 1:30 (390s is 1.3 rounds)", gradeFightTotal("Over 1.5 rounds", 1.5, fight(390, 900)), "LOSS");
check("Over 1.5 loses on a round 1 finish (245s)", gradeFightTotal("Over 1.5 rounds", 1.5, fight(245, 1500)), "LOSS");
check("Under 2.5 loses on a decision (900s)", gradeFightTotal("O/U: Under 2.5", 2.5, fight(900, 900)), "LOSS");
check("'O2.5' shorthand reads as over", gradeFightTotal("Oliveira/Lopes O2.5", 2.5, fight(900, 900)), "WIN");
check("ending exactly on the line pushes", gradeFightTotal("Over 1.5", 1.5, fight(450, 900)), "PUSH");
check("goes the distance wins on a decision", gradeFightTotal("X vs Y goes the distance", null, fight(900, 900)), "WIN");
check("goes the distance loses on a finish", gradeFightTotal("X vs Y goes the distance", null, fight(899, 900)), "LOSS");
check("doesn't go the distance wins on a finish", gradeFightTotal("X vs Y doesn't go the distance", null, fight(245, 1500)), "WIN");
check("no fight clock -> pending", gradeFightTotal("Over 1.5", 1.5, fight(null, null)), null);
check("no winner (draw / no contest) -> pending, settled by hand", gradeFightTotal("Over 1.5", 1.5, fight(900, 900, 0, 0)), null);

const GAME = {
  homeTeam: "Charles Oliveira",
  awayTeam: "Diego Lopes",
  homeScore: 1,
  awayScore: 0,
  firstFiveHomeScore: 900,
  firstFiveAwayScore: 900,
  firstInningHomeScore: null,
  firstInningAwayScore: null,
  linescoreJson: null,
  sportKey: MMA_SPORT_KEY,
};
const pick = (betType: string, betDetail: string, line: number | null, period = "FULL_GAME") => ({ betType, betDetail, line, period, pickedSide: null, homeTeam: "Charles Oliveira", awayTeam: "Diego Lopes" });
check("resolveOutcome: Over 2.5 on a decision WINS", resolveOutcome(pick("TOTAL", "Charles Oliveira vs Diego Lopes Over 2.5 rounds", 2.5), GAME as never), "WIN");
check("resolveOutcome: goes the distance WINS", resolveOutcome(pick("TOTAL", "Charles Oliveira vs Diego Lopes goes the distance", null), GAME as never), "WIN");
check("resolveOutcome: a row without the fight clock stays PENDING", resolveOutcome(pick("TOTAL", "Over 2.5", 2.5), { ...GAME, firstFiveHomeScore: null, firstFiveAwayScore: null } as never), null);
check("resolveOutcome: moneyline still grades from the winner", resolveOutcome({ ...pick("MONEYLINE", "Oliveira ML", null), pickedSide: "HOME" as never }, GAME as never), "WIN");
check("resolveOutcome: a fight spread stays PENDING", resolveOutcome(pick("SPREAD", "Oliveira -1.5", -1.5), GAME as never), null);
check("resolveOutcome: a non-full-fight period stays PENDING", resolveOutcome(pick("TOTAL", "Over 0.5", 0.5, "FIRST_HALF"), GAME as never), null);

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nAll checks passed.");
