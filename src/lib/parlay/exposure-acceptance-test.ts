// Proof for exposure.ts (My Parlays: how open tickets overlap). Pure: no DB.
// Run with:
//   npx tsx src/lib/parlay/exposure-acceptance-test.ts
import { computeExposure, exposureKeyOf, betKeyOfBet, labelAtLine, legTags, openTicketsOf, opposition, boardBet, sameSideInParlay, ticketList, type ExposureBet } from "@/lib/parlay/exposure";
import { hybridTicketLeg, type Ticket, type TicketLeg } from "@/lib/parlay/my-parlays";
import { candidateOf, sidesOpposition } from "@/lib/parlay/exposure";
import { bothWinWindow } from "@/lib/parlay/swap-classify";
import { overUnderPushNote } from "@/lib/parlay/opposition";
import fs from "node:fs";
import path from "node:path";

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
// The Hedges section as it reads: each anchor "(#n)", its opposing lines indented under it.
const nums = (ns: number[]) => ns.map((n) => "#" + n).join(" ");
const hedgeLines = (e: ReturnType<typeof computeExposure>) =>
  e.hedgeGames.flatMap((g) => g.groups.flatMap((gr) => [`${gr.anchor.label} (${nums(gr.anchor.ticketNumbers)})`, ...gr.rows.map((r) => `  ${r.label} · ${nums(r.ticketNumbers)} · ${r.text}`)]));

// --- identical legs ---
{
  const e = computeExposure([ticket(1, [bearsML(), lionsML()]), ticket(2, [bearsML()])]);
  const k = e.perKeyCounts[exposureKeyOf(betKeyOfBet(betOf(bearsML())))];
  check("identical legs: one key on 2 parlays", [k.count, k.ticketNumbers], [2, [1, 2]]);
  check("identical legs: total vs unique", [e.totalLegs, e.uniqueLegs], [3, 2]);
  check("identical legs: not stacked, not hedged", [e.stackedGroups.length, e.hedgePairs.length], [0, 0]);
}

// --- stacked lines ---
{
  const e = computeExposure([ticket(1, [spread("Bears -3.5", -3.5)]), ticket(2, [spread("Bears -2.5", -2.5)]), ticket(3, [spread("Bears -3.5", -3.5)])]);
  check("stacked: one key on 3 parlays", e.uniqueLegs, 1);
  check("stacked: one group, easiest line first", e.stackedGroups.map((g) => g.lines.map((l) => [l.line, l.ticketNumbers])), [[[-2.5, [2]], [-3.5, [1, 3]]]]);
  check("stacked: summary line", e.summaryLines.find((s) => s.kind === "STACKED")?.text, "Same bet at 2 lines: Bears -2.5 (#2), Bears -3.5 (#1 and #3).");
  check("same line twice is not stacked", computeExposure([ticket(1, [spread("Bears -3.5", -3.5)]), ticket(2, [spread("Bears -3.5", -3.5)])]).stackedGroups.length, 0);
}

// --- ML vs the other team's spread ---
{
  const bothLose = computeExposure([ticket(1, [bearsML()]), ticket(2, [spread("Packers -3.5", -3.5)])]);
  check("ML vs the other team laying points: both lose if that team wins by less", bothLose.hedgePairs.map((h) => [h.a.ticketNumbers.concat(h.b.ticketNumbers).sort(), h.kind, h.middle]), [[[1, 2], "BOTH_LOSE", "both lose if Green Bay Packers wins by 1–3"]]);
  check("both-lose Hedges entry", hedgeLines(bothLose), ["Bears ML (#1)", "  Packers -3.5 · #2 · both lose if Green Bay Packers wins by 1–3"]);
  check("hedges are not What's Going On lines", bothLose.summaryLines.length, 0);
  const middle = computeExposure([ticket(1, [bearsML()]), ticket(2, [spread("Packers +3.5", 3.5)])]);
  check("ML vs the dog's spread: middle", middle.hedgePairs.map((h) => h.middle), ["middle if Chicago Bears wins by 1–3"]);
  check("Hedges entry names the middle", hedgeLines(middle), ["Bears ML (#1)", "  Packers +3.5 · #2 · middle if Chicago Bears wins by 1–3"]);
  const mlVsMl = computeExposure([ticket(1, [bearsML()]), ticket(2, [leg({ betType: "MONEYLINE", betDetail: "Packers ML" })])]);
  check("ML vs ML: they can't both win", hedgeLines(mlVsMl), ["Bears ML (#1)", "  Packers ML · #2 · they can't both win"]);
  const sameTeam = computeExposure([ticket(1, [bearsML()]), ticket(2, [spread("Bears -3.5", -3.5)])]);
  check("ML and the same team's spread: not a hedge", sameTeam.hedgePairs.length, 0);
}

// --- spread vs spread ---
{
  const m = computeExposure([ticket(1, [spread("Bears -2.5", -2.5)]), ticket(2, [spread("Packers +4.5", 4.5)])]);
  check("opposite spreads with a gap: middle", m.hedgePairs.map((h) => h.middle), ["middle if Chicago Bears wins by 3–4"]);
  const plain = computeExposure([ticket(1, [spread("Bears -3.5", -3.5)]), ticket(2, [spread("Packers +3.5", 3.5)])]);
  check("exact opposite spreads: they can't both win", [plain.hedgePairs.map((h) => [h.kind, h.middle]), hedgeLines(plain)], [[["NONE", null]], ["Bears -3.5 (#1)", "  Packers +3.5 · #2 · they can't both win"]]);
  const whole = computeExposure([ticket(1, [spread("Bears -3", -3)]), ticket(2, [spread("Packers +4", 4)])]);
  check("-3 / +4: no margin wins or loses both; 3 and 4 push one side", whole.hedgePairs.map((h) => [h.kind, h.middle]), [["PUSH", "No result loses both: Chicago Bears -3 pushes if Chicago Bears wins by 3 (Green Bay Packers +4 wins), Green Bay Packers +4 pushes if Chicago Bears wins by 4 (Chicago Bears -3 wins)"]]);
  const dogs = computeExposure([ticket(1, [spread("Bears +2.5", 2.5)]), ticket(2, [spread("Packers +2.5", 2.5)])]);
  check("two dogs: middle on either side (no tie)", dogs.hedgePairs.map((h) => h.middle), ["middle if Green Bay Packers wins by 1–2 or Chicago Bears wins by 1–2"]);
}

