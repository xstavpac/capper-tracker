// The prop seeds' write-back (mergeOddsEventBookmakers, odds-projections.ts) against a real Postgres: the merge it
// computes IN Postgres is exactly the JS merge the seeds used to write back (mergePropBookmakersIntoGame,
// nfl-prop-odds.ts), and the summary read (readOddsEventSummaries) tells the seeds what the row holds.
//
//   1. after the UPDATE, the row's data equals games.map(mergePropBookmakersIntoGame) - every case the JS handles:
//      a fetched market replacing the FIRST stored market with its key (a later duplicate key left alone), new markets
//      appended in fetched order, a market fetched twice (the last copy wins, at the first copy's place), a new book
//      appended, a duplicate stored book (only the first merged), games not fetched left byte-for-byte, a game with no
//      books, fetched ids the row doesn't hold ignored;
//   2. a missing row and a non-array `data` write nothing and report false; an empty update writes nothing;
//   3. readOddsEventSummaries returns each game's id / teams / start and the distinct market keys its books carry.
//
// The fake the pure tests use (__fixtures__/fake-odds-snapshot-sql.ts) applies the merge with the JS function, so
// this file is what makes those tests' assertions hold for the real statement.
//
// DB-backed and WRITING: rows under sportKeys prefixed "parity_merge_" (created and deleted by id here). Refuses to
// run unless DATABASE_URL is local (CI's postgres service or a dev database). Run with:
//   npx tsx src/server/data/odds-prop-merge-db-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import type { OddsGame } from "@/server/data/odds";
import { mergeOddsEventBookmakers, readOddsEventSummaries } from "@/server/data/odds-projections";
import { mergePropBookmakersIntoGame } from "@/server/data/nfl-prop-odds";

function hostIsLocal(): boolean {
  try {
    const h = new URL(process.env.DATABASE_URL ?? "").hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

let failures = 0;
// jsonb stores object keys in its own order: compare with keys sorted, arrays (order matters) as they are.
const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v;
function expect(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(canon(actual));
  const e = JSON.stringify(canon(expected));
  const pass = a === e;
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${e?.slice(0, 400)}, got ${a?.slice(0, 400)})`}`);
  if (!pass) failures++;
}

const SPORT = "parity_merge_nfl";
const ODD = "parity_merge_odd";
const DAY = "2026-12-07";
const created: string[] = [];

const o = (name: string, price: number, extra: Record<string, unknown> = {}) => ({ name, price, ...extra });
const mk = (key: string, ...outcomes: ReturnType<typeof o>[]) => ({ key, last_update: "2026-12-07T15:00:00Z", outcomes });
const book = (key: string, markets: unknown[]) => ({ key, title: key, last_update: "2026-12-07T15:00:00Z", markets });

// Loosely typed on purpose: the blob holds what the Odds API sent (extra keys, null points), not exactly OddsGame.
const GAMES = [
  {
    id: "pm-1",
    sport_key: SPORT,
    sportKey: SPORT,
    homeTeam: "Kansas City Chiefs",
    awayTeam: "Denver Broncos",
    commenceTime: "2026-12-07T18:00:00Z",
    bookmakers: [
      book("draftkings", [
        mk("h2h", o("Kansas City Chiefs", -150), o("Denver Broncos", 130)),
        mk("player_anytime_td", o("Yes", 120, { description: "Travis Kelce" })),
        mk("h2h", o("Kansas City Chiefs", -149), o("Denver Broncos", 129)), // a duplicate key: only the first is ever replaced
        mk("spreads", o("Kansas City Chiefs", -110, { point: -3.5 }), o("Denver Broncos", -110, { point: null })),
      ]),
      book("fanduel", [mk("totals", o("Over", -108, { point: 47.5 }), o("Under", -112, { point: 47.5 }))]),
      book("draftkings", [mk("h2h", o("Kansas City Chiefs", -155))]), // a duplicate book: never merged into
    ],
  },
  { id: "pm-2", sportKey: SPORT, homeTeam: "Montréal Canadiens", awayTeam: "São Paulo FC", commenceTime: "2026-12-07T20:00:00Z", bookmakers: [] },
  {
    id: "pm-3",
    sportKey: SPORT,
    homeTeam: "Chicago Bears",
    awayTeam: "Green Bay Packers",
    commenceTime: "2026-12-07T21:25:00Z",
    bookmakers: [book("betmgm", [mk("h2h", o("Chicago Bears", 105.5), o("Green Bay Packers", -125))])],
  },
];

