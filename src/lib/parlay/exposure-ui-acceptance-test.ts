// Proof for exposure-ui.ts (My Parlays' tags, notice, header and ticket words) and that the tag components are inert
// without a provider. Pure: no DB.
// Run with:
//   npx tsx src/lib/parlay/exposure-ui-acceptance-test.ts
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { computeExposure, boardBet, betKeyOfBet, legTags, type ExposureBet } from "@/lib/parlay/exposure";
import { mostRidingOn, MAX_BAR_LEGS, heavyIfSent, heavyOn, heavyOverlap, slotSegments, hybridBet, saveFooterText, tagViews, ticketPriceText, ticketStateText } from "@/lib/parlay/exposure-ui";
import { BADGE_LEGEND, BAR_RESULT_TEXT, BAR_ROWS_SHOWN, LEGEND_ORDER, LEGEND_SAMPLE, SUMMARY_MIN_PARLAYS, TODAY_ROLLOVER_HOUR, exposureBars, parlaySummary, summaryText, todayParlays, todaysTickets } from "@/lib/parlay/exposure-ui";
import { hybridTicketLeg, type Ticket, type TicketLeg } from "@/lib/parlay/my-parlays";
import { BadgeLegend, ExposureBars, ExposureTags, HeavyIfSentNotice, ParlaySummary, SaveFooter } from "@/components/parlay/exposure-tags";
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

// --- badges ---
{
  const e = computeExposure([1, 2, 3].map((n) => ticket(n, [leg("MONEYLINE", "Bears ML")])).concat([ticket(5, [leg("SPREAD", "Packers +3.5", 3.5)]), ticket(6, [leg("SPREAD", "Bears -3.5", -3.5)])]));
  const view = (b: ExposureBet, own?: string, oneSide = false) => tagViews(legTags(e, b, own), e.openTickets, oneSide);
  const ml = view(cand("MONEYLINE", "Bears ML"));
  check("Bears ML: the Bears side on 4 of 5 (ML and spread), hedged (Packers +3.5 wins every way it loses)", ml.map((v) => [v.kind, v.text]), [
    ["SIDE", "Bears 4/5"],
    ["HEDGED", "Hedged 1/5"],
  ]);
  check("the hedged badge targets the game and the parlay it counts", ml[1].hedge, { gameId: "nfl1", ticketIds: ["t5"] });
  check("the side badge's title names the side and its parlays", ml[0].title, "Chicago Bears: on #1, #2, #3 and #6 — 4 of your 5 parlays, in any market");
  const exact = view(cand("SPREAD", "Bears -3.5", -3.5));
  check("Bears -3.5 vs Packers +3.5: Hedged, never also Partial", exact.map((v) => [v.kind, v.text]), [["SIDE", "Bears 4/5"], ["HEDGED", "Hedged 1/5"]]);
  // The prod shape: Packers +5.5 on #1, #2, #9 (hedges), #7 holds +4.5 and the ML (both partial against -5.5).
  const many = computeExposure([
    ticket(1, [leg("SPREAD", "Packers +5.5", 5.5)]),
    ticket(2, [leg("SPREAD", "Packers +5.5", 5.5)]),
    ticket(7, [leg("SPREAD", "Packers +4.5", 4.5), leg("MONEYLINE", "Packers ML")]),
    ticket(9, [leg("SPREAD", "Packers +5.5", 5.5)]),
  ]);
  const chips = tagViews(legTags(many, cand("SPREAD", "Bears -5.5", -5.5)), many.openTickets);
  check("many opposing bets: Hedged 3/4 and Partial coverage 1/4 (#7's two count once); no side badge (0 Bears); New", chips.map((v) => v.text), ["Hedged 3/4", "Partial coverage 1/4", "New"]);
  // A game total no parlay has: no side badge, New. Every parlay holds a side on this game, so each partially
  // covers it (a total against a side); the badge lights those parlays (no Hedges entry for this pair alone).
  const fresh = view(cand("TOTAL", "Over 44.5", 44.5));
  check("a game total no other parlay has: no side badge; Partial coverage 5/5 (the game's sides); New", fresh.map((v) => [v.kind, v.text]), [["PARTIAL", "Partial coverage 5/5"], ["NEW", "New"]]);
  check("its partial badge targets the game and the five parlays", [fresh[0].hedge?.gameId, fresh[0].hedge?.ticketIds.slice().sort()], ["nfl1", ["t1", "t2", "t3", "t5", "t6"]]);
  // Bears ML against an Over in another parlay; the Over leg against Bears ML in another parlay.
  const ou = computeExposure([ticket(1, [leg("TOTAL", "Over 44.5", 44.5)]), ticket(2, [leg("MONEYLINE", "Bears ML")])]);
  check("Bears ML + Over in another parlay: Partial coverage", tagViews(legTags(ou, cand("MONEYLINE", "Bears ML"), "t2"), ou.openTickets).map((v) => v.text), ["Partial coverage 1/1"]);
  check("Over leg + Bears ML in another parlay: Partial coverage", tagViews(legTags(ou, cand("TOTAL", "Over 44.5", 44.5), "t1"), ou.openTickets).map((v) => v.text), ["Partial coverage 1/1"]);
  check("the legend's Partial line", BADGE_LEGEND.PARTIAL, "Other parlays cover some of the ways this leg loses, not all of them");
  check("order: side, Hedged, Partial, Heavy on one side, New", tagViews({ ...legTags(e, cand("MONEYLINE", "Bears ML")), hedgedOn: 1, hedgeTicketIds: ["t6"], partialOn: 1, partialTicketIds: ["t5"], isNew: true }, 5, true).map((v) => v.kind), ["SIDE", "HEDGED", "PARTIAL", "ONE_SIDE", "NEW"]);
  check("Heavy on one side: no count", view(cand("MONEYLINE", "Bears ML"), undefined, true).find((v) => v.kind === "ONE_SIDE")?.text, "Heavy on one side");
  check("no open parlays: nothing compares (not even New)", tagViews(legTags(computeExposure([]), cand("TOTAL", "Over 44.5", 44.5)), 0), []);
  check("no open parlays: Heavy on one side still shows (it is this parlay's own legs)", tagViews(legTags(computeExposure([]), cand("MONEYLINE", "Bears ML")), 0, true).map((v) => v.kind), ["ONE_SIDE"]);
  // My Parlays: a ticket's own leg. N is the OTHER parlays; its own never counts.
  const own = view(cand("SPREAD", "Bears -3.5", -3.5), "t6");
  check("a ticket's own leg: N = 4 other parlays, its own parlay not in the side count", own.map((v) => v.text), ["Bears 3/4", "Hedged 1/4"]);
  const alone = computeExposure([ticket(1, [leg("MONEYLINE", "Bears ML")])]);
  check("the only open parlay's own leg: N = 0, no count badges at all", tagViews(legTags(alone, cand("MONEYLINE", "Bears ML"), "t1"), 1).map((v) => v.text), []);
  const all = [ml, exact, chips, fresh, own].flat();
  check("never a zero count", all.some((v) => /(^| )0\/|\/0\b/.test(v.text)), false);
  check("the old chips are gone: no ×N, Hedged on N, or Stacked", all.some((v) => /×|Hedged on|Stacked/.test(v.text)), false);
  check("no badge says ticket", all.some((v) => /ticket/i.test(v.title + v.text)), false);
}

