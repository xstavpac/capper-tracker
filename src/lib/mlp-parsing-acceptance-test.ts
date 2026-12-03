// A capper's MLP (lib/mlp.ts): ANY line with the word "MLP" is ONE bet, whatever its leg count, bet types or leagues.
// Pure (no network, no database). Run with:
//   npx tsx src/lib/mlp-parsing-acceptance-test.ts
//
//   A. The parser: one MLP slip per line, each leg read like a single pick (2-leg, 3-leg, prop leg, mixed leagues);
//      the MLP's units and written price; a bare total leg takes its team; a one-part line is held as a question.
//   B. The import screen's rule (mlpSupport): ready only with every leg matched; never a Parlay / Singles choice.
//   C. Settling from the legs (settleMlp): any loss = LOSS; a push drops out and the win is repriced; all pushed = PUSH.
//   D. The price (mlpPrice): the price written, else the legs' combined price.
//   E. Records: category "MLP" is in no chip set and no category key list (overall record only); the generator never
//      classifies it as a candidate category; the duplicate key is the line itself; the bet-type filter has it.
import { parseCatalog } from "./parse-catalog";
import { matchSlipLegs, mlpSupport, MLP_ONE_LEG_REASON, mlpDisplayOdds } from "./slip-import";
import { expandMlpLine } from "./parse-catalog";
import { mlpPrice, settleMlp, splitMlpToken, withBorrowedTeam, mlpHomeTeam, mlpLegOdds, combinedLegPrice } from "./mlp";
import { betCategory } from "./parlay/bet-category";
import { betTypeFilterCategory, BET_TYPE_FILTER_OPTIONS, betTypeOptionsForChipSet } from "./bet-type-filter";
import { dedupCategory } from "./duplicate-pick-detection";
import { buildPickLabel, formatLegOdds, marketTag } from "./pick-display";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

function legsOf(text: string, known: string[] = []) {
  const r = parseCatalog(text, known);
  const groups = matchSlipLegs(r.slips, r.picks.map((p, idx) => ({ p, idx })));
  return { r, groups, legs: groups.map((g) => g.legIdx.map((i) => (i === null ? null : r.picks[i]))) };
}

