// Proof for exposure-ui.ts (My Parlays' tags, notice, header and ticket words) and that the tag components are inert
// without a provider. Pure: no DB.
// Run with:
//   npx tsx src/lib/parlay/exposure-ui-acceptance-test.ts
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { computeExposure, boardBet, betKeyOfBet, legTags, type ExposureBet } from "@/lib/parlay/exposure";
import { countTone, mostRidingOn, MAX_BAR_LEGS, heavyIfSent, heavyOn, heavyOverlap, slotSegments, hybridBet, saveFooterText, tagViews, ticketPriceText, ticketStateText } from "@/lib/parlay/exposure-ui";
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
  check("Bears ML: ×3 amber, ONE muted hedge chip (no line, no number, no middle)", ml.map((v) => [v.kind, v.text, v.tone]), [
    ["COUNT", "×3", "amber"],
    ["HEDGE", "↔ Hedged on 1", "muted"],
  ]);
  check("the hedge chip targets the game and the parlay on the other side", ml[1].hedge, { gameId: "nfl1", ticketIds: ["t5"] });
  const sp = tagViews(legTags(e, cand("SPREAD", "Bears -2.5", -2.5)), e.openTickets);
  check("Bears -2.5: ×1 grey, hedge chip, Stacked purple", sp.map((v) => [v.kind, v.tone]), [["COUNT", "grey"], ["HEDGE", "muted"], ["STACKED", "purple"]]);
  // The prod case: five opposing bets on five parlays, two of them on one parlay -> one chip, N = distinct parlays.
  const many = computeExposure([
    ticket(1, [leg("SPREAD", "Packers +5.5", 5.5)]),
    ticket(2, [leg("SPREAD", "Packers +5.5", 5.5)]),
    ticket(7, [leg("SPREAD", "Packers +7", 7), leg("MONEYLINE", "Packers ML")]),
    ticket(9, [leg("SPREAD", "Packers +5.5", 5.5)]),
  ]);
  const chips = tagViews(legTags(many, cand("SPREAD", "Bears -5.5", -5.5)), many.openTickets).filter((v) => v.kind === "HEDGE");
  check("many opposing bets: exactly one chip, Hedged on 4 (#7's two count once)", chips.map((v) => v.text), ["↔ Hedged on 4"]);
  const fresh = tagViews(legTags(e, cand("TOTAL", "Over 44.5", 44.5)), e.openTickets);
  check("an unrelated bet: New green", fresh.map((v) => [v.kind, v.text, v.tone]), [["NEW", "New", "green"]]);
  check("no open parlays: no tags at all (not even New)", tagViews(legTags(computeExposure([]), cand("TOTAL", "Over 44.5", 44.5)), 0), []);
  check("the ×N title lists the parlays", ml[0].title, "On parlays #1, #2, #3 (3 of your 5 open)");
  check("no tag says ticket", [...ml, ...sp, ...fresh].some((v) => /ticket/i.test(v.title + v.text)), false);
}

// --- the notice: more than half of the tickets after sending ---
{
  const six = [1, 2, 3, 4, 5, 6].map((n) => ticket(n, n === 6 ? [leg("TOTAL", "Over 44.5", 44.5)] : [leg("MONEYLINE", "Bears ML")]));
  const e = computeExposure(six);
  check("Bears ML on 5 of 6: sending makes 6 of 7", heavyIfSent(e, [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }, { bet: cand("TOTAL", "Under 41.5", 41.5), label: "Under 41.5" }]), "If you send this, Bears ML would be on 6 of 7 parlays.");
  const two = computeExposure([ticket(1, [leg("MONEYLINE", "Bears ML")]), ticket(2, [leg("TOTAL", "Over 44.5", 44.5)]), ticket(3, [leg("TOTAL", "Over 41.5", 41.5)]), ticket(4, [leg("TOTAL", "Under 50.5", 50.5)])]);
  check("1 of 4 -> 2 of 5: not more than half, no notice", heavyIfSent(two, [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }]), null);
  check("no parlays yet: no notice on the first parlay", heavyIfSent(computeExposure([]), [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }]), null);
  check("1 of 1 -> 2 of 2: notice", heavyIfSent(computeExposure([ticket(1, [leg("MONEYLINE", "Bears ML")])]), [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }]), "If you send this, Bears ML would be on 2 of 2 parlays.");
  check("Bears -2.5 counts toward Bears spread at -3.5 (same exposure key)", heavyIfSent(computeExposure([ticket(1, [leg("SPREAD", "Bears -3.5", -3.5)])]), [{ bet: cand("SPREAD", "Bears -2.5", -2.5), label: "Bears -2.5" }]), "If you send this, Bears -2.5 would be on 2 of 2 parlays.");
}

