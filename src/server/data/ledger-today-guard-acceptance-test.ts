// persistFinalScores reads today's odds snapshot for ledger fields (favTeam /
// totalLine) only when an unledgered final starts on today's ET day
// (finalCanLedgerFromTodaySnapshot). This proves the guard changes no output: for
// every run composition below, each final's deriveLedgerFields result under the
// guard (snapshot read only if the guard says so, [] otherwise) is identical to
// the old rule's result (snapshot read whenever any final lacked favTeam).
//
// The fixture snapshot is built the way the seed builds today's row: only games
// that hadn't started at fetch time (refresh-odds, 05:05 UTC = 00:05 ET). That is
// the invariant the guard relies on - see finalCanLedgerFromTodaySnapshot.
//
// Pure: no DB, no network.
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/ledger-today-guard-acceptance-test.ts
import { deriveLedgerFields, finalCanLedgerFromTodaySnapshot } from "@/server/data/grading";
import { easternDateKey } from "@/lib/dates";
import type { OddsGame } from "@/server/data/odds";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

// "Now": 2026-12-02 15:00 UTC = 10:00 ET, so today's ET day is 2026-12-02.
const NOW = new Date("2026-12-02T15:00:00Z");
const TODAY = easternDateKey(NOW);
const FETCHED_AT = new Date("2026-12-02T05:05:00Z"); // refresh-odds, 00:05 ET

type Final = { id: string; homeTeam: string; awayTeam: string; commenceTime: string; favTeam: string | null; hasRow: boolean };

// Past ET day (2026-12-01), no ledger yet.
const PAST_PLAIN: Final = { id: "past-plain", homeTeam: "Denver Nuggets", awayTeam: "Utah Jazz", commenceTime: "2026-12-02T02:00:00Z", favTeam: null, hasRow: true };
// Past ET day, and the same two teams play again today (rematch) - the today
// game IS in the snapshot, but deriveLedgerFields must still not take it.
const PAST_REMATCH: Final = { id: "past-rematch", homeTeam: "Boston Celtics", awayTeam: "Los Angeles Lakers", commenceTime: "2026-12-02T00:30:00Z", favTeam: null, hasRow: true };
// Started 23:30 ET on 2026-12-01 and went final after midnight: a past-day final.
const PAST_AFTER_MIDNIGHT: Final = { id: "past-late", homeTeam: "Sacramento Kings", awayTeam: "Phoenix Suns", commenceTime: "2026-12-02T04:30:00Z", favTeam: null, hasRow: false };
// Today's ET day, started 00:30 ET (after midnight, after the 00:05 ET seed).
const TODAY_EARLY: Final = { id: "today-early", homeTeam: "Golden State Warriors", awayTeam: "Portland Trail Blazers", commenceTime: "2026-12-02T05:30:00Z", favTeam: null, hasRow: false };
// Today's ET day, a lunchtime tip that's already final at "now"... and one already ledgered.
const TODAY_NOON: Final = { id: "today-noon", homeTeam: "Miami Heat", awayTeam: "Orlando Magic", commenceTime: "2026-12-02T12:00:00Z", favTeam: null, hasRow: true };
const TODAY_LEDGERED: Final = { id: "today-ledgered", homeTeam: "Chicago Bulls", awayTeam: "Detroit Pistons", commenceTime: "2026-12-02T12:30:00Z", favTeam: "Chicago Bulls", hasRow: true };

const game = (id: string, home: string, away: string, at: string, homePrice: number, awayPrice: number, total: number): OddsGame =>
  ({
    id,
    sport_key: "basketball_nba",
    commenceTime: at,
    homeTeam: home,
    awayTeam: away,
    bookmakers: [
      {
        key: "book",
        title: "Book",
        markets: [
          { key: "h2h", outcomes: [{ name: home, price: homePrice }, { name: away, price: awayPrice }] },
          { key: "totals", outcomes: [{ name: "Over", price: -110, point: total }, { name: "Under", price: -110, point: total }] },
        ],
      },
    ],
  }) as unknown as OddsGame;

// What the seed would have listed (a superset, incl. games already started at
// 00:05 ET), then filtered exactly as getOddsForSportUncached filters.
const listed = [
  game("o-past-plain", PAST_PLAIN.homeTeam, PAST_PLAIN.awayTeam, PAST_PLAIN.commenceTime, -200, 170, 230.5),
  game("o-past-late", PAST_AFTER_MIDNIGHT.homeTeam, PAST_AFTER_MIDNIGHT.awayTeam, PAST_AFTER_MIDNIGHT.commenceTime, 150, -170, 221),
  game("o-rematch-today", "Boston Celtics", "Los Angeles Lakers", "2026-12-03T00:30:00Z", -300, 250, 228.5),
  game("o-today-early", TODAY_EARLY.homeTeam, TODAY_EARLY.awayTeam, TODAY_EARLY.commenceTime, 130, -150, 233),
  game("o-today-noon", TODAY_NOON.homeTeam, TODAY_NOON.awayTeam, TODAY_NOON.commenceTime, -120, 100, 219.5),
  game("o-today-ledgered", TODAY_LEDGERED.homeTeam, TODAY_LEDGERED.awayTeam, TODAY_LEDGERED.commenceTime, -140, 120, 225),
];
const snapshot = listed.filter((g) => new Date(g.commenceTime) > FETCHED_AT);