const UPDATES = new Map<string, unknown[]>([
  [
    "pm-1",
    [
      book("draftkings", [
        mk("player_anytime_td", o("Yes", 135, { description: "Travis Kelce" })), // replaces the stored one in place
        mk("player_rush_yds", o("Over", -115, { description: "Isiah Pacheco", point: 62.5 })), // appended
        mk("h2h", o("Kansas City Chiefs", -160)), // replaces the FIRST stored h2h only
        mk("player_rush_yds", o("Over", -120, { description: "Isiah Pacheco", point: 63.5 })), // fetched twice: this copy wins
        mk("player_receptions", o("Over", 100, { description: "Travis Kelce", point: 5.5 })),
      ]),
      book("caesars", [mk("player_anytime_td", o("Yes", 125, { description: "Travis Kelce" }))]), // a new book, appended whole
    ],
  ],
  ["pm-2", [book("betmgm", [mk("player_anytime_td", o("Yes", 300, { description: "Someone" }))])]], // a game with no books
  ["not-in-row", [book("draftkings", [mk("player_anytime_td", o("Yes", 1))])]], // ignored
]);

async function rowData(sportKey: string) {
  return (await prisma.oddsSnapshot.findUnique({ where: { sportKey_fetchDate: { sportKey, fetchDate: DAY } }, select: { data: true } }))?.data;
}

async function main() {
  if (!hostIsLocal()) {
    console.log("SKIP: DATABASE_URL is not a local database - this suite writes fixture rows and only runs locally/CI.");
    return;
  }
  const stale = await prisma.oddsSnapshot.findMany({ where: { sportKey: { in: [SPORT, ODD] } }, select: { id: true } });
  if (stale.length) await prisma.oddsSnapshot.deleteMany({ where: { id: { in: stale.map((r) => r.id) } } });
  for (const [sportKey, data] of [
    [SPORT, GAMES],
    [ODD, { not: "an array" }],
  ] as const) {
    const row = await prisma.oddsSnapshot.create({ data: { sportKey, fetchDate: DAY, data: data as never }, select: { id: true } });
    created.push(row.id);
  }

  const before = (await rowData(SPORT)) as unknown as OddsGame[];
  const updates = UPDATES as unknown as Map<string, OddsGame["bookmakers"]>;

  // 3 (before the write): the summary.
  expect(
    "summary: id, teams, start and the distinct market keys of every game, in row order",
    // (key order follows the database collation; nothing depends on it)
    (await readOddsEventSummaries(SPORT, DAY))?.map((s) => ({ ...s, marketKeys: [...s.marketKeys].sort() })),
    before.map((g) => ({
      id: g.id,
      sportKey: g.sportKey,
      homeTeam: g.homeTeam,
      awayTeam: g.awayTeam,
      commenceTime: g.commenceTime,
      marketKeys: [...new Set(g.bookmakers.flatMap((b) => b.markets.map((m) => m.key)))].sort(),
    }))
  );
  expect("summary: a missing row is null", await readOddsEventSummaries(SPORT, "2001-01-01"), null);
  expect("summary: non-array data reads as no games", await readOddsEventSummaries(ODD, DAY), []);

  // 1: SQL merge == JS merge.
  const expected = before.map((g) => (updates.has(g.id) ? mergePropBookmakersIntoGame(g, updates.get(g.id)!) : g));
  expect("merge: reports the row written", await mergeOddsEventBookmakers(SPORT, DAY, updates), true);
  const after = (await rowData(SPORT)) as unknown as OddsGame[];
  expect("merge: the row equals games.map(mergePropBookmakersIntoGame) exactly", after, expected);
  expect("merge: and differs from before (the case is not vacuous)", JSON.stringify(canon(after)) !== JSON.stringify(canon(before)), true);
  expect("merge: a game not fetched is byte-for-byte untouched", after[2], before[2]);
  // Running it again over the merged row is still the JS merge of the merged row (idempotent like the JS).
  await mergeOddsEventBookmakers(SPORT, DAY, updates);
  expect("merge: re-applied, still equals the JS merge (idempotent)", await rowData(SPORT), expected.map((g) => (updates.has(g.id) ? mergePropBookmakersIntoGame(g, updates.get(g.id)!) : g)));

  // 2: nothing to write.
  expect("merge: missing row -> false", await mergeOddsEventBookmakers(SPORT, "2001-01-01", updates), false);
  expect("merge: non-array data -> false", await mergeOddsEventBookmakers(ODD, DAY, updates), false);
  expect("merge: non-array data left as it was", await rowData(ODD), { not: "an array" });
  expect("merge: an empty update -> false, no statement", await mergeOddsEventBookmakers(SPORT, DAY, new Map()), false);
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(async () => {
    if (created.length) await prisma.oddsSnapshot.deleteMany({ where: { id: { in: created } } }).catch((e) => console.error("cleanup failed", e));
    await prisma.$disconnect();
    console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
    process.exit(failures === 0 ? 0 : 1);
  });
