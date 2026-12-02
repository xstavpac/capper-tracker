// Proof for the Pinnacle alternate-line path of the ev-check cron (T-20 / T-2): pricing a spread / total pick the
// main market left off the number from Pinnacle's alternate_spreads / alternate_totals, one request per event, and
// the per-run budget guard.
// Run: npx tsx src/lib/ev-alt-lines-acceptance-test.ts
// Exits non-zero if any assertion fails.
import { checkEvPinnacleAlt, devigTwoWay, evPct, type EvBookmaker, type EvEvent } from "./ev";
import { evBadgeData, evBadgeView } from "./ev-badge";
import { EV_ALT_MAX_CALLS_PER_RUN, evAltOddsUrl, planAltRequests, planAltUpdate, planEvUpdate, type ClaimedPick } from "./ev-recheck";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const near = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps;

const HOME = "Duke Blue Devils";
const AWAY = "Kansas Jayhawks";
type Pt = [point: number, price: number];
const altSpreads = (key: string, home: Pt[], away: Pt[]): EvBookmaker => ({
  key,
  markets: [{ key: "alternate_spreads", outcomes: [...home.map(([point, price]) => ({ name: HOME, point, price })), ...away.map(([point, price]) => ({ name: AWAY, point, price }))] }],
});
const altTotals = (key: string, over: Pt[], under: Pt[]): EvBookmaker => ({
  key,
  markets: [{ key: "alternate_totals", outcomes: [...over.map(([point, price]) => ({ name: "Over", point, price })), ...under.map(([point, price]) => ({ name: "Under", point, price }))] }],
});
const ev = (...bookmakers: EvBookmaker[]): EvEvent => ({ homeTeam: HOME, awayTeam: AWAY, bookmakers });

// ---- pricing from the alternate line ----
{
  // Pick: home -3.5 at -105. Pinnacle main spread is -2.5; its alternates list -3.5 (+110) / +3.5 (-130).
  const e = ev(altSpreads("pinnacle", [[-2.5, -110], [-3.5, 110], [-4.5, 130]], [[2.5, -110], [3.5, -130], [4.5, -150]]));
  const r = checkEvPinnacleAlt(e, { market: "spreads", side: "home", line: -3.5 }, -105);
  const fair = devigTwoWay(110, -130)![0];
  check("spread: exact alternate -3.5 / +3.5 -> pinnacle_alt", r.ok && r.source === "pinnacle_alt" && near(r.fairProb, fair, 1e-12) && r.sharpOdds === 110 && r.sharpLine === -3.5, JSON.stringify(r));
  check("spread: EV% from the alternate fair price", r.ok && near(r.pct, evPct(fair, -105), 1e-9));
  const away = checkEvPinnacleAlt(e, { market: "spreads", side: "away", line: 3.5 }, -110);
  check("spread: away +3.5 reads the away outcome", away.ok && near(away.fairProb, devigTwoWay(-130, 110)![0], 1e-12) && away.sharpOdds === -130);
  const missing = checkEvPinnacleAlt(e, { market: "spreads", side: "home", line: -5.5 }, -110);
  check("spread: number not listed -> line_mismatch", !missing.ok && missing.reason === "line_mismatch");
  const oneSide = checkEvPinnacleAlt(ev(altSpreads("pinnacle", [[-3.5, 110]], [[2.5, -110]])), { market: "spreads", side: "home", line: -3.5 }, -110);
  check("spread: only one side at the number -> line_mismatch", !oneSide.ok && oneSide.reason === "line_mismatch");
}
{
  // Pick: over 145.5. Pinnacle main total 147.5; alternates list 145.5.
  const e = ev(altTotals("pinnacle", [[145.5, -125], [147.5, -105]], [[145.5, 105], [147.5, -115]]));
  const r = checkEvPinnacleAlt(e, { market: "totals", side: "over", line: 145.5 }, -110);
  check("total: exact alternate 145.5 -> pinnacle_alt", r.ok && r.source === "pinnacle_alt" && near(r.fairProb, devigTwoWay(-125, 105)![0], 1e-12) && r.sharpLine === 145.5, JSON.stringify(r));
  const under = checkEvPinnacleAlt(e, { market: "totals", side: "under", line: 145.5 }, -110);
  check("total: under reads Under", under.ok && near(under.fairProb, devigTwoWay(105, -125)![0], 1e-12));
  const otherBook = checkEvPinnacleAlt(ev(altTotals("draftkings", [[145.5, -125]], [[145.5, 105]])), { market: "totals", side: "over", line: 145.5 }, -110);
  check("total: another book's alternate is not used -> line_mismatch", !otherBook.ok && otherBook.reason === "line_mismatch");
  const noAlt = checkEvPinnacleAlt(ev(), { market: "totals", side: "over", line: 145.5 }, -110);
  check("no Pinnacle alternate market -> line_mismatch", !noAlt.ok && noAlt.reason === "line_mismatch");
  const ml = checkEvPinnacleAlt(e, { market: "h2h", side: "home", line: null }, -110);
  check("moneyline has no alternate path", !ml.ok && ml.reason === "bad_spec");
}