console.log("---- A. parser ----");
{
  const { r, legs } = legsOf("Bettor Bob\nLions +12.5 + Lions/Bills o47 mlp");
  check("2-leg: one MLP slip", r.slips.map((s) => [s.mlp, s.size, s.capperName]), [[true, 2, "Bettor Bob"]]);
  check("2-leg: each leg read like a single pick", legs[0].map((p) => p && [p.sportName, p.betType, p.raw]), [
    ["NFL", "SPREAD", "Lions +12.5"],
    ["NFL", "TOTAL", "Lions/Bills o47"],
  ]);
  check("2-leg: the spread's own + is never a leg separator", r.slips[0].legs.length, 2);
  check("2-leg: the line as written is kept", r.slips[0].source, "Lions +12.5 + Lions/Bills o47 mlp");
  check("2-leg: ready as one pick", mlpSupport(r.slips[0], legs[0]), { ok: true });
}
{
  const { r, legs } = legsOf("Cap\nNBA Lakers ML + Celtics ML + Knicks ML MLP 2u");
  check("3-leg: one slip, 3 legs, units from the line", r.slips.map((s) => [s.mlp, s.size, s.units, s.legs.length]), [[true, 3, 2, 3]]);
  check("3-leg: every leg is a moneyline", legs[0].map((p) => p?.betType), ["MONEYLINE", "MONEYLINE", "MONEYLINE"]);
  check("3-leg: legs carry the line's league code", legs[0].map((p) => p?.sportName), ["NBA", "NBA", "NBA"]);
}
{
  const { r, legs } = legsOf("Cap\nBills Josh Allen over 250.5 passing yards + Chiefs ML MLP");
  check("prop leg: a player prop and a moneyline", legs[0].map((p) => p && [p.sportName, p.betType]), [
    ["NFL", "PLAYER_PROP"],
    ["NFL", "MONEYLINE"],
  ]);
  check("prop leg: ready as one pick (props allowed)", mlpSupport(r.slips[0], legs[0]), { ok: true });
}
{
  // An NBA prop leg goes to the roster pass like any NBA prop line; it is still this MLP's leg, never a single.
  const { r } = legsOf("Cap\nNBA Jayson Tatum 20+ Reb + Ast + Celtics ML mlp");
  check("NBA prop leg: 'Reb + Ast' stays inside its leg", r.slips[0].legs, ["NBA Jayson Tatum 20+ Reb + Ast", "NBA Celtics ML"]);
  check("NBA prop leg: held for the roster pass, owned by the MLP's capper", [r.unresolved, r.unresolvedCapperNames], [["NBA Jayson Tatum 20+ Reb + Ast"], ["Cap"]]);
}
{
  const { r, legs } = legsOf("Cap\nCeltics ML + Chiefs ML MLP");
  check("mixed leagues: each leg its own league", legs[0].map((p) => p?.sportName), ["NBA", "NFL"]);
  check("mixed leagues: still one MLP", r.slips.filter((s) => s.mlp).length, 1);
}
{
  const { r } = legsOf("Cap\nNFL 49ers +10.5 + Over 42.5 MLP");
  check("bare total leg takes the team before it", r.picks.map((p) => [p.betType, p.raw]), [
    ["SPREAD", "NFL 49ers +10.5"],
    ["TOTAL", "NFL 49ers Over 42.5"],
  ]);
}
{
  const { r, legs } = legsOf("Cap\nSeahawks +3.5 MLP");
  check("one-part line: one MLP slip of size 1", r.slips.map((s) => [s.mlp, s.size]), [[true, 1]]);
  check("one-part line: held as a question", mlpSupport(r.slips[0], legs[0]), { ok: false, reason: MLP_ONE_LEG_REASON });
  check("one-part reason text", MLP_ONE_LEG_REASON, "Only 1 leg found in this MLP");
}
{
  const { r } = legsOf("Cap\nMLPicks Lakers ML");
  check("'MLP' inside another word is not an MLP", r.slips.length, 0);
  check("a plain pick stays a plain pick", legsOf("Cap\nLions +12.5").r.slips.length, 0);
  check("an exact saved capper name with MLP is a capper, not an MLP", expandMlpLine("MLP Kings", ["MLP Kings"]), null);
}
{
  const { r } = legsOf("Bob\nSHARP: Chargers +14 + Cowboys +7 MLP +250", ["Bob", "SHARP"]);
  check("capper written on the line owns the MLP and every leg", [r.slips[0]?.capperName, r.picks.map((p) => p.capperName)], ["SHARP", ["SHARP", "SHARP"]]);
  check("price written after MLP", r.slips[0]?.odds, 250);
}
check("token: units then price", splitMlpToken("A ML + B ML MLP 2u +250"), { body: "A ML + B ML", units: 2, odds: 250 });
check("token: price then units", splitMlpToken("A ML + B ML mlp (-130) 1u"), { body: "A ML + B ML", units: 1, odds: -130 });
check("token: any case, no extras", splitMlpToken("A ML + B ML Mlp"), { body: "A ML + B ML", units: null, odds: null });
check("token: no MLP word", splitMlpToken("A ML + B ML"), null);
check("borrowed team: only for a bare total", [withBorrowedTeam("Under 51", "Eagles +11.5"), withBorrowedTeam("Cowboys +7", "Chargers +14")], ["Eagles Under 51", "Cowboys +7"]);

console.log("---- B. import screen ----");
{
  const { r, legs } = legsOf("Cap\nLakers ML + Celtics ML mlp");
  check("a leg not read yet holds the MLP", mlpSupport(r.slips[0], [legs[0][0], null]).ok, false);
  check("fewer legs read than written holds it", mlpSupport({ size: 3 }, legs[0]).ok, false);
  check("price shown: written price wins", mlpDisplayOdds({ odds: -141 }, legs[0]), -141);
}

