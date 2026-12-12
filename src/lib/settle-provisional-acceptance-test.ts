// provisionalOutcome (lib/settle.ts): what a pick would settle as if the game
// ended at the current score, one check per rule in its header comment:
//   1. not started / postponed / cancelled -> PENDING
//   2. the pick's slice hasn't started -> PENDING
//   3. slice over and no linescore for it -> PENDING
//   4. inside a slice that opens the game, no linescore -> the current score
//   5. inside a slice that starts later, no linescore -> PENDING
//   6. a linescore-derived slice score -> settled on it, whatever the period
//   7. a would-be PUSH mid-game reads TIED (level moneyline, exact landing)
//   8. no live meaning for the slice / bet -> PENDING
//   9. an over/under whose slice is in play -> PENDING until the number passes
//      the line, then Over WINNING / Under LOSING (liveOverUnderOutcome);
//      below the line a full-game total / team total goes by pace
//      (livePaceOutcome) once PACE_MIN_FRACTION of regulation is played
//  10. a spread in play -> PENDING until the slice's first segment is done
//      (liveSpreadReady), then valued as before
// Pure: imports lib/settle.ts only. Run with:
//   npx tsx src/lib/settle-provisional-acceptance-test.ts
import {
  clockMinutesLeft,
  fractionPlayed,
  livePaceOutcome,
  PACE_MIN_FRACTION,
  paceProjection,
  liveSpreadReady,
  provisionalOutcome,
  spreadWaitFor,
  segmentFromLinescore,
  segmentPeriodRange,
  type ProvisionalGameState,
  type SettleSpec,
} from "@/lib/settle";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const spec = (over: Partial<SettleSpec>): SettleSpec => ({
  betType: "MONEYLINE",
  period: "FULL_GAME",
  line: null,
  side: "HOME",
  totalSide: null,
  nrfi: null,
  ...over,
});
const game = (over: Partial<ProvisionalGameState>): ProvisionalGameState => ({
  status: "live",
  sportKey: "basketball_nba",
  currentPeriod: 3,
  score: { home: 80, away: 75 },
  ...over,
});
const s = (home: number, away: number) => ({ home, away });

// 1. Not started.
expect("preview game -> PENDING", provisionalOutcome(spec({}), null, game({ status: "preview", currentPeriod: null, score: s(0, 0) })), "PENDING");
expect("postponed game -> PENDING", provisionalOutcome(spec({}), null, game({ status: "postponed" })), "PENDING");
expect("cancelled game -> PENDING", provisionalOutcome(spec({}), null, game({ status: "cancelled" })), "PENDING");
expect("live game with no score yet -> PENDING", provisionalOutcome(spec({}), null, game({ score: null })), "PENDING");

// 2. Slice not started.
expect("NBA 2H pick during Q2 -> PENDING", provisionalOutcome(spec({ period: "SECOND_HALF" }), null, game({ currentPeriod: 2 })), "PENDING");
expect("NBA Q3 pick during Q1 -> PENDING", provisionalOutcome(spec({ period: "THIRD_QUARTER" }), null, game({ currentPeriod: 1 })), "PENDING");
expect("NHL P2 pick during P1 -> PENDING", provisionalOutcome(spec({ period: "SECOND_PERIOD" }), null, game({ sportKey: "icehockey_nhl", currentPeriod: 1, score: s(1, 0) })), "PENDING");
expect("MLB 2H (innings 6+) pick in the 3rd -> PENDING", provisionalOutcome(spec({ period: "SECOND_HALF" }), null, game({ sportKey: "baseball_mlb", currentPeriod: 3, score: s(2, 0) })), "PENDING");
expect(
  "slice not started even with a linescore entry passed -> PENDING",
  provisionalOutcome(spec({ period: "SECOND_HALF" }), s(0, 0), game({ currentPeriod: 2 })),
  "PENDING"
);

// 3. Slice over, no linescore.
expect("NBA 1H pick in Q3, no linescore -> PENDING", provisionalOutcome(spec({ period: "FIRST_HALF" }), null, game({ currentPeriod: 3 })), "PENDING");
expect("NBA Q1 pick in Q2, no linescore -> PENDING", provisionalOutcome(spec({ period: "FIRST_QUARTER" }), null, game({ currentPeriod: 2 })), "PENDING");
expect("NHL P1 pick in P2, no linescore -> PENDING", provisionalOutcome(spec({ period: "FIRST_PERIOD" }), null, game({ sportKey: "icehockey_nhl", currentPeriod: 2, score: s(2, 1) })), "PENDING");
expect("MLB F5 pick in the 7th, no linescore -> PENDING", provisionalOutcome(spec({ period: "FIRST_HALF" }), null, game({ sportKey: "baseball_mlb", currentPeriod: 7, score: s(4, 1) })), "PENDING");
expect(
  "NHL 3-way pick in overtime, no linescore -> PENDING",
  provisionalOutcome(spec({ period: "REGULATION", side: "DRAW" }), null, game({ sportKey: "icehockey_nhl", currentPeriod: 4, score: s(2, 2) })),
  "PENDING"
);
expect("NRFI in the 2nd, no linescore -> PENDING", provisionalOutcome(spec({ betType: "NRFI", nrfi: "NO_RUN", side: null }), null, game({ sportKey: "baseball_mlb", currentPeriod: 2, score: s(0, 0) })), "PENDING");
expect("final game, 1H pick, no linescore -> PENDING", provisionalOutcome(spec({ period: "FIRST_HALF" }), null, game({ status: "final", currentPeriod: null })), "PENDING");

