// Proof for exposure.ts (My Parlays: how open tickets overlap). Pure: no DB.
// Run with:
//   npx tsx src/lib/parlay/exposure-acceptance-test.ts
import { computeExposure, exposureKeyOf, betKeyOfBet, legTags, openTicketsOf, opposition, boardBet, ticketList, type ExposureBet } from "@/lib/parlay/exposure";
import { hybridTicketLeg, type Ticket, type TicketLeg } from "@/lib/parlay/my-parlays";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const G = { eventId: "nfl1", leagueName: "NFL", homeTeam: "Chicago Bears", awayTeam: "Green Bay Packers", gameTime: "2099-01-01T18:00:00.000Z" };
const G2 = { eventId: "nfl2", leagueName: "NFL", homeTeam: "Detroit Lions", awayTeam: "Minnesota Vikings", gameTime: "2099-01-01T21:00:00.000Z" };
type Spec = Partial<TicketLeg> & { betType: string; betDetail: string };
let legId = 0;
const leg = (s: Spec, g = G): TicketLeg => ({
  id: "l" + ++legId,
  legIndex: 0,
  pickId: "p" + legId,
  betKey: "",
  period: "FULL_GAME",
  line: null,
  odds: -110,
  lineAdjusted: false,
  pickedSide: null,
  playerName: null,
  propMarket: null,
  ...g,
  ...s,
});
const ticket = (number: number, legs: TicketLeg[]): Ticket => ({ id: "t" + number, number, sentAt: "2099-01-01T12:00:00.000Z", mode: "STANDARD", legs: legs.map((l, i) => ({ ...l, legIndex: i })) });

const bearsML = () => leg({ betType: "MONEYLINE", betDetail: "Bears ML" });
const lionsML = () => leg({ betType: "MONEYLINE", betDetail: "Lions ML" }, G2);
const spread = (detail: string, line: number) => leg({ betType: "SPREAD", betDetail: detail, line });
const total = (detail: string, line: number) => leg({ betType: "TOTAL", betDetail: detail, line });
const prop = (detail: string, line: number) => leg({ betType: "PLAYER_PROP", betDetail: detail, line });
const betOf = (l: TicketLeg): ExposureBet => ({ ...l });

// --- identical legs ---
{
  const e = computeExposure([ticket(1, [bearsML(), lionsML()]), ticket(2, [bearsML()])]);
  const k = e.perKeyCounts[exposureKeyOf(betKeyOfBet(betOf(bearsML())))];
  check("identical legs: one key on 2 tickets", [k.count, k.ticketNumbers], [2, [1, 2]]);
  check("identical legs: total vs unique", [e.totalLegs, e.uniqueLegs], [3, 2]);
  check("identical legs: not stacked, not hedged", [e.stackedGroups.length, e.hedgePairs.length], [0, 0]);
}

// --- stacked lines ---
{
  const e = computeExposure([ticket(1, [spread("Bears -3.5", -3.5)]), ticket(2, [spread("Bears -2.5", -2.5)]), ticket(3, [spread("Bears -3.5", -3.5)])]);
  check("stacked: one key on 3 tickets", e.uniqueLegs, 1);
  check("stacked: one group, easiest line first", e.stackedGroups.map((g) => g.lines.map((l) => [l.line, l.ticketNumbers])), [[[-2.5, [2]], [-3.5, [1, 3]]]]);
  check("stacked: summary line", e.summaryLines.find((s) => s.kind === "STACKED")?.text, "Same bet at 2 lines: Bears -2.5 (#2), Bears -3.5 (#1 and #3).");
  check("same line twice is not stacked", computeExposure([ticket(1, [spread("Bears -3.5", -3.5)]), ticket(2, [spread("Bears -3.5", -3.5)])]).stackedGroups.length, 0);
}

