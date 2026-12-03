// Bet Types hold in every Fill from (generator.ts rule 0b, pick-filters.ts): with props off, no
// player prop - NFL anytime TD, NBA points, NHL goal scorer - is ever a leg, a Hedge / Contrarian
// alternate or a Swap row, hand-selected ones included; the skipped picks are counted for the card's
// note; and Best available (Cappers) builds exactly what it built before. Pure - no DB. Run with:
//   npx tsx src/lib/parlay/slip-bet-type-filter-acceptance-test.ts
import { buildGeneratedParlay, legSwapOptions, SWAP_TAB_KEYS, type FillFrom, type GeneratedParlay, type GeneratorSettings, type GeneratorSnapshot } from "@/lib/parlay/generator";
import { betCategory } from "@/lib/parlay/bet-category";
import { filterSlipPicks, skippedByFilterNote } from "@/lib/parlay/pick-filters";
import { parseHybridRequest } from "@/lib/parlay/hybrid-request";
import type { IncludeSelection } from "@/lib/parlay/include-picks";
import type { GeneratorGame, GeneratorPick } from "@/lib/parlay/auto-generate";
import type { CategoryBreakdownItem, PickCategoryKey } from "@/server/data/stats";
import type { CapperLeagueRecords } from "@/server/data/picks";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : ` -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`);
  if (!pass) failures++;
}

// ---------------------------------------------------------------------------
// Fixture: 4 NFL, 4 NBA and 4 NHL games. Each game: home ML, away ML, Over, Under and one player
// prop (NFL anytime TD, NBA points Over, NHL anytime goal scorer). The props are the strongest
// picks on the board (82-85%), so with props on they would be taken first: a props-off build
// that holds none of them is the filter working, not an accident of ranking.
// ---------------------------------------------------------------------------
const NOW = new Date("2099-06-01T12:00:00.000Z");
const START = "2099-06-01T23:00:00.000Z";
const categoryRecords: Record<string, CategoryBreakdownItem | null> = {};
const leagueRecords: CapperLeagueRecords = { records: {}, streaks: {}, last20: {} };
const LEAGUES = ["NFL", "NBA", "NHL"] as const;
const PROP: Record<(typeof LEAGUES)[number], (g: number) => string> = {
  NFL: (g) => `Runner${g} Back Anytime TD`,
  NBA: (g) => `Guard${g} Smith Over 27.5 Points`,
  NHL: (g) => `Winger${g} Jones Anytime Goal Scorer`,
};
type Kind = "HML" | "AML" | "OVER" | "UNDER" | "PROP";
// Real teams (home, away), so the relationship classifier reads every bet - Hedge and Contrarian need it.
const TEAMS: Record<(typeof LEAGUES)[number], [string, string][]> = {
  NFL: [["Buffalo Bills", "Miami Dolphins"], ["Kansas City Chiefs", "Denver Broncos"], ["Dallas Cowboys", "New York Giants"], ["Green Bay Packers", "Chicago Bears"]],
  NBA: [["Boston Celtics", "Indiana Pacers"], ["Denver Nuggets", "Phoenix Suns"], ["Milwaukee Bucks", "Chicago Bulls"], ["Golden State Warriors", "Los Angeles Lakers"]],
  NHL: [["Toronto Maple Leafs", "Boston Bruins"], ["Edmonton Oilers", "Calgary Flames"], ["New York Rangers", "New Jersey Devils"], ["Colorado Avalanche", "Dallas Stars"]],
};