// --- the required whole-number cases (fav -line vs dog +line): a whole line landed on is a PUSH ---
{
  const M = { eventId: "ncaab1", leagueName: "NCAAB", homeTeam: "Miami Hurricanes", awayTeam: "Alabama Crimson Tide", gameTime: "2099-01-01T18:00:00.000Z" };
  const N = { eventId: "nba9", leagueName: "NBA", homeTeam: "Detroit Pistons", awayTeam: "Memphis Grizzlies", gameTime: "2099-01-01T18:00:00.000Z" };
  const D = { eventId: "nba8", leagueName: "NBA", homeTeam: "Denver Nuggets", awayTeam: "Philadelphia 76ers", gameTime: "2099-01-01T18:00:00.000Z" };
  const F = { eventId: "ncaaf1", leagueName: "NCAAF", homeTeam: "Nebraska Cornhuskers", awayTeam: "Ohio State Buckeyes", gameTime: "2099-01-01T18:00:00.000Z" };
  const s = (g: typeof M, detail: string, line: number) => leg({ betType: "SPREAD", betDetail: detail, line }, g);
  const ml = (g: typeof M, detail: string) => leg({ betType: "MONEYLINE", betDetail: detail }, g);
  const pair = (x: TicketLeg, y: TicketLeg) => {
    const h = computeExposure([ticket(1, [x]), ticket(2, [y])]).hedgePairs;
    return h.length === 1 ? [h[0].kind, h[0].middle] : h;
  };
  check("Miami -5.5 vs Alabama +7: middle by 6 only (7 = Alabama push)", pair(s(M, "Miami -5.5", -5.5), s(M, "Alabama +7", 7)), ["MIDDLE", "middle if Miami Hurricanes wins by 6"]);
  check("Nebraska -7.5 vs Ohio State +9.5: middle by 8–9", pair(s(F, "Nebraska -7.5", -7.5), s(F, "Ohio State +9.5", 9.5)), ["MIDDLE", "middle if Nebraska Cornhuskers wins by 8–9"]);
  check("Pistons -7 vs Grizzlies +7.5: no middle (7 = Pistons push)", pair(s(N, "Pistons -7", -7), s(N, "Grizzlies +7.5", 7.5)), ["PUSH", "No result loses both: Detroit Pistons -7 pushes if Detroit Pistons wins by 7 (Memphis Grizzlies +7.5 wins)"]);
  check("Pistons -7 vs Grizzlies +8.5: middle by 8", pair(s(N, "Pistons -7", -7), s(N, "Grizzlies +8.5", 8.5)), ["MIDDLE", "middle if Detroit Pistons wins by 8"]);
  check("Pistons ML vs Grizzlies +7.5: middle by 1–7", pair(ml(N, "Pistons ML"), s(N, "Grizzlies +7.5", 7.5)), ["MIDDLE", "middle if Detroit Pistons wins by 1–7"]);
  check("Pistons ML vs Grizzlies +8.5: middle by 1–8", pair(ml(N, "Pistons ML"), s(N, "Grizzlies +8.5", 8.5)), ["MIDDLE", "middle if Detroit Pistons wins by 1–8"]);
  check("Nuggets -5.5 vs 76ers +8.5: middle by 6–8", pair(s(D, "Nuggets -5.5", -5.5), s(D, "76ers +8.5", 8.5)), ["MIDDLE", "middle if Denver Nuggets wins by 6–8"]);
  check("Alabama ML vs Miami -5.5: both lose if Miami wins by 1–5", pair(ml(M, "Alabama ML"), s(M, "Miami -5.5", -5.5)), ["BOTH_LOSE", "both lose if Miami Hurricanes wins by 1–5"]);
  const pushOnly = computeExposure([ticket(1, [s(M, "Alabama +6", 6)]), ticket(2, [s(M, "Miami -5.5", -5.5)])]);
  const pushNoteText = "No result loses both: Alabama Crimson Tide +6 pushes if Miami Hurricanes wins by 6 (Miami Hurricanes -5.5 wins)";
  check("Alabama +6 vs Miami -5.5: push on Miami by 6 only, bet by bet", pushOnly.hedgePairs.map((h) => [h.kind, h.middle]), [["PUSH", pushNoteText]]);
  check("...its Hedges entry: the Swap modal's wording", hedgeLines(pushOnly), ["Alabama +6 (#1)", "  Miami -5.5 · #2 · " + pushNoteText]);
  check("the order of the two legs doesn't change the answer", pair(s(M, "Alabama +7", 7), s(M, "Miami -5.5", -5.5)), ["MIDDLE", "middle if Miami Hurricanes wins by 6"]);

  // The prod screenshot: Miami -5.5 on #14 against Alabama +5.5 (#1 #2 #9), +7 (#7) and ML (#8) - ONE entry,
  // grouped by opposing line.
  const miami = computeExposure([
    ticket(1, [s(M, "Alabama +5.5", 5.5)]),
    ticket(2, [s(M, "Alabama +5.5", 5.5)]),
    ticket(7, [s(M, "Alabama +7", 7)]),
    ticket(8, [ml(M, "Alabama Crimson Tide ML")]),
    ticket(9, [s(M, "Alabama +5.5", 5.5)]),
    ticket(14, [s(M, "Miami Hurricanes -5.5", -5.5)]),
  ]);
  check("Miami: one Hedges entry for the game", [miami.hedgeGames.length, miami.hedgeGames[0]?.game, miami.hedgeGames[0]?.ticketIds.length], [1, "Alabama Crimson Tide @ Miami Hurricanes", 6]);
  check("Miami: anchored on Miami -5.5, one row per Alabama line", hedgeLines(miami), [
    "Miami Hurricanes -5.5 (#14)",
    "  Alabama +5.5 · #1 #2 #9 · they can't both win",
    "  Alabama +7 · #7 · middle if Miami Hurricanes wins by 6",
    "  Alabama Crimson Tide ML · #8 · both lose if Miami Hurricanes wins by 1–5",
  ]);
  const nebraska = computeExposure([ticket(3, [s(F, "Nebraska -7.5", -7.5)]), ticket(5, [s(F, "Ohio State +9.5", 9.5)])]);
  check("Nebraska -7.5 vs Ohio State +9.5: entry says 8–9 (not 8–10)", hedgeLines(nebraska), ["Nebraska -7.5 (#3)", "  Ohio State +9.5 · #5 · middle if Nebraska Cornhuskers wins by 8–9"]);
  // Both sides on two lines: one entry, each anchor with its own rows.
  const two = computeExposure([ticket(1, [s(M, "Miami -5.5", -5.5)]), ticket(2, [ml(M, "Miami ML")]), ticket(3, [s(M, "Alabama +7", 7)]), ticket(4, [s(M, "Alabama +5.5", 5.5)])]);
  // A tie on lines and parlays: the side whose label sorts first anchors (Alabama), first parlay first.
  check("two lines a side: one entry, each anchor with its rows", [two.hedgeGames.length, hedgeLines(two)], [
    1,
    [
      "Alabama +7 (#3)",
      "  Miami -5.5 · #1 · middle if Miami Hurricanes wins by 6",
      "  Miami ML · #2 · middle if Miami Hurricanes wins by 1–6",
      "Alabama +5.5 (#4)",
      "  Miami -5.5 · #1 · they can't both win",
      "  Miami ML · #2 · middle if Miami Hurricanes wins by 1–5",
    ],
  ]);
}

