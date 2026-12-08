// A total written in shorthand ("VCU/NC Central U142", "Panthers/Vikings O44.5") must be read by the Parlay Generator
// the same way the spelled-out form is. The production case (2026-12-07): "VCU/NC Central U142" never showed against
// the game's Over leg in the Swap modal, while the same pick re-added as "Vcu under 140.5" did - the generator's
// classifier read the side only from the words "over" / "under". The code live that day (8178df56) put an unreadable
// same-game pick in no tab at all, "Below your gate" row included; #647 moved such picks to Other games. The "Swap
// modal tabs" cases below are that run: Your picks only, the Over the game's leg. Pure - no DB, no network. Run:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/parlay/shorthand-total-side-acceptance-test.ts
import { buildGeneratedParlay, legSwapOptions, SWAP_TAB_KEYS, type GeneratorSettings, type GeneratorSnapshot, type LegSwapOptions } from "@/lib/parlay/generator";
import type { GeneratorGame, GeneratorPick } from "@/lib/parlay/auto-generate";
import { describePick } from "@/lib/parlay/relationship-classifier";
import { sameGameConflict } from "@/lib/parlay/same-game-rules";
import { swapBetLabel } from "@/lib/parlay/market-lines";
import { gateGroups, tabRows } from "@/lib/parlay/swap-modal";
import { toParlayCandidate, toParlayLeg } from "@/lib/parlay/qualification-core";
import { parseCatalog } from "@/lib/parse-catalog";
import { NCAAB_LISTED_TEAMS } from "@/lib/college-teams";

let failures = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const NOW = new Date("2099-12-07T23:00:00.000Z");
const LATER = "2099-12-08T00:00:00.000Z";
const HOME = "VCU Rams";
const AWAY = "North Carolina Central Eagles";
const GAME_LABEL = `${AWAY} @ ${HOME}`;

const categoryRecords: GeneratorSnapshot["categoryRecords"] = {};
function total(id: string, detail: string, line: number, wins: number): GeneratorPick {
  const category = /over|\bo\s*\d/i.test(detail) ? "OVER" : "UNDER";
  categoryRecords[`cap-${id}|${category}`] = { key: category, label: category, wins, losses: 40 - wins, pushes: 0, winPct: (wins / 40) * 100, count: 40 };
  return {
    pickId: id, capperId: "cap-" + id, capperName: "Capper " + id, capperColorTag: null, capperIsFavorite: false, category, leagueName: "NCAAB",
    gameId: "VCU", gameLabel: GAME_LABEL, betDetail: detail, odds: -110, units: 1, status: "PENDING", betType: "TOTAL", period: "FULL_GAME",
    rawBetDetail: detail, line, homeTeam: HOME, awayTeam: AWAY, gameTime: LATER, teamGroup: "HOME", teamLabel: "", teamColor: null,
    datePosted: "2099-12-07T22:30:00.000Z",
  } as GeneratorPick;
}

const OVER = total("over", "VCU Over Over 140.5", 140.5, 20);
const SLASH = total("slash", "VCU/NC Central U142", 142, 17);
const SLASH_SAME_LINE = total("slashSame", "VCU/NC Central U140.5", 140.5, 17);
const SPELLED = total("spelled", "Vcu under 140.5", 140.5, 17);

const slip = (picks: GeneratorPick[]): GeneratorSnapshot => ({
  builtAt: NOW.toISOString(),
  games: [{ gameId: "VCU", gameLabel: GAME_LABEL, gameTime: LATER, leagueName: "NCAAB", picks } as GeneratorGame],
  slipPicks: picks,
  targets: [],
  leagueRecords: { records: {}, streaks: {}, last20: {} },
  categoryRecords,
});
const settings: GeneratorSettings = { legCount: 11, maxLegsPerGame: 1, include: ["ALL"] as never, mix: null, fillFrom: "YOUR_PICKS_ONLY", minWinPct: 55, includeLive: false };

// The Swap modal for the Over leg: which tab each of the other picks is in.
function tabsFor(other: GeneratorPick): Record<string, string[]> {
  const snapshot = slip([OVER, other]);
  const parlay = buildGeneratedParlay(snapshot, settings, null, NOW);
  eq(`${other.betDetail}: the Over is the game's leg`, parlay.legs.map((l) => l.pick.pickId), ["over"]);
  const options: LegSwapOptions = legSwapOptions(snapshot, settings, parlay.legs, 0, NOW);
  return Object.fromEntries(SWAP_TAB_KEYS.map((t) => [t, options[t].filter((o) => !o.current).map((o) => o.pick.pickId)]));
}