// --- ML vs the other team's spread ---
{
  const noMiddle = computeExposure([ticket(1, [bearsML()]), ticket(2, [spread("Packers -3.5", -3.5)])]);
  check("ML vs opposing spread laying points: plain hedge", noMiddle.hedgePairs.map((h) => [h.a.ticketNumbers.concat(h.b.ticketNumbers).sort(), h.middle]), [[[1, 2], null]]);
  const middle = computeExposure([ticket(1, [bearsML()]), ticket(2, [spread("Packers +3.5", 3.5)])]);
  check("ML vs the dog's spread: middle", middle.hedgePairs.map((h) => h.middle), ["middle if Chicago Bears win by 1–3"]);
  check("hedged summary names the middle", middle.summaryLines.find((s) => s.kind === "HEDGED")?.text, "Bears ML (#1) and Packers +3.5 (#2) are opposite sides — middle if Chicago Bears win by 1–3, otherwise one side loses.");
  const sameTeam = computeExposure([ticket(1, [bearsML()]), ticket(2, [spread("Bears -3.5", -3.5)])]);
  check("ML and the same team's spread: not a hedge", sameTeam.hedgePairs.length, 0);
}

// --- spread vs spread ---
{
  const m = computeExposure([ticket(1, [spread("Bears -2.5", -2.5)]), ticket(2, [spread("Packers +4.5", 4.5)])]);
  check("opposite spreads with a gap: middle", m.hedgePairs.map((h) => h.middle), ["middle if Chicago Bears win by 3–4"]);
  const plain = computeExposure([ticket(1, [spread("Bears -3.5", -3.5)]), ticket(2, [spread("Packers +3.5", 3.5)])]);
  check("exact opposite spreads: plain hedge", plain.hedgePairs.map((h) => h.middle), [null]);
  const whole = computeExposure([ticket(1, [spread("Bears -3", -3)]), ticket(2, [spread("Packers +4", 4)])]);
  check("-3 / +4: no margin wins both (3 and 4 push one side)", whole.hedgePairs.map((h) => h.middle), [null]);
  const dogs = computeExposure([ticket(1, [spread("Bears +2.5", 2.5)]), ticket(2, [spread("Packers +2.5", 2.5)])]);
  check("two dogs: middle across zero", dogs.hedgePairs.map((h) => h.middle), ["middle if the margin lands between Green Bay Packers by 2 and Chicago Bears by 2"]);
}

// --- Over / Under ---
{
  const plain = computeExposure([ticket(1, [total("Over 44.5", 44.5)]), ticket(2, [total("Under 44.5", 44.5)])]);
  check("over / under of one total: plain hedge", plain.hedgePairs.map((h) => h.middle), [null]);
  const m = computeExposure([ticket(1, [total("Over 44.5", 44.5)]), ticket(2, [total("Under 47.5", 47.5)])]);
  check("over 44.5 / under 47.5: middle 45-47", m.hedgePairs.map((h) => h.middle), ["middle if the total lands 45–47"]);
  const none = computeExposure([ticket(1, [total("Under 44.5", 44.5)]), ticket(2, [total("Over 47.5", 47.5)])]);
  check("under 44.5 / over 47.5: a hedge with no middle", none.hedgePairs.map((h) => h.middle), [null]);
  const otherGame = computeExposure([ticket(1, [total("Over 44.5", 44.5)]), ticket(2, [leg({ betType: "TOTAL", betDetail: "Under 44.5", line: 44.5 }, G2)])]);
  check("over and under of two different games: no hedge", otherGame.hedgePairs.length, 0);
}

// --- props by player ---
{
  const over = prop("Caleb Williams over 59.5 rushing yards", 59.5);
  const under = prop("Caleb Williams under 64.5 rushing yards", 64.5);
  const m = computeExposure([ticket(1, [over]), ticket(2, [under])]);
  check("one player's over / under: hedge with middle", m.hedgePairs.map((h) => h.middle), ["middle if the stat lands 60–64"]);
  const other = computeExposure([ticket(1, [over]), ticket(2, [prop("D'Andre Swift under 64.5 rushing yards", 64.5)])]);
  check("another player's under: no hedge", other.hedgePairs.length, 0);
  const st = computeExposure([ticket(1, [over]), ticket(2, [prop("Caleb Williams over 49.5 rushing yards", 49.5)])]);
  check("one player's over at two lines: one key, stacked", [st.uniqueLegs, st.stackedGroups.length], [1, 1]);
  const otherStat = computeExposure([ticket(1, [over]), ticket(2, [prop("Caleb Williams over 199.5 passing yards", 199.5)])]);
  check("another stat for the same player: two keys", otherStat.uniqueLegs, 2);
  const adjusted = prop("Caleb Williams over 59.5 rushing yards", 69.5);
  adjusted.lineAdjusted = true;
  check("an adjusted prop's key takes the sent line", betKeyOfBet(betOf(adjusted)).endsWith("|69.5"), true);
  const adjPair = computeExposure([ticket(1, [adjusted]), ticket(2, [prop("Caleb Williams under 64.5 rushing yards", 64.5)])]);
  check("adjusted over 69.5 vs under 64.5: no middle (read at the sent line)", adjPair.hedgePairs.map((h) => h.middle), [null]);
}

