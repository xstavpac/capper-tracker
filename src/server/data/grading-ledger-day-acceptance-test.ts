// persistFinalScores' ledger fields (favTeam / totalLine) come from the board of the
// game's own ET START day, and team names match with the sport's alias rows.
//
// 1. ledgerSnapshotDay: the day is the game's ET start day, never the grading run's
//    wall clock. A 22:00 ET tip graded at 00:40 ET the next day reads YESTERDAY's
//    board (getYesterdayOddsForSport); a game older than yesterday reads nothing.
// 2. deriveLedgerFields over that board: the late game gets favTeam / totalLine from
//    yesterday's board, and nothing from today's (the bug this fixes: it kept null).
// 3. Aliases: "LA Clippers", an NCAAB "State" vs "St" pair and NHL "Montréal" match
//    with the sport key. Without it the first two never matched (the other half of
//    the bug).
// 4. yesterdayOddsDateKey is the key getYesterdayOddsForSport reads.
//
// The persistFinalScores wiring (which board is read, how many odds_snapshots
// statements, rows written) is proven on a real Postgres by
// persist-final-scores-ledger-guard-statements-acceptance-test.ts.
//
// Pure: no DB, no network.
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/grading-ledger-day-acceptance-test.ts
import { deriveLedgerFields, ledgerSnapshotDay } from "@/server/data/grading";
import { yesterdayOddsDateKey, type OddsGame } from "@/server/data/odds";
import { easternDateKey } from "@/lib/dates";
import { readFileSync } from "node:fs";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

const game = (sportKey: string, home: string, away: string, at: string, homePrice: number | null, awayPrice: number | null, total: number | null): OddsGame =>
  ({
    id: `${home}|${away}|${at}`,
    sportKey,
    commenceTime: at,
    homeTeam: home,
    awayTeam: away,
    bookmakers: [
      {
        key: "draftkings",
        title: "DraftKings",
        markets: [
          ...(homePrice === null || awayPrice === null
            ? []
            : [{ key: "h2h", outcomes: [{ name: home, price: homePrice }, { name: away, price: awayPrice }] }]),
          ...(total === null ? [] : [{ key: "totals", outcomes: [{ name: "Over", price: -110, point: total }, { name: "Under", price: -110, point: total }] }]),
        ],
      },
    ],
  }) as unknown as OddsGame;

// ============================================================================
// 1. ledgerSnapshotDay - keyed on the game's ET start day
// ============================================================================
// The grading run: 2026-12-06 00:40 ET (05:40 UTC). Today = 12-06, yesterday = 12-05.
const RUN = Date.parse("2026-12-06T05:40:00Z");
const TODAY = easternDateKey(new Date(RUN));
const YESTERDAY = yesterdayOddsDateKey(RUN);
check("run clock: today is 2026-12-06, yesterday 2026-12-05", [TODAY, YESTERDAY], ["2026-12-06", "2026-12-05"]);

// Memphis @ Portland, 2026-12-05 22:00 ET (2026-12-06 03:00 UTC), graded 00:40 ET on 12-06.
const LATE_START = "2026-12-06T03:00:00Z";
check("late game (22:00 ET start, graded 00:40 ET next day) -> yesterday's board", ledgerSnapshotDay(LATE_START, TODAY, YESTERDAY), "yesterday");
check("its UTC date is already 12-06, but the ET start day decides", LATE_START.slice(0, 10), "2026-12-06");
check("a game that started 00:10 ET today -> today's board", ledgerSnapshotDay("2026-12-06T05:10:00Z", TODAY, YESTERDAY), "today");
check("a game starting tonight -> today's board", ledgerSnapshotDay("2026-12-07T00:00:00Z", TODAY, YESTERDAY), "today");
check("yesterday's early game (13:00 ET 12-05) -> yesterday's board", ledgerSnapshotDay("2026-12-05T18:00:00Z", TODAY, YESTERDAY), "yesterday");
check("a game older than yesterday (12-04 22:00 ET) -> skipped, no read", ledgerSnapshotDay("2026-12-05T03:00:00Z", TODAY, YESTERDAY), null);
check("a game a week old -> skipped, no read", ledgerSnapshotDay("2026-11-29T00:00:00Z", TODAY, YESTERDAY), null);
check("an unparseable start -> skipped, no read", ledgerSnapshotDay("not a date", TODAY, YESTERDAY), null);
// The same game graded later in the day (14:00 ET on 12-06) still reads yesterday's board.
const LATER = Date.parse("2026-12-06T19:00:00Z");
check("late game graded at 14:00 ET next day -> still yesterday's board", ledgerSnapshotDay(LATE_START, easternDateKey(new Date(LATER)), yesterdayOddsDateKey(LATER)), "yesterday");
// Graded two ET days later: older than yesterday, skipped.
const TWO_DAYS = Date.parse("2026-12-07T15:00:00Z");
check("late game graded two ET days later -> skipped", ledgerSnapshotDay(LATE_START, easternDateKey(new Date(TWO_DAYS)), yesterdayOddsDateKey(TWO_DAYS)), null);

