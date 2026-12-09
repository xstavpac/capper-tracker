// Proof for the Swap modal fixes after the Dec 8 prod test (NCAAB Bucknell Bison @ UMBC Retrievers, the capper text
// exactly as imported: "UMBC ML", "bucknell ML", "UMBC over 152", "UMBC UNDER 151"):
//   1. Partial coverage for an ML leg holds both game totals - with Bet Types = All, and with Bet Types = Moneyline
//      only (the prod case: the filter kept the totals out of the tray) in the "Outside your Bet Types" group, never
//      in Primary / Hedge / Other games. The Under 151 leg still gets UMBC ML, Bucknell ML and Over 152.
//   2. The gap-totals note (Under 151 vs Over 152) says who pushes where.
//   3. The MARKET leg: the Hedge tab's book row swapped in (applyLegSwap), never in another tab, never selectable when
//      stale or for a started game with no live listing; sent to FanDuel (fanDuelLinkRequest -> buildFanDuelLink);
//      saved to My Parlays with no pickId (standardTicketInput -> parseSaveTicketInput -> buildTicketLegs).
// Grading the saved MARKET leg from a final is in sent-parlay-grading-acceptance-test.ts (prisma spies).
// Pure - no DB, no network. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/parlay/swap-market-leg-acceptance-test.ts
import { applyLegSwap, legSwapOptions, type EngineLeg, type GeneratedParlay, type GeneratorSettings, type GeneratorSnapshot, type LegSwapOptions } from "@/lib/parlay/generator";
import type { GeneratorGame, GeneratorPick } from "@/lib/parlay/auto-generate";
import { swapRelation } from "@/lib/parlay/swap-relation";
import { toParlayCandidate, toParlayLeg } from "@/lib/parlay/qualification-core";
import { overUnderPushNote, sidesPushNote } from "@/lib/parlay/opposition";
import { isMarketPickId, marketPickId, parseMarketPickId, type MarketLines } from "@/lib/parlay/market-lines";
import { fanDuelLinkRequest, marketFanDuelLegInput, parseMarketLegRequests } from "@/lib/parlay/market-leg";
import { buildFanDuelLink, type FanDuelDeps, type FanDuelMarket } from "@/lib/parlay/fanduel-link";
import { buildTicketLegs, parseSaveTicketInput, standardTicketInput, type TicketGame } from "@/lib/parlay/my-parlays";
import { gateGroups, marketRowMeta, MARKET_SECTION_NOTE, MARKET_SECTION_TITLE, tabCount } from "@/lib/parlay/swap-modal";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const eq = (label: string, actual: unknown, expected: unknown) => check(label, JSON.stringify(actual) === JSON.stringify(expected), `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);

const NOW = new Date("2099-03-01T12:00:00.000Z");
const TIP = "2099-03-01T23:00:00.000Z";
const HOME = "UMBC Retrievers";
const AWAY = "Bucknell Bison";
const EVENT = "e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6";
const LABEL = AWAY + " @ " + HOME;
const categoryRecords: GeneratorSnapshot["categoryRecords"] = {};
type Spec = { betType: string; detail: string; line?: number | null; odds: number; wins: number; capper?: string; gameId?: string };
function mk(id: string, s: Spec): GeneratorPick {
  const category = "CAT_" + id;
  const capperId = s.capper ?? "picks-office";
  categoryRecords[capperId + "|" + category] = { key: category, label: category, wins: s.wins, losses: 40 - s.wins, pushes: 0, winPct: (s.wins / 40) * 100, count: 40 } as never;
  const other = s.gameId === "OTHER";
  return {
    pickId: id, capperId, capperName: capperId === "picks-office" ? "PICKS Office" : "Godfather", capperColorTag: null, capperIsFavorite: false, category, leagueName: "NCAAB",
    gameId: other ? "OTHER" : EVENT, gameLabel: other ? "Lehigh Mountain Hawks @ Navy Midshipmen" : LABEL, betDetail: s.detail, odds: s.odds, units: 1, status: "PENDING",
    betType: s.betType, period: "FULL_GAME", rawBetDetail: s.detail, line: s.line ?? null,
    homeTeam: other ? "Navy Midshipmen" : HOME, awayTeam: other ? "Lehigh Mountain Hawks" : AWAY, gameTime: TIP, teamGroup: "HOME", teamLabel: "", teamColor: null, datePosted: "2099-02-28T00:00:00.000Z",
  } as GeneratorPick;
}
// The four picks on the game, as prod has them (odds and lines from the rows), plus a leg on another game.
const PICKS = [
  mk("umbcML", { betType: "MONEYLINE", detail: "UMBC ML", odds: -172, wins: 30 }),
  mk("bucknellML", { betType: "MONEYLINE", detail: "bucknell ML", odds: 142, wins: 29, capper: "godfather" }),
  mk("over152", { betType: "TOTAL", detail: "UMBC over 152", line: 152, odds: -110, wins: 30 }),
  mk("under151", { betType: "TOTAL", detail: "UMBC UNDER 151", line: 151, odds: -110, wins: 30 }),
  mk("anchor", { betType: "MONEYLINE", detail: "Navy ML", odds: -150, wins: 33, gameId: "OTHER" }),
];
const byId = new Map(PICKS.map((p) => [p.pickId, p]));
const at = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const quote = (price: number, point: number | undefined, min: number) => ({ book: "FanDuel", price, ...(point === undefined ? {} : { point }), asOf: at(min) });
const linesAt = (min: number): MarketLines => ({
  h2h: { home: quote(-172, undefined, min), away: quote(142, undefined, min) },
  totals: { over: quote(-110, 151.5, min), under: quote(-110, 151.5, min) },
});
function snapshot(lines: MarketLines | undefined): GeneratorSnapshot {
  const games: GeneratorGame[] = [
    { gameId: EVENT, gameLabel: LABEL, gameTime: TIP, leagueName: "NCAAB", picks: PICKS.filter((p) => p.gameId === EVENT), ...(lines ? { marketLines: lines } : {}) } as GeneratorGame,
    { gameId: "OTHER", gameLabel: "Lehigh Mountain Hawks @ Navy Midshipmen", gameTime: TIP, leagueName: "NCAAB", picks: PICKS.filter((p) => p.gameId === "OTHER") } as GeneratorGame,
  ];
  return { builtAt: NOW.toISOString(), games, slipPicks: [], targets: [], leagueRecords: { records: {}, streaks: {}, last20: {} }, categoryRecords };
}
const ALL: GeneratorSettings = { legCount: 2, maxLegsPerGame: 1, include: ["ALL"] as never, mix: null, fillFrom: "BEST_AVAILABLE", minWinPct: 50 };
const ML_ONLY: GeneratorSettings = { ...ALL, include: ["MONEYLINE"] as never };
const asLeg = (id: string): EngineLeg => {
  const p = byId.get(id)!;
  return { pick: p, gameId: p.gameId, gameLabel: p.gameLabel, gameTime: p.gameTime, source: "GENERATED", record: { wins: 30, losses: 10, n: 40, winPct: 75 }, basis: "OVERALL", wilsonLowerBound: 0.5, score: 30, sameGame: false };
};
const ids = (rows: { pick: { pickId: string } }[]) => rows.map((r) => r.pick.pickId);
const tabOf = (o: LegSwapOptions, id: string) => (["PRIMARY", "HEDGE", "PARTIAL", "OTHER_GAMES"] as const).filter((t) => o[t].some((r) => r.pick.pickId === id)).join("|") || "none";
const asC = (id: string) => toParlayCandidate(toParlayLeg(byId.get(id)!));
const parlayOf = (legId: string): GeneratedParlay =>
  ({ legs: [asLeg(legId), asLeg("anchor")], dropped: [], fromSlip: 0, slipUsed: 0, generated: 2, gamesUsed: 2, sameGameGames: 0, historyIds: [legId, "anchor"], generatedKey: legId + "|anchor" }) as unknown as GeneratedParlay;

async function main() {
  // ---- 1. Partial coverage for the UMBC ML leg ---------------------------------------------------------------
  eq("swapRelation: UMBC ML -> UMBC over 152 is Partial (a game total, never read as a team total)", swapRelation(asC("umbcML"), asC("over152")).rel, "PARTIAL");
  eq("swapRelation: UMBC ML -> UMBC UNDER 151 is Partial", swapRelation(asC("umbcML"), asC("under151")).rel, "PARTIAL");
  eq("swapRelation: UMBC ML -> bucknell ML is the Hedge", swapRelation(asC("umbcML"), asC("bucknellML")).rel, "HEDGE");

  const all = legSwapOptions(snapshot(undefined), ALL, [asLeg("umbcML"), asLeg("anchor")], 0, NOW);
  eq("Bet Types = All, UMBC ML leg: Partial = Over 152 and Under 151", ids(all.PARTIAL).sort(), ["over152", "under151"]);
  eq("...Hedge = Bucknell ML", ids(all.HEDGE), ["bucknellML"]);
  check("...no row is marked outside your Bet Types", all.PARTIAL.every((r) => !r.outsideBetTypes));

  // The prod case: the parlay was built with Bet Types = Moneyline only.
  const ml = legSwapOptions(snapshot(undefined), ML_ONLY, [asLeg("umbcML"), asLeg("anchor")], 0, NOW);
  eq("Bet Types = Moneyline, UMBC ML leg: both totals are still Partial", ids(ml.PARTIAL).sort(), ["over152", "under151"]);
  check("...each marked outsideBetTypes", ml.PARTIAL.every((r) => r.outsideBetTypes === true));
  eq("...and in the modal's Outside your Bet Types group only", [gateGroups(ml.PARTIAL).clears.length, gateGroups(ml.PARTIAL).below.length, gateGroups(ml.PARTIAL).outside.length], [0, 0, 2]);
  check("...never in Primary, Hedge or Other games", ["over152", "under151"].every((id) => tabOf(ml, id) === "PARTIAL"), ["over152", "under151"].map((id) => tabOf(ml, id)).join());
  eq("...Hedge still Bucknell ML", ids(ml.HEDGE), ["bucknellML"]);
  const swappedIn = applyLegSwap(snapshot(undefined), ML_ONLY, parlayOf("umbcML"), 0, "under151", NOW);
  check("...an outside-Bet-Types row swaps in, and the flag doesn't travel onto the leg", swappedIn?.legs[0].pick.pickId === "under151" && !("outsideBetTypes" in (swappedIn?.legs[0] ?? {})), JSON.stringify(swappedIn?.legs[0]?.pick.pickId));

  // A full hedge the Bet Types filter keeps out stays in Hedge (its own group there), never in Partial.
  const totalsOnly = legSwapOptions(snapshot(undefined), { ...ALL, include: ["TOTALS"] as never }, [asLeg("umbcML"), asLeg("anchor")], 0, NOW);
  eq("Bet Types = Totals, UMBC ML leg: Bucknell ML is a Hedge only", tabOf(totalsOnly, "bucknellML"), "HEDGE");
  eq("...in the Hedge tab's Outside your Bet Types group", ids(gateGroups(totalsOnly.HEDGE).outside), ["bucknellML"]);

  const u = legSwapOptions(snapshot(undefined), ALL, [asLeg("under151"), asLeg("anchor")], 0, NOW);
  eq("Under 151 leg: Partial = UMBC ML, Bucknell ML, Over 152 (ML tier first)", ids(u.PARTIAL), ["umbcML", "bucknellML", "over152"]);
  const uMl = legSwapOptions(snapshot(undefined), { ...ALL, include: ["TOTALS"] as never }, [asLeg("under151"), asLeg("anchor")], 0, NOW);
  eq("Under 151 leg, Bet Types = Totals: the MLs are Partial, outside your Bet Types", ids(uMl.PARTIAL.filter((r) => r.outsideBetTypes)).sort(), ["bucknellML", "umbcML"]);

  // ---- 2. The gap-totals note ------------------------------------------------------------------------------------
  const note = u.PARTIAL.find((r) => r.pick.pickId === "over152")?.note;
  eq("Under 151 vs Over 152: who pushes where, and that no total wins both", note, "No total wins both: Under pushes at 151 (Over loses), Over pushes at 152 (Under loses)");
  check("...never the old 'Push if the total lands 151–152'", !/lands 151–152/.test(note ?? ""), String(note));
  eq("Over 151 vs Under 152 (overlap): no total loses both", overUnderPushNote(151, 152, "total"), "No total loses both: Over pushes at 151 (Under wins), Under pushes at 152 (Over wins)");
  eq("Over 151 vs Under 151 (both push): said so", overUnderPushNote(151, 151, "total"), "Both push at 151");
  eq("a middle is not a push-only pair (no note from here)", overUnderPushNote(150.5, 152.5, "total"), null);
  eq("sides: Bulls -3.5 vs Nets +4", sidesPushNote("Bulls", -3.5, "Nets", 4), "No result loses both: Nets +4 pushes if Bulls wins by 4 (Bulls -3.5 wins)");

  // ---- 3. The MARKET leg -------------------------------------------------------------------------------------------
  const id = marketPickId(EVENT, { market: "h2h", side: "away", point: null });
  eq("market id: market:<event>:<market>:<side>:<point>", id, `market:${EVENT}:h2h:away:`);
  eq("market id read back", parseMarketPickId(id!), { eventId: EVENT, bet: { market: "h2h", side: "away", point: null } });
  eq("a spread / total id keeps its number", parseMarketPickId(marketPickId(EVENT, { market: "totals", side: "under", point: 151.5 })!), { eventId: EVENT, bet: { market: "totals", side: "under", point: 151.5 } });
  check(
    "a malformed id reads nothing",
    [`market:${EVENT}:h2h:away:5`, `market:${EVENT}:totals:away:150`, `market:${EVENT}:spreads:home:`, "market::h2h:home:", "pick123"].every((x) => parseMarketPickId(x) === null)
  );
  eq("an off-board game (pick:<id>) gets no market id", marketPickId("pick:abc", { market: "h2h", side: "home", point: null }), null);

  const fresh = legSwapOptions(snapshot(linesAt(5)), ALL, [asLeg("umbcML"), asLeg("anchor")], 0, NOW);
  const row = fresh.hedgeMarket;
  eq("UMBC ML leg: the market row is Bucknell Bison ML at FanDuel +142", [row?.label, row?.book, row?.price], ["Bucknell Bison ML", "FanDuel", 142]);
  eq("...its MARKET leg: synthetic id, no capper, no record", [row?.leg?.pick.pickId, row?.leg?.source, row?.leg?.pick.capperId, row?.leg?.record, row?.leg?.belowGate, row?.leg?.combinedWinPct], [id, "MARKET", "", null, undefined, undefined]);
  eq("...the bet the graders and FanDuel read", [row?.leg?.pick.betType, row?.leg?.pick.rawBetDetail, row?.leg?.pick.line, row?.leg?.pick.odds, row?.leg?.pick.oddsSource], ["MONEYLINE", "Bucknell Bison ML", null, 142, "MARKET"]);
  check("...never in Primary, Hedge, Partial or Other games", (["PRIMARY", "HEDGE", "PARTIAL", "OTHER_GAMES"] as const).every((t) => fresh[t].every((r) => !isMarketPickId(r.pick.pickId))));
  check("...counted once in the Hedge tab (capper row + market row)", tabCount(fresh, "HEDGE") === fresh.HEDGE.length + 1);
  eq("row meta: FanDuel · price · as of", marketRowMeta(row!, (n) => (n > 0 ? "+" : "") + n).replace(/as of .*/, "as of <time>"), "FanDuel · +142 · as of <time>");
  eq("section title and disclaimer", [MARKET_SECTION_TITLE, MARKET_SECTION_NOTE], ["Unendorsed Hedge Options", "Not a site pick · Not backed by any capper · No record"]);
  check("title + disclaimer are short enough for two lines at 360px (<= 60 chars each)", MARKET_SECTION_TITLE.length + 4 <= 60 && MARKET_SECTION_NOTE.length <= 60);

  const swapped = applyLegSwap(snapshot(linesAt(5)), ALL, parlayOf("umbcML"), 0, id!, NOW);
  check("applyLegSwap takes the market row", swapped !== null && swapped.legs[0].pick.pickId === id && swapped.legs[0].source === "MARKET" && swapped.legs[0].handSwapped === true, JSON.stringify(swapped?.legs[0]?.source));
  eq("...the other leg is untouched, history unchanged", [swapped?.legs[1].pick.pickId, swapped?.historyIds, swapped?.generatedKey], ["anchor", ["umbcML", "anchor"], "umbcML|anchor"]);
  eq("...it carries its quote", swapped?.legs[0].market, { book: "FanDuel", asOf: at(5), live: false });
  // The swapped-in MARKET leg can itself be swapped: its options open (no capper, no score), its hedge is UMBC ML.
  const again = legSwapOptions(snapshot(linesAt(5)), ALL, swapped!.legs, 0, NOW);
  eq("a MARKET leg's own Swap: Current = it, Hedge = UMBC ML", [ids(again.PRIMARY)[0], ids(again.HEDGE)], [id, ["umbcML"]]);

  // Staleness: an AGED row (<= 3 h) is selectable; a STALE one (> 3 h) shows the line only, not selectable.
  const aged = legSwapOptions(snapshot(linesAt(170)), ALL, [asLeg("umbcML"), asLeg("anchor")], 0, NOW).hedgeMarket;
  check("a 170-min-old row: AGED, selectable", aged?.freshness === "AGED" && aged.leg !== undefined, JSON.stringify(aged?.freshness));
  const stale = legSwapOptions(snapshot(linesAt(200)), ALL, [asLeg("umbcML"), asLeg("anchor")], 0, NOW).hedgeMarket;
  check("a 200-min-old row: shown with no price, no leg (not selectable)", stale !== undefined && stale.price === null && stale.leg === undefined, JSON.stringify(stale));
  check("...and applyLegSwap refuses it", applyLegSwap(snapshot(linesAt(200)), ALL, parlayOf("umbcML"), 0, id!, NOW) === null);
  // A started game with no live listing: no row at all.
  const STARTED = new Date(Date.parse(TIP) + 10 * 60_000);
  const startedLeg = { ...asLeg("umbcML") };
  const startedOpts = legSwapOptions(snapshot(linesAt(5)), { ...ALL, includeLive: true } as GeneratorSettings, [startedLeg, asLeg("anchor")], 0, STARTED);
  check("a started game with only pre-game lines: no market row", startedOpts.hedgeMarket === undefined);
  // A live listing past +1000: no row.
  const live = snapshot({ live: true, h2h: { home: quote(-5000, undefined, 0), away: quote(2500, undefined, 0) } });
  check("a live price past +1000: no market row", legSwapOptions(live, { ...ALL, includeLive: true } as GeneratorSettings, [asLeg("umbcML"), asLeg("anchor")], 0, STARTED).hedgeMarket === undefined);

  // ---- 3b. Send to FanDuel -----------------------------------------------------------------------------------------
  const marketLeg = swapped!.legs[0];
  const ticket = (p: GeneratorPick): TicketGame => ({ eventId: p.gameId, leagueName: p.leagueName, homeTeam: p.homeTeam, awayTeam: p.awayTeam, gameTime: p.gameTime });
  const sendLegs = swapped!.legs.map((l) => ({ pickId: l.pick.pickId, odds: l.pick.odds, ticket: ticket(l.pick) }));
  const body = fanDuelLinkRequest(sendLegs);
  eq("request: every id, and the MARKET leg's game and price", body, { pickIds: [id, "anchor"], marketLegs: [{ pickId: id, leagueName: "NCAAB", homeTeam: HOME, awayTeam: AWAY, gameTime: TIP, odds: 142 }] });
  eq("a parlay with no MARKET leg sends what it always did", fanDuelLinkRequest([{ pickId: "anchor", odds: -150, ticket: ticket(byId.get("anchor")!) }]), { pickIds: ["anchor"] });
  const leagues = new Set(["NCAAB", "NBA"]);
  const parsed = parseMarketLegRequests(JSON.parse(JSON.stringify(body)).marketLegs, body.pickIds, leagues);
  eq("server parse: the MARKET leg", parsed?.map((m) => m.pickId), [id]);
  check(
    "server parse refuses: an id not in pickIds, a bad id, an unknown league, no price",
    parseMarketLegRequests([{ ...body.marketLegs![0] }], ["anchor"], leagues) === null &&
      parseMarketLegRequests([{ ...body.marketLegs![0], pickId: "market:x:h2h:left:" }], ["market:x:h2h:left:"], leagues) === null &&
      parseMarketLegRequests([{ ...body.marketLegs![0], leagueName: "XFL" }], body.pickIds, leagues) === null &&
      parseMarketLegRequests([{ ...body.marketLegs![0], odds: 5 }], body.pickIds, leagues) === null
  );
  const input = marketFanDuelLegInput(parsed![0], "basketball_ncaab")!;
  eq("FanDuel leg input: Bucknell Bison ML, away side, the market price", [input.betType, input.betDetail, input.pickedSide, input.line, input.odds, input.oddsSource, input.period], ["MONEYLINE", "Bucknell Bison ML", "AWAY", null, 142, "MARKET", "FULL_GAME"]);
  const lnk = (m: string, s: string) => `https://sportsbook.fanduel.com/addToBetslip?marketId=${m}&selectionId=${s}`;
  const FD: FanDuelMarket[] = [{ key: "h2h", sid: null, outcomes: [{ name: AWAY, price: 145, sid: "111", link: lnk("42.1", "111") }, { name: HOME, price: -175, sid: "222", link: lnk("42.1", "222") }] }];
  // An in-season clock for the send (NCAAB's season config; the 2099 fixture date is outside it).
  const deps: FanDuelDeps = { now: new Date("2026-12-08T12:00:00Z"), getEvents: async () => [{ id: "fd-ev", sportKey: "basketball_ncaab", homeTeam: HOME, awayTeam: AWAY, commenceTime: TIP }], getEventMarkets: async () => FD };
  const fd = await buildFanDuelLink([input], deps);
  eq("buildFanDuelLink: the MARKET leg matches Bucknell's moneyline at FanDuel", [fd.legs[0].pickId, fd.legs[0].status, fd.legs[0].fanDuelOdds, fd.legs[0].reason], [id, "matched", 145, null]);
  check("...and the betslip link holds it", fd.url !== null && decodeURIComponent(fd.url).includes("selectionId[0]=111"), String(fd.url));

  // ---- 3c. My Parlays ------------------------------------------------------------------------------------------------
  const games = new Map(swapped!.legs.map((l) => [l.pick.pickId, ticket(l.pick)] as const));
  const sent = [
    { pickId: id!, status: "matched", fanDuelOdds: 145, pickOdds: 142, sentLine: null },
    { pickId: "anchor", status: "matched", fanDuelOdds: -150, pickOdds: -150, sentLine: null },
  ];
  const save = standardTicketInput("STANDARD", sent, games);
  eq("save request: the MARKET leg as its bet, the pick leg by id", save?.legs.map((l) => (l.kind === "MARKET" ? [l.kind, l.bet, l.odds] : l.kind === "PICK" ? [l.kind, l.pickId] : [l.kind])), [["MARKET", { market: "h2h", side: "away", point: null }, 145], ["PICK", "anchor"]]);
  const reparsed = parseSaveTicketInput(JSON.parse(JSON.stringify(save)));
  check("the server's strict parse accepts it", reparsed !== null && reparsed.legs[0].kind === "MARKET");
  check("...and refuses a MARKET leg in a Hybrid ticket, or a bad bet", parseSaveTicketInput({ ...JSON.parse(JSON.stringify(save)), mode: "HYBRID" }) === null && parseSaveTicketInput({ mode: "STANDARD", legs: [{ ...JSON.parse(JSON.stringify(save)).legs[0], bet: { market: "h2h", side: "over", point: null } }] }) === null);
  const stored = buildTicketLegs(reparsed!, new Map([["anchor", { id: "anchor", betType: "MONEYLINE", period: "FULL_GAME", betDetail: "Navy ML", line: null, pickedSide: "HOME", playerName: null, propMarket: null, homeTeam: "Navy Midshipmen", awayTeam: "Lehigh Mountain Hawks" }]]));
  const m = stored![0];
  eq("stored MARKET leg: no pickId, Bucknell Bison ML, AWAY, at FanDuel's price", [m.pickId, m.betType, m.period, m.betDetail, m.line, m.pickedSide, m.odds, m.lineAdjusted], [null, "MONEYLINE", "FULL_GAME", "Bucknell Bison ML", null, "AWAY", 145, false]);
  const totalSave = standardTicketInput("STANDARD", [{ pickId: marketPickId(EVENT, { market: "totals", side: "under", point: 151.5 })!, status: "adjusted", fanDuelOdds: -105, pickOdds: -110, sentLine: { fanDuel: 152 } }], new Map([[marketPickId(EVENT, { market: "totals", side: "under", point: 151.5 })!, ticket(byId.get("umbcML")!)]]));
  const totalStored = buildTicketLegs(totalSave!, new Map())![0];
  eq("an adjusted MARKET total is stored at the line FanDuel took", [totalStored.betType, totalStored.betDetail, totalStored.line, totalStored.pickId], ["TOTAL", "Under 152", 152, null]);
  void marketLeg;

  if (failures > 0) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log("\nALL PASS");
}

void main();
