// readOddsEvents (odds-projections.ts) against a real Postgres: the import's matched-game read returns each game
// EXACTLY as it sits in the row's blob, and numbers it the way the board projection lists it.
//
//   1. batch and fallback statements return the same games, each byte-identical (JSON) to the blob's element;
//   2. `ord` is the element's 1-based position, and the board projection (getBoardGamesProjection) lists the same id at
//      index ord - 1 - the request loader's hydration picks a game by that number;
//   3. a row holding the same id twice returns both, each with its own ord (the loader takes the listed one);
//   4. ids the row lacks are skipped; [] ids, a missing row and a non-array `data` read nothing / [];
//   5. readSnapshotData (the seeded day's whole-row read) equals Prisma's own read of `data`.
//
// DB-backed and WRITING: rows under sportKeys prefixed "parity_events_" (created and deleted by id here). Refuses
// to run unless DATABASE_URL is local (CI's postgres service or a dev database). Run with:
//   npx tsx src/server/data/odds-events-read-db-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import type { OddsGame } from "@/server/data/odds";
import { getBoardGamesProjection, readOddsEvents, readSnapshotData } from "@/server/data/odds-projections";

function hostIsLocal(): boolean {
  try {
    const h = new URL(process.env.DATABASE_URL ?? "").hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)?.slice(0, 300)}, got ${JSON.stringify(actual)?.slice(0, 300)})`}`);
  if (!pass) failures++;
}

const SPORT = "parity_events_nfl";
const ODD = "parity_events_odd";
const DAY = "2026-12-07";
const created: string[] = [];

// Loosely typed on purpose: the blob holds what the Odds API sent (an explicit null point, extra keys), not OddsGame.
const book = (key: string, markets: unknown[]) => ({ key, title: key, last_update: "2026-12-07T15:00:00Z", markets });
const GAMES = [
  {
    id: "pe-1",
    sport_key: SPORT,
    sportKey: SPORT,
    homeTeam: "Kansas City Chiefs",
    awayTeam: "Denver Broncos",
    commenceTime: "2026-12-07T18:00:00Z",
    bookmakers: [
      book("draftkings", [
        { key: "h2h", outcomes: [{ name: "Kansas City Chiefs", price: -150 }, { name: "Denver Broncos", price: 130 }] },
        { key: "spreads", outcomes: [{ name: "Kansas City Chiefs", price: -110, point: -3.5 }, { name: "Denver Broncos", price: -110, point: 3.5 }] },
        { key: "player_anytime_td", outcomes: [{ name: "Yes", description: "Travis Kelce", price: 120 }] },
        { key: "player_rush_yds", outcomes: [{ name: "Over", description: "Isiah Pacheco", price: -115, point: 62.5 }, { name: "Under", description: "Isiah Pacheco", price: -105, point: 62.5 }] },
      ]),
      book("fanduel", [{ key: "totals", outcomes: [{ name: "Over", price: -108, point: 47.5 }, { name: "Under", price: -112, point: null }] }]),
    ],
  },
  { id: "pe-2", sportKey: SPORT, homeTeam: "Montréal Canadiens", awayTeam: "São Paulo FC", commenceTime: "2026-12-07T20:00:00Z", bookmakers: [] },
  {
    id: "pe-3",
    sportKey: SPORT,
    homeTeam: "Chicago Bears",
    awayTeam: "Green Bay Packers",
    commenceTime: "2026-12-07T21:25:00Z",
    bookmakers: [book("betmgm", [{ key: "h2h", outcomes: [{ name: "Chicago Bears", price: 105.5 }, { name: "Green Bay Packers", price: -125 }] }])],
  },
  // The same id again (a re-listed game): both come back, each with its own ord.
  { id: "pe-1", sportKey: SPORT, homeTeam: "Kansas City Chiefs", awayTeam: "Denver Broncos", commenceTime: "2026-12-08T01:20:00Z", bookmakers: [] },
];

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

  const blob = ((await prisma.oddsSnapshot.findUnique({ where: { sportKey_fetchDate: { sportKey: SPORT, fetchDate: DAY } }, select: { data: true } }))!.data ?? []) as unknown as OddsGame[];
  const expectedRows = (ids: string[]) => blob.map((game, i) => ({ ord: i + 1, game })).filter((r) => ids.includes(r.game.id));

  // 1 + 3 + 4: both statements, byte-identical games, both copies of a repeated id, unknown ids skipped.
  for (const kind of ["batch", "fallback"] as const) {
    const ids = ["pe-3", "pe-1", "nope", "pe-2"];
    expect(`${kind}: every asked game the row has, in row order, identical to the blob's element`, await readOddsEvents(SPORT, DAY, ids, kind), expectedRows(ids));
    expect(`${kind}: one id`, await readOddsEvents(SPORT, DAY, ["pe-3"], kind), expectedRows(["pe-3"]));
    expect(`${kind}: no ids -> [] (no statement)`, await readOddsEvents(SPORT, DAY, [], kind), []);
    expect(`${kind}: missing row -> []`, await readOddsEvents(SPORT, "2001-01-01", ["pe-1"], kind), []);
    expect(`${kind}: non-array data -> []`, await readOddsEvents(ODD, DAY, ["pe-1"], kind), []);
  }
  const repeated = await readOddsEvents(SPORT, DAY, ["pe-1"], "batch");
  expect("a repeated id comes back once per copy, numbered by position", repeated.map((r) => [r.ord, r.game.commenceTime]), [[1, "2026-12-07T18:00:00Z"], [4, "2026-12-08T01:20:00Z"]]);

  // 2: the projection lists game ord - 1 under the same id - what hydration relies on.
  const board = (await getBoardGamesProjection(SPORT, DAY)) ?? [];
  const all = await readOddsEvents(SPORT, DAY, ["pe-1", "pe-2", "pe-3"], "batch");
  expect("projection index ord-1 is the same game (id and start)", all.map((r) => [board[r.ord - 1]?.id, board[r.ord - 1]?.commenceTime]), all.map((r) => [r.game.id, r.game.commenceTime]));
  expect("projection keeps every top-level field of each game", board.map((g) => Object.keys(g).sort()), blob.map((g) => Object.keys(g).sort()));

  // 5: the whole-row read.
  expect("readSnapshotData equals Prisma's own read of data", await readSnapshotData(SPORT, DAY), blob);
  expect("readSnapshotData of a missing row is null", await readSnapshotData(SPORT, "2001-01-01"), null);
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
