// The hedge rule (swapRelation / isHedge, swap-relation.ts): a HEDGE wins in every final result where the leg loses (a
// push is not a win; a middle is fine); PARTIAL wins in some of them. A different period, stat, player or team total is
// never a hedge, and where a game can end level that is its own result. Pure - no DB, no network. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/parlay/swap-hedge-coverage-acceptance-test.ts
import { isHedge, swapRelation, type SwapRelation } from "@/lib/parlay/swap-relation";
import { viewsForTab, type TagView } from "@/lib/parlay/exposure-ui";
import type { ParlayCandidate } from "@/lib/parlay/relationship-classifier";

let failures = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`);
  if (!pass) failures++;
}

type Game = ParlayCandidate["game"];
const game = (gameId: string, sportName: string, homeTeam: string, awayTeam: string): Game => ({ gameId, sportName, homeTeam, awayTeam, gameTime: new Date("2099-03-01T23:00:00.000Z") });
const HOU = game("g1", "NCAAB", "Houston Cougars", "Alabama Crimson Tide");
const USC = game("g2", "NCAAB", "USC Trojans", "San Diego Toreros");
const NHL = game("g3", "NHL", "New York Rangers", "Boston Bruins");
const NBA = game("g4", "NBA", "Chicago Bulls", "Brooklyn Nets");

const bet = (g: Game, betType: string, betDetail: string, line: number | null = null, period = "FULL_GAME"): ParlayCandidate => ({ game: g, pick: { betType, period, betDetail, line } });
const spread = (g: Game, team: string, line: number, period?: string) => bet(g, "SPREAD", `${team} ${line > 0 ? "+" + line : line}`, line, period);
const ml = (g: Game, team: string, period?: string) => bet(g, "MONEYLINE", `${team} ML`, null, period);
const over = (g: Game, n: number, period?: string) => bet(g, "TOTAL", `Over ${n}`, n, period);
const under = (g: Game, n: number, period?: string) => bet(g, "TOTAL", `Under ${n}`, n, period);
const teamTotal = (g: Game, team: string, dir: "Over" | "Under", n: number) => bet(g, "TEAM_TOTAL", `${team} Team Total ${dir} ${n}`, n);
const prop = (g: Game, player: string, dir: "Over" | "Under", n: number, stat: string) => bet(g, "PLAYER_PROP", `${player} ${dir} ${n} ${stat}`, n);

function table(title: string, leg: ParlayCandidate, rows: [string, ParlayCandidate, SwapRelation][]) {
  for (const [label, cand, expected] of rows) eq(`${title}: ${label} -> ${expected}`, swapRelation(leg, cand).rel, expected);
}
const H = "Houston Cougars";
const A = "Alabama Crimson Tide";

table("Houston -10.5", spread(HOU, H, -10.5), [
  ["Alabama +10.5", spread(HOU, A, 10.5), "HEDGE"],
  ["Alabama +11.5", spread(HOU, A, 11.5), "HEDGE"],
  ["Alabama +12", spread(HOU, A, 12), "HEDGE"],
  ["Alabama +10", spread(HOU, A, 10), "PARTIAL"],
  ["Alabama +9.5", spread(HOU, A, 9.5), "PARTIAL"],
  ["Alabama ML", ml(HOU, A), "PARTIAL"],
]);
table("USC -7.5", spread(USC, "USC Trojans", -7.5), [
  ["San Diego +11", spread(USC, "San Diego Toreros", 11), "HEDGE"],
  ["San Diego +11.5", spread(USC, "San Diego Toreros", 11.5), "HEDGE"],
]);
table("Houston -10", spread(HOU, H, -10), [["Alabama +10", spread(HOU, A, 10), "HEDGE"]]);
table("Houston ML", ml(HOU, H), [
  ["Alabama ML", ml(HOU, A), "HEDGE"],
  ["Alabama +11.5", spread(HOU, A, 11.5), "HEDGE"],
]);
table("Over 140.5", over(HOU, 140.5), [
  ["Under 140.5", under(HOU, 140.5), "HEDGE"],
  ["Under 143.5", under(HOU, 143.5), "HEDGE"],
  ["Under 139.5", under(HOU, 139.5), "PARTIAL"],
]);
table("Under 140.5", under(HOU, 140.5), [
  ["Over 140.5", over(HOU, 140.5), "HEDGE"],
  ["Over 137.5", over(HOU, 137.5), "HEDGE"],
  ["Over 141.5", over(HOU, 141.5), "PARTIAL"],
]);

// ---- The middle / push words ----------------------------------------------------------------------------
eq("Alabama +11.5 against Houston -10.5 names the middle", swapRelation(spread(HOU, H, -10.5), spread(HOU, A, 11.5)).note, "Middle if Houston Cougars wins by 11");
eq("San Diego +11 against USC -7.5", swapRelation(spread(USC, "USC Trojans", -7.5), spread(USC, "San Diego Toreros", 11)).note, "Middle if USC Trojans wins by 8–10");
eq("San Diego +11.5 against USC -7.5", swapRelation(spread(USC, "USC Trojans", -7.5), spread(USC, "San Diego Toreros", 11.5)).note, "Middle if USC Trojans wins by 8–11");
eq("the exact opposite says nothing", swapRelation(spread(HOU, H, -10.5), spread(HOU, A, 10.5)).note, undefined);

// ---- Team totals (same team only), props (same player and stat only), periods ---------------------------
const bullsTT = teamTotal(NBA, "Chicago Bulls", "Over", 115.5);
table("Bulls team total Over 115.5", bullsTT, [
  ["Bulls team Under 117.5", teamTotal(NBA, "Chicago Bulls", "Under", 117.5), "HEDGE"],
  ["Bulls team Under 114.5", teamTotal(NBA, "Chicago Bulls", "Under", 114.5), "PARTIAL"],
]);
eq("the other team's total is never a hedge", isHedge(bullsTT, teamTotal(NBA, "Brooklyn Nets", "Under", 117.5)), false);
eq("a game total never hedges a team total", isHedge(bullsTT, under(NBA, 115.5)), false);
const rec = prop(NBA, "Coby White", "Over", 18.5, "Points");
table("Coby White Over 18.5 Points", rec, [
  ["his Under 20.5 Points", prop(NBA, "Coby White", "Under", 20.5, "Points"), "HEDGE"],
  ["his Under 17.5 Points", prop(NBA, "Coby White", "Under", 17.5, "Points"), "PARTIAL"],
]);
eq("another stat is never a hedge", isHedge(rec, prop(NBA, "Coby White", "Under", 30.5, "Rebounds")), false);
eq("another player is never a hedge", isHedge(rec, prop(NBA, "Nic Claxton", "Under", 20.5, "Points")), false);
eq("a first-half spread never hedges the full game", isHedge(spread(HOU, H, -10.5), spread(HOU, A, 11.5, "FIRST_HALF")), false);
eq("a first-half total never hedges the full game", isHedge(over(HOU, 140.5), under(HOU, 143.5, "FIRST_HALF")), false);

// ---- Level results --------------------------------------------------------------------------------------
table("1H Houston -0.5 (a level half loses it)", spread(HOU, H, -0.5, "FIRST_HALF"), [
  ["1H Alabama ML (pushes on level)", ml(HOU, A, "FIRST_HALF"), "PARTIAL"],
  ["1H Alabama +0.5", spread(HOU, A, 0.5, "FIRST_HALF"), "HEDGE"],
]);
table("1H Houston ML (a level half pushes it)", ml(HOU, H, "FIRST_HALF"), [["1H Alabama ML", ml(HOU, A, "FIRST_HALF"), "HEDGE"]]);
const R = "New York Rangers";
const B = "Boston Bruins";
const threeWay = (team: string) => bet(NHL, "MONEYLINE", `${team} ML 3-way`, null, "REGULATION");
const draw = bet(NHL, "MONEYLINE", "Draw 3-way", null, "REGULATION");
table("Rangers 3-way", threeWay(R), [
  ["Bruins 3-way (both lose on level)", threeWay(B), "PARTIAL"],
  ["the draw", draw, "PARTIAL"],
]);
table("the draw", draw, [["Rangers 3-way", threeWay(R), "PARTIAL"]]);
eq("a full-game ML never hedges a 3-way", isHedge(threeWay(R), ml(NHL, B)), false);

// ---- A Swap row never wears the other tab's badge ------------------------------------------------------
const views = (["SIDE", "HEDGED", "PARTIAL", "NEW"] as const).map((kind) => ({ kind, text: kind, title: kind }) as TagView);
const kinds = (v: TagView[]) => v.map((x) => x.kind);
eq("Hedge-tab row: no Partial coverage badge", kinds(viewsForTab(views, "HEDGED")), ["SIDE", "HEDGED", "NEW"]);
eq("Partial-tab row: no Hedged badge", kinds(viewsForTab(views, "PARTIAL")), ["SIDE", "PARTIAL", "NEW"]);
eq("anywhere else: every badge", kinds(viewsForTab(views)), ["SIDE", "HEDGED", "PARTIAL", "NEW"]);

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
