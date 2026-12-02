// Proof for ev.ts - the +EV math.
// Run: npx tsx src/lib/ev-acceptance-test.ts
// Exits non-zero if any assertion fails.
import {
  americanToImplied,
  checkEv,
  devigTwoWay,
  evPct,
  evSpecForPick,
  fairProbability,
  importStatus,
  isPositiveEv,
  profitPerUnit,
  recheckStatus,
  type EvBookmaker,
  type EvEvent,
} from "./ev";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const near = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps;

const HOME = "Edmonton Oilers";
const AWAY = "Columbus Blue Jackets";
const h2h = (key: string, home: number, away: number): EvBookmaker => ({
  key,
  markets: [{ key: "h2h", outcomes: [{ name: HOME, price: home }, { name: AWAY, price: away }] }],
});
const spreads = (key: string, homePoint: number, home: number, away: number): EvBookmaker => ({
  key,
  markets: [{ key: "spreads", outcomes: [{ name: HOME, price: home, point: homePoint }, { name: AWAY, price: away, point: -homePoint }] }],
});
const totals = (key: string, point: number, over: number, under: number): EvBookmaker => ({
  key,
  markets: [{ key: "totals", outcomes: [{ name: "Over", price: over, point }, { name: "Under", price: under, point }] }],
});
const ev = (...bookmakers: EvBookmaker[]): EvEvent => ({ homeTeam: HOME, awayTeam: AWAY, bookmakers });

// ---- conversions ----
check("-110 implied ~52.38%", near(americanToImplied(-110), 0.5238, 0.0001));
check("+150 implied 40%", near(americanToImplied(150), 0.4, 1e-9));
check("+150 profit per unit 1.5", near(profitPerUnit(150), 1.5, 1e-9));
check("-142 profit per unit ~0.7042", near(profitPerUnit(-142), 0.7042, 0.0001));

// ---- required: -120/+100 devigs to ~52.2% / 47.8% ----
{
  const p = devigTwoWay(-120, 100)!;
  check("-120/+100 devigs to ~52.2%", near(p[0], 0.522, 0.0005), String(p[0]));
  check("-120/+100 devigs to ~47.8%", near(p[1], 0.478, 0.0005), String(p[1]));
  check("devig sums to 1", near(p[0] + p[1], 1, 1e-12));
}

// ---- required: a -142 pick with fair 61% -> ~+4.0% EV ----
{
  const pct = evPct(0.61, -142);
  check("-142 at fair 61% is ~+4.0% EV", near(pct, 4.0, 0.05), pct.toFixed(3));
  check("that is positive", isPositiveEv(pct));
  check("zero EV is not positive (threshold is strict > 0)", !isPositiveEv(0));
  check("null is not positive", !isPositiveEv(null));
}

// ---- Pinnacle first ----
{
  const r = fairProbability(ev(h2h("draftkings", -200, 170), h2h("pinnacle", -120, 100)), { market: "h2h", side: "home", line: null });
  check("Pinnacle used when it has the market", r.ok && r.source === "pinnacle" && near(r.fairProb, 0.5217, 0.0005), JSON.stringify(r));
  check("Pinnacle's own price recorded", r.ok && r.sharpOdds === -120);
  const away = fairProbability(ev(h2h("pinnacle", -120, 100)), { market: "h2h", side: "away", line: null });
  check("away side reads the other outcome", away.ok && near(away.fairProb, 0.4783, 0.0005));
}