// --- the same rule for totals (Over X vs Under Y) ---
{
  const t = (over: number, under: number) => {
    const h = computeExposure([ticket(1, [total("Over " + over, over)]), ticket(2, [total("Under " + under, under)])]).hedgePairs;
    return [h[0].kind, h[0].middle];
  };
  check("Over 44.5 / Under 47: middle 45–46 (47 = under push)", t(44.5, 47), ["MIDDLE", "middle if the total lands 45–46"]);
  check("Over 44 / Under 44.5: no middle (44 = over push)", t(44, 44.5), ["PUSH", "No total loses both: Over pushes at 44 (Under wins)"]);
  check("Over 44 / Under 46.5: middle 45–46", t(44, 46.5), ["MIDDLE", "middle if the total lands 45–46"]);
  check("Over 47 / Under 44.5: both lose 45–46 (47 = over push)", t(47, 44.5), ["BOTH_LOSE", "both lose if the total lands 45–46"]);
  check("Over 44.5 / Under 44.5: they can't both win", t(44.5, 44.5), ["NONE", null]);

  // A gap total (Under 151 vs Over 152): My Parlays' Hedges entry says it exactly as the Swap modal does - one shared
  // wording (opposition.ts), never the old "push if the total lands 151–152, otherwise one side loses".
  const gap = computeExposure([ticket(1, [total("Under 151", 151)]), ticket(2, [total("Over 152", 152)])]);
  const SWAP_NOTE = "No total wins both: Under pushes at 151 (Over loses), Over pushes at 152 (Under loses)";
  check("Under 151 / Over 152: the Swap modal's note", overUnderPushNote(152, 151, "total"), SWAP_NOTE);
  check("Under 151 / Over 152: the Hedges entry reads the same", gap.hedgeGames.flatMap((g) => g.groups.flatMap((gr) => gr.rows.map((r) => r.text))), [SWAP_NOTE]);
  check("...never the old wording", hedgeLines(gap).some((l) => /lands 151–152|otherwise one side loses/.test(l)), false);
}

// --- Over / Under ---
{
  const plain = computeExposure([ticket(1, [total("Over 44.5", 44.5)]), ticket(2, [total("Under 44.5", 44.5)])]);
  check("over / under of one total: plain hedge", plain.hedgePairs.map((h) => h.middle), [null]);
  const m = computeExposure([ticket(1, [total("Over 44.5", 44.5)]), ticket(2, [total("Under 47.5", 47.5)])]);
  check("over 44.5 / under 47.5: middle 45-47", m.hedgePairs.map((h) => h.middle), ["middle if the total lands 45–47"]);
  const none = computeExposure([ticket(1, [total("Under 44.5", 44.5)]), ticket(2, [total("Over 47.5", 47.5)])]);
  check("under 44.5 / over 47.5: both lose 45–47", none.hedgePairs.map((h) => h.middle), ["both lose if the total lands 45–47"]);
  const otherGame = computeExposure([ticket(1, [total("Over 44.5", 44.5)]), ticket(2, [leg({ betType: "TOTAL", betDetail: "Under 44.5", line: 44.5 }, G2)])]);
  check("over and under of two different games: no hedge", otherGame.hedgePairs.length, 0);
  const grouped = computeExposure([ticket(1, [total("Over 44.5", 44.5)]), ticket(2, [total("Under 44.5", 44.5)]), ticket(3, [total("Under 47", 47)]), ticket(4, [total("Under 44.5", 44.5)])]);
  check("totals: one Hedges entry, grouped by opposing line", hedgeLines(grouped), [
    "Over 44.5 (#1)",
    "  Under 44.5 · #2 #4 · they can't both win",
    "  Under 47 · #3 · middle if the total lands 45–46",
  ]);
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
  check("adjusted over 69.5 vs under 64.5: no middle, both lose 65–69 (read at the sent line)", adjPair.hedgePairs.map((h) => h.middle), ["both lose if the stat lands 65–69"]);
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
  check("3 parlays with Bears ML", computeExposure([t1, t2, t3]).biggestRisk?.count, 3);
  check("parlay #2 deleted (not passed in): 2", computeExposure([t1, t3]).biggestRisk?.count, 2);
  const lost = { pickStatuses: { [t1.legs[0].pickId!]: "LOSS" } };
  check("a settled parlay is not open", openTicketsOf([t1, t2, t3], lost, new Date("2099-01-01T19:00:00.000Z")).map((t) => t.number), [2, 3]);
  const later = new Date("2099-01-02T06:00:00.000Z");
  check("every game more than 6h past: none open", openTicketsOf([t1, t2], { pickStatuses: {} }, later).length, 0);
  check("no parlays: no risk, no lines", [computeExposure([]).biggestRisk, computeExposure([]).summaryLines.length], [null, 0]);
}