// --- header ---
check("heavy on: 2 of 3", heavyOn(computeExposure([ticket(1, [leg("MONEYLINE", "Bears ML")]), ticket(2, [leg("MONEYLINE", "Bears ML")]), ticket(3, [leg("TOTAL", "Over 44.5", 44.5)])])), "Bears ML");
check("not heavy: 2 of 4", heavyOn(computeExposure([1, 2, 3, 4].map((n) => ticket(n, [leg(n <= 2 ? "MONEYLINE" : "TOTAL", n <= 2 ? "Bears ML" : "Over 4" + n + ".5", n <= 2 ? null : 40 + n + 0.5)])))), null);
check("heavy on: a tie names how many, not one of them", heavyOn(computeExposure([ticket(1, [leg("MONEYLINE", "Bears ML"), leg("TOTAL", "Over 44.5", 44.5)]), ticket(2, [leg("MONEYLINE", "Bears ML"), leg("TOTAL", "Over 44.5", 44.5)]), ticket(3, [leg("SPREAD", "Bears -3.5", -3.5)])])), "2 legs");
check("one parlay alone is not heavy", heavyOn(computeExposure([ticket(1, [leg("MONEYLINE", "Bears ML")])])), null);
check("footer text", saveFooterText(7), "Sending saves this as parlay #7 in My Parlays.");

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
  check("hero: most riding on", mostRidingOn(e), { name: "Bears ML", title: "Bears ML", sub: "3 of 3 parlays would lose", tied: [] });
  check("hero: slot segments", slotSegments(e).map((g) => [g.label, g.slots]), [["Bears ML · 3", 3], ["Over 44.5 · 2", 2], ["1 leg on 1 parlay each", 1]]);
  check("hero: 4 of 5 is not heavy overlap", heavyOverlap({ uniqueLegs: 4, totalLegs: 5 }), false);
  check("hero: nothing open", [mostRidingOn(computeExposure([])), slotSegments(computeExposure([])), heavyOverlap(computeExposure([]))], [null, [], false]);
}