// ---- required: line mismatch -> unavailable (spreads and totals) ----
{
  const r = fairProbability(ev(spreads("pinnacle", -1.5, 150, -170)), { market: "spreads", side: "home", line: -2.5 });
  check("spread line mismatch at Pinnacle -> unavailable", !r.ok && r.reason === "line_mismatch" && r.sharpLine === -1.5, JSON.stringify(r));
  // Pinnacle at another number, too few books at the pick's number: unavailable, reporting Pinnacle's number.
  const r2 = fairProbability(
    ev(totals("pinnacle", 6, -110, -110), totals("draftkings", 6.5, -110, -110), totals("fanduel", 6.5, -110, -110), totals("betmgm", 6, -110, -110)),
    { market: "totals", side: "over", line: 6.5 }
  );
  check("total line mismatch at Pinnacle, 2 books at the pick's number -> unavailable", !r2.ok && r2.reason === "line_mismatch" && r2.sharpLine === 6, JSON.stringify(r2));
  const exact = fairProbability(ev(spreads("pinnacle", -2.5, 105, -125)), { market: "spreads", side: "away", line: 2.5 });
  check("away +2.5 matches Pinnacle's +2.5 exactly", exact.ok && exact.sharpLine === 2.5 && exact.sharpOdds === -125, JSON.stringify(exact));
  const cons = fairProbability(ev(totals("draftkings", 6, -110, -110), totals("fanduel", 6, -110, -110), totals("betmgm", 6, -110, -110)), {
    market: "totals",
    side: "over",
    line: 6.5,
  });
  check("consensus all at another number -> unavailable (line_mismatch)", !cons.ok && cons.reason === "line_mismatch" && cons.sharpLine === 6, JSON.stringify(cons));
}

// ---- consensus fallback ----
{
  const r = fairProbability(ev(h2h("draftkings", -130, 110), h2h("fanduel", -120, 100), h2h("betmgm", -125, 105)), { market: "h2h", side: "home", line: null });
  const mid = devigTwoWay(-125, 105)![0];
  check("no Pinnacle + 3 books -> consensus median", r.ok && r.source === "consensus" && near(r.fairProb, mid, 1e-9), JSON.stringify(r));
  const even = fairProbability(ev(h2h("a", -130, 110), h2h("b", -120, 100), h2h("c", -125, 105), h2h("d", -110, -110)), { market: "h2h", side: "home", line: null });
  const evenMid = (devigTwoWay(-125, 105)![0] + devigTwoWay(-120, 100)![0]) / 2;
  check("even book count -> mean of the middle two", even.ok && near(even.fairProb, evenMid, 1e-9));
  const pinNoMarket = fairProbability(
    ev({ key: "pinnacle", markets: [] }, h2h("draftkings", -130, 110), h2h("fanduel", -120, 100), h2h("betmgm", -125, 105)),
    { market: "h2h", side: "home", line: null }
  );
  check("Pinnacle listed without the market -> consensus", pinNoMarket.ok && pinNoMarket.source === "consensus");
  const mixed = fairProbability(
    ev(spreads("a", -3.5, -110, -110), spreads("b", -3.5, -105, -115), spreads("c", -3.5, -110, -110), spreads("d", -4, -110, -110)),
    { market: "spreads", side: "home", line: -3.5 }
  );
  check("consensus counts only books at the exact line", mixed.ok && mixed.source === "consensus" && mixed.sharpLine === -3.5);
}

// ---- required: <3 books and no Pinnacle -> unavailable ----
{
  const r = fairProbability(ev(h2h("draftkings", -130, 110), h2h("fanduel", -120, 100)), { market: "h2h", side: "home", line: null });
  check("2 books, no Pinnacle -> unavailable", !r.ok && r.reason === "too_few_books", JSON.stringify(r));
  const none = fairProbability(ev(), { market: "h2h", side: "home", line: null });
  check("no books -> unavailable (no_market)", !none.ok && none.reason === "no_market");
  const oneSided = fairProbability(ev({ key: "pinnacle", markets: [{ key: "h2h", outcomes: [{ name: HOME, price: -120 }] }] }), { market: "h2h", side: "home", line: null });
  check("one-sided market is not devigged", !oneSided.ok);
}

