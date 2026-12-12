// Proof for UFC moneylines (lib/ufc-fights.ts, the parser's MMA post-pass, the recovery pass's fighter matching,
// the MMA grading guard and the card-day odds trim) - run with:
//   npx tsx src/lib/ufc-fights-acceptance-test.ts
//
// Fixtures are shaped like ESPN's real UFC scoreboard (UFC 335, Dec 12 2026: one event, one competition per fight,
// competitors with order 1/2 and a winner flag, no homeAway).
import { matchFighterLine, ufcCompetitionToGame, ufcEventsToGames, MMA_SPORT_KEY, type FightOnSlate } from "@/lib/ufc-fights";
import { parseCatalog } from "@/lib/parse-catalog";
import { recoverUnresolvedLines } from "@/lib/recover-unresolved-lines";
import { matchupText, finalMatchupText } from "@/lib/matchup-label";
import { resolveOutcome } from "@/server/data/grading";
import { keepUfcFights, LIVE_SPORTS, PARLAY_SPORTS } from "@/server/data/odds";
import { PICK_GATED_SPORT_KEYS } from "@/lib/final-pick-gate";
import { TICKER_EXCLUDED_SPORT_KEYS } from "@/lib/global-surface-sports";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}${ok ? "" : ` - expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}

const NOW = new Date("2026-12-12T20:00:00Z");
const ATHLETE = (name: string) => ({ athlete: { displayName: name } });
function fight(id: string, a: string, b: string, opts: { state?: string; name?: string; completed?: boolean; winner?: 1 | 2 | 0 | 3; detail?: string; date?: string } = {}) {
  const state = opts.state ?? "pre";
  return {
    id,
    date: opts.date ?? "2026-12-13T03:00Z",
    status: {
      period: state === "in" ? 2 : 0,
      displayClock: "3:12",
      type: { name: opts.name ?? (state === "pre" ? "STATUS_SCHEDULED" : state === "in" ? "STATUS_IN_PROGRESS" : "STATUS_FINAL"), state, completed: opts.completed ?? state === "post", description: opts.detail ?? "", detail: opts.detail ?? "", shortDetail: opts.detail ?? "" },
    },
    competitors: [
      { order: 2, winner: opts.winner === 2 || opts.winner === 3, ...ATHLETE(b) },
      { order: 1, winner: opts.winner === 1 || opts.winner === 3, ...ATHLETE(a) },
    ],
  };
}

// --- Mapping a fight to a game row ---------------------------------------------------------------------------------
const pre = ufcCompetitionToGame(fight("401913649", "Charles Oliveira", "Diego Lopes"), undefined, NOW)!;
check("order 1 is home, order 2 away", [pre.homeTeam, pre.awayTeam], ["Charles Oliveira", "Diego Lopes"]);
check("a fight not started has no score", pre.scores, null);
const live = ufcCompetitionToGame(fight("1", "Alex Pereira", "Sergei Pavlovich", { state: "in", date: "2026-12-12T19:30Z" }), undefined, NOW)!;
check("a live fight has no score (never a live 0-0 tie)", [live.status, live.scores, live.period], ["live", null, 2]);
const won = ufcCompetitionToGame(fight("2", "Alex Pereira", "Sergei Pavlovich", { state: "post", winner: 2, detail: "KO/TKO" }), undefined, NOW)!;
check("a finished fight scores 1 for the winner, 0 for the loser", won.scores, [{ name: "Alex Pereira", score: "0" }, { name: "Sergei Pavlovich", score: "1" }]);
check("a finished fight with a winner is not scoreMissing", won.scoreMissing ?? false, false);
const draw = ufcCompetitionToGame(fight("3", "Brandon Moreno", "Charles Johnson", { state: "post", winner: 0, detail: "Draw" }), undefined, NOW)!;
check("a draw reads 0-0 (moneyline push, stake back)", [draw.scores?.map((s) => s.score), draw.scoreMissing ?? false], [["0", "0"], false]);
const nc = ufcCompetitionToGame(fight("4", "King Green", "Jared Gordon", { state: "post", winner: 0, detail: "No Contest" }), undefined, NOW)!;
check("a no contest reads 0-0 too", [nc.scores?.map((s) => s.score), nc.scoreMissing ?? false], [["0", "0"], false]);
const blank = ufcCompetitionToGame(fight("5", "King Green", "Jared Gordon", { state: "post", winner: 0, detail: "Final" }), undefined, NOW)!;
check("a final with no winner and no draw/NC text is held back (scoreMissing)", blank.scoreMissing, true);
const both = ufcCompetitionToGame(fight("6", "King Green", "Jared Gordon", { state: "post", winner: 3, detail: "Draw" }), undefined, NOW)!;
check("two winners is held back", both.scoreMissing, true);
check("a fight without two fighters is dropped", ufcCompetitionToGame({ id: "7", competitors: [ATHLETE("A B")] }, undefined, NOW), null);
check(
  "events -> games, deduped by fight id",
  ufcEventsToGames([{ date: "2026-12-13T03:00Z", competitions: [fight("8", "A One", "B Two"), fight("9", "C Three", "D Four")] }, { competitions: [fight("8", "A One", "B Two")] }], NOW).map((g) => g.id),
  ["8", "9"]
);

// --- Matching a capper's line ---------------------------------------------------------------------------------------
const SLATE: FightOnSlate[] = [
  ["Charles Oliveira", "Diego Lopes"],
  ["Alex Pereira", "Sergei Pavlovich"],
  ["Brandon Moreno", "Charles Johnson"],
  ["Roque Conceição", "Nilson Rojas"],
  ["Ian Machado Garry", "Belal Muhammad"],
  ["Tom Johnson", "Pat Green"],
].flatMap(([a, b]) => [{ fighter: a, opponent: b }, { fighter: b, opponent: a }]);
const m = (line: string) => matchFighterLine(line, SLATE);
check("'Pereira ML -150' -> Alex Pereira", m("Pereira ML -150"), { status: "resolved", fighter: "Alex Pereira", opponent: "Sergei Pavlovich" });
check("'Alex Pereira to win (2u)' -> Alex Pereira", m("Alex Pereira to win (2u)"), { status: "resolved", fighter: "Alex Pereira", opponent: "Sergei Pavlovich" });
check("'Oliveira vs Lopes ML': first named is the pick", m("Oliveira vs Lopes ML"), { status: "resolved", fighter: "Charles Oliveira", opponent: "Diego Lopes" });
check("'Lopes -130' (odds only) -> Diego Lopes", m("Lopes -130"), { status: "resolved", fighter: "Diego Lopes", opponent: "Charles Oliveira" });
check("accents folded: 'Conceicao ML' -> Roque Conceição", m("Conceicao ML"), { status: "resolved", fighter: "Roque Conceição", opponent: "Nilson Rojas" });
check("two-word surname: 'Machado Garry ML'", m("Machado Garry ML"), { status: "resolved", fighter: "Ian Machado Garry", opponent: "Belal Muhammad" });
const johnson = m("Johnson ML");
check("'Johnson ML' fits two fighters in two fights -> ambiguous", [johnson.status, johnson.status === "ambiguous" ? johnson.candidates.map((c) => c.fighter) : null], ["ambiguous", ["Charles Johnson", "Tom Johnson"]]);
check("full name settles it: 'Charles Johnson ML'", m("Charles Johnson ML"), { status: "resolved", fighter: "Charles Johnson", opponent: "Brandon Moreno" });
check("'Green Bay ML' is not a fighter line", m("Green Bay ML").status, "none");
check("'Pereira by KO' is not a moneyline", m("Pereira by KO").status, "none");
check("'Pereira Over 1.5 rounds' is not a moneyline", m("Pereira Over 1.5 rounds").status, "none");
check("'Oliveira vs Lopes goes the distance' is not a moneyline", m("Oliveira vs Lopes goes the distance").status, "none");
check("'Pereira' with no bet word or odds is left alone", m("Pereira").status, "none");
check("'Pereira vs Lopes ML' (not each other's opponent) is left alone", m("Pereira vs Lopes ML").status, "none");

// --- Parser post-pass -------------------------------------------------------------------------------------------------
const ufcLine = parseCatalog("Capper\nUFC Islam Makhachev vs Ian Machado Garry ML", []);
check("a 'UFC' tag is stored as MMA (never a separate sport)", ufcLine.picks.map((p) => p.sportName).filter((s) => s === "UFC").length, 0);
const matchupLine = parseCatalog("Capper\nIslam Makhachev vs Ian Machado Garry ML", []);
check("'A vs B ML' is still placed as an MMA moneyline on both fighters", matchupLine.picks.map((p) => [p.sportName, p.betType, p.teamNicknames]), [["MMA", "MONEYLINE", ["makhachev", "garry"]]]);
const bare = parseCatalog("Capper\nUFC Pereira ML", []);
check("'UFC Pereira ML' is left for the fight slate (no floating MMA pick)", [bare.picks.length, bare.unresolved], [0, ["UFC Pereira ML"]]);

// --- Recovery: a fighter line placed on its fight ---------------------------------------------------------------------
const LIVE = SLATE.map((f) => ({ sport: "MMA", name: f.fighter, opponent: f.opponent, commenceTime: "2026-12-13T03:00Z" }));
const rec = recoverUnresolvedLines(["UFC Pereira ML -150", "Johnson ML", "Green Bay ML"], ["Capper", "Capper", "Capper"], LIVE, []);
const pereira = rec.recovered.find((p) => p.teamNicknames[0] === "alex pereira");
check("recovered: 'UFC Pereira ML -150' is an MMA full-fight moneyline on Pereira vs Pavlovich", pereira && [pereira.sportName, pereira.betType, pereira.period, pereira.teamNicknames], ["MMA", "MONEYLINE", "FULL_GAME", ["alex pereira", "sergei pavlovich"]]);
check("recovered: Pereira's odds read", pereira?.odds, -150);
const amb = rec.recovered.find((p) => (p.ambiguous?.length ?? 0) > 0);
check("recovered: 'Johnson ML' asks which fighter", amb?.ambiguous?.map((o) => o.label), ["Charles Johnson (vs Brandon Moreno)", "Tom Johnson (vs Pat Green)"]);
check("recovered: 'Green Bay ML' is not turned into a fight pick", rec.recovered.some((p) => p.sportName === "MMA" && /green bay/i.test(p.raw ?? "")), false);

const withTeams = [...LIVE, { sport: "NFL", name: "Green Bay Packers", opponent: "Chicago Bears", commenceTime: "2026-12-13T18:00Z" }, { sport: "NFL", name: "Chicago Bears", opponent: "Green Bay Packers", commenceTime: "2026-12-13T18:00Z" }];
const green = recoverUnresolvedLines(["Green ML"], ["Capper"], withTeams, []);
check("'Green ML' with Green Bay on the slate is not taken as fighter Pat Green", green.recovered.some((p) => p.sportName === "MMA"), false);
const patGreen = recoverUnresolvedLines(["Pat Green ML"], ["Capper"], withTeams, []);
check("'Pat Green ML' (full name) is the fighter", patGreen.recovered.map((p) => [p.sportName, p.teamNicknames]), [["MMA", ["pat green", "tom johnson"]]]);

// --- Grading -------------------------------------------------------------------------------------------------------
const GAME = {
  homeTeam: "Alex Pereira",
  awayTeam: "Sergei Pavlovich",
  homeScore: 0,
  awayScore: 1,
  firstFiveHomeScore: null,
  firstFiveAwayScore: null,
  firstInningHomeScore: null,
  firstInningAwayScore: null,
  linescoreJson: null,
  sportKey: MMA_SPORT_KEY,
};
const pick = (betType: string, betDetail: string, pickedSide: "HOME" | "AWAY", period = "FULL_GAME", line: number | null = null) => ({
  betType, betDetail, period, line, pickedSide, homeTeam: "Alex Pereira", awayTeam: "Sergei Pavlovich",
});
check("Pavlovich ML wins when Pavlovich wins", resolveOutcome(pick("MONEYLINE", "Pavlovich ML", "AWAY"), GAME as never), "WIN");
check("Pereira ML loses", resolveOutcome(pick("MONEYLINE", "Pereira ML", "HOME"), GAME as never), "LOSS");
check("a draw pushes the moneyline", resolveOutcome(pick("MONEYLINE", "Pereira ML", "HOME"), { ...GAME, awayScore: 0 } as never), "PUSH");
check("a fight total never grades from the 1-0 score", resolveOutcome(pick("TOTAL", "Over 1.5", "HOME", "FULL_GAME", 1.5), GAME as never), null);
check("a fight spread never grades", resolveOutcome(pick("SPREAD", "Pereira -1.5", "HOME", "FULL_GAME", -1.5), GAME as never), null);
check("the feed listing the fighters the other way round still grades by name", resolveOutcome(pick("MONEYLINE", "Pavlovich ML", "AWAY"), { ...GAME, homeTeam: "Sergei Pavlovich", awayTeam: "Alex Pereira", homeScore: 1, awayScore: 0 } as never), "WIN");

// --- Registry and odds trim ----------------------------------------------------------------------------------------
check("MMA is a live sport", LIVE_SPORTS.some((s) => s.key === MMA_SPORT_KEY), true);
check("MMA is not offered to the parlay tools", PARLAY_SPORTS.some((s) => s.key === MMA_SPORT_KEY), false);
check("MMA finals are written only for picked fights", PICK_GATED_SPORT_KEYS.has(MMA_SPORT_KEY), true);
check("MMA is off the score ticker", TICKER_EXCLUDED_SPORT_KEYS.has(MMA_SPORT_KEY), true);
check(
  "stored odds keep UFC fights only (either orientation), dropping other promotions",
  keepUfcFights(
    [{ homeTeam: "Sergei Pavlovich", awayTeam: "Alex Pereira" }, { homeTeam: "PFL Guy", awayTeam: "Other Guy" }],
    [{ homeTeam: "Alex Pereira", awayTeam: "Sergei Pavlovich" }]
  ).length,
  1
);

// --- Labels ----------------------------------------------------------------------------------------------------------
check("a fight reads 'A vs B', not 'B @ A'", matchupText("MMA", "Sergei Pavlovich", "Alex Pereira"), "Alex Pereira vs Sergei Pavlovich");
check("other leagues keep 'away @ home'", matchupText("NBA", "Heat", "Celtics"), "Heat @ Celtics");
check("a finished fight reads 'winner def. loser'", finalMatchupText("MMA", "Sergei Pavlovich", "Alex Pereira", { away: 1, home: 0 }), "Sergei Pavlovich def. Alex Pereira (Final)");

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nAll checks passed.");