// --- Hybrid legs (no pickId) ---
{
  const h = hybridTicketLeg({ kind: "HYBRID", ...G, marketKey: "h2h", outcomeName: "Chicago Bears", point: null, odds: -150 });
  const hybridLeg: TicketLeg = { ...h, id: "hy1", legIndex: 0 };
  const e = computeExposure([ticket(1, [hybridLeg]), ticket(2, [bearsML()])]);
  check("a Hybrid ML and a pick on the same ML: one key on 2 parlays", [e.uniqueLegs, e.biggestRisk?.count], [1, 2]);
  const hs = hybridTicketLeg({ kind: "HYBRID", ...G, marketKey: "alternate_spreads", outcomeName: "Green Bay Packers", point: 6.5, odds: -150 });
  const e2 = computeExposure([ticket(1, [{ ...hs, id: "hy2", legIndex: 0 }]), ticket(2, [bearsML()])]);
  check("a Hybrid Packers +6.5 vs Bears ML: middle", e2.hedgePairs.map((p) => p.middle), ["middle if Chicago Bears wins by 1–6"]);
}

// --- summary lines, biggest risk ---
{
  const tickets = [1, 2, 3, 4, 6].map((n) => ticket(n, [bearsML(), lionsML()])).concat([ticket(5, [lionsML()])]);
  const e = computeExposure(tickets.sort((a, b) => a.number - b.number));
  check("heavy line: 5 of 6", e.summaryLines.find((s) => s.text.startsWith("Bears ML"))?.text, "Bears ML is on 5 of 6 parlays — if it misses, 5 of 6 parlays would lose.");
  check("heavy line: on every parlay", e.summaryLines.find((s) => s.text.startsWith("Lions ML"))?.text, "Lions ML is on 6 of 6 parlays — if it misses, all 6 parlays would lose.");
  const r = e.biggestRisk;
  check("biggest risk: the key on the most parlays", r?.kind === "ONE" ? [r.label, r.count, r.of, r.survivors] : r, ["Lions ML", 6, 6, []]);
  check("heavy line highlights its parlays", e.summaryLines[0].ticketIds.length, 6);
  check("never 'die' or 'ticket' in a summary line", e.summaryLines.some((s) => /die|ticket/.test(s.text)), false);
  const watch = computeExposure([1, 2, 3, 4, 5, 6, 7].map((n) => ticket(n, n <= 3 ? [bearsML()] : [lionsML()])));
  check("3 of 7 (43%): a Watch line, not Heavy", watch.summaryLines.filter((s) => s.text.startsWith("Bears ML")).map((s) => [s.kind, s.text]), [["WATCH", "Bears ML is on 3 of 7 parlays — if it misses, 3 of 7 parlays would lose."]]);
  check("4 of 7: Heavy", watch.summaryLines.filter((s) => s.text.startsWith("Lions ML")).map((s) => s.kind), ["HEAVY"]);
}

// --- thresholds: Heavy > 50%, Watch 40–50%, both on 2+ parlays; all that qualify, Heavy first, by count ---
{
  const G3 = { ...G2, eventId: "nfl3", homeTeam: "Dallas Cowboys", awayTeam: "New York Giants" };
  const cowboys = () => leg({ betType: "MONEYLINE", betDetail: "Cowboys ML" }, G3);
  // 10 parlays: Lions ML on 6 (Heavy), Bears ML on 5 (50%: Watch), Cowboys ML on 4 (40%: Watch), Over on 3 (30%: none).
  const tickets = Array.from({ length: 10 }, (_, i) => {
    const n = i + 1;
    const legs = [n <= 6 ? lionsML() : null, n <= 5 ? bearsML() : null, n >= 7 ? cowboys() : null, n === 1 || n === 9 || n === 10 ? total("Over 44.5", 44.5) : null].filter((l): l is TicketLeg => l !== null);
    return ticket(n, legs);
  });
  const e = computeExposure(tickets);
  check("thresholds: Heavy 6/10, Watch 5/10 and 4/10, nothing for 3/10 - Heavy first, by count", e.summaryLines.map((s) => [s.kind, s.text.split(" is on ")[0]]), [
    ["HEAVY", "Lions ML"],
    ["WATCH", "Bears ML"],
    ["WATCH", "Cowboys ML"],
  ]);
  const two = computeExposure([ticket(1, [bearsML()]), ticket(2, [lionsML()]), ticket(3, [lionsML()]), ticket(4, [bearsML()]), ticket(5, [total("Over 44.5", 44.5)])]);
  check("2 of 5 (40%, 2 parlays): Watch", two.summaryLines.filter((s) => s.kind === "WATCH").length, 1);
  const one = computeExposure([ticket(1, [bearsML()]), ticket(2, [lionsML()])]);
  check("1 of 2 (50% but 1 parlay): nothing", one.summaryLines.length, 0);
}

