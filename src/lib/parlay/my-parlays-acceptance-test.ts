// Proof for my-parlays.ts (My Parlays tickets: the save request, the stored legs, leg and ticket status). Pure: no DB.
// Run with:
//   npx tsx src/lib/parlay/my-parlays-acceptance-test.ts
import {
  betKeyAtLine,
  buildTicketLegs,
  hybridLegKey,
  hybridTicketInput,
  hybridTicketLeg,
  legStatusOf,
  ownLegIdsToRead,
  parseSaveTicketInput,
  pickIdsToRead,
  pickTicketLeg,
  standardTicketInput,
  ticketState,
  type PickBetRow,
  type SavePickLeg,
  type Ticket,
  type TicketLeg,
} from "@/lib/parlay/my-parlays";
import { resolveParlayStatus } from "@/lib/parlay/parlay-status";
import { resolveParlayStatus as fromGrading } from "@/server/data/parlay-grading";
import { betKeyOf } from "@/lib/parlay/selection";
import { describePick } from "@/lib/parlay/relationship-classifier";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const GAME = { eventId: "ev1", leagueName: "NFL", homeTeam: "Chicago Bears", awayTeam: "Green Bay Packers", gameTime: "2099-01-01T18:00:00.000Z" };
const row = (o: Partial<PickBetRow>): PickBetRow => ({
  id: "p1",
  betType: "SPREAD",
  period: "FULL_GAME",
  betDetail: "Bears -3.5",
  line: -3.5,
  pickedSide: "HOME",
  playerName: null,
  propMarket: null,
  homeTeam: "Chicago Bears",
  awayTeam: "Green Bay Packers",
  ...o,
});
const pickLeg = (o: Partial<SavePickLeg> = {}): SavePickLeg => ({ kind: "PICK", ...GAME, pickId: "p1", odds: -110, sentLine: null, ...o });

// --- resolveParlayStatus moved, same rule from both paths ---
check("resolveParlayStatus re-exported from parlay-grading is the same function", fromGrading === resolveParlayStatus, true);
check("one LOSS decides", resolveParlayStatus(["WIN", "PENDING", "LOSS"]), "LOSS");
check("pending waits", resolveParlayStatus(["WIN", "PENDING"]), null);
check("all pushed -> PUSH", resolveParlayStatus(["PUSH", "CANCELLED"]), "PUSH");

// --- parseSaveTicketInput ---
const good = { mode: "STANDARD", legs: [pickLeg()] };
check("a good request parses", parseSaveTicketInput(good) !== null, true);
check("no legs -> refused", parseSaveTicketInput({ mode: "STANDARD", legs: [] }), null);
check("a bad mode -> refused", parseSaveTicketInput({ ...good, mode: "X" }), null);
check("odds under 100 in size -> refused", parseSaveTicketInput({ mode: "STANDARD", legs: [pickLeg({ odds: 50 })] }), null);
check("a bad game time -> refused", parseSaveTicketInput({ mode: "STANDARD", legs: [pickLeg({ gameTime: "nope" })] }), null);
check("the same pick twice -> refused", parseSaveTicketInput({ mode: "STANDARD", legs: [pickLeg(), pickLeg()] }), null);
check("a Hybrid leg in a Standard parlay -> refused", parseSaveTicketInput({ mode: "STANDARD", legs: [{ kind: "HYBRID", ...GAME, marketKey: "h2h", outcomeName: "Chicago Bears", point: null, odds: 120 }] }), null);
check("a pick leg in a Hybrid parlay -> refused", parseSaveTicketInput({ mode: "HYBRID", legs: [pickLeg()] }), null);
check("h2h with a point -> refused", parseSaveTicketInput({ mode: "HYBRID", legs: [{ kind: "HYBRID", ...GAME, marketKey: "h2h", outcomeName: "Chicago Bears", point: 3, odds: 120 }] }), null);
check("a userId in the request is not carried", JSON.stringify(parseSaveTicketInput({ ...good, userId: "someone" })).includes("someone"), false);
check("26 legs -> refused (cap 25)", parseSaveTicketInput({ mode: "STANDARD", legs: Array.from({ length: 26 }, (_, i) => pickLeg({ pickId: "p" + i })) }), null);

