// Proof for exposure-ui.ts (My Parlays' tags, notice, header and ticket words) and that the tag components are inert
// without a provider. Pure: no DB.
// Run with:
//   npx tsx src/lib/parlay/exposure-ui-acceptance-test.ts
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { computeExposure, boardBet, betKeyOfBet, legTags, type ExposureBet } from "@/lib/parlay/exposure";
import { biggestRiskText, countTone, heavyIfSent, heavyOn, heavyOverlap, slotSegments, hybridBet, saveFooterText, tagViews, ticketPriceText, ticketStateText } from "@/lib/parlay/exposure-ui";
import { hybridTicketLeg, type Ticket, type TicketLeg } from "@/lib/parlay/my-parlays";
import { ExposureTags, HeavyIfSentNotice, SaveFooter } from "@/components/parlay/exposure-tags";
import { MyParlaysContext, EMPTY_MY_PARLAYS } from "@/components/parlay/my-parlays-context";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const G = { eventId: "nfl1", leagueName: "NFL", homeTeam: "Chicago Bears", awayTeam: "Green Bay Packers", gameTime: "2099-01-01T18:00:00.000Z" };
let id = 0;
const leg = (betType: string, betDetail: string, line: number | null = null): TicketLeg => ({
  id: "l" + ++id, legIndex: 0, pickId: "p" + id, betKey: "", ...G, betType, period: "FULL_GAME", betDetail, line, odds: -110, lineAdjusted: false, pickedSide: null, playerName: null, propMarket: null,
});
const ticket = (n: number, legs: TicketLeg[]): Ticket => ({ id: "t" + n, number: n, sentAt: G.gameTime, mode: "STANDARD", legs });
const cand = (betType: string, detail: string, line: number | null = null): ExposureBet =>
  boardBet({ gameId: G.eventId, leagueName: "NFL", homeTeam: G.homeTeam, awayTeam: G.awayTeam, gameTime: G.gameTime, betType, period: "FULL_GAME", rawBetDetail: detail, line });

// --- ×N tones ---
check("×N tones: grey 1-2, amber 3, orange 4+", [1, 2, 3, 4, 9].map(countTone), ["grey", "grey", "amber", "orange", "orange"]);

// --- tag views ---
{
  const e = computeExposure([1, 2, 3].map((n) => ticket(n, [leg("MONEYLINE", "Bears ML")])).concat([ticket(5, [leg("SPREAD", "Packers +3.5", 3.5)]), ticket(6, [leg("SPREAD", "Bears -3.5", -3.5)])]));
  const ml = tagViews(legTags(e, cand("MONEYLINE", "Bears ML")), e.openTickets);
  check("Bears ML: ×3 amber, ↔ #5 with the middle", ml.map((v) => [v.kind, v.text, v.tone]), [
    ["COUNT", "×3", "amber"],
    ["HEDGE", "↔ #5 Packers +3.5 · middle if Chicago Bears win by 1–3", "blue"],
  ]);
  const sp = tagViews(legTags(e, cand("SPREAD", "Bears -2.5", -2.5)), e.openTickets);
  check("Bears -2.5: ×1 grey, hedge #5, Stacked purple", sp.map((v) => [v.kind, v.tone]), [["COUNT", "grey"], ["HEDGE", "blue"], ["STACKED", "purple"]]);
  const fresh = tagViews(legTags(e, cand("TOTAL", "Over 44.5", 44.5)), e.openTickets);
  check("an unrelated bet: New green", fresh.map((v) => [v.kind, v.text, v.tone]), [["NEW", "New", "green"]]);
  check("no open tickets: no tags at all (not even New)", tagViews(legTags(computeExposure([]), cand("TOTAL", "Over 44.5", 44.5)), 0), []);
  check("the ×N title lists the tickets", ml[0].title, "On 3 of your 5 open tickets (#1, #2, #3)");
}

// --- the notice: more than half of the tickets after sending ---
{
  const six = [1, 2, 3, 4, 5, 6].map((n) => ticket(n, n === 6 ? [leg("TOTAL", "Over 44.5", 44.5)] : [leg("MONEYLINE", "Bears ML")]));
  const e = computeExposure(six);
  check("Bears ML on 5 of 6: sending makes 6 of 7", heavyIfSent(e, [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }, { bet: cand("TOTAL", "Under 41.5", 41.5), label: "Under 41.5" }]), "If you send this, Bears ML would be on 6 of 7 tickets.");
  const two = computeExposure([ticket(1, [leg("MONEYLINE", "Bears ML")]), ticket(2, [leg("TOTAL", "Over 44.5", 44.5)]), ticket(3, [leg("TOTAL", "Over 41.5", 41.5)]), ticket(4, [leg("TOTAL", "Under 50.5", 50.5)])]);
  check("1 of 4 -> 2 of 5: not more than half, no notice", heavyIfSent(two, [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }]), null);
  check("no tickets yet: no notice on the first parlay", heavyIfSent(computeExposure([]), [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }]), null);
  check("1 of 1 -> 2 of 2: notice", heavyIfSent(computeExposure([ticket(1, [leg("MONEYLINE", "Bears ML")])]), [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }]), "If you send this, Bears ML would be on 2 of 2 tickets.");
  check("Bears -2.5 counts toward Bears spread at -3.5 (same exposure key)", heavyIfSent(computeExposure([ticket(1, [leg("SPREAD", "Bears -3.5", -3.5)])]), [{ bet: cand("SPREAD", "Bears -2.5", -2.5), label: "Bears -2.5" }]), "If you send this, Bears -2.5 would be on 2 of 2 tickets.");
}