// 4. Inside a slice that opens the game, no linescore: the current score.
expect("NBA 1H home ML in Q2, home up -> WINNING", provisionalOutcome(spec({ period: "FIRST_HALF" }), null, game({ currentPeriod: 2, score: s(50, 45) })), "WINNING");
expect("NBA 1H away ML in Q2, home up -> LOSING", provisionalOutcome(spec({ period: "FIRST_HALF", side: "AWAY" }), null, game({ currentPeriod: 2, score: s(50, 45) })), "LOSING");
expect("NBA Q1 total over 55.5 in Q1 at 30-28 -> WINNING", provisionalOutcome(spec({ betType: "TOTAL", period: "FIRST_QUARTER", line: 55.5, side: null, totalSide: "OVER" }), null, game({ currentPeriod: 1, score: s(30, 28) })), "WINNING");
expect("NHL P1 away ML in P1, away up -> WINNING", provisionalOutcome(spec({ period: "FIRST_PERIOD", side: "AWAY" }), null, game({ sportKey: "icehockey_nhl", currentPeriod: 1, score: s(0, 1) })), "WINNING");
expect("MLB F5 home -0.5 in the 4th, home up 2-1 -> WINNING", provisionalOutcome(spec({ betType: "SPREAD", period: "FIRST_HALF", line: -0.5 }), null, game({ sportKey: "baseball_mlb", currentPeriod: 4, score: s(2, 1) })), "WINNING");
expect("NCAAB 1H home ML in the 1st half, home down -> LOSING", provisionalOutcome(spec({ period: "FIRST_HALF" }), null, game({ sportKey: "basketball_ncaab", currentPeriod: 1, score: s(20, 24) })), "LOSING");
expect("NRFI in the 1st, no runs yet -> WINNING", provisionalOutcome(spec({ betType: "NRFI", nrfi: "NO_RUN", side: null }), null, game({ sportKey: "baseball_mlb", currentPeriod: 1, score: s(0, 0) })), "WINNING");
expect("NRFI in the 1st, a run in -> LOSING", provisionalOutcome(spec({ betType: "NRFI", nrfi: "NO_RUN", side: null }), null, game({ sportKey: "baseball_mlb", currentPeriod: 1, score: s(0, 1) })), "LOSING");
expect("YRFI in the 1st, a run in -> WINNING", provisionalOutcome(spec({ betType: "NRFI", nrfi: "YES_RUN", side: null }), null, game({ sportKey: "baseball_mlb", currentPeriod: 1, score: s(1, 0) })), "WINNING");
expect("full-game pick with no period from the feed -> current score", provisionalOutcome(spec({}), null, game({ currentPeriod: null, score: s(70, 60) })), "WINNING");
expect("1H pick with no period from the feed -> PENDING (can't tell if the half is over)", provisionalOutcome(spec({ period: "FIRST_HALF" }), null, game({ currentPeriod: null, score: s(70, 60) })), "PENDING");
expect("full-game pick in overtime -> current score", provisionalOutcome(spec({}), null, game({ currentPeriod: 5, score: s(110, 108) })), "WINNING");

// NHL 3-way, inside regulation: the draw is winning on a level score, both teams losing.
const nhl = (score: { home: number; away: number }, currentPeriod = 2) => game({ sportKey: "icehockey_nhl", currentPeriod, score });
expect("NHL 3-way draw, level in P2 -> WINNING", provisionalOutcome(spec({ period: "REGULATION", side: "DRAW" }), null, nhl(s(1, 1))), "WINNING");
expect("NHL 3-way home, level in P2 -> LOSING (never TIED: a level 3-way is a result)", provisionalOutcome(spec({ period: "REGULATION" }), null, nhl(s(1, 1))), "LOSING");
expect("NHL 3-way home, home up in P3 -> WINNING", provisionalOutcome(spec({ period: "REGULATION" }), null, nhl(s(2, 1), 3)), "WINNING");

// 5. Inside a slice that starts later, no linescore: the current score includes earlier periods.
expect("NBA Q3 pick in Q3, no linescore -> PENDING", provisionalOutcome(spec({ period: "THIRD_QUARTER" }), null, game({ currentPeriod: 3 })), "PENDING");
expect("NBA 2H pick in Q4, no linescore -> PENDING", provisionalOutcome(spec({ period: "SECOND_HALF" }), null, game({ currentPeriod: 4 })), "PENDING");
expect("NHL P3 pick in P3, no linescore -> PENDING", provisionalOutcome(spec({ period: "THIRD_PERIOD" }), null, nhl(s(2, 2), 3)), "PENDING");