// --- pickTicketLeg ---
const plain = pickTicketLeg(pickLeg(), row({}));
check("plain leg: the pick's line, not adjusted", [plain.line, plain.lineAdjusted, plain.pickId], [-3.5, false, "p1"]);
check(
  "plain leg: betKey is betKeyOf at the board game",
  plain.betKey,
  betKeyOf({ gameId: "ev1", betType: "SPREAD", period: "FULL_GAME", rawBetDetail: "Bears -3.5", line: -3.5, homeTeam: GAME.homeTeam, awayTeam: GAME.awayTeam, gameTime: GAME.gameTime, leagueName: "NFL" })
);
const adj = pickTicketLeg(pickLeg({ sentLine: -2.5 }), row({}));
check("adjusted leg: the sent line, flagged", [adj.line, adj.lineAdjusted], [-2.5, true]);
check("adjusted leg: betKey ends in the sent line", adj.betKey.endsWith("|-2.5"), true);
check("sentLine equal to the pick's is not an adjustment", pickTicketLeg(pickLeg({ sentLine: -3.5 }), row({})).lineAdjusted, false);
const prop = pickTicketLeg(pickLeg({ sentLine: 64.5 }), row({ betType: "PLAYER_PROP", betDetail: "Caleb Williams over 59.5 rushing yards", line: 59.5, pickedSide: null }));
check("adjusted prop: betKey carries the sent line, not the text's", prop.betKey.endsWith("|64.5"), true);
check("adjusted prop key differs from the unadjusted one", prop.betKey !== betKeyAtLine({ ...GAME, betType: "PLAYER_PROP", period: "FULL_GAME", betDetail: "Caleb Williams over 59.5 rushing yards" }, 59.5, false), true);
const crossed = pickTicketLeg(pickLeg(), row({ homeTeam: "Green Bay Packers", awayTeam: "Chicago Bears", pickedSide: "AWAY" }));
check("row teams crossed vs the board (neutral site): pickedSide flipped to the board's", crossed.pickedSide, "HOME");
check("row teams the same as the board: pickedSide kept", plain.pickedSide, "HOME");

// --- hybridTicketLeg ---
const hs = hybridTicketLeg({ kind: "HYBRID", ...GAME, marketKey: "alternate_spreads", outcomeName: "Green Bay Packers", point: 6.5, odds: -150 });
check("hybrid spread: SPREAD, signed text, AWAY, no pick", [hs.betType, hs.betDetail, hs.pickedSide, hs.pickId, hs.line], ["SPREAD", "Green Bay Packers +6.5", "AWAY", null, 6.5]);
const hsDesc = describePick({ betType: hs.betType, period: hs.period, betDetail: hs.betDetail, line: hs.line }, { homeTeam: GAME.homeTeam, awayTeam: GAME.awayTeam, gameTime: new Date(GAME.gameTime), sportName: "NFL" });
check("hybrid spread: the classifier reads its team", [hsDesc.status, hsDesc.direction], ["OK", "Green Bay Packers"]);
const ht = hybridTicketLeg({ kind: "HYBRID", ...GAME, marketKey: "alternate_totals", outcomeName: "Under", point: 47.5, odds: -120 });
const htDesc = describePick({ betType: ht.betType, period: ht.period, betDetail: ht.betDetail, line: ht.line }, { homeTeam: GAME.homeTeam, awayTeam: GAME.awayTeam, gameTime: new Date(GAME.gameTime), sportName: "NFL" });
check("hybrid total: TOTAL Under 47.5, no side", [ht.betType, ht.betDetail, ht.pickedSide, htDesc.direction], ["TOTAL", "Under 47.5", null, "UNDER"]);
const hm = hybridTicketLeg({ kind: "HYBRID", ...GAME, marketKey: "h2h", outcomeName: "Chicago Bears", point: null, odds: -200 });
check("hybrid ML: MONEYLINE, HOME, no line", [hm.betType, hm.betDetail, hm.pickedSide, hm.line], ["MONEYLINE", "Chicago Bears ML", "HOME", null]);
const sameBetFromPick = pickTicketLeg(pickLeg({ pickId: "p2" }), row({ id: "p2", betType: "MONEYLINE", betDetail: "Bears ML", line: null }));
check("a hybrid ML and a pick on the same team's ML share a betKey", hm.betKey, sameBetFromPick.betKey);

// --- buildTicketLegs ---
const rows = new Map([["p1", row({})]]);
const built = buildTicketLegs({ mode: "STANDARD", legs: [pickLeg(), pickLeg({ pickId: "not-mine" })] }, rows);
check("a pick that isn't the user's is left out", built?.map((l) => l.pickId), ["p1"]);
check("no leg left -> null", buildTicketLegs({ mode: "STANDARD", legs: [pickLeg({ pickId: "not-mine" })] }, rows), null);

// --- standardTicketInput (the browser side of the tap) ---
const games = new Map([["p1", GAME], ["p2", GAME], ["p3", GAME]]);
const std = standardTicketInput(
  "YOUR_PICKS",
  [
    { pickId: "p1", status: "matched", fanDuelOdds: -105, pickOdds: -110, sentLine: null },
    { pickId: "p2", status: "adjusted", fanDuelOdds: -120, pickOdds: -110, sentLine: { fanDuel: -2.5 } },
    { pickId: "p3", status: "not_found", fanDuelOdds: null, pickOdds: -110, sentLine: null },
    { pickId: "p9", status: "matched", fanDuelOdds: 100, pickOdds: 100, sentLine: null },
  ],
  games
);
check("only sent legs with a known game, FanDuel's odds, the adjusted line", std?.legs.map((l) => (l.kind === "PICK" ? [l.pickId, l.odds, l.sentLine] : null)), [["p1", -105, null], ["p2", -120, -2.5]]);
check("mode carried", std?.mode, "YOUR_PICKS");
check("nothing sent -> null", standardTicketInput("STANDARD", [{ pickId: "p3", status: "line_unavailable", fanDuelOdds: null, pickOdds: -110, sentLine: null }], games), null);