// --- header ---
check("heavy on: 2 of 3", heavyOn(computeExposure([ticket(1, [leg("MONEYLINE", "Bears ML")]), ticket(2, [leg("MONEYLINE", "Bears ML")]), ticket(3, [leg("TOTAL", "Over 44.5", 44.5)])])), "Bears ML");
check("not heavy: 2 of 4", heavyOn(computeExposure([1, 2, 3, 4].map((n) => ticket(n, [leg(n <= 2 ? "MONEYLINE" : "TOTAL", n <= 2 ? "Bears ML" : "Over 4" + n + ".5", n <= 2 ? null : 40 + n + 0.5)])))), null);
check("one ticket alone is not heavy", heavyOn(computeExposure([ticket(1, [leg("MONEYLINE", "Bears ML")])])), null);
check("footer text", saveFooterText(7), "Sending saves this as ticket #7 in My Parlays.");

// --- ticket words ---
check("est. price of -110 x -110", ticketPriceText([{ odds: -110 }, { odds: -110 }]), "+264");
check("state words", [
  ticketStateText({ result: "WIN", settled: true, someNotGraded: false, legStatuses: [] }),
  ticketStateText({ result: "LOSS", settled: true, someNotGraded: false, legStatuses: [] }),
  ticketStateText({ result: null, settled: true, someNotGraded: true, legStatuses: [] }),
  ticketStateText({ result: null, settled: false, someNotGraded: false, legStatuses: [] }),
], ["Won", "Lost", "Settled · some legs not graded", "Open"]);

// --- Hybrid legs tag as their saved leg ---
{
  const h = { eventId: G.eventId, sport: "NFL", homeTeam: G.homeTeam, awayTeam: G.awayTeam, commenceTime: G.gameTime, marketKey: "alternate_spreads" as const, outcomeName: "Chicago Bears", point: -1.5, price: -140 };
  const saved = hybridTicketLeg({ kind: "HYBRID", eventId: h.eventId, leagueName: "NFL", homeTeam: h.homeTeam, awayTeam: h.awayTeam, gameTime: h.commenceTime, marketKey: h.marketKey, outcomeName: h.outcomeName, point: h.point, odds: -150 });
  check("a Hybrid leg's bet has the betKey its saved leg gets", betKeyOfBet(hybridBet(h)), saved.betKey);
}

// --- the hero ---
{
  const e = computeExposure([1, 2, 3].map((n) => ticket(n, [leg("MONEYLINE", "Bears ML"), leg("TOTAL", n === 3 ? "Under 50.5" : "Over 44.5", n === 3 ? 50.5 : 44.5)])));
  check("hero: 3 unique of 6 -> Heavy overlap (0.5 < 0.6)", [e.uniqueLegs, e.totalLegs, heavyOverlap(e)], [3, 6, true]);
  check("hero: biggest risk text", biggestRiskText(e), "Bears ML — loses → 3 of 3 tickets die");
  check("hero: slot segments", slotSegments(e).map((g) => [g.label, g.slots]), [["Bears ML · 3", 3], ["Over 44.5 · 2", 2], ["1 leg on 1 ticket each", 1]]);
  check("hero: 4 of 5 is not heavy overlap", heavyOverlap({ uniqueLegs: 4, totalLegs: 5 }), false);
  check("hero: nothing open", [biggestRiskText(computeExposure([])), slotSegments(computeExposure([])), heavyOverlap(computeExposure([]))], [null, [], false]);
}

// --- without a provider the components render nothing (the generator's tests mount them bare) ---
check("ExposureTags bare", renderToStaticMarkup(React.createElement(ExposureTags, { bet: cand("MONEYLINE", "Bears ML") })), "");
check("HeavyIfSentNotice bare", renderToStaticMarkup(React.createElement(HeavyIfSentNotice, { legs: [] })), "");
check("SaveFooter bare", renderToStaticMarkup(React.createElement(SaveFooter)), "");

// --- with a value: the tags, the notice and the footer render ---
// tsx compiles .tsx with the classic JSX transform (no auto-import), so the components need a global React.
(globalThis as unknown as { React: typeof React }).React = React;
{
  const tickets = [ticket(1, [leg("MONEYLINE", "Bears ML")]), ticket(2, [leg("MONEYLINE", "Bears ML")]), ticket(3, [leg("SPREAD", "Packers +3.5", 3.5)])];
  const exposure = computeExposure(tickets);
  const value = {
    enabled: true, data: { ...EMPTY_MY_PARLAYS, tickets, maxNumber: 3 }, now: new Date(0), open: tickets, exposure, nextNumber: 4,
    tagsFor: (b: ExposureBet, own?: string) => legTags(exposure, b, own), refresh: async () => undefined, remove: async () => false, panelOpen: false, setPanelOpen: () => undefined,
  };
  const inCtx = (el: React.ReactElement) => renderToStaticMarkup(React.createElement(MyParlaysContext.Provider, { value }, el));
  const html = inCtx(React.createElement(ExposureTags, { bet: cand("MONEYLINE", "Bears ML") }));
  check("tags render ×2 and the hedge", [html.includes(">×2<"), html.includes("↔ #3 Packers +3.5")], [true, true]);
  check("notice renders", inCtx(React.createElement(HeavyIfSentNotice, { legs: [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }] })).includes("would be on 3 of 4 tickets"), true);
  check("footer renders the next number", inCtx(React.createElement(SaveFooter)).includes("ticket #4"), true);
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