// ============================================================================
// 2. The late game's ledger comes from yesterday's board
// ============================================================================
const MEM = "Memphis Grizzlies";
const POR = "Portland Trail Blazers";
// Every snapshot keeps only games that hadn't started: the late game is in 12-05's row only.
const yesterdayBoard = [game("basketball_nba", POR, MEM, LATE_START, -162, 136, 224.5)];
// Today's board: same two teams again tonight (a rematch) - must never be taken.
const todayBoard = [game("basketball_nba", POR, MEM, "2026-12-07T03:00:00Z", 120, -140, 230.5)];
const lateRef = new Date(LATE_START);
const pick = (day: ReturnType<typeof ledgerSnapshotDay>) => (day === "today" ? todayBoard : day === "yesterday" ? yesterdayBoard : []);
check(
  "late game: favTeam / totalLine from yesterday's board",
  deriveLedgerFields(pick(ledgerSnapshotDay(LATE_START, TODAY, YESTERDAY)), POR, MEM, lateRef, "basketball_nba"),
  { favTeam: POR, totalLine: 224.5 }
);
check("late game against today's board (the old behavior): null, never the rematch", deriveLedgerFields(todayBoard, POR, MEM, lateRef, "basketball_nba"), { favTeam: null, totalLine: null });
check("older-than-yesterday game: nothing read, null ledger", deriveLedgerFields(pick(null), POR, MEM, lateRef, "basketball_nba"), { favTeam: null, totalLine: null });
// No h2h on the board (a heavy mismatch the books don't price as a moneyline): the
// total is still written, favTeam stays null - unchanged behavior.
check(
  "board with totals but no h2h: totalLine only",
  deriveLedgerFields([game("americanfootball_ncaaf", "Ole Miss Rebels", "Wofford Terriers", "2026-11-21T17:00:00Z", null, null, 60.5)], "Ole Miss Rebels", "Wofford Terriers", new Date("2026-11-21T17:00:00Z"), "americanfootball_ncaaf"),
  { favTeam: null, totalLine: 60.5 }
);

// ============================================================================
// 3. Aliases need the sport key
// ============================================================================
{
  // NBA: ESPN "LA Clippers", Odds API "Los Angeles Clippers". favTeam comes back in
  // the score feed's spelling (it's stored next to GameResult.homeTeam / awayTeam).
  const at = "2026-12-05T03:30:00Z";
  const board = [game("basketball_nba", "Los Angeles Clippers", "Denver Nuggets", at, -130, 110, 228)];
  check("LA Clippers: matches with sportKey, favTeam in ESPN spelling", deriveLedgerFields(board, "LA Clippers", "Denver Nuggets", new Date(at), "basketball_nba"), { favTeam: "LA Clippers", totalLine: 228 });
  check("LA Clippers: the alias is NBA-only (no match under another league's key)", deriveLedgerFields(board, "LA Clippers", "Denver Nuggets", new Date(at), "basketball_ncaab"), { favTeam: null, totalLine: null });
}
{
  // NCAAB: ESPN "Arizona State Sun Devils", Odds API "Arizona St Sun Devils"; the
  // Odds API lists them the other way round (reversed orientation).
  const at = "2026-12-03T02:00:00Z";
  const board = [game("basketball_ncaab", "Arizona St Sun Devils", "Oregon Ducks", at, 140, -165, 147.5)];
  check(
    "NCAAB State vs St (reversed orientation): matches with sportKey",
    deriveLedgerFields(board, "Oregon Ducks", "Arizona State Sun Devils", new Date(at), "basketball_ncaab"),
    { favTeam: "Oregon Ducks", totalLine: 147.5 }
  );
  check(
    "NCAAB State vs St: the State->St fold is NCAAB-only (no match under another sport)",
    deriveLedgerFields(board, "Oregon Ducks", "Arizona State Sun Devils", new Date(at), "basketball_nba"),
    { favTeam: null, totalLine: null }
  );
}
{
  // NHL: ESPN "Montreal Canadiens", Odds API "Montréal Canadiens" - folded by
  // normalizeTeamName, so it matches with the sport key too (no regression).
  const at = "2026-12-06T00:00:00Z";
  const board = [game("icehockey_nhl", "Montréal Canadiens", "Boston Bruins", at, -115, -105, 6.5)];
  check("Montréal: matches with sportKey", deriveLedgerFields(board, "Montreal Canadiens", "Boston Bruins", new Date(at), "icehockey_nhl"), { favTeam: "Montreal Canadiens", totalLine: 6.5 });
}

// ============================================================================
// 4. Wiring pins (structural; the DB-backed statements test proves behavior)
// ============================================================================
const grading = readFileSync("src/server/data/grading.ts", "utf8");
const odds = readFileSync("src/server/data/odds.ts", "utf8");
check("getYesterdayOddsForSport reads yesterdayOddsDateKey()", /export async function getYesterdayOddsForSport\([^)]*\)[^{]*\{\s*const fetchDate = yesterdayOddsDateKey\(\);/.test(odds), true);
check("grading tests the day against yesterdayOddsDateKey", grading.includes("const yesterdayKey = yesterdayOddsDateKey(nowMs);"), true);
check("grading never reads the full past-day blob", grading.includes("getPastDayOddsForSport"), false);
check("write guard unchanged: only when no row or favTeam is null", grading.includes("const needsLedgerFields = !existing || existing.favTeam === null;"), true);
check("deriveLedgerFields passes sportKey to both teamOrientation calls", (grading.match(/teamOrientation\(feed, (g|match), sportKey\)/g) ?? []).length, 2);

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