// --- hybridTicketInput ---
const hl = { eventId: "ev1", homeTeam: GAME.homeTeam, awayTeam: GAME.awayTeam, commenceTime: GAME.gameTime, sport: "NFL", marketKey: "alternate_spreads" as const, outcomeName: "Chicago Bears", point: -1.5, price: -140 };
const hi = hybridTicketInput([hl], new Map([[hybridLegKey(hl), -150]]));
check("hybrid input at FanDuel's price, league from sport", hi?.legs.map((l) => [l.kind, l.odds, l.leagueName]), [["HYBRID", -150, "NFL"]]);
check("hybrid input parses back", parseSaveTicketInput(hi) !== null, true);
check("no FanDuel price -> the hybrid's own", hybridTicketInput([hl], new Map())?.legs[0].odds, -140);

// --- leg and ticket status ---
const tl = (o: Partial<TicketLeg>): TicketLeg => ({ ...plain, id: "l1", legIndex: 0, ...o }) as TicketLeg;
const NOW = new Date("2099-01-02T12:00:00.000Z");
check("leg with a pick on its own line takes the pick's status", legStatusOf(tl({ pickId: "p1" }), { pickStatuses: { p1: "WIN" } }), "WIN");
check("adjusted leg: not graded yet", legStatusOf(tl({ pickId: "p1", lineAdjusted: true }), { pickStatuses: { p1: "WIN" } }), "NOT_GRADED");
check("hybrid leg: not graded yet", legStatusOf(tl({ pickId: null }), { pickStatuses: {} }), "NOT_GRADED");
check("hybrid leg with its own grade", legStatusOf(tl({ id: "l9", pickId: null }), { pickStatuses: {}, ownStatuses: { l9: "LOSS" } }), "LOSS");
check("own PENDING is still not graded", legStatusOf(tl({ id: "l9", pickId: null }), { pickStatuses: {}, ownStatuses: { l9: "PENDING" } }), "NOT_GRADED");
check("deleted pick (SetNull) -> not graded yet", legStatusOf(tl({ pickId: null }), { pickStatuses: { p1: "WIN" } }), "NOT_GRADED");
check("adjusted leg with its own grade", legStatusOf(tl({ id: "l8", pickId: "p1", lineAdjusted: true }), { pickStatuses: { p1: "LOSS" }, ownStatuses: { l8: "WIN" } }), "WIN");
check("own-graded legs read by leg id: adjusted + hybrid, never a plain pick leg", ownLegIdsToRead([{ id: "t", number: 1, sentAt: "", mode: "STANDARD", legs: [tl({ id: "a", pickId: "p1" }), tl({ id: "b", pickId: "p2", lineAdjusted: true }), tl({ id: "c", pickId: null })] }]), ["b", "c"]);

const ticket = (legs: Partial<TicketLeg>[]): Ticket => ({ id: "t", number: 1, sentAt: GAME.gameTime, mode: "STANDARD", legs: legs.map((l, i) => tl({ id: "l" + i, legIndex: i, ...l })) });
const s1 = ticketState(ticket([{ pickId: "a" }, { pickId: "b" }]), { pickStatuses: { a: "WIN", b: "WIN" } }, NOW);
check("all legs won -> settled WIN", [s1.result, s1.settled, s1.someNotGraded], ["WIN", true, false]);
const s2 = ticketState(ticket([{ pickId: "a" }, { pickId: null }]), { pickStatuses: { a: "LOSS" } }, NOW);
check("a LOSS with a leg not graded -> settled LOSS", [s2.result, s2.settled], ["LOSS", true]);
const s3 = ticketState(ticket([{ pickId: "a" }, { pickId: null }]), { pickStatuses: { a: "WIN" } }, new Date("2099-01-01T20:00:00.000Z"));
check("a WIN with a leg not graded, games 2h ago -> open", [s3.result, s3.settled], [null, false]);
const s4 = ticketState(ticket([{ pickId: "a" }, { pickId: null }]), { pickStatuses: { a: "WIN" } }, NOW);
check("same, games 18h ago -> settled, some legs not graded", [s4.result, s4.settled, s4.someNotGraded], [null, true, true]);
const s5 = ticketState(ticket([{ pickId: "a", gameTime: "2099-01-01T18:00:00.000Z" }, { pickId: "b", gameTime: "2099-01-02T10:00:00.000Z" }]), { pickStatuses: { a: "WIN", b: "PENDING" } }, NOW);
check("one game only 2h past -> still open", s5.settled, false);
check("pickIdsToRead: only legs taking their pick's grade, once each", pickIdsToRead([ticket([{ pickId: "a" }, { pickId: "a" }, { pickId: "b", lineAdjusted: true }, { pickId: null }])]), ["a"]);

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
