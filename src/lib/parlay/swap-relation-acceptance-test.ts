// Proof for the Swap modal's four tabs as the user defined them (swapRelation in swap-relation.ts, through
// legSwapOptions in generator.ts), the Hedge tab's market row (hedgeMarketRow / freshnessOf in market-lines.ts),
// the +1000 live filter, the game-level total label, and the sportsbook row's limits: ML / spread / game total legs
// only - a prop, team total or NRFI leg never gets "Unendorsed Hedge Options", and no swap path can buy prop prices.
// The three examples from the request:
//   - Bulls under 230.5 (a game total)
//   - Javonte Williams over 2.5 receptions (a prop)
//   - Bulls -3.5 (a spread)
// Pure - no DB, no network (reads the repo's source files for the static check). Run from the repo root with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/parlay/swap-relation-acceptance-test.ts
import { legSwapOptions, type EngineLeg, type GeneratorSettings, type GeneratorSnapshot, type LegSwapOptions } from "@/lib/parlay/generator";
import type { GeneratorGame, GeneratorPick } from "@/lib/parlay/auto-generate";
import { swapRelation, partialOrder, periodsNested, statsLinked } from "@/lib/parlay/swap-relation";
import { freshnessOf, hedgeMarketEligible, hedgeMarketRow, liveTooLong, swapBetLabel, SWAP_LIVE_MAX_PRICE, type MarketLines } from "@/lib/parlay/market-lines";
import { shownHedgeMarket, tabCount } from "@/lib/parlay/swap-modal";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { toParlayCandidate, toParlayLeg } from "@/lib/parlay/qualification-core";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const eq = (label: string, actual: unknown, expected: unknown) => check(label, JSON.stringify(actual) === JSON.stringify(expected), `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);

const NOW = new Date("2099-03-01T12:00:00.000Z");
const LATER = "2099-03-01T23:00:00.000Z";
type G = { id: string; league: string; home: string; away: string };
const GAMES: G[] = [
  { id: "NBA1", league: "NBA", home: "Chicago Bulls", away: "Brooklyn Nets" },
  { id: "NFL1", league: "NFL", home: "Seattle Seahawks", away: "Los Angeles Rams" },
  { id: "NBA2", league: "NBA", home: "Boston Celtics", away: "Miami Heat" },
  { id: "NHL1", league: "NHL", home: "New York Rangers", away: "Boston Bruins" },
  { id: "NHL2", league: "NHL", home: "Toronto Maple Leafs", away: "San Jose Sharks" },
];
const categoryRecords: GeneratorSnapshot["categoryRecords"] = {};
type Spec = { betType: string; detail: string; line?: number | null; odds?: number; wins: number; liveOdds?: number };
function mk(id: string, gi: number, s: Spec): GeneratorPick {
  const g = GAMES[gi];
  const category = "CAT_" + id;
  categoryRecords["cap-" + id + "|" + category] = { key: category, label: category, wins: s.wins, losses: 40 - s.wins, pushes: 0, winPct: (s.wins / 40) * 100, count: 40 } as never;
  const p = {
    pickId: id, capperId: "cap-" + id, capperName: "Capper " + id, capperColorTag: null, capperIsFavorite: false, category, leagueName: g.league,
    gameId: g.id, gameLabel: g.away + " @ " + g.home, betDetail: s.detail, odds: s.odds ?? -110, units: 1, status: "PENDING",
    betType: s.betType, period: "FULL_GAME", rawBetDetail: s.detail, line: s.line ?? null,
    homeTeam: g.home, awayTeam: g.away, gameTime: LATER, teamGroup: "HOME", teamLabel: "", teamColor: null, datePosted: "2099-02-28T00:00:00.000Z",
  } as GeneratorPick;
  if (s.liveOdds !== undefined) (p as { liveOdds?: number }).liveOdds = s.liveOdds;
  return p;
}
const PICKS: GeneratorPick[] = [
  // Nets @ Bulls.
  mk("bullsU2305", 0, { betType: "TOTAL", detail: "Bulls Under 230.5", line: 230.5, wins: 30 }),
  mk("u2325", 0, { betType: "TOTAL", detail: "Under 232.5", line: 232.5, wins: 31 }),
  mk("o2305", 0, { betType: "TOTAL", detail: "Over 230.5", line: 230.5, wins: 29 }),
  mk("o2325", 0, { betType: "TOTAL", detail: "Over 232.5", line: 232.5, wins: 28 }),
  mk("bulls35", 0, { betType: "SPREAD", detail: "Chicago Bulls -3.5", line: -3.5, wins: 30 }),
  mk("nets35", 0, { betType: "SPREAD", detail: "Brooklyn Nets +3.5", line: 3.5, wins: 32 }),
  mk("nets45", 0, { betType: "SPREAD", detail: "Brooklyn Nets +4.5", line: 4.5, wins: 27 }),
  mk("bullsml", 0, { betType: "MONEYLINE", detail: "Chicago Bulls ML", odds: -160, wins: 29 }),
  mk("netsml", 0, { betType: "MONEYLINE", detail: "Brooklyn Nets ML", odds: 140, wins: 26 }),
  mk("bullsTTo", 0, { betType: "TEAM_TOTAL", detail: "Chicago Bulls Team Total Over 117.5", line: 117.5, wins: 30 }),
  mk("bullsTTu", 0, { betType: "TEAM_TOTAL", detail: "Chicago Bulls Team Total Under 117.5", line: 117.5, wins: 30 }),
  mk("nbaprop", 0, { betType: "PLAYER_PROP", detail: "Coby White Over 18.5 Points", line: 18.5, wins: 30 }),
  // Rams @ Seahawks.
  mk("jw25", 1, { betType: "PLAYER_PROP", detail: "Javonte Williams Over 2.5 Receptions", line: 2.5, wins: 30 }),
  mk("jw35", 1, { betType: "PLAYER_PROP", detail: "Javonte Williams Over 3.5 Receptions", line: 3.5, wins: 29 }),
  mk("jwu25", 1, { betType: "PLAYER_PROP", detail: "Javonte Williams Under 2.5 Receptions", line: 2.5, wins: 29 }),
  mk("jwRecU", 1, { betType: "PLAYER_PROP", detail: "Javonte Williams Under 15.5 Receiving Yards", line: 15.5, wins: 29 }),
  mk("jwRecO", 1, { betType: "PLAYER_PROP", detail: "Javonte Williams Over 11.5 Receiving Yards", line: 11.5, wins: 29 }),
  mk("jwRush", 1, { betType: "PLAYER_PROP", detail: "Javonte Williams Over 45.5 Rushing Yards", line: 45.5, wins: 29 }),
  mk("sea6", 1, { betType: "SPREAD", detail: "Seattle Seahawks -6", line: -6, wins: 29 }),
  mk("otherPlayer", 1, { betType: "PLAYER_PROP", detail: "Kenneth Walker Under 3.5 Receptions", line: 3.5, wins: 29 }),
  // Other games: one live at +2500 (dropped), one live at +1000 (kept), one pre-game at +2500 (kept).
  mk("live2500", 2, { betType: "MONEYLINE", detail: "Miami Heat ML", odds: 400, liveOdds: 2500, wins: 31 }),
  mk("live1000", 2, { betType: "MONEYLINE", detail: "Boston Celtics ML", odds: -150, liveOdds: SWAP_LIVE_MAX_PRICE, wins: 31 }),
  mk("pre2500", 4, { betType: "MONEYLINE", detail: "San Jose Sharks ML", odds: 2500, wins: 31 }),
  mk("anchor", 3, { betType: "MONEYLINE", detail: "New York Rangers ML", odds: -200, wins: 33 }),
];
const byId = new Map(PICKS.map((p) => [p.pickId, p]));
const games: GeneratorGame[] = GAMES.map((g) => ({ gameId: g.id, gameLabel: g.away + " @ " + g.home, gameTime: LATER, leagueName: g.league, picks: PICKS.filter((p) => p.gameId === g.id) }));
const snap: GeneratorSnapshot = { builtAt: NOW.toISOString(), games, slipPicks: [], targets: [], leagueRecords: { records: {}, streaks: {}, last20: {} }, categoryRecords };
const base: GeneratorSettings = { legCount: 2, maxLegsPerGame: 3, include: ["ALL"] as never, mix: null, fillFrom: "BEST_AVAILABLE", minWinPct: 50 };
const asLeg = (id: string): EngineLeg => {
  const p = byId.get(id)!;
  const w = Number(categoryRecords["cap-" + id + "|" + p.category]!.wins);
  return { pick: p, gameId: p.gameId, gameLabel: p.gameLabel, gameTime: p.gameTime, source: "GENERATED", record: { wins: w, losses: 40 - w, n: 40, winPct: (w / 40) * 100 }, basis: "OVERALL", wilsonLowerBound: 0.5, score: w, sameGame: false };
};
const optionsFor = (legId: string): LegSwapOptions => legSwapOptions(snap, base, [asLeg(legId), asLeg("anchor")], 0, NOW);
const ids = (rows: { pick: { pickId: string } }[]) => rows.map((r) => r.pick.pickId);
const sorted = (xs: string[]) => [...xs].sort().join(",");
const tabOf = (o: LegSwapOptions, id: string) => (["PRIMARY", "HEDGE", "PARTIAL", "OTHER_GAMES"] as const).filter((t) => o[t].some((r) => r.pick.pickId === id)).join("|") || "none";
// Other games never holds the leg's own game ("Other games" means other games, Dec 20 2026).
const onLegGameInOther = (o: LegSwapOptions, legId: string) => ids(o.OTHER_GAMES.filter((r) => r.gameId === byId.get(legId)!.gameId));
const asC = (id: string) => toParlayCandidate(toParlayLeg(byId.get(id)!));

function main() {
  // ---- Bulls under 230.5 ----------------------------------------------------------------------------
  const u = optionsFor("bullsU2305");
  eq("Bulls U230.5: Primary = the leg, then Under 232.5", ids(u.PRIMARY), ["bullsU2305", "u2325"]);
  eq("Bulls U230.5: Hedge = Over 230.5 only", ids(u.HEDGE), ["o2305"]);
  check("Bulls U230.5: Over 232.5 (another number) is Partial", tabOf(u, "o2325") === "PARTIAL", tabOf(u, "o2325"));
  check("Bulls U230.5: Nets +3.5, Bulls ML, Bulls -3.5 are Partial (side vs game total counts)", ["nets35", "bullsml", "bulls35"].every((id) => tabOf(u, id) === "PARTIAL"), ["nets35", "bullsml", "bulls35"].map((id) => tabOf(u, id)).join());
  check("Bulls U230.5: Bulls team total Over is Partial", tabOf(u, "bullsTTo") === "PARTIAL", tabOf(u, "bullsTTo"));
  check("Bulls U230.5: Bulls team total Under (moves with the leg) is Partial too, never Other games", tabOf(u, "bullsTTu") === "PARTIAL", tabOf(u, "bullsTTu"));
  check("Bulls U230.5: the player prop on the game is Partial", tabOf(u, "nbaprop") === "PARTIAL", tabOf(u, "nbaprop"));
  eq("Bulls U230.5: Other games holds nothing on the Nets @ Bulls game", onLegGameInOther(u, "bullsU2305"), []);
  const tiers = u.PARTIAL.map((r) => r.pick.betType);
  const rank = (t: string) => ["MONEYLINE", "SPREAD", "TOTAL", "TEAM_TOTAL", "PLAYER_PROP"].indexOf(t);
  check("Bulls U230.5: Partial sorted ML, spreads, game O/U, team totals", tiers.every((t, i) => i === 0 || rank(tiers[i - 1]) <= rank(t)) && tiers[0] === "MONEYLINE", tiers.join());
  eq("Bulls U230.5: the game-level label", swapBetLabel(byId.get("bullsU2305")!), "Brooklyn Nets @ Chicago Bulls Under 230.5");
  eq("a side keeps its own text", swapBetLabel(byId.get("bulls35")!), "Chicago Bulls -3.5");

  // ---- Javonte Williams over 2.5 receptions -----------------------------------------------------------
  const j = optionsFor("jw25");
  eq("Javonte o2.5 rec: Primary = the leg, then o3.5", ids(j.PRIMARY), ["jw25", "jw35"]);
  eq("Javonte o2.5 rec: Hedge = u2.5 only", ids(j.HEDGE), ["jwu25"]);
  check(
    "Javonte o2.5 rec: Partial = his Under receiving yards and everything else on the game (Seahawks -6 first by tier, then O11.5 rec yds, rush yds, another player)",
    sorted(ids(j.PARTIAL)) === sorted(["sea6", "jwRecU", "jwRecO", "jwRush", "otherPlayer"]) && ids(j.PARTIAL)[0] === "sea6",
    ids(j.PARTIAL).join()
  );
  eq("Javonte o2.5 rec: Seahawks -6 (a game line on a prop leg) is Partial, never Other games", [tabOf(j, "sea6"), onLegGameInOther(j, "jw25")], ["PARTIAL", []]);

  // ---- Bulls -3.5 ----------------------------------------------------------------------------------
  const b = optionsFor("bulls35");
  eq("Bulls -3.5: Hedge = Nets +3.5 and +4.5 (a middle is still a hedge)", ids(b.HEDGE), ["nets35", "nets45"]);
  check("Bulls -3.5: Nets ML leads Partial (it misses a Bulls win by 1-3)", ids(b.PARTIAL).indexOf("netsml") === 0 && !ids(b.PARTIAL).includes("nets45"), ids(b.PARTIAL).join());
  eq("...the tab count is the rows listed", tabCount(b, "HEDGE"), 2);
  check("Bulls -3.5: Bulls ML is Primary", tabOf(b, "bullsml") === "PRIMARY", tabOf(b, "bullsml"));
  check("Bulls -3.5: game totals (any number) are Partial", ["bullsU2305", "u2325", "o2305", "o2325"].every((id) => tabOf(b, id) === "PARTIAL"));
  check("Bulls -3.5: team totals are Partial (home team total Under, against the home spread)", tabOf(b, "bullsTTu") === "PARTIAL", tabOf(b, "bullsTTu"));

  // ---- The rule table, directly -------------------------------------------------------------------------
  eq("other game -> OTHER_GAME", swapRelation(asC("bulls35"), asC("anchor")).rel, "OTHER_GAME");
  const pr = swapRelation(asC("bulls35"), asC("nbaprop"));
  eq("a prop on a spread leg's game -> PARTIAL, marked sameGameOnly", [pr.rel, pr.sameGameOnly], ["PARTIAL", true]);
  eq("structural partial coverage carries no sameGameOnly", swapRelation(asC("bulls35"), asC("netsml")).sameGameOnly, undefined);
  const op = swapRelation(asC("jw25"), asC("otherPlayer"));
  eq("another player's prop on a prop leg's game -> PARTIAL, sameGameOnly", [op.rel, op.sameGameOnly], ["PARTIAL", true]);
  const gl = swapRelation(asC("jw25"), asC("sea6"));
  eq("a game line on a prop leg's game -> PARTIAL, sameGameOnly", [gl.rel, gl.sameGameOnly], ["PARTIAL", true]);
  const mw = swapRelation(asC("bullsU2305"), asC("bullsTTu"));
  eq("a game line moving with a game leg (Bulls TT under for Bulls U230.5) -> PARTIAL, sameGameOnly", [mw.rel, mw.sameGameOnly], ["PARTIAL", true]);
  eq("the hedge rule is unchanged: Javonte u2.5 rec hedges o2.5", swapRelation(asC("jw25"), asC("jwu25")).rel, "HEDGE");
  // Outside your Bet Types: a pick that is Partial only for being on the game stays out; real coverage still reaches past.
  const mlOnly = legSwapOptions(snap, { ...base, include: ["MONEYLINE", "SPREAD", "TOTALS"] as never }, [asLeg("bulls35"), asLeg("anchor")], 0, NOW);
  check("Bet Types without props: the prop on the game is in no tab (not folded under Outside your Bet Types)", tabOf(mlOnly, "nbaprop") === "none", tabOf(mlOnly, "nbaprop"));
  check("...while the Nets ML still lands in Partial", tabOf(mlOnly, "netsml") === "PARTIAL", tabOf(mlOnly, "netsml"));
  check("periods nest: full game holds Q1; a half holds its quarters; halves don't nest", periodsNested("FULL_GAME", "FIRST_QUARTER") && periodsNested("FIRST_HALF", "SECOND_QUARTER") && !periodsNested("FIRST_HALF", "SECOND_HALF"));
  check("linked stats: receptions with receiving yards, not rushing yards", statsLinked("RECEPTIONS", "REC_YDS") && !statsLinked("RECEPTIONS", "RUSH_YDS"));
  const ordered = partialOrder([
    { id: 1, tier: 3 as const, period: "FULL_GAME", combinedWinPct: 90 },
    { id: 4, tier: 1 as const, period: "FIRST_HALF", combinedWinPct: 99 },
    { id: 2, tier: 1 as const, period: "FULL_GAME", combinedWinPct: 50 },
    { id: 3, tier: 1 as const, period: "FULL_GAME", combinedWinPct: 60 },
  ]);
  eq("partialOrder: tier, then full game, then combined %", ordered.map((r) => r.id), [3, 2, 4, 1]);

  // ---- The +1000 live filter --------------------------------------------------------------------------
  const og = ids(b.OTHER_GAMES);
  check("live +2500 is filtered out", !og.includes("live2500"), og.join());
  check("live +1000 is kept (the cap is inclusive)", og.includes("live1000"), og.join());
  check("pre-game +2500 is kept", og.includes("pre2500"), og.join());
  check("liveTooLong: only a live price past +1000", liveTooLong({ liveOdds: 1001 }) && !liveTooLong({ liveOdds: 1000 }) && !liveTooLong({ liveOdds: null }));

  // ---- Hedge market row ---------------------------------------------------------------------------------
  const at = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
  const q = (price: number, point: number | undefined, min = 5) => ({ book: "fanduel", price, ...(point === undefined ? {} : { point }), asOf: at(min) });
  const lines = (min = 5): MarketLines => ({ h2h: { home: q(-160, undefined, min), away: q(140, undefined, min) }, spreads: { home: q(-110, -3.5, min), away: q(-110, 3.5, min) }, totals: { over: q(-110, 230.5, min), under: q(-110, 230.5, min) } });
  const exactSpread = hedgeMarketRow(byId.get("bulls35")!, lines(), false, NOW);
  eq("Bulls -3.5 market row: Nets +3.5 at the book, exact, fresh", [exactSpread?.label, exactSpread?.price, exactSpread?.exact, exactSpread?.freshness], ["Brooklyn Nets +3.5", -110, true, "FRESH"]);
  const moved = hedgeMarketRow(byId.get("bulls35")!, { ...lines(), spreads: { home: q(-110, -4), away: q(-110, 4) } }, false, NOW);
  check("Bulls -3.5, book moved to Nets +4: labelled with both numbers", moved?.moved === "Book line now Brooklyn Nets +4 (your leg Chicago Bulls -3.5)" && moved.exact === false, JSON.stringify(moved));
  check("...and the outcome note says what happens when the Bulls win by 4", /4\b/.test(moved?.outcome ?? "") && /Chicago Bulls/.test(moved?.outcome ?? ""), String(moved?.outcome));
  const totalRow = hedgeMarketRow(byId.get("bullsU2305")!, lines(), false, NOW);
  eq("Bulls U230.5 market row: the game's Over 230.5", [totalRow?.label, totalRow?.exact], ["Brooklyn Nets @ Chicago Bulls Over 230.5", true]);
  eq("Javonte: no main-line market row for a prop", hedgeMarketRow(byId.get("jw25")!, lines(), false, NOW), null);
  eq("freshness: 14 min FRESH, 16 min AGED, 3 h+ STALE", [freshnessOf(at(14), NOW), freshnessOf(at(16), NOW), freshnessOf(at(181), NOW)], ["FRESH", "AGED", "STALE"]);
  const stale = hedgeMarketRow(byId.get("bulls35")!, lines(200), false, NOW);
  check("a stale line: shown with no price", stale !== null && stale.price === null && stale.freshness === "STALE", JSON.stringify(stale));
  eq("a started game without live lines: no row (never the stale pre-game price)", hedgeMarketRow(byId.get("bulls35")!, lines(), true, NOW), null);
  eq("a live line past +1000: no row", hedgeMarketRow(byId.get("bullsml")!, { live: true, h2h: { home: q(-5000, undefined), away: q(2500, undefined) } }, true, NOW), null);
  const liveOk = hedgeMarketRow(byId.get("bullsml")!, { live: true, h2h: { home: q(-900, undefined), away: q(600, undefined) } }, true, NOW);
  eq("a live line at +600: the row, marked live", [liveOk?.label, liveOk?.price, liveOk?.live], ["Brooklyn Nets ML", 600, true]);
  check("tabCount: Hedge counts capper picks only, never the market row", tabCount({ ...b, hedgeMarket: exactSpread! }, "HEDGE") === b.HEDGE.length && tabCount(b, "HEDGE") === b.HEDGE.length);
  check("legSwapOptions: no market row without marketLines on the snapshot", b.hedgeMarket === undefined);

  // ---- Sportsbook rows: ML, spread and game total only - never a prop, team total or NRFI -------------------
  check(
    "hedgeMarketEligible: full-game ML, spread, game total",
    ["MONEYLINE", "SPREAD", "TOTAL"].every((betType) => hedgeMarketEligible({ betType, period: "FULL_GAME" })),
  );
  eq(
    "hedgeMarketEligible: never a player prop, team total, NRFI or MLP",
    ["PLAYER_PROP", "TEAM_TOTAL", "NRFI", "MLP"].map((betType) => hedgeMarketEligible({ betType, period: "FULL_GAME" })),
    [false, false, false, false]
  );
  eq("NRFI leg: no market row even with lines", hedgeMarketRow({ ...byId.get("bullsml")!, betType: "NRFI" } as GeneratorPick, lines(), false, NOW), null);
  eq("team total leg: no market row even with lines", hedgeMarketRow(byId.get("bullsTTo")!, lines(), false, NOW), null);
  // A snapshot whose games all carry the book's lines: only the ML / spread / total legs get the row.
  const linedSnap: GeneratorSnapshot = { ...snap, games: games.map((g) => ({ ...g, marketLines: lines() })) };
  const linedFor = (legId: string) => legSwapOptions(linedSnap, base, [asLeg(legId), asLeg("anchor")], 0, NOW);
  eq(
    "legSwapOptions with lines: ML, spread, game total legs get the market row",
    ["bullsml", "bulls35", "bullsU2305"].map((id) => linedFor(id).hedgeMarket?.label ?? null),
    ["Brooklyn Nets ML", "Brooklyn Nets +3.5", "Brooklyn Nets @ Chicago Bulls Over 230.5"]
  );
  const propLined = linedFor("jw25");
  check("legSwapOptions with lines: a prop leg has no market row", propLined.hedgeMarket === undefined && !("propHedge" in propLined), JSON.stringify(Object.keys(propLined)));
  eq("...its Hedge tab is the capper pick on the exact opposite only", ids(propLined.HEDGE), ["jwu25"]);
  check("legSwapOptions with lines: a team total leg has no market row", linedFor("bullsTTo").hedgeMarket === undefined);
  // The modal's gate (shownHedgeMarket): even a market row on the options never shows on a prop leg.
  const mlLined = linedFor("bullsml");
  const forced = { ...propLined, hedgeMarket: mlLined.hedgeMarket! };
  eq("shownHedgeMarket: a prop leg never shows the Unendorsed section", shownHedgeMarket(forced, asLeg("jw25"), "HEDGE"), null);
  eq("...nor counts it in the Hedge tab", tabCount(forced, "HEDGE"), forced.HEDGE.length);
  eq("shownHedgeMarket: an ML leg's Hedge tab shows it", shownHedgeMarket(mlLined, asLeg("bullsml"), "HEDGE")?.label, "Brooklyn Nets ML");
  eq("shownHedgeMarket: never on another tab", shownHedgeMarket(mlLined, asLeg("bullsml"), "PRIMARY"), null);
  eq("shownHedgeMarket: a prop leg with no capper hedge has nothing (the tab reads 'No hedge available')", [shownHedgeMarket(linedFor("jwRush"), asLeg("jwRush"), "HEDGE"), linedFor("jwRush").HEDGE.length], [null, 0]);

  // ---- No swap path can buy prop prices from the Odds API -----------------------------------------------
  const srcFiles = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name !== "node_modules") srcFiles(full, out);
      } else if (/\.tsx?$/.test(name) && !/-test\.ts$/.test(name)) out.push(full);
    }
    return out;
  };
  const offenders = srcFiles(join(process.cwd(), "src")).filter((f) => /swap-prop-hedge|SWAP_PROP_DAILY_CREDIT_CAP|prop-hedge/.test(readFileSync(f, "utf8")));
  eq("no source file names the swap prop hedge route, its cap or its module", offenders, []);
  check("the /api/parlay/swap-prop-hedge route is gone", !existsSync(join(process.cwd(), "src/app/api/parlay/swap-prop-hedge")));

  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