console.log("## Swap modal tabs");
eq("U142 against Over 140.5 is partial coverage", tabsFor(SLASH), { PRIMARY: [], HEDGE: [], PARTIAL: ["slash"], OTHER_GAMES: [] });
eq("U140.5 against Over 140.5 is the hedge", tabsFor(SLASH_SAME_LINE), { PRIMARY: [], HEDGE: ["slashSame"], PARTIAL: [], OTHER_GAMES: [] });
eq("the spelled-out under is the hedge, as before", tabsFor(SPELLED), { PRIMARY: [], HEDGE: ["spelled"], PARTIAL: [], OTHER_GAMES: [] });

// "Below your gate" is drawn in one place: the Swap modal, when the open tab has a below-gate row (gateGroups). Rows
// get that mark only outside "Your picks only", for picks on the swapped leg's own game that are not in the slip.
const STRONG_OVER = total("strongOver", "VCU Over 140.5", 140.5, 34);
const best: GeneratorSettings = { ...settings, fillFrom: "BEST_AVAILABLE" };
function belowBars(pool: GeneratorPick[], s: GeneratorSettings, slipPicks: GeneratorPick[] = []): Record<string, string[]> {
  const snapshot = { ...slip(pool), slipPicks };
  const parlay = buildGeneratedParlay(snapshot, s, null, NOW);
  if (parlay.legs.length === 0) return {};
  const options = legSwapOptions(snapshot, s, parlay.legs, 0, NOW);
  return Object.fromEntries(SWAP_TAB_KEYS.map((t) => [t, gateGroups(tabRows(options, t)).below.map((o) => o.pick.pickId)] as const).filter(([, ids]) => ids.length > 0));
}

console.log("\n## The \"Below your gate\" bar");
eq("U142 under the gate: the bar is on the Partial coverage tab", belowBars([STRONG_OVER, SLASH], best), { PARTIAL: ["slash"] });
eq("U140.5 under the gate: the bar is on the Hedge tab", belowBars([STRONG_OVER, SLASH_SAME_LINE], best), { HEDGE: ["slashSame"] });
eq("the spelled-out under, as before", belowBars([STRONG_OVER, SPELLED], best), { HEDGE: ["spelled"] });
// By design, and the same for both spellings (the two production situations):
for (const p of [SLASH, SPELLED]) {
  eq(`${p.betDetail}: Your picks only never draws the bar`, belowBars([OVER, p], settings, [OVER, p]), {});
  eq(`${p.betDetail}: no leg on its game (nothing clears 55%), no bar and no leg to swap`, belowBars([OVER, p], best), {});
}

console.log("\n## The classifier behind them");
const c = (p: GeneratorPick) => toParlayCandidate(toParlayLeg(p));
for (const [detail, direction] of [
  ["VCU/NC Central U142", "UNDER"],
  ["Panthers/Vikings O44.5", "OVER"],
  ["Jags/Bears u 45", "UNDER"],
  ["Vcu under 140.5", "UNDER"],
  ["VCU o/u 140.5", null],
  ["Duke/UNC 150.5", null],
] as const) {
  const cand = c(total("x", detail, 142, 17));
  eq(`direction of "${detail}"`, describePick(cand.pick, cand.game).direction, direction);
}
eq("a second game total is blocked as one, not as unreadable", sameGameConflict(c(OVER), c(SLASH))?.rule === "UNVERIFIED", false);
eq("the modal labels it at the game", swapBetLabel(SLASH), `${GAME_LABEL} Under 142`);

console.log("\n## UMKC/DEN is the college game");
for (const line of ["NCAAB UMKC/DEN U143", "UMKC/DEN U143"]) {
  const pick = parseCatalog("Cap\n" + line, [], undefined, NCAAB_LISTED_TEAMS).picks[0];
  eq(`"${line}": an NCAAB total matched on the Roos, no other league's Denver`, [pick?.sportName, pick?.betType, pick?.teamNicknames], ["NCAAB", "TOTAL", ["kansas city roos"]]);
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nAll passed.");