// ---- checkEv end to end ----
{
  // Fair 61% from a Pinnacle market: -156.4 / +156.4 is exactly 61/39 with no vig (devig of a no-vig pair is itself).
  const fairOdds = -(0.61 / 0.39) * 100;
  const r = checkEv(ev(h2h("pinnacle", fairOdds, (0.61 / 0.39) * 100)), { market: "h2h", side: "home", line: null }, -142);
  check("checkEv -142 vs Pinnacle fair 61% -> ~+4.0%", r.ok && near(r.pct, 4.0, 0.05), JSON.stringify(r));
  const bad = checkEv(ev(h2h("pinnacle", -120, 100)), { market: "h2h", side: "home", line: null }, 50);
  check("invalid pick odds -> unavailable", !bad.ok && bad.reason === "bad_odds");
}

// ---- statuses ----
check("import +4.0 -> positive", importStatus(4) === "positive");
check("import -1 -> negative", importStatus(-1) === "negative");
check("import null -> unavailable", importStatus(null) === "unavailable");
check("positive, still + -> confirmed", recheckStatus("positive", 3.1) === "confirmed");
check("positive, now <= 0 -> flipped", recheckStatus("positive", -1.2) === "flipped");
check("positive, exactly 0 -> flipped", recheckStatus("positive", 0) === "flipped");
check("confirmed, now - -> flipped", recheckStatus("confirmed", -0.5) === "flipped");
check("flipped, still - -> flipped", recheckStatus("flipped", -2) === "flipped");
check("flipped, + again -> confirmed", recheckStatus("flipped", 1) === "confirmed");
check("negative, now + -> positive", recheckStatus("negative", 2) === "positive");
check("unavailable, now + -> positive", recheckStatus("unavailable", 2) === "positive");
check("negative, still - -> negative", recheckStatus("negative", -2) === "negative");
check("recheck unavailable keeps status", recheckStatus("positive", null) === "positive" && recheckStatus("confirmed", null) === "confirmed");

// ---- which picks get EV ----
check("FULL_GAME ML with side", evSpecForPick({ betType: "MONEYLINE", period: "FULL_GAME", pickedSide: "AWAY", totalSide: null, line: null })?.market === "h2h");
check("ML with no side -> none", evSpecForPick({ betType: "MONEYLINE", period: "FULL_GAME", pickedSide: null, totalSide: null, line: null }) === null);
check("1H spread -> none", evSpecForPick({ betType: "SPREAD", period: "FIRST_HALF", pickedSide: "HOME", totalSide: null, line: -3.5 }) === null);
check("NHL regulation 3-way ML -> none", evSpecForPick({ betType: "MONEYLINE", period: "REGULATION", pickedSide: "HOME", totalSide: null, line: null }) === null);
check("1P total -> none", evSpecForPick({ betType: "TOTAL", period: "FIRST_PERIOD", pickedSide: null, totalSide: "OVER", line: 1.5 }) === null);
check("prop -> none", evSpecForPick({ betType: "PLAYER_PROP", period: "FULL_GAME", pickedSide: null, totalSide: "OVER", line: 24.5 }) === null);
check("team total -> none", evSpecForPick({ betType: "TEAM_TOTAL", period: "FULL_GAME", pickedSide: "HOME", totalSide: "OVER", line: 3.5 }) === null);
check("NRFI -> none", evSpecForPick({ betType: "NRFI", period: "FULL_GAME", pickedSide: null, totalSide: null, line: null }) === null);
check("spread with no line -> none", evSpecForPick({ betType: "SPREAD", period: "FULL_GAME", pickedSide: "HOME", totalSide: null, line: null }) === null);
{
  const t = evSpecForPick({ betType: "TOTAL", period: "FULL_GAME", pickedSide: null, totalSide: "UNDER", line: 221.5 });
  check("full-game total under", t?.market === "totals" && t.side === "under" && t.line === 221.5);
  const s = evSpecForPick({ betType: "SPREAD", period: undefined, pickedSide: "HOME", totalSide: null, line: -4.5 });
  check("period omitted reads as FULL_GAME", s?.market === "spreads" && s.side === "home");
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
