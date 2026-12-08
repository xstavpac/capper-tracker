// Proof for the Swap modal's four tabs as the user defined them (swapRelation in swap-relation.ts, through
// legSwapOptions in generator.ts), the Hedge tab's market row (hedgeMarketRow / freshnessOf in market-lines.ts),
// the +1000 live filter, the game-level total label, and the prop hedge price path (getSwapPropHedge with mocked
// deps: cap 0 never buys, the 95% gate, a started game, the claim, reuse).
// The three examples from the request:
//   - Bulls under 230.5 (a game total)
//   - Javonte Williams over 2.5 receptions (a prop)
//   - Bulls -3.5 (a spread)
// Pure - no DB, no network. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/parlay/swap-relation-acceptance-test.ts
import { legSwapOptions, type EngineLeg, type GeneratorSettings, type GeneratorSnapshot, type LegSwapOptions } from "@/lib/parlay/generator";
import type { GeneratorGame, GeneratorPick } from "@/lib/parlay/auto-generate";
import { swapRelation, partialOrder, periodsNested, statsLinked } from "@/lib/parlay/swap-relation";
import { freshnessOf, hedgeMarketRow, liveTooLong, swapBetLabel, SWAP_LIVE_MAX_PRICE, type MarketLines } from "@/lib/parlay/market-lines";
import { pickPropHedge, propHedgeQuery, propHedgeTtlSeconds, type PropOutcome } from "@/lib/parlay/prop-hedge";
import { getSwapPropHedge, swapPropDailyCreditCap, type SwapPropHedgeDeps } from "@/server/data/swap-prop-hedge";
import { tabCount } from "@/lib/parlay/swap-modal";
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
const tabOf = (o: LegSwapOptions, id: string) => (["PRIMARY", "HEDGE", "PARTIAL", "OTHER_GAMES"] as const).filter((t) => o[t].some((r) => r.pick.pickId === id)).join("|") || "none";
const sameGame = (o: LegSwapOptions) => ids(o.OTHER_GAMES.filter((r) => r.sameGameSection));
const asC = (id: string) => toParlayCandidate(toParlayLeg(byId.get(id)!));

