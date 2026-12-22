// Proof for exposure-ui.ts (My Parlays' tags, notice, header and ticket words) and that the tag components are inert
// without a provider. Pure: no DB.
// Run with:
//   npx tsx src/lib/parlay/exposure-ui-acceptance-test.ts
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { computeExposure, boardBet, betKeyOfBet, legTags, type ExposureBet } from "@/lib/parlay/exposure";
import { mostRidingOn, MAX_BAR_LEGS, heavyIfSent, heavyOn, heavyOverlap, slotSegments, hybridBet, saveFooterText, tagViews, ticketPriceText, ticketStateText } from "@/lib/parlay/exposure-ui";
import { BADGE_LEGEND, BAR_ROWS_SHOWN, LEGEND_ORDER, LEGEND_SAMPLE, MOST_USED_SHOWN, SUMMARY_MIN_PARLAYS, TODAY_ROLLOVER_HOUR, eligibleUse, heatFill, heatRatio, logoPickOf, todayParlays, todaysTickets, usedLegs } from "@/lib/parlay/exposure-ui";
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

// --- the Parlay Summary: today's parlays, most used legs, eligible picks used, the bars' colour ---
const NBA = (id: string, away: string, home: string, at: string) => ({ eventId: id, leagueName: "NBA", homeTeam: home, awayTeam: away, gameTime: `2099-01-01T${at}:00.000Z` });
const CEL = NBA("bos-nyk", "Boston Celtics", "New York Knicks", "00:00");
const DET = NBA("chi-det", "Chicago Bulls", "Detroit Pistons", "00:30");
const on = (g: typeof CEL, betType: string, detail: string, line: number | null = null): TicketLeg => ({ ...leg(betType, detail, line), ...g });
// Every ticket open (so every ticket is today's).
const asBet = (l: TicketLeg): ExposureBet => ({ ...l });
const allOpen = (tickets: Ticket[]) => todayParlays(tickets, tickets, new Date("2099-01-01T12:00:00.000Z"));
{
  const STAN = { eventId: "stan", leagueName: "NCAAF", homeTeam: "Stanford Cardinal", awayTeam: "California Golden Bears", gameTime: "2099-01-01T20:00:00.000Z" };
  const BAMA = { eventId: "bama", leagueName: "NCAAB", homeTeam: "Iowa Hawkeyes", awayTeam: "Alabama Crimson Tide", gameTime: "2099-01-01T19:00:00.000Z" };
  const st = () => on(STAN, "SPREAD", "Stanford +1.5", 1.5);
  const al = () => on(BAMA, "MONEYLINE", "Alabama Crimson Tide ML");
  const un = () => on(DET, "TOTAL", "Bulls @ Pistons Under 235.5", 235.5);

  // Today's parlays: sent this betting day (ET, 4 AM rollover) or still open. 2:30 AM ET on Dec 22 is still Dec 21.
  const now = new Date("2026-12-22T08:00:00.000Z"); // 3:00 AM ET Dec 22: betting day Dec 21
  const sent = (n: number, at: string, legs: TicketLeg[]): Ticket => ({ ...ticket(n, legs), sentAt: at });
  const old = sent(1, "2026-12-20T17:00:00.000Z", [st(), al()]); // yesterday, settled: out
  const carried = sent(2, "2026-12-20T23:54:00.000Z", [st()]); // yesterday, still open: in
  const day = [3, 4, 5, 6].map((n) => sent(n, `2026-12-21T1${n}:00:00.000Z`, [st(), al(), ...(n <= 4 ? [un()] : [])])); // today (lost ones too): in
  const late = sent(7, "2026-12-22T07:30:00.000Z", [st(), on(CEL, "MONEYLINE", "Celtics ML")]); // 2:30 AM ET: in
  const tickets = [old, carried, ...day, late];
  const open = [carried, late];
  check("today's tickets: today's (lost ones too), a late-night one, and an older one still open", todaysTickets(tickets, open, now).map((t) => t.number), [2, 3, 4, 5, 6, 7]);
  check("the rollover hour is 4 AM ET", TODAY_ROLLOVER_HOUR, 4);
  const today = todayParlays(tickets, open, now);
  check("tiles: 6 parlays today, 2 still open", [today.total, today.open], [6, 2]);
  const used = usedLegs(today);
  check("used legs: on 2+ of today's parlays, most first, heavy over half", used.map((l) => [l.label, l.count, l.of, l.heavy]), [
    ["Stanford +1.5", 6, 6, true],
    ["Alabama Crimson Tide ML", 4, 6, true],
    ["Bulls @ Pistons Under 235.5", 2, 6, false],
  ]);
  check("chip logos follow the leg tiles: the side's team, both teams for a total", used.map((l) => l.logo.teamGroup), ["HOME", "AWAY", "TOTALS"]);
  check("a prop shows the league mark", logoPickOf(asBet(on(CEL, "PLAYER_PROP", "Jayson Tatum over 26.5 points", 26.5))).teamGroup, "OTHER");
  check("MOST_USED_SHOWN 3, BAR_ROWS_SHOWN 10, shown from 1 parlay", [MOST_USED_SHOWN, BAR_ROWS_SHOWN, SUMMARY_MIN_PARLAYS], [3, 10, 1]);

  // Eligible picks used: distinct legs among the eligible picks that are on today's parlays.
  const pick = (gameId: string, home: string, away: string, betType: string, detail: string, line: number | null) =>
    ({ gameId, leagueName: "NCAAF", homeTeam: home, awayTeam: away, gameTime: STAN.gameTime, betType, period: "FULL_GAME", rawBetDetail: detail, line });
  const eligible = [
    pick("stan", STAN.homeTeam, STAN.awayTeam, "SPREAD", "Stanford +1.5", 1.5),
    pick("stan", STAN.homeTeam, STAN.awayTeam, "SPREAD", "Stanford +2.5", 2.5), // another capper, another line: the same leg
    { ...pick("bama", BAMA.homeTeam, BAMA.awayTeam, "MONEYLINE", "Alabama Crimson Tide ML", null), leagueName: "NCAAB", gameTime: BAMA.gameTime },
    pick("stan", STAN.homeTeam, STAN.awayTeam, "TOTAL", "Over 44.5", 44.5), // not used
  ];
  check("eligible: 2 of 3 legs used (two lines of Stanford are one leg)", eligibleUse(today, eligible), { used: 2, eligible: 3 });
  check("eligible unknown: null", eligibleUse(today, null), null);
  check("nothing eligible: 0 of 0", eligibleUse(today, []), { used: 0, eligible: 0 });

  // The bars' colour.
  check("heat: 2 of 7 is 0, 7 of 7 is 1, halfway is 0.5; with 2 parlays both is 1", [heatRatio(2, 7), heatRatio(7, 7), heatRatio(4.5, 7), heatRatio(2, 2)], [0, 1, 0.5, 1]);
  check("a light leg is green, with no yellow", heatFill(2, 7), "linear-gradient(90deg, #bbf7d0 0%, #22c55e 100%, #22c55e 100%)");
  check("a leg on every parlay ends red, through yellow", heatFill(7, 7), "linear-gradient(90deg, #bbf7d0 0%, #22c55e 15%, #facc15 55%, #dc2626 100%)");
  check("a leg midway ends yellow", heatFill(4.5, 7).endsWith("#facc15 100%)"), true);
}