console.log("---- C. settling ----");
check("all won: WIN, price stands", settleMlp([{ status: "WIN", odds: -150 }, { status: "WIN", odds: -110 }]), { status: "WIN", repricedOdds: null });
check("one loss = LOSS", settleMlp([{ status: "WIN", odds: -150 }, { status: "LOSS", odds: -110 }, { status: "PENDING", odds: 120 }]), { status: "LOSS", repricedOdds: null });
check("waiting on a leg = no result", settleMlp([{ status: "WIN", odds: -150 }, { status: "PENDING", odds: -110 }]).status, null);
check("a push drops out and reprices to the winners", settleMlp([{ status: "WIN", odds: 150 }, { status: "PUSH", odds: -110 }, { status: "WIN", odds: 100 }]), { status: "WIN", repricedOdds: 400 });
check("a cancelled leg drops out too", settleMlp([{ status: "WIN", odds: -200 }, { status: "CANCELLED", odds: -110 }]), { status: "WIN", repricedOdds: -200 });
check("every leg pushed = PUSH", settleMlp([{ status: "PUSH", odds: -110 }, { status: "PUSH", odds: -110 }]), { status: "PUSH", repricedOdds: null });

console.log("---- D. price ----");
check("stated price wins", mlpPrice(250, [-110, -110]), 250);
check("else the legs' combined price", mlpPrice(null, [-110, -110]), 264);
check("Hornets/Knicks/Baylor-style 3 legs combine", mlpPrice(null, [100, 100, 100]), 700);
check("an unpriced leg = no price", mlpPrice(null, [-110, 0]), null);
check("home placeholder", mlpHomeTeam(3), "3-leg MLP");

console.log("---- D2. a leg with no recorded price (Leg.odds NULL) ----");
check(
  "leg price: written on the leg / found at its exact line are kept; the -110 placeholder (DEFAULTED) is NULL",
  [mlpLegOdds(-150, "STATED"), mlpLegOdds(-122, "MARKET"), mlpLegOdds(-110, "DEFAULTED")],
  [-150, -122, null]
);
check("combined price with an unpriced leg: none (never from part of the legs)", [combinedLegPrice([-105, null]), mlpPrice(null, [-105, null])], [null, null]);
check("stated price still wins with an unpriced leg", mlpPrice(-118, [-102, null]), -118);
check(
  "a push with an unpriced winning leg: WIN, not repriced (the stated price stands)",
  settleMlp([{ status: "WIN", odds: null }, { status: "PUSH", odds: -110 }, { status: "WIN", odds: 150 }]),
  { status: "WIN", repricedOdds: null }
);
check(
  "a push with every winning leg priced still reprices",
  settleMlp([{ status: "WIN", odds: 150 }, { status: "PUSH", odds: null }, { status: "WIN", odds: 100 }]),
  { status: "WIN", repricedOdds: 400 }
);
check("unpriced leg shows a dash", [formatLegOdds(null), formatLegOdds(-105), formatLegOdds(120)], ["—", "-105", "+120"]);

console.log("---- E. records, generator, duplicates, filter ----");
check("generator: an MLP is in no bet category", betCategory({ betType: "MLP" }), "UNCLASSIFIED");
check("filter key", betTypeFilterCategory({ betType: "MLP", period: "FULL_GAME", betDetail: "A + B MLP", propMarket: null }), "MLP");
check("filter option exists", BET_TYPE_FILTER_OPTIONS.some((o) => o.value === "MLP"), true);
check("filter offered for any league", betTypeOptionsForChipSet(["FAV_ML", "DOG_ML"]).has("MLP"), true);
check(
  "duplicate key: the same line = the same MLP, another line is another MLP",
  [dedupCategory("MLP", "MLP", "Hornets ML + Knicks ML MLP", null), dedupCategory("MLP", "MLP", "hornets ml  + knicks ml mlp", null), dedupCategory("MLP", "MLP", "Bulls ML + Knicks ML MLP", null)],
  ["MLP:hornets ml + knicks ml mlp", "MLP:hornets ml + knicks ml mlp", "MLP:bulls ml + knicks ml mlp"]
);
const ledgerInput = { id: "p", capperId: "c", sportName: "NBA", homeTeam: "3-leg MLP", awayTeam: "-", betType: "MLP", betDetail: "x MLP", line: null, period: "FULL_GAME", pickedSide: null, odds: 500, status: "PENDING", gameTime: new Date() } as const;
check("ledger label", buildPickLabel(ledgerInput), "MLP · 3 legs");
check("ledger tag", marketTag({ betType: "MLP", period: "FULL_GAME", sportName: "NBA", betDetail: "x" }), "MLP");

console.log(`\n${failures === 0 ? "ALL PASS" : failures + " FAILURE(S)"}`);
if (failures > 0) process.exit(1);