// 6. A linescore-derived slice score is used as is.
const ls = [s(25, 30), s(28, 20), s(22, 22)];
const full = s(75, 72);
const fh = segmentFromLinescore("FIRST_HALF", "basketball_nba", ls, full);
expect("NBA 1H slice from the linescore", fh, s(53, 50));
expect("NBA 1H home ML in Q3 with a linescore -> WINNING", provisionalOutcome(spec({ period: "FIRST_HALF" }), fh, game({ currentPeriod: 3, score: full })), "WINNING");
const q3 = segmentFromLinescore("THIRD_QUARTER", "basketball_nba", ls, full);
expect("NBA Q3 home ML in Q3 with a linescore, level quarter -> TIED", provisionalOutcome(spec({ period: "THIRD_QUARTER" }), q3, game({ currentPeriod: 3, score: full })), "TIED");
const sh = segmentFromLinescore("SECOND_HALF", "basketball_nba", ls, full);
expect("NBA 2H home ML in Q3 with a linescore (2H so far 22-22) -> TIED", provisionalOutcome(spec({ period: "SECOND_HALF" }), sh, game({ currentPeriod: 3, score: full })), "TIED");
const mlbInnings = [s(0, 1), s(2, 0), s(0, 0), s(1, 0), s(0, 0), s(0, 3)];
const f5 = segmentFromLinescore("FIRST_HALF", "baseball_mlb", mlbInnings, s(3, 4));
expect("MLB F5 home ML in the 6th with innings -> WINNING (3-1 after five)", provisionalOutcome(spec({ period: "FIRST_HALF" }), f5, game({ sportKey: "baseball_mlb", currentPeriod: 6, score: s(3, 4) })), "WINNING");
expect("final game, F5 from innings -> WINNING", provisionalOutcome(spec({ period: "FIRST_HALF" }), f5, game({ sportKey: "baseball_mlb", status: "final", currentPeriod: null, score: s(3, 4) })), "WINNING");

// 7. Would-be pushes read TIED.
expect("full-game ML level mid-game -> TIED (never PUSH)", provisionalOutcome(spec({}), null, game({ score: s(80, 80) })), "TIED");
expect("full-game ML with no side, level -> TIED", provisionalOutcome(spec({ side: null }), null, game({ score: s(80, 80) })), "TIED");
expect("spread landing exactly on the line mid-game -> TIED", provisionalOutcome(spec({ betType: "SPREAD", line: -5 }), null, game({ score: s(80, 75) })), "TIED");
expect("total landing exactly on the line mid-game -> PENDING (not past it yet)", provisionalOutcome(spec({ betType: "TOTAL", line: 155, side: null, totalSide: "UNDER" }), null, game({ score: s(80, 75) })), "PENDING");
expect("team total landing exactly on the line mid-game -> PENDING (not past it yet)", provisionalOutcome(spec({ betType: "TEAM_TOTAL", line: 75, side: "AWAY", totalSide: "OVER" }), null, game({ score: s(80, 75) })), "PENDING");
expect("spread covering -> WINNING", provisionalOutcome(spec({ betType: "SPREAD", line: -4.5 }), null, game({ score: s(80, 75) })), "WINNING");
expect("spread not covering -> LOSING", provisionalOutcome(spec({ betType: "SPREAD", line: -5.5 }), null, game({ score: s(80, 75) })), "LOSING");
expect("under, total already past the line -> LOSING", provisionalOutcome(spec({ betType: "TOTAL", line: 150.5, side: null, totalSide: "UNDER" }), null, game({ score: s(80, 75) })), "LOSING");
expect("final game, level ML -> TIED (the official push is settleOutcome's)", provisionalOutcome(spec({}), null, game({ status: "final", currentPeriod: null, score: s(20, 20) })), "TIED");

// 8. No live meaning.
expect("NHL 1H pick -> PENDING (hockey has no halves)", provisionalOutcome(spec({ period: "FIRST_HALF" }), null, nhl(s(1, 0), 1)), "PENDING");
expect("NCAAB Q1 pick -> PENDING (NCAAB plays halves)", provisionalOutcome(spec({ period: "FIRST_QUARTER" }), null, game({ sportKey: "basketball_ncaab", currentPeriod: 1, score: s(10, 8) })), "PENDING");
expect("NRFI on an NBA game -> PENDING", provisionalOutcome(spec({ betType: "NRFI", nrfi: "NO_RUN", side: null }), null, game({ currentPeriod: 1, score: s(0, 0) })), "PENDING");
expect("player prop -> PENDING", provisionalOutcome(spec({ betType: "PLAYER_PROP", side: null }), null, game({})), "PENDING");
expect("spread with no line -> PENDING", provisionalOutcome(spec({ betType: "SPREAD", line: null }), null, game({})), "PENDING");
expect("total with no over/under -> PENDING", provisionalOutcome(spec({ betType: "TOTAL", line: 150.5, side: null, totalSide: null }), null, game({})), "PENDING");
expect("unlevel ML with no side -> PENDING", provisionalOutcome(spec({ side: null }), null, game({ score: s(80, 75) })), "PENDING");