// --- a key names every line it counts ---
{
  const al = { eventId: "ncaab2", leagueName: "NCAAB", homeTeam: "Miami Hurricanes", awayTeam: "Alabama Crimson Tide", gameTime: "2099-01-01T18:00:00.000Z" };
  const a6 = () => leg({ betType: "SPREAD", betDetail: "Alabama +6", line: 6 }, al);
  const a7 = () => leg({ betType: "SPREAD", betDetail: "Alabama +7", line: 7 }, al);
  const other = () => leg({ betType: "MONEYLINE", betDetail: "Lions ML" }, G2);
  // 15 parlays: Alabama +6 on 4, +7 on 4 (8 of 15, Heavy), the rest Lions ML.
  const e = computeExposure(Array.from({ length: 15 }, (_, i) => ticket(i + 1, i < 4 ? [a6()] : i < 8 ? [a7()] : [other()])));
  check("Heavy line names every line: Alabama +6 / +7", e.summaryLines.find((s) => s.text.startsWith("Alabama"))?.text, "Alabama +6 / +7 is on 8 of 15 parlays — if it misses, 8 of 15 parlays would lose.");
  check("Most riding on names them too", e.biggestRisk?.kind === "ONE" ? e.biggestRisk.label : e.biggestRisk, "Alabama +6 / +7");
  const more = computeExposure([ticket(1, [a7()]), ticket(2, [a7()]), ticket(3, [a6()])]);
  check("the line on the most parlays leads", more.biggestRisk?.kind === "ONE" ? more.biggestRisk.label : more.biggestRisk, "Alabama +7 / +6");
}

// --- Team line: one team's ML + spread together ---
{
  const B = { eventId: "nba5", leagueName: "NBA", homeTeam: "Chicago Bulls", awayTeam: "Boston Celtics", gameTime: "2099-01-01T18:00:00.000Z" };
  const bullsML = () => leg({ betType: "MONEYLINE", betDetail: "Bulls ML" }, B);
  const bullsSp = (line: number) => leg({ betType: "SPREAD", betDetail: `Bulls ${line > 0 ? "+" : ""}${line}`, line }, B);
  const filler = () => leg({ betType: "MONEYLINE", betDetail: "Lions ML" }, G2);
  // 15 parlays: ML on 1-5, spread (two lines) on 5-9 - #5 holds both, counted once: 9 parlays. ML 5, spread 5.
  const tickets = Array.from({ length: 15 }, (_, i) => {
    const n = i + 1;
    const legs: TicketLeg[] = [];
    if (n <= 5) legs.push(bullsML());
    if (n >= 5 && n <= 9) legs.push(bullsSp(n % 2 ? -3.5 : -2.5));
    if (n >= 10) legs.push(filler());
    return ticket(n, legs);
  });
  const e = computeExposure(tickets);
  const team = e.summaryLines.filter((s) => s.kind === "TEAM");
  check("Team line: ML + spread on 9 distinct parlays (#5 once)", team.map((s) => s.text), ["Chicago Bulls (ML + spread) is on 9 of 15 parlays."]);
  check("Team line: highlights those 9 parlays and both bets' legs", [team[0]?.ticketIds.length, team[0]?.keys.length], [9, 2]);
  check("Team line: counting stays per bet (ML 5, spread 5)", [e.perKeyCounts[team[0].keys[0]].count, e.perKeyCounts[team[0].keys[1]].count], [5, 5]);
  const small = computeExposure(tickets.slice(0, 6).concat(Array.from({ length: 10 }, (_, i) => ticket(20 + i, [filler()]))));
  check("Team line: under 40% of the open parlays -> none", small.summaryLines.filter((s) => s.kind === "TEAM").length, 0);
  const notHigher = computeExposure([ticket(1, [bullsML(), bullsSp(-3.5)]), ticket(2, [bullsML()]), ticket(3, [filler()])]);
  check("Team line: not higher than the ML alone -> none", notHigher.summaryLines.filter((s) => s.kind === "TEAM").length, 0);
  const totals = computeExposure([ticket(1, [bullsML()]), ticket(2, [leg({ betType: "TOTAL", betDetail: "Over 220.5", line: 220.5 }, B)]), ticket(3, [filler()])]);
  check("Team line: a total never counts", totals.summaryLines.filter((s) => s.kind === "TEAM").length, 0);
}