// --- periods ---
{
  const firstHalf = leg({ betType: "MONEYLINE", betDetail: "Bears 1H ML", period: "FIRST_HALF" });
  const e = computeExposure([ticket(1, [firstHalf]), ticket(2, [bearsML()])]);
  check("1H ML and full-game ML of one team: two keys", e.uniqueLegs, 2);
  check("...and no hedge", e.hedgePairs.length, 0);
  const cross = computeExposure([ticket(1, [firstHalf]), ticket(2, [leg({ betType: "MONEYLINE", betDetail: "Packers ML" })])]);
  check("1H Bears vs full-game Packers (R6): plain hedge", cross.hedgePairs.map((h) => h.middle), [null]);
}

// --- deleted / settled tickets drop out ---
{
  const t1 = ticket(1, [bearsML()]);
  const t2 = ticket(2, [bearsML()]);
  const t3 = ticket(3, [bearsML()]);
  check("3 tickets with Bears ML", computeExposure([t1, t2, t3]).biggestRisk?.count, 3);
  check("ticket #2 deleted (not passed in): 2", computeExposure([t1, t3]).biggestRisk?.count, 2);
  const lost = { pickStatuses: { [t1.legs[0].pickId!]: "LOSS" } };
  check("a settled ticket is not open", openTicketsOf([t1, t2, t3], lost, new Date("2099-01-01T19:00:00.000Z")).map((t) => t.number), [2, 3]);
  const later = new Date("2099-01-02T06:00:00.000Z");
  check("every game more than 6h past: none open", openTicketsOf([t1, t2], { pickStatuses: {} }, later).length, 0);
  check("no tickets: no risk, no lines", [computeExposure([]).biggestRisk, computeExposure([]).summaryLines.length], [null, 0]);
}

// --- Hybrid legs (no pickId) ---
{
  const h = hybridTicketLeg({ kind: "HYBRID", ...G, marketKey: "h2h", outcomeName: "Chicago Bears", point: null, odds: -150 });
  const hybridLeg: TicketLeg = { ...h, id: "hy1", legIndex: 0 };
  const e = computeExposure([ticket(1, [hybridLeg]), ticket(2, [bearsML()])]);
  check("a Hybrid ML and a pick on the same ML: one key on 2 tickets", [e.uniqueLegs, e.biggestRisk?.count], [1, 2]);
  const hs = hybridTicketLeg({ kind: "HYBRID", ...G, marketKey: "alternate_spreads", outcomeName: "Green Bay Packers", point: 6.5, odds: -150 });
  const e2 = computeExposure([ticket(1, [{ ...hs, id: "hy2", legIndex: 0 }]), ticket(2, [bearsML()])]);
  check("a Hybrid Packers +6.5 vs Bears ML: middle", e2.hedgePairs.map((p) => p.middle), ["middle if Chicago Bears win by 1–6"]);
}

// --- summary lines, biggest risk ---
{
  const tickets = [1, 2, 3, 4, 6].map((n) => ticket(n, [bearsML(), lionsML()])).concat([ticket(5, [lionsML()])]);
  const e = computeExposure(tickets.sort((a, b) => a.number - b.number));
  check("heavy line: 5 of 6", e.summaryLines.find((s) => s.text.startsWith("Bears ML"))?.text, "Bears ML is on 5 of 6 parlays — if it misses, 5 of 6 parlays would lose.");
  check("heavy line: on every parlay", e.summaryLines.find((s) => s.text.startsWith("Lions ML"))?.text, "Lions ML is on 6 of 6 parlays — if it misses, all 6 parlays would lose.");
  const r = e.biggestRisk;
  check("biggest risk: the key on the most tickets", r?.kind === "ONE" ? [r.label, r.count, r.of, r.survivors] : r, ["Lions ML", 6, 6, []]);
  check("heavy line highlights its tickets", e.summaryLines[0].ticketIds.length, 6);
  check("never 'die' or 'ticket' in a summary line", e.summaryLines.some((s) => /die|ticket/.test(s.text)), false);
  const watch = computeExposure([1, 2, 3, 4, 5, 6, 7].map((n) => ticket(n, n <= 3 ? [bearsML()] : [lionsML()])));
  check("3 of 7: a Watch line, not Heavy", watch.summaryLines.filter((s) => s.text.startsWith("Bears ML")).map((s) => [s.kind, s.text]), [["WATCH", "Bears ML is on 3 of 7 parlays."]]);
  check("4 of 7: Heavy", watch.summaryLines.filter((s) => s.text.startsWith("Lions ML")).map((s) => s.kind), ["HEAVY"]);
  check("ticketList", [ticketList([4]), ticketList([4, 2]), ticketList([3, 1, 2])], ["#4", "#2 and #4", "#1, #2 and #3"]);
}