// segmentPeriodRange: the feed periods each slice spans.
expect("range NBA 1H", segmentPeriodRange({ betType: "MONEYLINE", period: "FIRST_HALF" }, "basketball_nba"), { first: 1, last: 2 });
expect("range NCAAB 1H", segmentPeriodRange({ betType: "MONEYLINE", period: "FIRST_HALF" }, "basketball_ncaab"), { first: 1, last: 1 });
expect("range MLB F5", segmentPeriodRange({ betType: "MONEYLINE", period: "FIRST_HALF" }, "baseball_mlb"), { first: 1, last: 5 });
expect("range NHL regulation", segmentPeriodRange({ betType: "MONEYLINE", period: "REGULATION" }, "icehockey_nhl"), { first: 1, last: 3 });
expect("range NFL Q4", segmentPeriodRange({ betType: "SPREAD", period: "FOURTH_QUARTER" }, "americanfootball_nfl"), { first: 4, last: 4 });
expect("range MLB NRFI", segmentPeriodRange({ betType: "NRFI", period: "FULL_GAME" }, "baseball_mlb"), { first: 1, last: 1 });
expect("range NHL 1H none", segmentPeriodRange({ betType: "MONEYLINE", period: "FIRST_HALF" }, "icehockey_nhl"), null);

// 9. Over/unders while their slice is in play (liveOverUnderOutcome): PENDING until the
//    number passes the line, then the Over is WINNING and the Under LOSING.
const ou = (o: Partial<SettleSpec>) => spec({ betType: "TOTAL", side: null, ...o });
expect("Over 235.5, Q1 at 18-26 -> PENDING (was LOSING)", provisionalOutcome(ou({ line: 235.5, totalSide: "OVER" }), null, game({ currentPeriod: 1, score: s(18, 26) })), "PENDING");
expect("Under 235.5, Q1 at 18-26 -> PENDING (was WINNING)", provisionalOutcome(ou({ line: 235.5, totalSide: "UNDER" }), null, game({ currentPeriod: 1, score: s(18, 26) })), "PENDING");
expect("Over at tip-off 0-0 -> PENDING", provisionalOutcome(ou({ line: 220.5, totalSide: "OVER" }), null, game({ currentPeriod: 1, score: s(0, 0) })), "PENDING");
expect("Under at tip-off 0-0 -> PENDING", provisionalOutcome(ou({ line: 220.5, totalSide: "UNDER" }), null, game({ currentPeriod: 1, score: s(0, 0) })), "PENDING");
expect("Over past the line mid-game -> WINNING", provisionalOutcome(ou({ line: 150.5, totalSide: "OVER" }), null, game({ currentPeriod: 4, score: s(80, 75) })), "WINNING");
expect("Under past the line mid-game -> LOSING", provisionalOutcome(ou({ line: 150.5, totalSide: "UNDER" }), null, game({ currentPeriod: 4, score: s(80, 75) })), "LOSING");
// Overtime counts as the game nearly over: the projection is the current number (no divide past 100%).
expect("Over one below the line in OT -> LOSING (pace: OT = nearly over)", provisionalOutcome(ou({ line: 156, totalSide: "OVER" }), null, game({ currentPeriod: 5, score: s(80, 75) })), "LOSING");
expect("Under one below the line in OT -> WINNING", provisionalOutcome(ou({ line: 156, totalSide: "UNDER" }), null, game({ currentPeriod: 5, score: s(80, 75) })), "WINNING");
expect("Over with no period from the feed, not past -> PENDING", provisionalOutcome(ou({ line: 220.5, totalSide: "OVER" }), null, game({ currentPeriod: null, score: s(70, 60) })), "PENDING");
expect("team total Over, team not past -> PENDING", provisionalOutcome(ou({ betType: "TEAM_TOTAL", side: "HOME", line: 110.5, totalSide: "OVER" }), null, game({ score: s(80, 75) })), "PENDING");
expect("team total Over, team past -> WINNING", provisionalOutcome(ou({ betType: "TEAM_TOTAL", side: "HOME", line: 79.5, totalSide: "OVER" }), null, game({ score: s(80, 75) })), "WINNING");
expect("team total Under, team past -> LOSING", provisionalOutcome(ou({ betType: "TEAM_TOTAL", side: "AWAY", line: 74.5, totalSide: "UNDER" }), null, game({ score: s(80, 75) })), "LOSING");
expect("team total Under, other team past but own team not -> PENDING", provisionalOutcome(ou({ betType: "TEAM_TOTAL", side: "AWAY", line: 77.5, totalSide: "UNDER" }), null, game({ score: s(80, 75) })), "PENDING");
expect("team total with no side -> PENDING", provisionalOutcome(ou({ betType: "TEAM_TOTAL", side: null, line: 70.5, totalSide: "OVER" }), null, game({ score: s(80, 75) })), "PENDING");
expect("NBA 1H Over in Q2, not past -> PENDING", provisionalOutcome(ou({ period: "FIRST_HALF", line: 112.5, totalSide: "OVER" }), null, game({ currentPeriod: 2, score: s(50, 45) })), "PENDING");
expect("NBA Q1 Under in Q1, past -> LOSING", provisionalOutcome(ou({ period: "FIRST_QUARTER", line: 55.5, totalSide: "UNDER" }), null, game({ currentPeriod: 1, score: s(30, 28) })), "LOSING");
expect("NHL P1 Over 1.5 in P1 at 1-0 -> PENDING", provisionalOutcome(ou({ period: "FIRST_PERIOD", line: 1.5, totalSide: "OVER" }), null, game({ sportKey: "icehockey_nhl", currentPeriod: 1, score: s(1, 0) })), "PENDING");
expect("MLB F5 Under 4.5 in the 3rd at 2-1 -> PENDING", provisionalOutcome(ou({ period: "FIRST_HALF", line: 4.5, totalSide: "UNDER" }), null, game({ sportKey: "baseball_mlb", currentPeriod: 3, score: s(2, 1) })), "PENDING");
expect("MLB F5 Over 4.5 in the 4th at 3-2 -> WINNING", provisionalOutcome(ou({ period: "FIRST_HALF", line: 4.5, totalSide: "OVER" }), null, game({ sportKey: "baseball_mlb", currentPeriod: 4, score: s(3, 2) })), "WINNING");
// A slice already over settles as usual (its score can't move any more).
const f5Done = segmentFromLinescore("FIRST_HALF", "baseball_mlb", [s(1, 0), s(0, 0), s(1, 0), s(0, 1), s(0, 0), s(2, 2)], s(4, 3));
expect("MLB F5 Under 4.5 in the 6th, F5 ended 2-1 -> WINNING (slice over)", provisionalOutcome(ou({ period: "FIRST_HALF", line: 4.5, totalSide: "UNDER" }), f5Done, game({ sportKey: "baseball_mlb", currentPeriod: 6, score: s(4, 3) })), "WINNING");
expect("final game, Under below the line -> WINNING (normal settle)", provisionalOutcome(ou({ line: 220.5, totalSide: "UNDER" }), null, game({ status: "final", currentPeriod: null, score: s(100, 98) })), "WINNING");
expect("final game, Over below the line -> LOSING (normal settle)", provisionalOutcome(ou({ line: 220.5, totalSide: "OVER" }), null, game({ status: "final", currentPeriod: null, score: s(100, 98) })), "LOSING");
expect("final game, total exactly on the line -> TIED (normal settle)", provisionalOutcome(ou({ line: 198, totalSide: "OVER" }), null, game({ status: "final", currentPeriod: null, score: s(100, 98) })), "TIED");
// Moneylines and spreads are unchanged by the over/under rule.
expect("ML unchanged: home up mid-game -> WINNING", provisionalOutcome(spec({}), null, game({ score: s(18, 12) })), "WINNING");
expect("ML unchanged: home down mid-game -> LOSING", provisionalOutcome(spec({}), null, game({ score: s(18, 26) })), "LOSING");