function pick(league: (typeof LEAGUES)[number], g: number, kind: Kind, winPct: number): GeneratorPick {
  const gameId = `${league}-${g}`;
  const [home, away] = TEAMS[league][g];
  const detail = kind === "HML" ? `${home} ML` : kind === "AML" ? `${away} ML` : kind === "OVER" ? "Over 45.5" : kind === "UNDER" ? "Under 45.5" : PROP[league](g);
  const betType = kind === "HML" || kind === "AML" ? "MONEYLINE" : kind === "PROP" ? "PLAYER_PROP" : "TOTAL";
  const category = (kind === "HML" ? "FAV_ML" : kind === "AML" ? "DOG_ML" : kind === "PROP" ? "TD_PROP" : kind) as PickCategoryKey;
  const id = `${gameId}-${kind}`;
  const capperId = "cap-" + id;
  const rec = { wins: winPct, losses: 100 - winPct, pushes: 0, winPct, count: 100 };
  categoryRecords[capperId + "|" + category] = { key: category, label: category, ...rec };
  leagueRecords.records[capperId + "|" + league + "|" + category] = { category, label: category, overall: rec, league: rec };
  return {
    pickId: id, capperId, capperName: "Capper " + id, capperColorTag: null, capperIsFavorite: false, category, leagueName: league,
    gameId, gameLabel: away + " @ " + home, betDetail: detail, odds: -110, units: 1, status: "PENDING", betType, period: "FULL_GAME",
    rawBetDetail: detail, propMarket: null, line: betType === "TOTAL" ? 45.5 : kind === "PROP" && league === "NBA" ? 27.5 : null, homeTeam: home, awayTeam: away,
    gameTime: START, teamGroup: kind === "AML" ? "AWAY" : "HOME", teamLabel: "", teamColor: null, datePosted: "2099-05-31T00:00:00.000Z",
  } as GeneratorPick;
}

const ALL_PICKS: GeneratorPick[] = LEAGUES.flatMap((league, li) =>
  [0, 1, 2, 3].flatMap((g) => [
    pick(league, g, "HML", 70 - g - li),
    pick(league, g, "AML", 62 + g),
    pick(league, g, "OVER", 68 - g),
    pick(league, g, "UNDER", 63 + li),
    pick(league, g, "PROP", 85 - g),
  ])
);
const byId = new Map(ALL_PICKS.map((p) => [p.pickId, p]));
const games: GeneratorGame[] = Array.from(new Set(ALL_PICKS.map((p) => p.gameId))).map((gameId) => {
  const picks = ALL_PICKS.filter((p) => p.gameId === gameId);
  return { gameId, gameLabel: picks[0].gameLabel, gameTime: START, leagueName: picks[0].leagueName, picks };
});
// The hand-selected slip: one prop per league (an NFL TD, NBA points, NHL goal scorer) and five game lines.
const SLIP_IDS = ["NFL-0-PROP", "NBA-1-PROP", "NHL-2-PROP", "NFL-1-HML", "NBA-0-OVER", "NHL-0-AML", "NFL-3-UNDER", "NBA-2-HML"];
const SLIP_PROPS = SLIP_IDS.filter((id) => id.endsWith("PROP"));
const snapshotOf = (slipIds: string[]): GeneratorSnapshot => ({
  builtAt: NOW.toISOString(),
  games,
  slipPicks: slipIds.map((id) => byId.get(id)!),
  targets: [],
  leagueRecords,
  categoryRecords,
});
const SNAP = snapshotOf(SLIP_IDS);
const PROPS_OFF: IncludeSelection = ["MONEYLINE", "SPREAD", "TOTALS"];
// Your picks only builds 3 of the 5 usable slip picks, so its Swap modal has slip picks left to offer.
const legsFor = (fillFrom: FillFrom) => (fillFrom === "YOUR_PICKS_ONLY" ? 3 : 5);
const settingsOf = (fillFrom: FillFrom, include: IncludeSelection, legCount = legsFor(fillFrom)): GeneratorSettings => ({
  legCount,
  maxLegsPerGame: 1,
  include,
  mix: null,
  fillFrom,
  ...(fillFrom === "COMBINED" ? { manualSlots: 3 } : {}),
});
const isProp = (p: GeneratorPick) => betCategory(p) === "PROPS";
const propLegs = (p: GeneratedParlay) => p.legs.filter((l) => isProp(l.pick)).map((l) => l.pick.pickId);
const propAlternates = (p: GeneratedParlay) =>
  [p.hedge, p.contrarian].flatMap((byScope) => Object.values(byScope).flatMap((sw) => sw.legs.flatMap((l) => (l.swap && isProp(l.swap.pick) ? [l.swap.pick.pickId] : []))));
// Every row of every Swap tab, for every leg.
const swapRows = (p: GeneratedParlay, settings: GeneratorSettings) =>
  p.legs.flatMap((_, i) => {
    const o = legSwapOptions(SNAP, settings, p.legs, i, NOW);
    return SWAP_TAB_KEYS.flatMap((t) => o[t]).filter((r) => !r.current);
  });