// --- ties: 2+ legs share the most - a TIE, never one picked from it ---
{
  const e = computeExposure([ticket(1, [bearsML(), lionsML(), total("Over 44.5", 44.5)]), ticket(2, [bearsML(), lionsML()]), ticket(3, [total("Over 44.5", 44.5)])]);
  const r = e.biggestRisk;
  check("tie: kind, count, of", r ? [r.kind, r.count, r.of] : r, ["TIE", 2, 3]);
  check("tie: every tied leg, in ranked order", r?.kind === "TIE" ? r.legs.map((l) => l.label) : r, ["Bears ML", "Over 44.5", "Lions ML"]);
  check("tie: ranked is the same order", e.ranked.map((k) => k.label), ["Bears ML", "Over 44.5", "Lions ML"]);
  check("tie: ONE summary line naming every tied leg (no per-leg Heavy lines)", e.summaryLines.map((s) => [s.kind, s.text]), [
    ["HEAVY", "Bears ML, Over 44.5 and Lions ML are each on 2 of 3 parlays — if any one misses, 2 of 3 parlays would lose."],
  ]);
  check("tie: that line highlights every parlay any tied leg is on", e.summaryLines[0].ticketIds.sort(), ["t1", "t2", "t3"]);
  const one = computeExposure([ticket(1, [bearsML(), lionsML()]), ticket(2, [bearsML()]), ticket(3, [bearsML(), lionsML()])]);
  check("no tie: ONE", one.biggestRisk?.kind, "ONE");
  const single = computeExposure([ticket(1, [bearsML(), lionsML()])]);
  check("one parlay: every leg ties at 1, no tie summary line", [single.biggestRisk?.kind, single.summaryLines.length], ["TIE", 0]);
  check("legs = leg slots per key; they sum to totalLegs", Object.values(e.perKeyCounts).reduce((s, k) => s + k.legs, 0), e.totalLegs);
}

// --- legTags (generator legs, Swap candidates, a ticket's own legs) ---
{
  const e = computeExposure([ticket(1, [bearsML()]), ticket(2, [spread("Bears -3.5", -3.5)]), ticket(5, [spread("Packers +3.5", 3.5)])]);
  const cand = (detail: string, betType: string, line: number | null) =>
    boardBet({ gameId: G.eventId, leagueName: "NFL", homeTeam: G.homeTeam, awayTeam: G.awayTeam, gameTime: G.gameTime, betType, period: "FULL_GAME", rawBetDetail: detail, line });
  const ml = legTags(e, cand("Bears ML", "MONEYLINE", null));
  check("Bears ML: on 1 ticket, hedged by #5 with a middle", [ml.count, ml.isNew, ml.hedges], [1, false, [{ number: 5, label: "Packers +3.5", middle: "middle if Chicago Bears win by 1–3" }]]);
  const sp = legTags(e, cand("Bears -2.5", "SPREAD", -2.5));
  check("Bears -2.5: stacked against #2's -3.5, hedged by #5", [sp.count, sp.stacked, sp.hedges.map((h) => h.number)], [1, true, [5]]);
  const fresh = legTags(e, cand("Over 44.5", "TOTAL", 44.5));
  check("an unrelated market: New", [fresh.count, fresh.isNew, fresh.hedges.length], [0, true, 0]);
  const own = legTags(e, cand("Packers +3.5", "SPREAD", 3.5), "t5");
  check("a ticket's own leg: its own ticket is not a hedge", own.hedges.map((h) => h.number).sort(), [1, 2]);
  check("opposition of a bet with itself: none", opposition(betOf(bearsML()), betOf(bearsML())), null);
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