// 10. Spreads wait for the slice's first segment (liveSpreadReady) before they are valued live.
const sp = (o: Partial<SettleSpec>) => spec({ betType: "SPREAD", ...o });
expect("clock 4:32 -> 4.53 min", Math.round((clockMinutesLeft("4:32") ?? 0) * 100) / 100, 4.53);
expect("clock 45.2 s -> 0.75 min", Math.round((clockMinutesLeft("45.2") ?? 0) * 100) / 100, 0.75);
expect("clock unreadable -> null", clockMinutesLeft("Halftime"), null);
expect("NBA -5.5 favourite at tip-off 0-0 -> PENDING (was LOSING)", provisionalOutcome(sp({ line: -5.5 }), null, game({ currentPeriod: 1, clock: "12:00", score: s(0, 0) })), "PENDING");
expect("NBA +5.5 dog at tip-off 0-0 -> PENDING (was WINNING)", provisionalOutcome(sp({ line: 5.5 }), null, game({ currentPeriod: 1, clock: "12:00", score: s(0, 0) })), "PENDING");
expect("NBA spread late in Q1 (0:30 left) -> PENDING", provisionalOutcome(sp({ line: -5.5 }), null, game({ currentPeriod: 1, clock: "0:30", score: s(30, 20) })), "PENDING");
expect("NBA spread at end of Q1 (0:00) -> valued (WINNING)", provisionalOutcome(sp({ line: -5.5 }), null, game({ currentPeriod: 1, clock: "0:00", score: s(30, 20) })), "WINNING");
expect("NBA spread in Q2 -> valued (LOSING)", provisionalOutcome(sp({ line: -12.5 }), null, game({ currentPeriod: 2, clock: "11:40", score: s(30, 20) })), "LOSING");
expect("NBA spread in Q1 with no clock -> PENDING", provisionalOutcome(sp({ line: -5.5 }), null, game({ currentPeriod: 1, score: s(30, 20) })), "PENDING");
expect("spread with no period from the feed -> PENDING", provisionalOutcome(sp({ line: -5.5 }), null, game({ currentPeriod: null, score: s(30, 20) })), "PENDING");
expect("NFL spread in Q2 -> valued", provisionalOutcome(sp({ line: -3 }), null, game({ sportKey: "americanfootball_nfl", currentPeriod: 2, clock: "14:00", score: s(7, 0) })), "WINNING");
expect("NFL spread in Q1 at 7-0 -> PENDING", provisionalOutcome(sp({ line: -3 }), null, game({ sportKey: "americanfootball_nfl", currentPeriod: 1, clock: "2:00", score: s(7, 0) })), "PENDING");
expect("NHL puck line in P1 -> PENDING", provisionalOutcome(sp({ line: -1.5 }), null, game({ sportKey: "icehockey_nhl", currentPeriod: 1, clock: "1:00", score: s(2, 0) })), "PENDING");
expect("NHL puck line in P2 -> valued", provisionalOutcome(sp({ line: -1.5 }), null, game({ sportKey: "icehockey_nhl", currentPeriod: 2, clock: "19:00", score: s(2, 0) })), "WINNING");
expect("NCAAB spread 11:00 left in the 1st half (9 min played) -> PENDING", provisionalOutcome(sp({ line: -4.5 }), null, game({ sportKey: "basketball_ncaab", currentPeriod: 1, clock: "11:00", score: s(20, 10) })), "PENDING");
expect("NCAAB spread 10:00 left in the 1st half (10 min played) -> valued", provisionalOutcome(sp({ line: -4.5 }), null, game({ sportKey: "basketball_ncaab", currentPeriod: 1, clock: "10:00", score: s(20, 10) })), "WINNING");
expect("NCAAB spread, 1st half, no clock -> PENDING until halftime", provisionalOutcome(sp({ line: -4.5 }), null, game({ sportKey: "basketball_ncaab", currentPeriod: 1, score: s(20, 10) })), "PENDING");
expect("NCAAB spread, 2nd half, no clock -> valued", provisionalOutcome(sp({ line: -4.5 }), null, game({ sportKey: "basketball_ncaab", currentPeriod: 2, score: s(40, 30) })), "WINNING");
expect("MLB run line in the 3rd -> PENDING", provisionalOutcome(sp({ line: -1.5 }), null, game({ sportKey: "baseball_mlb", currentPeriod: 3, inningHalf: "Bottom", score: s(3, 0) })), "PENDING");
expect("MLB run line at the top of the 4th -> valued", provisionalOutcome(sp({ line: -1.5 }), null, game({ sportKey: "baseball_mlb", currentPeriod: 4, inningHalf: "Top", score: s(3, 0) })), "WINNING");
expect("MLB run line at the end of the 3rd -> valued", provisionalOutcome(sp({ line: -1.5 }), null, game({ sportKey: "baseball_mlb", currentPeriod: 3, inningHalf: "End", score: s(3, 0) })), "WINNING");
// Period slices: halfway through the slice.
expect("NBA 1H spread in Q1 -> PENDING", provisionalOutcome(sp({ period: "FIRST_HALF", line: -3.5 }), null, game({ currentPeriod: 1, clock: "3:00", score: s(25, 15) })), "PENDING");
expect("NBA 1H spread in Q2 -> valued", provisionalOutcome(sp({ period: "FIRST_HALF", line: -3.5 }), null, game({ currentPeriod: 2, clock: "11:00", score: s(25, 15) })), "WINNING");
expect("NBA Q1 spread with 6:30 left -> PENDING", provisionalOutcome(sp({ period: "FIRST_QUARTER", line: -1.5 }), null, game({ currentPeriod: 1, clock: "6:30", score: s(12, 8) })), "PENDING");
expect("NBA Q1 spread with 6:00 left -> valued", provisionalOutcome(sp({ period: "FIRST_QUARTER", line: -1.5 }), null, game({ currentPeriod: 1, clock: "6:00", score: s(12, 8) })), "WINNING");
expect("MLB F5 run line top of the 3rd -> PENDING", provisionalOutcome(sp({ period: "FIRST_HALF", line: -0.5 }), null, game({ sportKey: "baseball_mlb", currentPeriod: 3, inningHalf: "Top", score: s(1, 0) })), "PENDING");
expect("MLB F5 run line bottom of the 3rd -> valued", provisionalOutcome(sp({ period: "FIRST_HALF", line: -0.5 }), null, game({ sportKey: "baseball_mlb", currentPeriod: 3, inningHalf: "Bottom", score: s(1, 0) })), "WINNING");
expect("wait: NBA full game = 12 min", spreadWaitFor({ first: 1, last: Infinity }, "basketball_nba"), 12);
expect("wait: NBA 2H = 12 min (to the end of Q3)", spreadWaitFor({ first: 3, last: Infinity }, "basketball_nba"), 12);
expect("wait: NCAAB 1H = 10 min", spreadWaitFor({ first: 1, last: 1 }, "basketball_ncaab"), 10);
expect("wait: NHL P2 = 10 min", spreadWaitFor({ first: 2, last: 2 }, "icehockey_nhl"), 10);
expect("wait: MLB 2H = 4 half-innings (top of the 8th)", spreadWaitFor({ first: 6, last: Infinity }, "baseball_mlb"), 4);
expect("ready: NBA 2H spread with 1:00 left in Q3 -> not yet", liveSpreadReady({ first: 3, last: Infinity }, game({ currentPeriod: 3, clock: "1:00" })), false);
expect("ready: NBA 2H spread at the end of Q3 (halfway) -> yes", liveSpreadReady({ first: 3, last: Infinity }, game({ currentPeriod: 3, clock: "0:00" })), true);
expect("ready: NBA 2H spread in Q4 -> yes", liveSpreadReady({ first: 3, last: Infinity }, game({ currentPeriod: 4, clock: "11:59" })), true);
expect("final game, spread -> normal settle (from 0-0 rules: none)", provisionalOutcome(sp({ line: -5.5 }), null, game({ status: "final", currentPeriod: null, score: s(100, 98) })), "LOSING");
// Moneylines are unchanged: valued from the opening tip.
expect("ML unchanged at tip-off 0-0 -> TIED", provisionalOutcome(spec({}), null, game({ currentPeriod: 1, clock: "12:00", score: s(0, 0) })), "TIED");
expect("ML unchanged early in Q1, home up -> WINNING", provisionalOutcome(spec({}), null, game({ currentPeriod: 1, clock: "10:00", score: s(5, 2) })), "WINNING");