const MODES: FillFrom[] = ["BEST_AVAILABLE", "COMBINED", "YOUR_PICKS_ONLY"];

// ============================================================================
// 1. Props off, every mode: Generate + 60 Regenerates - no prop leg, alternate or Swap row.
// ============================================================================
for (const mode of MODES) {
  const s = settingsOf(mode, PROPS_OFF);
  const gen = buildGeneratedParlay(SNAP, s, null, NOW);
  const builds: GeneratedParlay[] = [gen];
  for (let seed = 1; seed <= 60; seed++) builds.push(buildGeneratedParlay(SNAP, s, { seed, history: [gen.historyIds], mode: seed % 2 ? "DIVERSIFIED" : "EXPLORE" }, NOW));
  check(`${mode}: props off - no prop leg in Generate + 60 Regenerates`, builds.flatMap(propLegs), []);
  check(`${mode}: props off - no hand-selected prop is ever a leg`, builds.some((b) => b.legs.some((l) => SLIP_PROPS.includes(l.pick.pickId))), false);
  check(`${mode}: props off - no Hedge / Contrarian alternate is a prop (every Swap setting)`, builds.flatMap(propAlternates), []);
  const rows = builds.slice(0, 6).flatMap((b) => swapRows(b, s));
  check(`${mode}: props off - no Swap modal row is a prop (hand-selected ones included)`, rows.filter((r) => isProp(r.pick)).map((r) => r.pick.pickId), []);
  check(`${mode}: the Swap modal still offers rows (not vacuous)`, rows.length > 0, true);
  check(`${mode}: every build is a full ${s.legCount}-leg parlay`, builds.every((b) => b.legs.length === s.legCount), true);
}
// Hedge and Contrarian really ran on these slates.
{
  const p = buildGeneratedParlay(SNAP, settingsOf("BEST_AVAILABLE", PROPS_OFF), null, NOW);
  check("Hedge and Contrarian swapped legs (not vacuous)", [p.hedge.ALL.swapCount > 0, p.contrarian.ALL.swapCount > 0], [true, true]);
}

// ============================================================================
// 2. Control: with All picks the same slate does build props (the filter is what keeps them out).
// ============================================================================
{
  const best = buildGeneratedParlay(SNAP, settingsOf("BEST_AVAILABLE", "ALL"), null, NOW);
  check("All picks, Best available: props lead (they rank highest)", propLegs(best).length > 0, true);
  const mine = buildGeneratedParlay(SNAP, settingsOf("YOUR_PICKS_ONLY", "ALL", 8), null, NOW);
  check("All picks, Your picks only: the three hand-selected props are legs", SLIP_PROPS.every((id) => mine.legs.some((l) => l.pick.pickId === id)), true);
  const comb = buildGeneratedParlay(SNAP, settingsOf("COMBINED", "ALL"), null, NOW);
  check("All picks, Combined: hand-selected props are used", comb.legs.some((l) => SLIP_PROPS.includes(l.pick.pickId)), true);
  check("All picks: nothing skipped, no note", [best.slipFiltered, mine.slipFiltered, comb.slipFiltered], [undefined, undefined, undefined]);
}