check("fixture snapshot holds only games starting on today's ET day or later", snapshot.every((g) => easternDateKey(new Date(g.commenceTime)) >= TODAY), true);
check("fixture snapshot dropped the two already-started past-day games", snapshot.map((g) => g.id), ["o-rematch-today", "o-today-early", "o-today-noon", "o-today-ledgered"]);

const needsLedger = (f: Final) => !f.hasRow || f.favTeam === null;

// The ledger each final would get in one persistFinalScores run, under a rule
// deciding whether that run reads the snapshot. Finals that already have a
// favTeam are skipped by persistFinalScores (needsLedgerFields) under both rules.
function runLedgers(finals: Final[], readsSnapshot: (finals: Final[]) => boolean) {
  const read = readsSnapshot(finals);
  const oddsGames = read ? snapshot : [];
  return {
    read,
    ledgers: finals.map((f) => [f.id, needsLedger(f) ? deriveLedgerFields(oddsGames, f.homeTeam, f.awayTeam, new Date(f.commenceTime)) : null]),
  };
}
const oldRule = (finals: Final[]) => finals.some(needsLedger);
const newRule = (finals: Final[]) => finals.some((f) => needsLedger(f) && finalCanLedgerFromTodaySnapshot(f.commenceTime, TODAY));

const RUNS: [string, Final[]][] = [
  ["past-day finals only (incl. rematch + started-before-midnight)", [PAST_PLAIN, PAST_REMATCH, PAST_AFTER_MIDNIGHT]],
  ["past-day finals + today finals", [PAST_PLAIN, PAST_REMATCH, PAST_AFTER_MIDNIGHT, TODAY_EARLY, TODAY_NOON, TODAY_LEDGERED]],
  ["today finals only", [TODAY_EARLY, TODAY_NOON]],
  ["only an already-ledgered today final", [TODAY_LEDGERED]],
  ["past-day finals + an already-ledgered today final", [PAST_PLAIN, TODAY_LEDGERED]],
];

for (const [label, finals] of RUNS) {
  const before = runLedgers(finals, oldRule);
  const after = runLedgers(finals, newRule);
  check(`${label}: ledger output identical before/after`, after.ledgers, before.ledgers);
}

// The read is skipped exactly where it was pointless.
check("past-day only: old rule read the snapshot, new rule does not", [oldRule(RUNS[0][1]), newRule(RUNS[0][1])], [true, false]);
check("past-day + an already-ledgered today final: old read, new does not", [oldRule(RUNS[4][1]), newRule(RUNS[4][1])], [true, false]);
check("a today final needing a ledger: both rules read", [oldRule(RUNS[2][1]), newRule(RUNS[2][1])], [true, true]);
check("only ledgered finals: neither rule reads", [oldRule(RUNS[3][1]), newRule(RUNS[3][1])], [false, false]);

// Concrete values, so "identical" can't pass on two equally wrong results.
const mixed = Object.fromEntries(runLedgers(RUNS[1][1], newRule).ledgers);
check("past-day final: null ledger", mixed["past-plain"], { favTeam: null, totalLine: null });
check("past-day rematch: never takes today's same-teams game", mixed["past-rematch"], { favTeam: null, totalLine: null });
check("started before midnight, final after: null ledger", mixed["past-late"], { favTeam: null, totalLine: null });
check("today, started 00:30 ET: ledger from today's snapshot", mixed["today-early"], { favTeam: "Portland Trail Blazers", totalLine: 233 });
check("today, noon: ledger from today's snapshot", mixed["today-noon"], { favTeam: "Miami Heat", totalLine: 219.5 });
check("already-ledgered final is not re-derived", mixed["today-ledgered"], null);

// The helper itself.
check("helper: today 00:30 ET counts", finalCanLedgerFromTodaySnapshot(TODAY_EARLY.commenceTime, TODAY), true);
check("helper: yesterday 23:30 ET does not", finalCanLedgerFromTodaySnapshot(PAST_AFTER_MIDNIGHT.commenceTime, TODAY), false);
check("helper: unparseable commenceTime keeps the old behavior (read)", finalCanLedgerFromTodaySnapshot("not a date", TODAY), true);

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