// 11. Pace (livePaceOutcome): a full-game total / team total below its line goes by
//     current number / fraction of regulation played, once PACE_MIN_FRACTION is played.
{
  const nba = (period: number, clock: string | null, home: number, away: number) =>
    game({ sportKey: "basketball_nba", currentPeriod: period, clock, score: s(home, away) });
  const near = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 1e-9;
  // Fraction played, clocked sports.
  expect("fraction: NBA Q1 12:00 -> 0", fractionPlayed(nba(1, "12:00", 0, 0)), 0);
  expect("fraction: NBA halftime (Q2 0:00) -> 0.5", fractionPlayed(nba(2, "0:00", 55, 50)), 0.5);
  expect("fraction: NBA Q3 6:00 -> 0.625", fractionPlayed(nba(3, "6:00", 70, 70)), 0.625);
  expect("fraction: NBA OT -> 1 (never past 100%)", fractionPlayed(nba(5, "3:00", 110, 110)), 1);
  expect("fraction: NBA no readable clock -> null", fractionPlayed(nba(3, null, 70, 70)), null);
  expect("fraction: NBA no period -> null", fractionPlayed(game({ currentPeriod: null, clock: "5:00" })), null);
  expect("fraction: NCAAB 2nd half 10:00 -> 0.75", fractionPlayed(game({ sportKey: "basketball_ncaab", currentPeriod: 2, clock: "10:00" })), 0.75);
  expect("fraction: NFL Q2 7:30 -> 0.375", fractionPlayed(game({ sportKey: "americanfootball_nfl", currentPeriod: 2, clock: "7:30" })), 0.375);
  expect("fraction: NHL P2 10:00 -> 0.5", fractionPlayed(game({ sportKey: "icehockey_nhl", currentPeriod: 2, clock: "10:00" })), 0.5);
  expect("fraction: NHL OT -> 1", fractionPlayed(game({ sportKey: "icehockey_nhl", currentPeriod: 4, clock: "2:00" })), 1);
  // MLB: 18 half-innings, a half in progress counted as half played.
  const mlb = (inning: number, half: string, home = 0, away = 0) =>
    game({ sportKey: "baseball_mlb", currentPeriod: inning, inningHalf: half, clock: null, score: s(home, away) });
  expect("fraction: MLB Top 1 -> 0.5/18", fractionPlayed(mlb(1, "Top")), 0.5 / 18);
  expect("fraction: MLB Middle 5 -> 9/18", fractionPlayed(mlb(5, "Middle")), 0.5);
  expect("fraction: MLB Bottom 5 -> 9.5/18", fractionPlayed(mlb(5, "Bottom")), 9.5 / 18);
  expect("fraction: MLB End 9 -> 1", fractionPlayed(mlb(9, "End")), 1);
  expect("fraction: MLB extra innings -> 1", fractionPlayed(mlb(11, "Top")), 1);
  expect("fraction: MLB no half -> null", fractionPlayed(mlb(5, "")), null);

  // Thresholds: nothing before them.
  expect("thresholds per sport", PACE_MIN_FRACTION, {
    basketball_nba: 0.1, basketball_wnba: 0.1, basketball_ncaab: 0.1,
    americanfootball_nfl: 0.15, americanfootball_ncaaf: 0.15, icehockey_nhl: 0.15, baseball_mlb: 0.15,
  });
  expect("NBA Q1 8:00 (8% played): Over stays PENDING", provisionalOutcome(ou({ line: 220.5, totalSide: "OVER" }), null, nba(1, "8:00", 12, 10)), "PENDING");
  expect("NBA Q1 6:00 (12.5% played) 16-14: projection 240", paceProjection(30, nba(1, "6:00", 16, 14)), 240);
  expect("NBA Q1 6:00 16-14: Over 220.5 -> WINNING (on pace for 240)", provisionalOutcome(ou({ line: 220.5, totalSide: "OVER" }), null, nba(1, "6:00", 16, 14)), "WINNING");
  expect("NBA Q1 6:00 16-14: Under 220.5 -> LOSING", provisionalOutcome(ou({ line: 220.5, totalSide: "UNDER" }), null, nba(1, "6:00", 16, 14)), "LOSING");
  expect("NBA halftime 50-48: Over 220.5 -> LOSING (on pace for 196)", provisionalOutcome(ou({ line: 220.5, totalSide: "OVER" }), null, nba(2, "0:00", 50, 48)), "LOSING");
  expect("NBA halftime 50-48: Under 220.5 -> WINNING", provisionalOutcome(ou({ line: 220.5, totalSide: "UNDER" }), null, nba(2, "0:00", 50, 48)), "WINNING");
  expect("NBA halftime 55-55: Over 220 -> TIED (on pace exactly for the line)", provisionalOutcome(ou({ line: 220, totalSide: "OVER" }), null, nba(2, "0:00", 55, 55)), "TIED");
  // The pace can flip a pick back and forth during a game.
  expect("NBA Q3 6:00 72-70 (142 of 0.625): Over 225.5 -> WINNING", provisionalOutcome(ou({ line: 225.5, totalSide: "OVER" }), null, nba(3, "6:00", 72, 70)), "WINNING");
  expect("NBA Q4 6:00 92-90 (182 of 0.875): Over 225.5 -> LOSING", provisionalOutcome(ou({ line: 225.5, totalSide: "OVER" }), null, nba(4, "6:00", 92, 90)), "LOSING");
  // Past the line is still called at once, whatever the pace.
  expect("NBA Q1 10:00 past the line: Over 3.5 at 4-2 -> WINNING (called, before the threshold)", provisionalOutcome(ou({ line: 3.5, totalSide: "OVER" }), null, nba(1, "10:00", 4, 2)), "WINNING");
  // Team totals read the team's own score.
  expect("team total: Lakers (home) Over 112.5 at halftime 60-40 -> WINNING (on pace for 120)", provisionalOutcome(ou({ betType: "TEAM_TOTAL", side: "HOME", line: 112.5, totalSide: "OVER" }), null, nba(2, "0:00", 60, 40)), "WINNING");
  expect("team total: Celtics (away) Over 112.5 at halftime 60-40 -> LOSING (on pace for 80)", provisionalOutcome(ou({ betType: "TEAM_TOTAL", side: "AWAY", line: 112.5, totalSide: "OVER" }), null, nba(2, "0:00", 60, 40)), "LOSING");
  expect("team total: Celtics Under 112.5 at halftime 60-40 -> WINNING", provisionalOutcome(ou({ betType: "TEAM_TOTAL", side: "AWAY", line: 112.5, totalSide: "UNDER" }), null, nba(2, "0:00", 60, 40)), "WINNING");
  // Period totals do not use pace: they keep the passed-the-line rule.
  expect("NBA 1H Over 112.5 in Q2 6:00 at 50-45: no pace -> PENDING", provisionalOutcome(ou({ period: "FIRST_HALF", line: 112.5, totalSide: "OVER" }), null, nba(2, "6:00", 50, 45)), "PENDING");
  expect("NBA Q1 Over 55.5 in Q1 6:00 at 20-18: no pace -> PENDING", provisionalOutcome(ou({ period: "FIRST_QUARTER", line: 55.5, totalSide: "OVER" }), null, nba(1, "6:00", 20, 18)), "PENDING");
  // Hockey and baseball.
  const nhl = (period: number, clock: string, home: number, away: number) =>
    game({ sportKey: "icehockey_nhl", currentPeriod: period, clock, score: s(home, away) });
  expect("NHL P1 12:00 (13% played) 1-0: Over 6.5 stays PENDING", provisionalOutcome(ou({ line: 6.5, totalSide: "OVER" }), null, nhl(1, "12:00", 1, 0)), "PENDING");
  expect("NHL P2 10:00 2-1: Over 6.5 -> LOSING (on pace for 6)", provisionalOutcome(ou({ line: 6.5, totalSide: "OVER" }), null, nhl(2, "10:00", 2, 1)), "LOSING");
  expect("NHL P2 10:00 2-2: Over 6.5 -> WINNING (on pace for 8)", provisionalOutcome(ou({ line: 6.5, totalSide: "OVER" }), null, nhl(2, "10:00", 2, 2)), "WINNING");
  expect("NHL OT 3-3: Under 6.5 -> WINNING (OT = nearly over, projection 6)", provisionalOutcome(ou({ line: 6.5, totalSide: "UNDER" }), null, nhl(4, "4:00", 3, 3)), "WINNING");
  expect("MLB Top 2 (2.5 of 18 half-innings) 1-0: Under 8.5 stays PENDING", provisionalOutcome(ou({ line: 8.5, totalSide: "UNDER" }), null, mlb(2, "Top", 1, 0)), "PENDING");
  expect("MLB Middle 2 1-0: Under 8.5 -> WINNING (on pace for 6)", provisionalOutcome(ou({ line: 8.5, totalSide: "UNDER" }), null, mlb(2, "Middle", 1, 0)), "WINNING");
  expect("MLB Middle 5 3-2: Over 8.5 -> WINNING (on pace for 10)", provisionalOutcome(ou({ line: 8.5, totalSide: "OVER" }), null, mlb(5, "Middle", 3, 2)), "WINNING");
  expect("MLB extra innings 4-4: Over 8.5 -> LOSING (projection 8)", provisionalOutcome(ou({ line: 8.5, totalSide: "OVER" }), null, mlb(10, "Top", 4, 4)), "LOSING");
  // Without a readable clock the pick keeps the old rule (no guess from finished periods alone).
  expect("NBA Q3, no clock, below the line -> PENDING", provisionalOutcome(ou({ line: 220.5, totalSide: "OVER" }), null, nba(3, null, 70, 68)), "PENDING");
  expect("livePaceOutcome alone: too early -> PENDING", livePaceOutcome(4, 220.5, "OVER", nba(1, "11:00", 2, 2)), "PENDING");
  expect("paceProjection: MLB Middle 5, 5 runs -> 10", near(paceProjection(5, mlb(5, "Middle")), 10), true);
}

if (failures > 0) {
  console.log(`\n${failures} assertion(s) failed`);
  process.exit(1);
}
console.log("\nAll provisionalOutcome checks passed.");