// ---- the request ----
{
  const url = new URL(evAltOddsUrl({ baseUrl: "https://api.the-odds-api.com/v4", sportKey: "basketball_ncaab", eventId: "abc123", apiKey: "k", markets: ["alternate_spreads"] }));
  check("per-event endpoint", url.pathname === "/v4/sports/basketball_ncaab/events/abc123/odds");
  check("Pinnacle only, only the market needed", url.searchParams.get("bookmakers") === "pinnacle" && url.searchParams.get("markets") === "alternate_spreads" && !url.searchParams.has("regions"));
}

// ---- planning: one request per event, only the markets needed, budget ----
const claimed = (over: Partial<ClaimedPick>): ClaimedPick => ({
  id: "p",
  sportName: "NCAAB",
  homeTeam: HOME,
  awayTeam: AWAY,
  gameTime: new Date("2026-12-02T01:00:00Z"),
  betType: "SPREAD",
  period: "FULL_GAME",
  pickedSide: "HOME",
  betDetail: "Duke -3.5",
  line: -3.5,
  odds: -110,
  evStatus: "unavailable",
  kind: "t20",
  ...over,
});
const evt = (id: string) => ({ id, homeTeam: HOME, awayTeam: AWAY, commenceTime: "2026-12-02T01:00:00Z", bookmakers: [] });
{
  const cands = [
    { pick: claimed({ id: "a1" }), event: evt("A") },
    { pick: claimed({ id: "a2", line: -4.5, betDetail: "Duke -4.5" }), event: evt("A") },
    { pick: claimed({ id: "a3", betType: "TOTAL", pickedSide: null, betDetail: "over 145.5", line: 145.5 }), event: evt("A") },
    { pick: claimed({ id: "b1", betType: "TOTAL", pickedSide: null, betDetail: "under 140.5", line: 140.5 }), event: evt("B") },
    { pick: claimed({ id: "c1" }), event: evt("C") },
  ];
  const { requests, skipped } = planAltRequests(cands, 40);
  check("one request per event", requests.length === 3 && skipped.length === 0);
  const a = requests.find((r) => r.eventId === "A")!;
  check("event A covers all three of its picks, both markets", a.picks.map((p) => p.id).join() === "a1,a2,a3" && a.markets.join() === "alternate_spreads,alternate_totals");
  check("event B asks only alternate_totals", requests.find((r) => r.eventId === "B")!.markets.join() === "alternate_totals");
  const capped = planAltRequests(cands, 2);
  check("budget 2 -> 2 requests, 1 event skipped", capped.requests.length === 2 && capped.skipped.length === 1 && capped.skipped[0].eventId === "C");
  const none = planAltRequests(cands, 0);
  check("budget spent -> no requests, every event skipped", none.requests.length === 0 && none.skipped.length === 3);
  check("default budget is 40 calls a run", EV_ALT_MAX_CALLS_PER_RUN === 40);
  const mlOnly = planAltRequests([{ pick: claimed({ betType: "MONEYLINE", line: null }), event: evt("D") }], 40);
  check("a moneyline pick never asks for alternates", mlOnly.requests.length === 0);
}

// ---- write-back ----
{
  const now = new Date("2026-12-02T00:40:00Z");
  const e = ev(altSpreads("pinnacle", [[-3.5, 110]], [[3.5, -130]]));
  const t2 = claimed({ kind: "t2", evStatus: "positive" });
  const u = planAltUpdate(t2, e, now);
  check("T-2 alt update: source pinnacle_alt, closing number = current, reason cleared", !!u && u.evSource === "pinnacle_alt" && u.evClosePct === u.evCurrentPct && u.evUnavailableReason === null && u.evCheckedAt === now, JSON.stringify(u));
  check("alt price recorded as the sharp odds", u?.evSharpOdds === 110 && u?.evSharpLine === -3.5);
  const miss = planAltUpdate(claimed({ line: -6.5, betDetail: "Duke -6.5" }), e, now);
  check("alt line not listed -> null (the main check's update stands)", miss === null);
  // The main check's update for that pick: line_mismatch at Pinnacle's main number.
  const main = planEvUpdate(claimed({ line: -6.5 }), { homeTeam: HOME, awayTeam: AWAY, bookmakers: [{ key: "pinnacle", markets: [{ key: "spreads", outcomes: [{ name: HOME, point: -2.5, price: -110 }, { name: AWAY, point: 2.5, price: -110 }] }] }] }, now);
  check("main check left it at line_mismatch", main.evUnavailableReason === "line_mismatch" && main.evSharpLine === -2.5);
}

// ---- badge ----
{
  const d = evBadgeData({ evStatus: "positive", evImportPct: null, evCurrentPct: 2.1, evFairProb: 0.54, evSource: "pinnacle_alt", evCheckedAt: null, evSharpLine: -3.5, evSharpOdds: 110, betType: "SPREAD", line: -3.5 });
  check("badge keeps the pinnacle_alt source", d?.source === "pinnacle_alt");
  check("badge source line names the alternate line", evBadgeView(d)?.sourceText === "Source: Pinnacle alternate line (no-vig)", String(evBadgeView(d)?.sourceText));
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