// --- the legend's words: exactly the spec's ---
check("legend rows, in order", LEGEND_ORDER.map((k) => [LEGEND_SAMPLE[k], BADGE_LEGEND[k]]), [
  ["Pistons 4/9", "Other parlays with a bet on this side, in any market"],
  ["Hedged 3/9", "The opposite side of this game is in other parlays, offsetting this leg"],
  ["Partial coverage 1/9", "Other parlays cover some of the ways this leg loses, not all of them"],
  ["Heavy on one side", "Two bets on the same side of this game in this parlay (e.g., Cubs ML and Cubs −1.5), so they win or lose together"],
  ["New", "You haven't used this pick yet"],
]);

// --- the summary paragraph: today's parlays, every heavy leg ---
const NBA = (id: string, away: string, home: string, at: string) => ({ eventId: id, leagueName: "NBA", homeTeam: home, awayTeam: away, gameTime: `2099-01-01T${at}:00.000Z` });
const CEL = NBA("bos-nyk", "Boston Celtics", "New York Knicks", "00:00");
const DET = NBA("chi-det", "Chicago Bulls", "Detroit Pistons", "00:30");
const LAL = NBA("lal-den", "Los Angeles Lakers", "Denver Nuggets", "02:00");
const MIA = NBA("mia-orl", "Miami Heat", "Orlando Magic", "01:00");
const TEN = { eventId: "ten-hou", leagueName: "NFL", homeTeam: "Houston Texans", awayTeam: "Tennessee Titans", gameTime: "2099-01-02T18:00:00.000Z" };
const on = (g: typeof CEL, betType: string, detail: string, line: number | null = null): TicketLeg => ({ ...leg(betType, detail, line), ...g });
const asBet = (l: TicketLeg): ExposureBet => ({ ...l });
const card = (ls: TicketLeg[]) => ls.map((l) => ({ bet: asBet(l), label: l.betDetail! }));
// Every ticket open (so every ticket is today's), no grades.
const allOpen = (tickets: Ticket[]) => todayParlays(tickets, tickets, { pickStatuses: {} }, new Date("2099-01-01T12:00:00.000Z"));
const summaryOf = (tickets: Ticket[], ls: TicketLeg[]) => {
  const s = parlaySummary(allOpen(tickets), computeExposure(tickets), card(ls));
  return s && summaryText(s);
};
{
  // 9 parlays. Celtics ML on 6 (heavy), Pistons ML and Titans +4.5 on 4 each (watch: 44%).
  const tickets = Array.from({ length: 9 }, (_, i) => {
    const n = i + 1;
    const ls: TicketLeg[] = [];
    if (n <= 6) ls.push(on(CEL, "MONEYLINE", "Celtics ML"));
    if (n <= 4) ls.push(on(DET, "MONEYLINE", "Pistons ML"));
    if (n >= 5 && n <= 8) ls.push(on(TEN, "SPREAD", "Titans +4.5", 4.5));
    if (n === 9) ls.push(on(DET, "MONEYLINE", "Bulls ML"), on(LAL, "SPREAD", "Nuggets -3.5", -3.5), on(LAL, "TOTAL", "Under 220.5", 220.5), on(MIA, "MONEYLINE", "Magic ML"));
    return ticket(n, ls);
  });
  const legs = [on(CEL, "MONEYLINE", "Celtics ML"), on(TEN, "SPREAD", "Titans +4.5", 4.5), on(DET, "MONEYLINE", "Pistons ML"), on(LAL, "MONEYLINE", "Lakers ML"), on(LAL, "TOTAL", "Over 220.5", 220.5), on(MIA, "MONEYLINE", "Heat ML")];
  check("9 parlays: the heavy leg named, the watch legs counted, hedges, every unhedged heavy-or-watch card leg", summaryOf(tickets, legs), "You have 9 parlays today, all still open. Heavy on Celtics ML (6 of 9). 2 more to watch. 3 legs are hedged and 1 has partial coverage. Heavy with no hedge: Celtics ML and Titans +4.5.");
  const e = computeExposure(tickets);
  check("its bold parts", parlaySummary(allOpen(tickets), e, card(legs))!.flat().filter((p) => p.bold).map((p) => p.text), ["9 parlays", "Celtics ML (6 of 9)", "2 more", "3 legs", "1", "Celtics ML", "Titans +4.5"]);
  check("Heavy with no hedge names every one, never 'and N more'", summaryOf(tickets, [legs[0], legs[1], on(CEL, "SPREAD", "Celtics -6.5", -6.5)])!.split(". ").pop(), "Heavy with no hedge: Celtics ML, Celtics -6.5 and Titans +4.5.");
}
{
  // The prod case: Stanford +1.5 on 3 of 3, Alabama ML on 2 of 3 - Alabama was never named before.
  const STAN = { eventId: "stan", leagueName: "NCAAF", homeTeam: "Stanford Cardinal", awayTeam: "Cal Golden Bears", gameTime: "2099-01-01T20:00:00.000Z" };
  const BAMA = { eventId: "bama", leagueName: "NCAAB", homeTeam: "Iowa Hawkeyes", awayTeam: "Alabama Crimson Tide", gameTime: "2099-01-01T19:00:00.000Z" };
  const st = () => on(STAN, "SPREAD", "Stanford +1.5", 1.5);
  const al = () => on(BAMA, "MONEYLINE", "Alabama Crimson Tide ML");
  const three = [ticket(1, [st(), al()]), ticket(2, [st(), al()]), ticket(3, [st(), on(CEL, "MONEYLINE", "Celtics ML")])];
  check("every heavy leg is named: Stanford and Alabama", summaryOf(three, [st()]), "You have 3 parlays today, all still open. Heavy on Stanford +1.5 (3 of 3) and Alabama Crimson Tide ML (2 of 3). Heavy with no hedge: Stanford +1.5.");
  const four = [...three, ticket(4, [al(), on(DET, "MONEYLINE", "Pistons ML")])];
  check("a tie on parlays: the earlier game first (ranked)", summaryOf(four, [])!.split(". ")[1], "Heavy on Alabama Crimson Tide ML (3 of 4) and Stanford +1.5 (3 of 4).");

  // Today's parlays: sent this betting day (ET, 4 AM rollover) or still open. 2:30 AM ET on Dec 22 is still Dec 21.
  const now = new Date("2026-12-22T08:00:00.000Z"); // 3:00 AM ET Dec 22: betting day Dec 21
  const sent = (n: number, at: string, legs: TicketLeg[]): Ticket => ({ ...ticket(n, legs), sentAt: at });
  const lostAl = () => ({ ...al(), pickId: "p-al" });
  const pending = () => ({ ...st(), pickId: "p-st" });
  const old = sent(1, "2026-12-20T17:00:00.000Z", [pending(), lostAl()]); // yesterday, settled: out
  const carried = sent(2, "2026-12-20T23:54:00.000Z", [pending()]); // yesterday, still open: in
  const day = [3, 4, 5, 6].map((n) => sent(n, `2026-12-21T1${n}:00:00.000Z`, [pending(), lostAl()])); // today, lost: in
  const late = sent(7, "2026-12-22T07:30:00.000Z", [pending(), on(CEL, "MONEYLINE", "Celtics ML")]); // 2:30 AM ET: in
  const tickets = [old, carried, ...day, late];
  const open = [carried, late];
  check("today's tickets: today's (lost ones too), a late-night one, and an older one still open", todaysTickets(tickets, open, now).map((t) => t.number), [2, 3, 4, 5, 6, 7]);
  check("the rollover hour is 4 AM ET", TODAY_ROLLOVER_HOUR, 4);
  const src = { pickStatuses: { "p-al": "LOSS", "p-st": "PENDING" } };
  const today = todayParlays(tickets, open, src, now);
  check("counts: 6 today, 2 open", [today.total, today.open], [6, 2]);
  const sum = parlaySummary(today, computeExposure(open), [])!;
  check("lost parlays keep counting", summaryText(sum), "You have 6 parlays today, 2 still open. Heavy on Stanford +1.5 (6 of 6) and Alabama Crimson Tide ML (4 of 6).");
  const { bars } = exposureBars(today);
  check("bars: legs on 2+ of today's parlays, sized by share, toned, with a decided result", bars.map((r) => [r.label, r.text, r.pct, r.tone, r.result]), [
    ["Stanford +1.5", "6 of 6", 100, "HEAVY", null],
    ["Alabama Crimson Tide ML", "4 of 6", 67, "HEAVY", "LOSS"],
  ]);
  check("a result shows once every line agrees; mixed is none", [BAR_RESULT_TEXT.LOSS, BAR_RESULT_TEXT.WIN, BAR_RESULT_TEXT.PUSH], ["Lost", "Won", "Push"]);
  const mixed = todayParlays([sent(1, "2026-12-21T15:00:00.000Z", [{ ...al(), pickId: "a" }]), sent(2, "2026-12-21T16:00:00.000Z", [{ ...al(), pickId: "b" }])], [], { pickStatuses: { a: "LOSS", b: "WIN" } }, now);
  check("two legs of one key, one lost and one won: no result", Object.values(mixed.results), [null]);
  const none = parlaySummary(todayParlays(day, [], src, now), computeExposure([]), [])!;
  check("every parlay settled: none still open", summaryText(none).split(". ")[0], "You have 4 parlays today, none still open");
}
{
  const ml = (g: typeof CEL, d: string) => on(g, "MONEYLINE", d);
  check("under 2 of today's parlays: no summary", [parlaySummary(allOpen([]), computeExposure([]), []), parlaySummary(allOpen([ticket(1, [ml(CEL, "Celtics ML")])]), computeExposure([]), [])], [null, null]);
  check("SUMMARY_MIN_PARLAYS is 2", SUMMARY_MIN_PARLAYS, 2);
  check("2 parlays, nothing on both: one sentence", summaryOf([ticket(1, [ml(CEL, "Celtics ML")]), ticket(2, [ml(DET, "Pistons ML")])], []), "You have 2 parlays today, all still open.");
  const five = (legsFor: (n: number) => TicketLeg[]) => [1, 2, 3, 4, 5].map((n) => ticket(n, legsFor(n)));
  check("watch only (2 of 5 each): counted, not named", summaryOf(five((n) => (n <= 2 ? [ml(CEL, "Celtics ML")] : n <= 4 ? [ml(DET, "Pistons ML")] : [ml(MIA, "Heat ML")])), []), "You have 5 parlays today, all still open. 2 legs to watch.");
  check("one total at different lines is one leg, named at every line", summaryOf(five((n) => (n <= 3 ? [on(CEL, "TOTAL", "Over 215.5", 215.5 + (n === 3 ? 1 : 0))] : [ml(DET, "Pistons ML")])), []), "You have 5 parlays today, all still open. Heavy on Over 215.5 / 216.5 (3 of 5). 1 more to watch.");
  check("a prop on most parlays is a heavy leg too", summaryOf(five((n) => (n <= 4 ? [on(CEL, "PLAYER_PROP", "Jayson Tatum over 26.5 points", 26.5)] : [ml(DET, "Pistons ML")])), []), "You have 5 parlays today, all still open. Heavy on Jayson Tatum over 26.5 points (4 of 5).");
  // Hedge sentence wording: Bulls ML on #1, #2 (hedges Pistons ML); Nuggets -3.5 on #3 (partial against Lakers ML).
  const hedgeTickets = [ticket(1, [ml(DET, "Bulls ML"), on(MIA, "MONEYLINE", "Magic ML")]), ticket(2, [ml(DET, "Bulls ML")]), ticket(3, [on(LAL, "SPREAD", "Nuggets -3.5", -3.5), on(CEL, "SPREAD", "Knicks -2.5", -2.5)])];
  const third = (ls: TicketLeg[]) => summaryOf(hedgeTickets, ls)!.replace(/^You have 3 parlays today, all still open\. Heavy on Bulls ML \(2 of 3\)\.\s?/, "");
  check("1 hedged only: singular", third([ml(DET, "Pistons ML")]), "1 leg is hedged.");
  check("2 hedged only: plural", third([ml(DET, "Pistons ML"), ml(MIA, "Heat ML")]), "2 legs are hedged.");
  check("1 partial only", third([ml(LAL, "Lakers ML")]), "1 leg has partial coverage.");
  check("2 partial only", third([ml(LAL, "Lakers ML"), ml(CEL, "Celtics ML")]), "2 legs have partial coverage.");
  check("1 and 1", third([ml(DET, "Pistons ML"), ml(LAL, "Lakers ML")]), "1 leg is hedged and 1 has partial coverage.");
  check("2 and 2", third([ml(DET, "Pistons ML"), ml(MIA, "Heat ML"), ml(LAL, "Lakers ML"), ml(CEL, "Celtics ML")]), "2 legs are hedged and 2 have partial coverage.");
  check("1 and 1: bold parts", parlaySummary(allOpen(hedgeTickets), computeExposure(hedgeTickets), card([ml(DET, "Pistons ML"), ml(LAL, "Lakers ML")]))!.flat().filter((p) => p.bold).map((p) => p.text), ["3 parlays", "Bulls ML (2 of 3)", "1 leg", "1"]);
  check("nothing hedged: no hedge sentence", third([on(TEN, "MONEYLINE", "Titans ML")]), "");
  // Hedges are against OPEN parlays only: a settled parlay's Bulls ML hedges nothing.
  const settledHedge = parlaySummary(allOpen(hedgeTickets), computeExposure([hedgeTickets[2]]), card([ml(DET, "Pistons ML")]))!;
  check("a hedge on a settled parlay doesn't count", summaryText(settledHedge).includes("hedged"), false);
  // Team lines go under the bars: Celtics ML on #1, #2 and Celtics -4.5 on #3 -> Celtics (ML + spread) on 3 of 4.
  const team = [ticket(1, [ml(CEL, "Celtics ML")]), ticket(2, [ml(CEL, "Celtics ML")]), ticket(3, [on(CEL, "SPREAD", "Celtics -4.5", -4.5)]), ticket(4, [ml(DET, "Pistons ML")])];
  const tb = exposureBars(allOpen(team));
  check("bars: only legs on 2+ parlays; the Team line under them", [tb.bars.map((r) => [r.label, r.tone]), tb.teamLines], [[["Celtics ML", "WATCH"]], ["Boston Celtics (ML + spread) is on 3 of 4 parlays."]]);
  check("BAR_ROWS_SHOWN is 10", BAR_ROWS_SHOWN, 10);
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
check("ParlaySummary bare", renderToStaticMarkup(React.createElement(ParlaySummary, { legs: [] })), "");
check("BadgeLegend bare", renderToStaticMarkup(React.createElement(BadgeLegend)), "");
check("HeavyIfSentNotice bare", renderToStaticMarkup(React.createElement(HeavyIfSentNotice, { legs: [] })), "");
check("SaveFooter bare", renderToStaticMarkup(React.createElement(SaveFooter)), "");

// --- with a value: the tags, the notice and the footer render ---
// tsx compiles .tsx with the classic JSX transform (no auto-import), so the components need a global React.
(globalThis as unknown as { React: typeof React }).React = React;
{
  const tickets = [ticket(1, [leg("MONEYLINE", "Bears ML")]), ticket(2, [leg("MONEYLINE", "Bears ML")]), ticket(3, [leg("SPREAD", "Packers -3.5", -3.5)])];
  const exposure = computeExposure(tickets);
  const value = {
    enabled: true, data: { ...EMPTY_MY_PARLAYS, tickets, maxNumber: 3 }, now: new Date(0), open: tickets, exposure, today: allOpen(tickets), nextNumber: 4,
    tagsFor: (b: ExposureBet, own?: string) => legTags(exposure, b, own), refresh: async () => undefined, remove: async () => false, clearAll: async () => false, panelOpen: false, setPanelOpen: () => undefined, hedgeFocus: null, openHedges: () => undefined,
  };
  const inCtx = (el: React.ReactElement) => renderToStaticMarkup(React.createElement(MyParlaysContext.Provider, { value }, el));
  const html = inCtx(React.createElement(ExposureTags, { bet: cand("MONEYLINE", "Bears ML") }));
  check("tags render the side count and the partial coverage badge (a button), no line on it", [html.includes("Bears 2/3"), html.includes("Partial coverage 1/3"), html.includes("<button"), html.includes("Packers -3.5")], [true, true, true, false]);
  check("the old chips never render", [html.includes("×"), html.includes("Hedged on"), html.includes("Stacked")], [false, false, false]);
  check("the spec's colors: side count and partial coverage (unchanged)", [html.includes("bg-[#eef0f5] text-[#475066]"), html.includes("border-[#9bd5e2] bg-[#e0f4f8] text-[#0b6b82]")], [true, true]);
  const withSibling = inCtx(React.createElement(ExposureTags, { bet: cand("MONEYLINE", "Bears ML"), siblings: [cand("SPREAD", "Bears -1.5", -1.5)] }));
  check("Heavy on one side renders with a same-side sibling, in purple", [withSibling.includes("Heavy on one side"), withSibling.includes("border-[#cfbdf5] bg-[#efe8fd] text-[#6d3fd1]")], [true, true]);
  const fresh = inCtx(React.createElement(ExposureTags, { bet: cand("TOTAL", "Over 44.5", 44.5) }));
  check("New renders pink", fresh.includes("bg-[#fde7f2] text-[#b4236b]") && fresh.includes(">New<"), true);
  const sum = inCtx(React.createElement(ParlaySummary, { legs: [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }] }));
  check("the summary renders with 3 parlays: label, bold count", [sum.includes("data-parlay-summary"), sum.includes("Parlay summary"), /<strong[^>]*>3 parlays<\/strong>/.test(sum), sum.replace(/<[^>]+>/g, "").includes("You have 3 parlays today, all still open. Heavy on Bears ML (2 of 3). 1 leg has partial coverage.")], [true, true, true, true]);
  check("the summary's Expand starts closed: no bars until pressed", [sum.includes("data-summary-expand"), sum.includes('aria-expanded="false"'), sum.includes(">Expand</button>"), sum.includes("data-exposure-bars")], [true, true, true, false]);
  const barsHtml = renderToStaticMarkup(React.createElement(ExposureBars, { today: allOpen(tickets), onOpenPanel: () => undefined }));
  check("the bars render a row per leg on 2+ parlays, the legend line and Open full My Parlays", [barsHtml.includes("Bears ML"), barsHtml.includes("2 of 3"), barsHtml.includes('data-bar-tone="HEAVY"'), barsHtml.includes("width:67%"), barsHtml.includes("Red: on more than half"), barsHtml.includes(">Open full My Parlays</button>")], [true, true, true, true, true, true]);
  check("the Legend button renders closed (opens only on a click or tap)", [inCtx(React.createElement(BadgeLegend)).includes(">Legend</button>"), inCtx(React.createElement(BadgeLegend)).includes("data-badge-legend-panel")], [true, false]);
  check("notice renders", inCtx(React.createElement(HeavyIfSentNotice, { legs: [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }] })).includes("would be on 3 of 4 parlays"), true);
  check("footer renders the next number", inCtx(React.createElement(SaveFooter)).includes("parlay #4"), true);
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