// --- prod shapes: the same bet sent at another line reads at the SENT line (Ball State, Minnesota) ---
{
  const BS = { eventId: "879ba90885cce758963da331d6a64a78", leagueName: "NCAAB", homeTeam: "Akron Zips", awayTeam: "Ball State Cardinals", gameTime: "2026-12-03T00:00:00.000Z" };
  const MN = { eventId: "69a0e178740a6c0a9a4eddaed77ed36e", leagueName: "NCAAB", homeTeam: "Michigan St Spartans", awayTeam: "Minnesota Golden Gophers", gameTime: "2026-12-02T23:30:00.000Z" };
  const over = (line: number, adjusted: boolean) => leg({ betType: "TOTAL", betDetail: "Ball State over 136.5", line, lineAdjusted: adjusted }, BS);
  const mn = (detail: string, line: number, adjusted: boolean) => leg({ betType: "SPREAD", betDetail: detail, line, lineAdjusted: adjusted, pickedSide: "AWAY" }, MN);
  const live = { pickStatuses: {} };
  const tickets = [
    ticket(1, [mn("Minnesota +8.5", 7.5, true)]),
    ticket(2, [mn("Minnesota +8.5", 7.5, true)]),
    ticket(5, [mn("Minnesota Golden Gophers +8.5", 7.5, true), over(135.5, true)]),
    ticket(6, [mn("Minnesota Golden Gophers +8.5", 8.5, false)]),
    ticket(10, [over(135.5, true)]),
    ticket(12, [over(135.5, true)]),
    ticket(13, [over(136.5, false)]),
  ];
  const e = computeExposure(openTicketsOf(tickets, live, new Date("2026-12-02T12:00:00.000Z")));
  const stacked = e.summaryLines.filter((s) => s.kind === "STACKED").map((s) => s.text);
  check("Ball State: 135.5 (sent) and 136.5 are genuinely two lines, each named at its own line", stacked.find((t) => t.includes("Ball State")), "Same bet at 2 lines: Ball State over 135.5 (#5, #10 and #12), Ball State over 136.5 (#13).");
  check("Minnesota: +7.5 (sent) and +8.5, each named at its own line (easiest first)", stacked.find((t) => t.includes("Minnesota")), "Same bet at 2 lines: Minnesota Golden Gophers +8.5 (#6), Minnesota +7.5 (#1, #2 and #5).");
  check("Ball State: one exposure key on 4 parlays", e.ranked.find((k) => k.label.startsWith("Ball State"))?.count, 4);
  check("Ball State key names both lines, the line on the most parlays first", e.ranked.find((k) => k.label.startsWith("Ball State"))?.label, "Ball State over 135.5 / 136.5");
  const sameLine = computeExposure([ticket(1, [over(135.5, true)]), ticket(2, [over(135.5, true)])]);
  check("the same sent line twice: one line, not Stacked", [sameLine.stackedGroups.length, sameLine.ranked[0].lines.length], [0, 1]);
  check("labelAtLine: spread keeps its sign, total its number, an unadjusted leg its text", [
    labelAtLine(betOf(mn("Minnesota +8.5", 7.5, true))),
    labelAtLine(betOf(leg({ betType: "SPREAD", betDetail: "Akron -12.5", line: -13.5, lineAdjusted: true }, BS))),
    labelAtLine(betOf(over(135.5, true))),
    labelAtLine(betOf(over(136.5, false))),
  ], ["Minnesota +7.5", "Akron -13.5", "Ball State over 135.5", "Ball State over 136.5"]);
  check("labelAtLine: a whole line written '+9.0' sent at +9.5 reads '+9.5' (never '+9.5.0')", [
    labelAtLine(betOf(leg({ betType: "SPREAD", betDetail: "Missouri State +9.0", line: 9.5, lineAdjusted: true }, { ...BS, eventId: "mo-st", homeTeam: "Wichita State Shockers", awayTeam: "Missouri State Bears" }))),
    labelAtLine(betOf(leg({ betType: "SPREAD", betDetail: "Akron -12", line: -12.5, lineAdjusted: true }, BS))),
  ], ["Missouri State +9.5", "Akron -12.5"]);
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
  // Packers +3.5 against Bears ML is a middle (Bears by 1–3) that wins every way Bears ML loses: a hedge.
  check("Bears ML: on 1 parlay, hedged on 1 (#5), its game", [ml.count, ml.isNew, ml.hedgedOn, ml.partialOn, ml.hedgeTicketIds, ml.hedgeGameId, ml.oppositionKinds], [1, false, 1, 0, ["t5"], "nfl1", ["MIDDLE"]]);
  check("Bears ML: the Bears side is on 2 parlays (ML on #1, spread on #2), N = 2... of 3", [ml.side?.short, ml.side?.name, ml.side?.count, ml.side?.ticketNumbers, ml.others], ["Bears", "Chicago Bears", 2, [1, 2], 3]);
  const sp = legTags(e, cand("Bears -2.5", "SPREAD", -2.5));
  check("Bears -2.5 vs Packers +3.5: a middle, Hedged", [sp.count, sp.hedgedOn, sp.partialOn, sp.side?.count], [1, 1, 0, 2]);
  const exact = legTags(e, cand("Bears -3.5", "SPREAD", -3.5));
  check("Bears -3.5 vs Packers +3.5: the exact opposite, Hedged", [exact.hedgedOn, exact.hedgeTicketIds, exact.partialOn, exact.oppositionKinds], [1, ["t5"], 0, ["NONE"]]);
  const fresh = legTags(e, cand("Over 44.5", "TOTAL", 44.5));
  // Every open parlay holds a side on this game: a game total against a side is a partial hedge (no opposition kind).
  check("a game total against the game's sides: New, partial on every parlay, its side on no parlay", [fresh.count, fresh.isNew, fresh.hedgedOn, fresh.partialOn, fresh.partialTicketIds.sort(), fresh.hedgeGameId, fresh.oppositionKinds, fresh.side?.short, fresh.side?.count], [0, true, 0, 3, ["t1", "t2", "t5"], "nfl1", [], "Over", 0]);
  const team = legTags(e, cand("Bears team total over 24.5", "TEAM_TOTAL", 24.5));
  check("a team total is not a game total: no partial hedge", [team.partialOn, team.hedgeGameId], [0, null]);
  const own = legTags(e, cand("Packers +3.5", "SPREAD", 3.5), "t5");
  check("a parlay's own leg: #1's Bears ML and #2's Bears -3.5 both hedge it; N excludes its own parlay", [own.hedgedOn, own.hedgeTicketIds, own.partialOn, own.partialTicketIds, own.others], [2, ["t1", "t2"], 0, [], 2]);
  check("a parlay's own leg: its own parlay never counts toward its side", legTags(e, cand("Bears ML", "MONEYLINE", null), "t1").side?.ticketNumbers, [2]);
  // #7 holds two hedges (Packers ML and +3.5): it counts once. #8's Packers -6.5 misses a Packers win by 1–6: partial.
  const twoOnOne = computeExposure([ticket(7, [spread("Packers +3.5", 3.5), leg({ betType: "MONEYLINE", betDetail: "Packers ML" })]), ticket(8, [spread("Packers -6.5", -6.5)])]);
  const t2 = legTags(twoOnOne, cand("Bears ML", "MONEYLINE", null));
  check("a parlay with two hedges counts once, as Hedged", [t2.hedgedOn, t2.hedgeTicketIds, t2.partialOn, t2.partialTicketIds], [1, ["t7"], 1, ["t8"]]);
  check("opposition of a bet with itself: none", opposition(betOf(bearsML()), betOf(bearsML())), null);
}

