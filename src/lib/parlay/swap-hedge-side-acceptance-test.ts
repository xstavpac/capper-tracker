// Proof for the Swap modal reading a side leg whose text names its team another way than the game does (Jan 1 2027):
//   - Ole Miss ML leg: "USC +6.5" (game: USC Trojans) wins every result the leg loses, so it is a HEDGE, with the
//     Middle tag "Ole Miss by 1–6" - not Partial coverage.
//   - Brigham Young Cougars +17.5 leg (game: BYU Cougars): "Georgia Bulldogs -17.5" is its exact opposite, a HEDGE,
//     and "BYU Cougars +17.5" is the same bet, PRIMARY.
// The text is read first; only when it names no side does the board's side (GeneratorPick.teamGroup) decide. With
// neither, the pick stays unreadable (Partial coverage, same game only), as before.
// Pure - no DB, no network. Run from the repo root with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/parlay/swap-hedge-side-acceptance-test.ts
import { legSwapOptions, type EngineLeg, type GeneratorSettings, type GeneratorSnapshot } from "@/lib/parlay/generator";
import type { GeneratorGame, GeneratorPick } from "@/lib/parlay/auto-generate";
import { swapRelation } from "@/lib/parlay/swap-relation";
import { hedgeMarketRow, type MarketLines } from "@/lib/parlay/market-lines";
import { middleTagText } from "@/lib/parlay/swap-modal";
import { sidesOpposition, overUnderOpposition } from "@/lib/parlay/opposition";
import { toParlayCandidate, toParlayLeg } from "@/lib/parlay/qualification-core";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const eq = (label: string, actual: unknown, expected: unknown) => check(label, JSON.stringify(actual) === JSON.stringify(expected), `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);

const NOW = new Date("2099-03-01T12:00:00.000Z");
const LATER = "2099-03-01T23:00:00.000Z";
type G = { id: string; league: string; home: string; away: string; label: string };
const GAMES: G[] = [
  { id: "CFB1", league: "NCAAF", home: "Ole Miss Rebels", away: "USC Trojans", label: "Trojans @ Ole Miss" },
  { id: "CFB2", league: "NCAAF", home: "Georgia Bulldogs", away: "BYU Cougars", label: "Byu @ Georgia" },
  { id: "NBA1", league: "NBA", home: "New York Knicks", away: "Orlando Magic", label: "Magic @ Knicks" },
];
const categoryRecords: GeneratorSnapshot["categoryRecords"] = {};
type Spec = { betType: string; detail: string; line?: number | null; odds?: number; group: GeneratorPick["teamGroup"] };
function mk(id: string, gi: number, s: Spec): GeneratorPick {
  const g = GAMES[gi];
  const category = "CAT_" + id;
  categoryRecords["cap-" + id + "|" + category] = { key: category, label: category, wins: 30, losses: 10, pushes: 0, winPct: 75, count: 40 } as never;
  return {
    pickId: id, capperId: "cap-" + id, capperName: "Capper " + id, capperColorTag: null, capperIsFavorite: false, category, leagueName: g.league,
    gameId: g.id, gameLabel: g.label, betDetail: s.detail, odds: s.odds ?? -110, units: 1, status: "PENDING",
    betType: s.betType, period: "FULL_GAME", rawBetDetail: s.detail, line: s.line ?? null,
    homeTeam: g.home, awayTeam: g.away, gameTime: LATER, teamGroup: s.group, teamLabel: "", teamColor: null, datePosted: "2099-02-28T00:00:00.000Z",
  } as GeneratorPick;
}
const PICKS: GeneratorPick[] = [
  mk("olemissml", 0, { betType: "MONEYLINE", detail: "Ole Miss Rebels ML", odds: -181, group: "HOME" }),
  mk("usc65", 0, { betType: "SPREAD", detail: "USC +6.5", line: 6.5, group: "AWAY" }),
  mk("olemiss35", 0, { betType: "SPREAD", detail: "Ole Miss -3.5", line: -3.5, group: "HOME" }),
  // The same short text with no board side: nothing to read it by.
  mk("uscNoSide", 0, { betType: "SPREAD", detail: "USC +7.5", line: 7.5, group: "OTHER" }),
  mk("byu175", 1, { betType: "SPREAD", detail: "Brigham Young Cougars +17.5", line: 17.5, group: "AWAY" }),
  mk("byu175b", 1, { betType: "SPREAD", detail: "BYU Cougars +17.5", line: 17.5, group: "AWAY" }),
  mk("uga175", 1, { betType: "SPREAD", detail: "Georgia Bulldogs -17.5", line: -17.5, group: "HOME" }),
  mk("uga17", 1, { betType: "SPREAD", detail: "Georgia Bulldogs -17", line: -17, group: "HOME" }),
  mk("anchor", 2, { betType: "MONEYLINE", detail: "New York Knicks ML", odds: -200, group: "HOME" }),
];
const byId = new Map(PICKS.map((p) => [p.pickId, p]));
const games: GeneratorGame[] = GAMES.map((g) => ({ gameId: g.id, gameLabel: g.label, gameTime: LATER, leagueName: g.league, picks: PICKS.filter((p) => p.gameId === g.id) }));
const snap: GeneratorSnapshot = { builtAt: NOW.toISOString(), games, slipPicks: [], targets: [], leagueRecords: { records: {}, streaks: {}, last20: {} }, categoryRecords };
const base: GeneratorSettings = { legCount: 2, maxLegsPerGame: 3, include: ["ALL"] as never, mix: null, fillFrom: "BEST_AVAILABLE", minWinPct: 50 };
const asLeg = (id: string): EngineLeg => {
  const p = byId.get(id)!;
  return { pick: p, gameId: p.gameId, gameLabel: p.gameLabel, gameTime: p.gameTime, source: "GENERATED", record: { wins: 30, losses: 10, n: 40, winPct: 75 }, basis: "OVERALL", wilsonLowerBound: 0.5, score: 30, sameGame: false };
};
const ids = (rows: { pick: { pickId: string } }[]) => rows.map((r) => r.pick.pickId).sort();
const cand = (id: string) => toParlayCandidate(toParlayLeg(byId.get(id)!));

// ---- The board side rides along only for a HOME / AWAY teamGroup ----
eq("toParlayLeg carries a HOME / AWAY teamGroup as the side", toParlayLeg(byId.get("usc65")!).side, "AWAY");
eq("an OTHER teamGroup carries no side", toParlayLeg(byId.get("uscNoSide")!).side, null);

// ---- Ole Miss ML: USC +6.5 is a Hedge with a middle, not Partial coverage ----
{
  const o = legSwapOptions(snap, base, [asLeg("olemissml"), asLeg("anchor")], 0, NOW);
  check("USC +6.5 is in Hedge", ids(o.HEDGE).includes("usc65"), JSON.stringify(ids(o.HEDGE)));
  check("USC +6.5 is not in Partial coverage", !ids(o.PARTIAL).includes("usc65"), JSON.stringify(ids(o.PARTIAL)));
  const row = o.HEDGE.find((r) => r.pick.pickId === "usc65");
  eq("its Middle tag: Ole Miss by 1–6 (short team name)", row?.middle, "Ole Miss by 1–6");
  eq("the tag text", middleTagText(row?.middle ?? ""), "Middle · Ole Miss by 1–6");
  eq("the note stays on the row too", row?.note, "Middle if Ole Miss wins by 1–6");
  check("Ole Miss -3.5 stays Primary", ids(o.PRIMARY).includes("olemiss35"));
  check("a short name with no board side stays unreadable (Partial coverage)", ids(o.PARTIAL).includes("uscNoSide"));
}
// ---- Brigham Young Cougars +17.5: Georgia -17.5 is the exact opposite (Hedge), BYU Cougars +17.5 the same bet ----
{
  const o = legSwapOptions(snap, base, [asLeg("byu175"), asLeg("anchor")], 0, NOW);
  eq("Hedge holds both Georgia lines that win every way the leg loses", ids(o.HEDGE), ["uga17", "uga175"]);
  check("BYU Cougars +17.5 is Primary", ids(o.PRIMARY).includes("byu175b"), JSON.stringify(ids(o.PRIMARY)));
  eq("Partial coverage holds neither", ids(o.PARTIAL).filter((id) => id.startsWith("uga") || id.startsWith("byu")), []);
  const exact = o.HEDGE.find((r) => r.pick.pickId === "uga175");
  eq("an exact opposite at .5 has no middle, so no tag", exact?.middle, undefined);
  const uga17 = o.HEDGE.find((r) => r.pick.pickId === "uga17");
  // Georgia by 17: BYU +17.5 wins and Georgia -17 pushes. A push is not a middle, so no tag; the push note stays.
  eq("Georgia -17 against BYU +17.5: a push, not a middle - no tag", uga17?.middle, undefined);
  check("...and its push note stays on the row", Boolean(uga17?.note && /push/i.test(uga17.note)), String(uga17?.note));
}
// ---- The reverse reading: a Georgia leg finds the BYU picks as its hedge ----
{
  const o = legSwapOptions(snap, base, [asLeg("uga175"), asLeg("anchor")], 0, NOW);
  eq("Georgia -17.5's Hedge: both BYU +17.5 picks", ids(o.HEDGE), ["byu175", "byu175b"]);
}
// ---- swapRelation: text first, the board side only when the text names none ----
{
  const leg = cand("olemissml");
  eq("USC +6.5 with its board side: HEDGE", swapRelation(leg, cand("usc65")).rel, "HEDGE");
  const noSide = { ...cand("usc65"), pick: { ...cand("usc65").pick, side: null } };
  eq("the same pick without it: Partial, same game only", swapRelation(leg, noSide), { rel: "PARTIAL", tier: 2, sameGameOnly: true });
  // A wrong board side never overrides readable text.
  const wrong = { ...cand("olemiss35"), pick: { ...cand("olemiss35").pick, side: "AWAY" as const } };
  eq("readable text wins over the board side", swapRelation(leg, wrong).rel, "PRIMARY");
  // A Partial never carries a middle tag.
  const p = swapRelation(cand("olemiss35"), cand("usc65"));
  check("Ole Miss -3.5 vs USC +6.5 is a Hedge (middle 4–6)", p.rel === "HEDGE" && p.middle === "Ole Miss Rebels by 4–6", JSON.stringify(p));
}
// ---- The Middle tag's text from the one opposition implementation ----
eq("sides tag", sidesOpposition("Ole Miss", 0, "USC", 6.5).tag, "Ole Miss by 1–6");
eq("totals tag", overUnderOpposition(69.5, 70.5, "the total").tag, "total 70");
eq("no middle, no tag", sidesOpposition("Georgia", -17.5, "BYU", 17.5).tag, undefined);

// ---- The Hedge tab's sportsbook row: a BYU leg read by its board side now gets one ----
{
  const lines: MarketLines = { spreads: { home: { book: "FanDuel", price: -110, point: -17.5, asOf: NOW.toISOString() }, away: { book: "FanDuel", price: -110, point: 17.5, asOf: NOW.toISOString() } } } as never;
  const row = hedgeMarketRow(byId.get("byu175")!, lines, false, NOW);
  eq("the book's Georgia -17.5 row for the Brigham Young leg", row?.label, "Georgia -17.5");
  const noSide = { ...byId.get("byu175")!, teamGroup: "OTHER" as const };
  eq("without a board side: no row (unreadable, as before)", hedgeMarketRow(noSide, lines, false, NOW), null);
}

if (failures > 0) {
  console.log(`\n${failures} FAILURE(S)`);
  process.exit(1);
}
console.log("\nALL PASS");