// --- one counting rule: Most riding on is always in the bar; the bar's slots sum to totalLegs ---
// Legs on their own games, so the earlier-game tie-break and the alphabet disagree (the prod bug: "Minnesota +8.5",
// the earliest game, was Biggest risk at 2 of 3 while the bar - sorted by label, capped at 5 - left it out).
const gameAt = (n: number) => ({ eventId: "g" + n, leagueName: "NBA", homeTeam: "Home " + n, awayTeam: "Away " + n, gameTime: `2099-01-01T${String(10 + n).padStart(2, "0")}:00:00.000Z` });
const legOn = (n: number, detail: string): TicketLeg => ({ ...leg("SPREAD", detail, Number(detail.split(" ").pop())), ...gameAt(n) });
function inBar(e: ReturnType<typeof computeExposure>) {
  const keys = new Set(slotSegments(e).map((g) => g.key));
  const r = e.biggestRisk;
  // On 1 parlay only, a leg is inside the grey "on 1 parlay each" segment.
  return !r || r.count < 2 || (r.kind === "ONE" ? keys.has(r.key) : r.legs.every((l) => keys.has(l.key)));
}
const slotsSum = (e: ReturnType<typeof computeExposure>) => slotSegments(e).reduce((s, g) => s + g.slots, 0);
{
  const names = ["Minnesota +8.5", "Atlanta -2.5", "Boston -4.5", "Celtics +3.5", "Denver -1.5", "Lakers +6.5"];
  // Every one on #1 and #2, plus a single on #3: six legs tied at 2 of 3.
  const t = [ticket(1, names.map((d, i) => legOn(i, d))), ticket(2, names.map((d, i) => legOn(i, d))), ticket(3, [legOn(9, "Utah +9.5")])];
  const e = computeExposure(t);
  check("prod case: a 6-way tie, not one leg", mostRidingOn(e)?.name, "6 legs tied");
  check("prod case: tie subline", mostRidingOn(e)?.sub, "each on 2 of 3 parlays");
  check("prod case: every tied leg is in the bar (past MAX_BAR_LEGS)", [inBar(e), slotSegments(e).filter((g) => g.key).length > MAX_BAR_LEGS], [true, true]);
  check("prod case: Minnesota +8.5 is in the legend", slotSegments(e).some((g) => g.label === "Minnesota +8.5 · 2"), true);
  check("prod case: slots sum to totalLegs", [slotsSum(e), e.totalLegs], [13, 13]);
  // One more ticket with Minnesota: it alone is on the most, and first in the bar.
  const e2 = computeExposure([...t, ticket(4, [legOn(0, "Minnesota +8.5")])]);
  check("one on top: Minnesota +8.5, first segment", [mostRidingOn(e2)?.name, slotSegments(e2)[0].label], ["Minnesota +8.5", "Minnesota +8.5 · 3"]);
}
{
  // Many shapes: the top is always in the bar, and the slots always sum to totalLegs.
  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
  let ok = 0;
  const bad: string[] = [];
  for (let run = 0; run < 300; run++) {
    const tickets = Array.from({ length: 1 + rnd(7) }, (_, ti) => {
      const used = new Set<number>();
      const legs: TicketLeg[] = [];
      for (let k = 0; k < 1 + rnd(8); k++) {
        const g = rnd(12);
        if (used.has(g)) continue;
        used.add(g);
        legs.push(legOn(g, ["Zeta", "Alpha", "Mid", "Beta"][g % 4] + " " + g + " +" + (g + 0.5)));
      }
      return ticket(ti + 1, legs);
    });
    const e = computeExposure(tickets);
    if (inBar(e) && slotsSum(e) === e.totalLegs) ok++;
    else bad.push(String(run));
  }
  check("300 shapes: top in the bar and slots = totalLegs", [ok, bad.slice(0, 5)], [300, []]);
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
    tagsFor: (b: ExposureBet, own?: string) => legTags(exposure, b, own), refresh: async () => undefined, remove: async () => false, clearAll: async () => false, panelOpen: false, setPanelOpen: () => undefined, hedgeFocus: null, openHedges: () => undefined,
  };
  const inCtx = (el: React.ReactElement) => renderToStaticMarkup(React.createElement(MyParlaysContext.Provider, { value }, el));
  const html = inCtx(React.createElement(ExposureTags, { bet: cand("MONEYLINE", "Bears ML") }));
  check("tags render ×2 and the hedge chip (a button), no line on it", [html.includes(">×2<"), html.includes("↔ Hedged on 1"), html.includes("<button"), html.includes("Packers +3.5")], [true, true, true, false]);
  check("notice renders", inCtx(React.createElement(HeavyIfSentNotice, { legs: [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }] })).includes("would be on 3 of 4 parlays"), true);
  check("footer renders the next number", inCtx(React.createElement(SaveFooter)).includes("parlay #4"), true);
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