// --- Hedged = wins every way the leg loses; anything else that opposes is a Partial hedge ---
{
  const tags = (on: TicketLeg, b: TicketLeg) => {
    const t = legTags(computeExposure([ticket(1, [on])]), betOf(b));
    return [t.hedgedOn, t.partialOn];
  };
  const packersML = () => leg({ betType: "MONEYLINE", betDetail: "Packers ML" });
  check("ML vs the other team's ML: Hedged", tags(packersML(), bearsML()), [1, 0]);
  check("spread vs the other side of the same line (-3.5 / +3.5): Hedged", tags(spread("Packers +3.5", 3.5), spread("Bears -3.5", -3.5)), [1, 0]);
  check("whole line -3 / +3 (a push both ways): still the exact opposite, Hedged", tags(spread("Packers +3", 3), spread("Bears -3", -3)), [1, 0]);
  check("Over / Under of the same line: Hedged", tags(total("Under 44.5", 44.5), total("Over 44.5", 44.5)), [1, 0]);
  check("a middle (-2.5 / +4.5): Hedged", tags(spread("Packers +4.5", 4.5), spread("Bears -2.5", -2.5)), [1, 0]);
  check("Bears -3 against Packers +4: Hedged (a push at 3 is not a loss)", tags(spread("Packers +4", 4), spread("Bears -3", -3)), [1, 0]);
  check("Packers +11.5 and +12 both read Hedged against Bears -10.5", [tags(spread("Bears -10.5", -10.5), spread("Packers +11.5", 11.5)), tags(spread("Bears -10.5", -10.5), spread("Packers +12", 12))], [[1, 0], [1, 0]]);
  check("both-lose lines (-3.5 / +2.5): Partial", tags(spread("Packers +2.5", 2.5), spread("Bears -3.5", -3.5)), [0, 1]);
  check("ML vs the other team's spread: Partial", tags(spread("Packers -3.5", -3.5), bearsML()), [0, 1]);
  check("Over 44.5 against Under 47: Hedged", tags(total("Under 47", 47), total("Over 44.5", 44.5)), [1, 0]);
  check("Over 44.5 against Under 43.5: Partial", tags(total("Under 43.5", 43.5), total("Over 44.5", 44.5)), [0, 1]);
  check("another period (1H Packers vs full-game Bears): Partial", tags(leg({ betType: "MONEYLINE", betDetail: "Packers 1H ML", period: "FIRST_HALF" }), bearsML()), [0, 1]);
  check("the same player and stat, the other way: Hedged", tags(prop("Caleb Williams under 59.5 rushing yards", 59.5), prop("Caleb Williams over 59.5 rushing yards", 59.5)), [1, 0]);
  check("the same team's other market: neither", tags(spread("Bears -3.5", -3.5), bearsML()), [0, 0]);
  // A game total against a side, either way round: Partial.
  check("Bears ML leg, an Over in another parlay: Partial", tags(total("Over 44.5", 44.5), bearsML()), [0, 1]);
  check("Over leg, Bears ML in another parlay: Partial", tags(bearsML(), total("Over 44.5", 44.5)), [0, 1]);
  check("Under leg, a Packers spread in another parlay: Partial", tags(spread("Packers +3.5", 3.5), total("Under 44.5", 44.5)), [0, 1]);
  check("a 1H total against a full-game side: Partial", tags(leg({ betType: "TOTAL", betDetail: "1H Over 21.5", line: 21.5, period: "FIRST_HALF" }), bearsML()), [0, 1]);
  check("a total on ANOTHER game: neither", tags(leg({ betType: "TOTAL", betDetail: "Over 40.5", line: 40.5 }, G2), bearsML()), [0, 0]);
  check("Cubs ML + Cubs -1.5 style (same team, two markets) stays neither", tags(spread("Bears -1.5", -1.5), bearsML()), [0, 0]);
  check("a prop against a side: still neither", tags(prop("Caleb Williams over 59.5 rushing yards", 59.5), bearsML()), [0, 0]);
  // One count per parlay, Hedged wins: #1 holds the exact opposite (Packers ML) AND an Over.
  const both = legTags(computeExposure([ticket(1, [leg({ betType: "MONEYLINE", betDetail: "Packers ML" }), total("Over 44.5", 44.5)]), ticket(2, [total("Under 44.5", 44.5)])]), betOf(bearsML()));
  check("exact opposite + a total in one parlay: Hedged only; another parlay's Under: Partial", [both.hedgedOn, both.hedgeTicketIds, both.partialOn, both.partialTicketIds], [1, ["t1"], 1, ["t2"]]);
  const overFirst = legTags(computeExposure([ticket(1, [total("Over 44.5", 44.5), leg({ betType: "MONEYLINE", betDetail: "Packers ML" })])]), betOf(bearsML()));
  check("... in either leg order", [overFirst.hedgedOn, overFirst.partialOn], [1, 0]);
  const overExact = legTags(computeExposure([ticket(1, [total("Under 44.5", 44.5), bearsML()])]), betOf(total("Over 44.5", 44.5)));
  check("Over leg: the Under (exact) and a Bears ML in one parlay: Hedged only", [overExact.hedgedOn, overExact.partialOn], [1, 0]);
}