function main() {
  // ---- Bulls under 230.5 ----------------------------------------------------------------------------
  const u = optionsFor("bullsU2305");
  eq("Bulls U230.5: Primary = the leg, then Under 232.5", ids(u.PRIMARY), ["bullsU2305", "u2325"]);
  eq("Bulls U230.5: Hedge = Over 230.5 only", ids(u.HEDGE), ["o2305"]);
  check("Bulls U230.5: Over 232.5 (another number) is Partial", tabOf(u, "o2325") === "PARTIAL", tabOf(u, "o2325"));
  check("Bulls U230.5: Nets +3.5, Bulls ML, Bulls -3.5 are Partial (side vs game total counts)", ["nets35", "bullsml", "bulls35"].every((id) => tabOf(u, id) === "PARTIAL"), ["nets35", "bullsml", "bulls35"].map((id) => tabOf(u, id)).join());
  check("Bulls U230.5: Bulls team total Over is Partial", tabOf(u, "bullsTTo") === "PARTIAL", tabOf(u, "bullsTTo"));
  check("Bulls U230.5: Bulls team total Under is Same game", sameGame(u).includes("bullsTTu"), tabOf(u, "bullsTTu"));
  check("Bulls U230.5: the player prop is Same game (no props in Partial for a game total, v1)", sameGame(u).includes("nbaprop"), tabOf(u, "nbaprop"));
  const tiers = u.PARTIAL.map((r) => r.pick.betType);
  const rank = (t: string) => ["MONEYLINE", "SPREAD", "TOTAL", "TEAM_TOTAL"].indexOf(t);
  check("Bulls U230.5: Partial sorted ML, spreads, game O/U, team totals", tiers.every((t, i) => i === 0 || rank(tiers[i - 1]) <= rank(t)) && tiers[0] === "MONEYLINE", tiers.join());
  eq("Bulls U230.5: the game-level label", swapBetLabel(byId.get("bullsU2305")!), "Brooklyn Nets @ Chicago Bulls Under 230.5");
  eq("a side keeps its own text", swapBetLabel(byId.get("bulls35")!), "Chicago Bulls -3.5");

  // ---- Javonte Williams over 2.5 receptions -----------------------------------------------------------
  const j = optionsFor("jw25");
  eq("Javonte o2.5 rec: Primary = the leg, then o3.5", ids(j.PRIMARY), ["jw25", "jw35"]);
  eq("Javonte o2.5 rec: Hedge = u2.5 only", ids(j.HEDGE), ["jwu25"]);
  eq("Javonte o2.5 rec: Partial = his Under receiving yards only", ids(j.PARTIAL), ["jwRecU"]);
  check(
    "Javonte o2.5 rec: O11.5 rec yds, rush yds, Seahawks -6 and another player are Same game",
    ["jwRecO", "jwRush", "sea6", "otherPlayer"].every((id) => sameGame(j).includes(id)),
    ["jwRecO", "jwRush", "sea6", "otherPlayer"].map((id) => tabOf(j, id)).join()
  );

  // ---- Bulls -3.5 ----------------------------------------------------------------------------------
  const b = optionsFor("bulls35");
  eq("Bulls -3.5: Hedge = Nets +3.5 only", ids(b.HEDGE), ["nets35"]);
  check("Bulls -3.5: Nets ML then Nets +4.5 lead Partial (tier order)", ids(b.PARTIAL).indexOf("netsml") === 0 && ids(b.PARTIAL).indexOf("nets45") === 1, ids(b.PARTIAL).join());
  check("Bulls -3.5: Bulls ML is Primary", tabOf(b, "bullsml") === "PRIMARY", tabOf(b, "bullsml"));
  check("Bulls -3.5: game totals (any number) are Partial", ["bullsU2305", "u2325", "o2305", "o2325"].every((id) => tabOf(b, id) === "PARTIAL"));
  check("Bulls -3.5: team totals are Partial (home team total Under, against the home spread)", tabOf(b, "bullsTTu") === "PARTIAL", tabOf(b, "bullsTTu"));

  // ---- The rule table, directly -------------------------------------------------------------------------
  eq("other game -> OTHER_GAME", swapRelation(asC("bulls35"), asC("anchor")).rel, "OTHER_GAME");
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
  const og = ids(b.OTHER_GAMES.filter((r) => !r.sameGameSection));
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
  check("tabCount: Hedge counts the market row", tabCount({ ...b, hedgeMarket: exactSpread! }, "HEDGE") === b.HEDGE.length + 1 && tabCount(b, "HEDGE") === b.HEDGE.length);
  check("legSwapOptions: no market row without marketLines on the snapshot", b.hedgeMarket === undefined);

  // ---- Prop hedge ------------------------------------------------------------------------------------
  const pq = propHedgeQuery(byId.get("jw25")!, "americanfootball_nfl");
  eq("Javonte prop query: the opposite Under 2.5 in player_receptions", pq && [pq.player, pq.side, pq.line, pq.marketKey], ["javonte williams", "Under", 2.5, "player_receptions"]);
  check("prop query: none for a side", propHedgeQuery(byId.get("bulls35")!, "basketball_nba") === null);
  eq("prop hedge cache lifetime: 30 min while > 3 h out, 5 min after", [propHedgeTtlSeconds(4 * 3600_000), propHedgeTtlSeconds(2 * 3600_000)], [1800, 300]);
  const outcomes: PropOutcome[] = [
    { book: "fanduel", player: "Javonte Williams", side: "Over", point: 3.5, price: 120 },
    { book: "fanduel", player: "Javonte Williams", side: "Under", point: 3.5, price: -150 },
  ];
  const movedQuote = pickPropHedge(outcomes, pq!, at(5), NOW, "receptions");
  check("prop quote, book at 3.5: labelled as moved with the outcome", movedQuote?.moved === "Book line now Under 3.5 (your leg Over 2.5)" && movedQuote.exact === false && Boolean(movedQuote.outcome), JSON.stringify(movedQuote));
  eq("prop quote: the exact number when a book hangs it", pickPropHedge([...outcomes, { book: "draftkings", player: "Javonte Williams", side: "Under", point: 2.5, price: 105 }], pq!, at(5), NOW)?.exact, true);
  eq("prop quote: two different book players matching the name is ambiguous -> none", pickPropHedge([...outcomes, { book: "draftkings", player: "Javonte Williams Jr", side: "Under", point: 2.5, price: 105 }], pq!, at(5), NOW), null);
  eq("SWAP_PROP_DAILY_CREDIT_CAP: unset or junk is 0, a number is that number", [swapPropDailyCreditCap(undefined), swapPropDailyCreditCap("abc"), swapPropDailyCreditCap("-3"), swapPropDailyCreditCap("25")], [0, 0, 0, 25]);

  const run = async () => {
    const mkDeps = (over: Partial<SwapPropHedgeDeps>) => {
      const calls = { fetch: 0, claim: 0, logs: [] as Record<string, unknown>[] };
      const deps: SwapPropHedgeDeps = {
        now: () => NOW,
        cap: () => 0,
        cached: (_k, _t, fn) => fn(),
        readStored: async () => null,
        apiKey: () => "key",
        creditLevel: async () => "normal" as never,
        callsToday: async () => 0,
        claim: async () => (calls.claim++, { id: "claim1" }),
        release: async () => undefined,
        fetchMarket: async () => (calls.fetch++, outcomes),
        save: async () => undefined,
        log: (l) => calls.logs.push(l),
        ...over,
      };
      return { deps, calls };
    };
    const zero = mkDeps({});
    const a0 = await getSwapPropHedge(pq!, zero.deps);
    check("cap 0 (the default): never calls the fetch, never claims, answers NONE", zero.calls.fetch === 0 && zero.calls.claim === 0 && a0.source === "NONE" && a0.quote === null, JSON.stringify(zero.calls));
    check("cap 0: logged CAPPED", zero.calls.logs.some((l) => l.outcome === "CAPPED"));
    const storedOld = { outcomes, asOf: at(120) };
    const zeroStored = mkDeps({ readStored: async () => storedOld });
    const a1 = await getSwapPropHedge(pq!, zeroStored.deps);
    check("cap 0 with a stored line: the stored price with its as-of, no fetch", zeroStored.calls.fetch === 0 && a1.source === "STORED" && a1.quote?.asOf === storedOld.asOf, JSON.stringify(a1));
    const reuse = mkDeps({ cap: () => 10, readStored: async () => ({ outcomes, asOf: at(1) }) });
    await getSwapPropHedge(pq!, reuse.deps);
    check("a stored line younger than the cache lifetime is reused, no fetch", reuse.calls.fetch === 0 && reuse.calls.logs.some((l) => l.outcome === "REUSE"));
    const gate = mkDeps({ cap: () => 10, creditLevel: async () => "stop_lower_priority" as never });
    await getSwapPropHedge(pq!, gate.deps);
    check("credits at 95%: no fetch", gate.calls.fetch === 0);
    const started = mkDeps({ cap: () => 10, now: () => new Date(Date.parse(LATER) + 60_000) });
    await getSwapPropHedge(pq!, started.deps);
    check("a started game: never bought", started.calls.fetch === 0);
    const daily = mkDeps({ cap: () => 2, callsToday: async () => 2 });
    await getSwapPropHedge(pq!, daily.deps);
    check("the day's cap reached: no fetch", daily.calls.fetch === 0);
    const taken = mkDeps({ cap: () => 10, claim: async () => "taken" });
    await getSwapPropHedge(pq!, taken.deps);
    check("another request holds the claim: no fetch (de-duplicated)", taken.calls.fetch === 0);
    const buy = mkDeps({ cap: () => 10 });
    const a2 = await getSwapPropHedge(pq!, buy.deps);
    check("cap raised by env only: one fetch, BOUGHT", buy.calls.fetch === 1 && buy.calls.claim === 1 && a2.source === "BOUGHT" && a2.quote !== null, JSON.stringify(a2));
  };

  run().then(() => {
    console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
    process.exit(failures === 0 ? 0 : 1);
  });
}

main();