// ============================================================================
// 3. The skipped-picks note
// ============================================================================
{
  const NOTE = "3 of your picks skipped by your bet-type filter (Props)";
  for (const mode of ["COMBINED", "YOUR_PICKS_ONLY"] as FillFrom[]) {
    const p = buildGeneratedParlay(SNAP, settingsOf(mode, PROPS_OFF), null, NOW);
    check(`${mode}: 3 skipped, named Props`, p.slipFiltered, { count: 3, categories: ["PROPS"], note: NOTE });
    check(`${mode}: the three are dropped as filtered, each with its reason`, p.dropped.filter((d) => d.reason === "filtered").map((d) => [d.pickId, d.note]), SLIP_PROPS.map((id) => [id, "skipped by your bet-type filter (Props) — not used"]));
  }
  // The card's note is the same function on the slip it holds.
  const card = filterSlipPicks(SNAP.slipPicks, PROPS_OFF);
  check("the card's count matches the engine's", skippedByFilterNote(card.skipped.length, card.categories), NOTE);
  check("N = 0: no note", [skippedByFilterNote(0, []), filterSlipPicks(SNAP.slipPicks, "ALL").skipped.length], [null, 0]);
  // Two filters at once: Moneyline only skips the props and the totals, named in display order.
  const mlOnly = buildGeneratedParlay(SNAP, settingsOf("YOUR_PICKS_ONLY", ["MONEYLINE"], 5), null, NOW);
  check("Moneyline only: 5 skipped (Totals, Props)", mlOnly.slipFiltered?.note, "5 of your picks skipped by your bet-type filter (Totals, Props)");
  check("Moneyline only: only the slip moneylines are legs", mlOnly.legs.map((l) => l.pick.pickId).sort(), ["NBA-2-HML", "NFL-1-HML", "NHL-0-AML"]);
  check(
    "Moneyline only: the existing not-enough-picks message, saying the filter removed some",
    mlOnly.shortfall,
    ["Your picks only: 3 picks in your slip. Switch Fill from to Best available to add legs. Your bet-type filter skipped 5 of your picks."]
  );
  // Every slip pick filtered out under Your picks only: no legs, never a quiet fill from cappers.
  const propsOnlySlip = snapshotOf(SLIP_PROPS);
  const none = buildGeneratedParlay(propsOnlySlip, settingsOf("YOUR_PICKS_ONLY", PROPS_OFF, 5), null, NOW);
  check("Your picks only, every pick skipped: 0 legs, nothing generated", [none.legs.length, none.generated], [0, 0]);
  check("...says why", none.shortfall, ["Your picks only: 0 picks in your slip. Switch Fill from to Best available to add legs. Your bet-type filter skipped 3 of your picks."]);
  // Combined with every pick skipped: the generator's half backfills (rule 7) and the note still shows.
  const comb = buildGeneratedParlay(propsOnlySlip, settingsOf("COMBINED", PROPS_OFF), null, NOW);
  check("Combined, every pick skipped: 5 generated, no props, note kept", [comb.legs.length, propLegs(comb), comb.slipFiltered?.count], [5, [], 3]);
}

// ============================================================================
// 4. Best available (Cappers) is unchanged: it never reads the slip, so a slip changes nothing.
// ============================================================================
for (const include of [PROPS_OFF, "ALL", ["PROPS"], ["MONEYLINE", "TOTALS"]] as IncludeSelection[]) {
  const s = settingsOf("BEST_AVAILABLE", include);
  const withSlip = buildGeneratedParlay(SNAP, s, null, NOW);
  const noSlip = buildGeneratedParlay(snapshotOf([]), s, null, NOW);
  const regen = (snap: GeneratorSnapshot) => buildGeneratedParlay(snap, s, { seed: 7, history: [withSlip.historyIds], mode: "EXPLORE" }, NOW);
  check(`Best available ${JSON.stringify(include)}: the same parlay with or without a slip, no note`, [JSON.stringify(withSlip) === JSON.stringify(noSlip), withSlip.slipFiltered], [true, undefined]);
  check(`Best available ${JSON.stringify(include)}: Regenerate the same too`, JSON.stringify(regen(SNAP)) === JSON.stringify(regen(snapshotOf([]))), true);
}

// ============================================================================
// 5. Hybrid: its own Bet types; it never builds a prop (hybrid-request.ts strips Props).
// ============================================================================
{
  const live = new Set(["NFL", "NBA", "NHL"]);
  const req = (include: unknown) => parseHybridRequest({ leagues: ["NFL"], targets: [], include, settings: { targetMin: -140, targetMax: -110, width: "balanced", perLegRange: null, maxLegs: 4 } }, live);
  const off = req(PROPS_OFF);
  check("Hybrid, props off: the request carries no Props", "include" in off ? off.include : off, ["MONEYLINE", "SPREAD", "TOTALS"]);
  const propsOnly = req(["PROPS"]);
  check("Hybrid, Props only: rejected - a hybrid never uses props", "include" in propsOnly, false);
}

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED.`);
  process.exit(1);
}
console.log("\nAll checks passed.");