// --- sides: a team in one game across every market; one total's Over or Under at any line ---
{
  const e = computeExposure([
    ticket(1, [bearsML()]),
    ticket(2, [spread("Bears -3.5", -3.5), spread("Bears -6.5", -6.5)]),
    ticket(3, [leg({ betType: "MONEYLINE", betDetail: "Bears 1H ML", period: "FIRST_HALF" })]),
    ticket(4, [spread("Packers +3.5", 3.5)]),
    ticket(5, [total("Over 44.5", 44.5)]),
    ticket(6, [total("Over 47", 47), lionsML()]),
  ]);
  const side = (b: TicketLeg) => {
    const s = legTags(e, betOf(b)).side;
    return s && [s.short, s.count, s.ticketNumbers];
  };
  check("Bears ML: the Bears side on #1-#3 (ML, two spreads on one parlay counted once, 1H ML)", side(bearsML()), ["Bears", 3, [1, 2, 3]]);
  check("Bears +7 (a line no parlay has): the same side, same count", side(spread("Bears +7", 7)), ["Bears", 3, [1, 2, 3]]);
  check("Packers ML: the other side of the game, only #4", side(leg({ betType: "MONEYLINE", betDetail: "Packers ML" })), ["Packers", 1, [4]]);
  check("Over 50: the Over of that total at any line (#5, #6)", side(total("Over 50", 50)), ["Over", 2, [5, 6]]);
  check("Under 44.5: the Under is its own side", side(total("Under 44.5", 44.5)), ["Under", 0, []]);
  check("the summary's name for a total: direction and game", e.sideCounts[Object.keys(e.sideCounts).find((k) => k.includes("|TOTAL|"))!].name, "Over in Packers–Bears");
  check("a side is counted by parlays: #2's two Bears spreads count once", Object.values(e.sideCounts).find((s) => s.short === "Bears")?.count, 3);
  check("another game's team is another side", side(lionsML()), ["Lions", 1, [6]]);
}

// --- Heavy on one side: two legs of ONE parlay on one side of one game ---
{
  const b = (l: TicketLeg) => betOf(l);
  check("Bears ML + Bears -1.5: heavy on one side", sameSideInParlay(b(bearsML()), [b(spread("Bears -1.5", -1.5))]), true);
  check("Over 44.5 + Over 47 on the same total: heavy on one side", sameSideInParlay(b(total("Over 44.5", 44.5)), [b(total("Over 47", 47))]), true);
  check("Bears ML + Packers +3.5: opposite sides, not", sameSideInParlay(b(bearsML()), [b(spread("Packers +3.5", 3.5))]), false);
  check("Bears ML + Over 44.5: a side and a total, not", sameSideInParlay(b(bearsML()), [b(total("Over 44.5", 44.5))]), false);
  check("Bears ML + Lions ML: two games, not", sameSideInParlay(b(bearsML()), [b(lionsML())]), false);
  check("two props on one player's side never count", sameSideInParlay(b(prop("Caleb Williams over 59.5 rushing yards", 59.5)), [b(prop("Caleb Williams over 49.5 rushing yards", 49.5))]), false);
  check("no siblings: not", sameSideInParlay(b(bearsML()), []), false);
}

// --- the game index: a leg is only compared with legs on its own game; tags are worked out once per bet ---
{
  const e = computeExposure([ticket(1, [bearsML(), lionsML()]), ticket(2, [leg({ betType: "MONEYLINE", betDetail: "Packers ML" }), leg({ betType: "MONEYLINE", betDetail: "Vikings ML" }, G2)])]);
  check("one bucket per game id", [e.byGame.size, e.byGame.get("nfl1")?.length, e.noGameId.length], [2, 2, 0]);
  check("the hedge pairs come from within each game only", e.hedgePairs.map((h) => h.gameId).sort(), ["nfl1", "nfl2"]);
  const bet = betOf(bearsML());
  check("a bet's tags are cached on the Exposure (the same object on the next render)", legTags(e, bet) === legTags(e, { ...bet }), true);
  check("...but never across a parlay's own ticket", legTags(e, bet) === legTags(e, bet, "t1"), false);
  // A leg with no game id (none today: both sources require one) still meets the legs of its game (teams + day).
  const noId = computeExposure([ticket(1, [{ ...bearsML(), eventId: "" }]), ticket(2, [leg({ betType: "MONEYLINE", betDetail: "Packers ML" })])]);
  check("a leg without a game id is compared with every leg", [noId.noGameId.length, noId.hedgePairs.length, legTags(noId, betOf(leg({ betType: "MONEYLINE", betDetail: "Packers ML" }))).hedgedOn], [1, 1, 1]);
}

// --- one implementation: no other code path works out a middle range ---
{
  const root = path.resolve(__dirname, "../..");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(d.name) && !/acceptance-test|\.test\./.test(d.name)) files.push(p);
    }
  };
  walk(root);
  const rel = (p: string) => path.relative(root, p).split(path.sep).join("/");
  // The outcome words and the per-margin grading live only in opposition.ts.
  const words = files.filter((f) => /middle if|both lose if|push on \$\{|gradeAt\(|classifyResults\(/.test(fs.readFileSync(f, "utf8"))).map(rel);
  check("middle / both-lose wording and margin grading: only opposition.ts", words, ["lib/parlay/opposition.ts"]);
  // The Swap modal's both-can-win window reads the engine, and agrees with it at every dog line.
  const swapSrc = fs.readFileSync(path.join(root, "lib/parlay/swap-classify.ts"), "utf8");
  check("swap-classify reads opposition.ts (no Math.ceil window of its own)", [/from "@\/lib\/parlay\/opposition"/.test(swapSrc), /Math\.ceil\(ds\.line\)/.test(swapSrc)], [true, false]);
  const PG = { ...G, homeTeam: "Detroit Pistons", awayTeam: "Memphis Grizzlies", leagueName: "NBA", eventId: "nbaX" };
  const cand = (betType: string, detail: string, line: number | null) => candidateOf({ ...PG, betType, period: "FULL_GAME", betDetail: detail, line });
  const bad: string[] = [];
  for (const line of [0.5, 1, 1.5, 3, 5, 5.5, 7, 7.5, 10.5]) {
    const w = bothWinWindow(cand("MONEYLINE", "Pistons ML", null), cand("SPREAD", `Grizzlies +${line}`, line));
    const o = sidesOpposition("Detroit Pistons", 0, "Memphis Grizzlies", line);
    const fromEngine = o.kind === "MIDDLE" ? o.middle : null;
    const fromSwap = w ? `middle if ${w.team} wins by ${w.from === w.to ? w.from : `${w.from}–${w.to}`}` : null;
    if (fromEngine !== fromSwap) bad.push(`+${line}: ${fromSwap} vs ${fromEngine}`);
  }
  check("Swap's window = the engine's middle at every line", bad, []);
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