// --- the notice: more than half of the parlays after sending, counted, never one leg named ---
{
  const txt = (r: ReturnType<typeof heavyIfSent>) => r && r.text;
  const six = [1, 2, 3, 4, 5, 6].map((n) => ticket(n, n === 6 ? [leg("TOTAL", "Over 44.5", 44.5)] : [leg("MONEYLINE", "Bears ML")]));
  const e = computeExposure(six);
  check("one leg: counted, not named", txt(heavyIfSent(e, [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }, { bet: cand("TOTAL", "Under 41.5", 41.5), label: "Under 41.5" }])), "If you send this, 1 leg would be on 6 of 7 parlays.");
  const two = computeExposure([ticket(1, [leg("MONEYLINE", "Bears ML")]), ticket(2, [leg("TOTAL", "Over 44.5", 44.5)]), ticket(3, [leg("TOTAL", "Over 41.5", 41.5)]), ticket(4, [leg("TOTAL", "Under 50.5", 50.5)])]);
  check("1 of 4 -> 2 of 5: not more than half, no notice", heavyIfSent(two, [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }]), null);
  check("no parlays yet: no notice on the first parlay", heavyIfSent(computeExposure([]), [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }]), null);
  check("1 of 1 -> 2 of 2: notice", txt(heavyIfSent(computeExposure([ticket(1, [leg("MONEYLINE", "Bears ML")])]), [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }])), "If you send this, 1 leg would be on 2 of 2 parlays.");
  // The screenshot's case: the card holds a leg at +1, the parlays at +1.5 - one leg (the one counting rule).
  const r = heavyIfSent(computeExposure([ticket(1, [leg("SPREAD", "Bears -3.5", -3.5)])]), [{ bet: cand("SPREAD", "Bears -2.5", -2.5), label: "Bears -2.5" }]);
  check("Bears -2.5 counts toward Bears -3.5 already sent (same leg, another line)", [txt(r), r?.legs.length], ["If you send this, 1 leg would be on 2 of 2 parlays.", 1]);
  // 5 legs each on 3 of 4: "5 legs would be on 4 of 5".
  const names = ["Bears ML", "Over 44.5", "Packers +3.5", "Under 50.5", "Bears -1.5"];
  const legsOf = () => [leg("MONEYLINE", "Bears ML"), leg("TOTAL", "Over 44.5", 44.5), leg("SPREAD", "Packers +3.5", 3.5), leg("TOTAL", "Under 50.5", 50.5), leg("SPREAD", "Bears -1.5", -1.5)];
  const four = computeExposure([1, 2, 3].map((n) => ticket(n, legsOf())).concat([ticket(4, [leg("MONEYLINE", "Packers ML")])]));
  const cardLegs = legsOf().map((l) => ({ bet: { ...l } as ExposureBet, label: l.betDetail! }));
  const five = heavyIfSent(four, cardLegs)!;
  check("five legs at the same count: '5 legs would be on 4 of 5 parlays'", five.text, "If you send this, 5 legs would be on 4 of 5 parlays.");
  check("the notice's legs: every key and its count after sending (what a tap marks)", [five.of, five.legs.length, five.legs.every((l) => l.after === 4)], [5, 5, true]);
  check("never a leg's name in it", names.some((n) => five.text.includes(n)), false);
  const uneven = computeExposure([ticket(1, legsOf()), ticket(2, legsOf()), ticket(3, legsOf().slice(0, 1)), ticket(4, [leg("MONEYLINE", "Packers ML")])]);
  const mixed = heavyIfSent(uneven, cardLegs.slice(0, 2));
  check("legs at different counts: more than half, up to the most", mixed && [mixed.text, mixed.legs.map((l) => l.after)], ["If you send this, 2 legs would be on more than half of 5 parlays, up to 4 of 5.", [4, 3]]);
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
check("ParlaySummary bare", renderToStaticMarkup(React.createElement(ParlaySummary, {})), "");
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
    tagsFor: (b: ExposureBet, own?: string) => legTags(exposure, b, own), refresh: async () => undefined, remove: async () => false, clearAll: async () => false, panelOpen: false, setPanelOpen: () => undefined, hedgeFocus: null, openHedges: () => undefined, summaryFocus: null, focusSummary: () => undefined,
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
  const eligible = [boardBet({ gameId: G.eventId, leagueName: "NFL", homeTeam: G.homeTeam, awayTeam: G.awayTeam, gameTime: G.gameTime, betType: "MONEYLINE", period: "FULL_GAME", rawBetDetail: "Bears ML", line: null })].map((b) => ({ gameId: b.eventId, leagueName: b.leagueName, homeTeam: b.homeTeam, awayTeam: b.awayTeam, gameTime: b.gameTime, betType: b.betType, period: b.period, rawBetDetail: b.betDetail, line: b.line }));
  const sum = inCtx(React.createElement(ParlaySummary, { eligible }));
  const text = sum.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  check("the summary renders: title, the three tiles", [sum.includes("data-parlay-summary"), text.includes("Parlay Summary"), text.includes("3 Parlays today"), text.includes("3 Still open"), text.includes("1 /1 Eligible picks used")], [true, true, true, true, true]);
  check("Most used today: Bears ML on 2 of 3, a heavy (red) count, one chip; no headline sentence", [text.includes("Most used today"), (sum.match(/data-used-chip/g) ?? []).length, text.includes("Bears ML 2 of 3"), sum.includes("text-[#dc2626]"), text.includes("You have")], [true, 1, true, true, false]);
  check("the summary's Expand starts closed: no bars until pressed", [sum.includes("data-summary-expand"), sum.includes('aria-expanded="false"'), text.includes("Expand"), sum.includes("data-exposure-bars")], [true, true, true, false]);
  check("no eligible list: the tile shows a dash", inCtx(React.createElement(ParlaySummary, {})).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").includes("– Eligible picks used"), true);
  const barsHtml = renderToStaticMarkup(React.createElement(ExposureBars, { legs: usedLegs(allOpen(tickets)), onOpenPanel: () => undefined }));
  check("the bars: a row per leg on 2+ parlays with its count and gradient, Open My Parlays; no tags or legend", [barsHtml.includes("Bears ML"), barsHtml.includes("2 of 3"), barsHtml.includes("width:67%"), barsHtml.includes("linear-gradient"), barsHtml.includes(">Open My Parlays</button>"), /Lost|Won|Red:/.test(barsHtml)], [true, true, true, true, true, false]);
  check("the Legend button renders closed (opens only on a click or tap)", [inCtx(React.createElement(BadgeLegend)).includes(">Legend</button>"), inCtx(React.createElement(BadgeLegend)).includes("data-badge-legend-panel")], [true, false]);
  const plain = inCtx(React.createElement(HeavyIfSentNotice, { legs: [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }] }));
  check("notice renders a count, plain text without tappable", [plain.includes("1 leg would be on 3 of 4 parlays"), plain.includes("<button")], [true, false]);
  const tap = inCtx(React.createElement(HeavyIfSentNotice, { legs: [{ bet: cand("MONEYLINE", "Bears ML"), label: "Bears ML" }], tappable: true }));
  check("tappable notice: a button with See which", [tap.includes("<button"), tap.includes("See which"), tap.includes("data-heavy-if-sent")], [true, true, true]);
  const bearsKey = usedLegs(allOpen(tickets))[0].key;
  const markedHtml = renderToStaticMarkup(React.createElement(ExposureBars, { legs: usedLegs(allOpen(tickets)), marked: new Map([[bearsKey, 3]]), markedOf: 4, onOpenPanel: () => undefined }));
  check("a marked bar: highlighted, with its count if sent", [markedHtml.includes("data-bar-marked"), markedHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").includes("If you send this parlay: 3 of 4")], [true, true]);
  check("footer renders the next number", inCtx(React.createElement(SaveFooter)).includes("parlay #4"), true);
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
