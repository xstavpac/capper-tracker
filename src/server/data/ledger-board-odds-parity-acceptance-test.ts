// Parity: persistFinalScores' ledger read (grading.ts) moves from the full odds
// snapshot (getOddsForSport) to the projected board (getBoardOddsForSport).
//
// deriveLedgerFields reads, from an odds game: id/teams/commenceTime (top level,
// kept whole by the projection) and the FIRST h2h and FIRST totals market found
// walking the bookmakers in order (grading.ts findMarket). The projection
// (odds-projections.ts getBoardGamesProjection) keeps bookmakers[0] plus the first
// book carrying each of h2h / spreads / totals, each cut to those three markets in
// stored order - so the first h2h / totals market is the same object either way.
// This test proves it on the real SQL: for every case, deriveLedgerFields over the
// projected row equals deriveLedgerFields over the full row, and equals the value
// written down by hand (so a case can't pass by both sides being null).
//
// Cases: h2h home favourite; h2h away favourite with the feed's orientation
// reversed (neutral site); a first book with no totals (totals in a later book,
// an alternate_totals market ahead of it); a first book with no h2h; duplicate
// h2h markets in one book (the first wins); a game with no bookmakers; a feed game
// missing from the board entirely; a game on another ET day; a same-day same-teams
// pair (closest start wins). Plus: the projection keeps every game and never adds
// a book or market the full row lacks.
//
// DB-backed and WRITING: one odds_snapshots row under a fixture sportKey
// (`__LedgerParity__`), deleted by its id. Refuses to run unless DATABASE_URL is
// a local database.
//   npx tsx src/server/data/ledger-board-odds-parity-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import { deriveLedgerFields } from "@/server/data/grading";
import { getBoardGamesProjection } from "@/server/data/odds-projections";
import type { OddsGame } from "@/server/data/odds";

function hostOf(url: string | undefined): string {
  try {
    return new URL(url ?? "").hostname;
  } catch {
    return "";
  }
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostOf(process.env.DATABASE_URL))) {
  console.log("SKIP: DATABASE_URL is not a local database - this test writes a fixture row and only runs against localhost/127.0.0.1.");
  process.exit(0);
}

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

const SPORT_KEY = "__LedgerParity__";
const FETCH_DATE = "2026-12-03";
// 7:00 PM ET on FETCH_DATE.
const T = "2026-12-04T00:00:00Z";
const at = (iso: string) => new Date(iso);

type Market = OddsGame["bookmakers"][number]["markets"][number];
const h2h = (home: string, away: string, homePrice: number, awayPrice: number): Market => ({
  key: "h2h",
  outcomes: [
    { name: home, price: homePrice },
    { name: away, price: awayPrice },
  ],
});
const totals = (point: number): Market => ({
  key: "totals",
  outcomes: [
    { name: "Over", price: -110, point },
    { name: "Under", price: -110, point },
  ],
});
const spreads = (home: string, away: string, point: number): Market => ({
  key: "spreads",
  outcomes: [
    { name: home, price: -110, point: -point },
    { name: away, price: -110, point },
  ],
});
const alt = (key: string, point: number): Market => ({ key, outcomes: [{ name: "Over", price: 120, point }] });
const book = (key: string, markets: Market[]) => ({ key, title: key.toUpperCase(), markets });
const game = (id: string, home: string, away: string, commenceTime: string, bookmakers: OddsGame["bookmakers"]): OddsGame => ({
  id,
  sportKey: SPORT_KEY,
  homeTeam: home,
  awayTeam: away,
  commenceTime,
  bookmakers,
});

const GAMES: OddsGame[] = [
  // 1. h2h home favourite, totals in the first book; extra books after.
  game("g-home-fav", "Boston Celtics", "Miami Heat", T, [
    book("fanduel", [h2h("Boston Celtics", "Miami Heat", -200, 170), spreads("Boston Celtics", "Miami Heat", 5.5), totals(221.5)]),
    book("draftkings", [h2h("Boston Celtics", "Miami Heat", 150, -180), totals(219)]),
  ]),
  // 2. h2h away favourite; the feed will name the teams the other way round.
  game("g-away-fav", "Denver Nuggets", "Utah Jazz", T, [
    book("betmgm", [h2h("Denver Nuggets", "Utah Jazz", 240, -300), totals(230.5)]),
  ]),
  // 3. First book has no totals; the second has only an alternate total; the third has totals.
  game("g-late-totals", "Chicago Bulls", "Detroit Pistons", T, [
    book("fanduel", [h2h("Chicago Bulls", "Detroit Pistons", -120, 100)]),
    book("pointsbet", [alt("alternate_totals", 199.5), spreads("Chicago Bulls", "Detroit Pistons", 2)]),
    book("caesars", [alt("alternate_totals", 240.5), totals(225), h2h("Chicago Bulls", "Detroit Pistons", 300, -400)]),
    book("bovada", [totals(201)]),
  ]),
  // 4. First book has no h2h (spreads + totals only); h2h first appears in the second book.
  game("g-late-h2h", "Phoenix Suns", "Sacramento Kings", T, [
    book("fanduel", [spreads("Phoenix Suns", "Sacramento Kings", 3), totals(233)]),
    book("draftkings", [alt("player_points", 25.5), h2h("Phoenix Suns", "Sacramento Kings", 130, -150)]),
    book("betmgm", [h2h("Phoenix Suns", "Sacramento Kings", -500, 400)]),
  ]),
  // 5. Duplicate h2h in one book: the first one wins on both sides.
  game("g-dup-h2h", "New York Knicks", "Toronto Raptors", T, [
    book("fanduel", [h2h("New York Knicks", "Toronto Raptors", 110, -130), h2h("New York Knicks", "Toronto Raptors", -130, 110), totals(214)]),
  ]),
  // 6. No bookmakers at all.
  game("g-no-books", "Orlando Magic", "Atlanta Hawks", T, []),
  // 7. Same teams on another ET day only.
  game("g-other-day", "Dallas Mavericks", "Houston Rockets", "2026-12-06T01:00:00Z", [
    book("fanduel", [h2h("Dallas Mavericks", "Houston Rockets", -150, 130), totals(229)]),
  ]),
  // 8. Same-day same-teams pair: the one closest to the reference time wins.
  game("g-pair-early", "Milwaukee Bucks", "Indiana Pacers", "2026-12-03T17:00:00Z", [
    book("fanduel", [h2h("Milwaukee Bucks", "Indiana Pacers", -300, 250), totals(240)]),
  ]),
  game("g-pair-late", "Milwaukee Bucks", "Indiana Pacers", "2026-12-04T01:00:00Z", [
    book("fanduel", [h2h("Milwaukee Bucks", "Indiana Pacers", 140, -160), totals(236.5)]),
  ]),
];

type Case = { label: string; home: string; away: string; ref: string; expected: { favTeam: string | null; totalLine: number | null } };
const CASES: Case[] = [
  { label: "h2h: home favourite, first book's totals", home: "Boston Celtics", away: "Miami Heat", ref: T, expected: { favTeam: "Boston Celtics", totalLine: 221.5 } },
  { label: "h2h: away favourite, feed orientation reversed", home: "Utah Jazz", away: "Denver Nuggets", ref: T, expected: { favTeam: "Utah Jazz", totalLine: 230.5 } },
  { label: "first book has no totals: totals from the third book (alternate_totals skipped)", home: "Chicago Bulls", away: "Detroit Pistons", ref: T, expected: { favTeam: "Chicago Bulls", totalLine: 225 } },
  { label: "first book has no h2h: h2h from the second book", home: "Phoenix Suns", away: "Sacramento Kings", ref: T, expected: { favTeam: "Sacramento Kings", totalLine: 233 } },
  { label: "duplicate h2h in one book: the first wins", home: "New York Knicks", away: "Toronto Raptors", ref: T, expected: { favTeam: "Toronto Raptors", totalLine: 214 } },
  { label: "game with no bookmakers", home: "Orlando Magic", away: "Atlanta Hawks", ref: T, expected: { favTeam: null, totalLine: null } },
  { label: "feed game missing from the board", home: "Portland Trail Blazers", away: "Memphis Grizzlies", ref: T, expected: { favTeam: null, totalLine: null } },
  { label: "same teams on another ET day only", home: "Dallas Mavericks", away: "Houston Rockets", ref: T, expected: { favTeam: null, totalLine: null } },
  { label: "same-day pair: closest to the evening reference", home: "Milwaukee Bucks", away: "Indiana Pacers", ref: "2026-12-04T00:30:00Z", expected: { favTeam: "Indiana Pacers", totalLine: 236.5 } },
  { label: "same-day pair: closest to the afternoon reference", home: "Milwaukee Bucks", away: "Indiana Pacers", ref: "2026-12-03T17:30:00Z", expected: { favTeam: "Milwaukee Bucks", totalLine: 240 } },
];

async function main() {
  const stale = await prisma.oddsSnapshot.findMany({ where: { sportKey: SPORT_KEY }, select: { id: true } });
  if (stale.length) await prisma.oddsSnapshot.deleteMany({ where: { id: { in: stale.map((r) => r.id) } } });
  const row = await prisma.oddsSnapshot.create({ data: { sportKey: SPORT_KEY, fetchDate: FETCH_DATE, data: GAMES as never }, select: { id: true } });
  try {
    // The full row exactly as getOddsForSportUncached returns it, and the board projection.
    const full = (await prisma.oddsSnapshot.findUnique({ where: { id: row.id }, select: { data: true } }))!.data as unknown as OddsGame[];
    const board = await getBoardGamesProjection(SPORT_KEY, FETCH_DATE);
    if (!board) throw new Error("projection returned no row");

    check("projection keeps every game, in order", board.map((g) => g.id), full.map((g) => g.id));
    // Never adds: every projected book is a full-row book, and each of its markets is byte-identical to that book's.
    const adds = board.flatMap((pg) => {
      const fg = full.find((g) => g.id === pg.id)!;
      return pg.bookmakers.flatMap((pb) => {
        const fb = fg.bookmakers.find((b) => b.key === pb.key);
        if (!fb) return [`${pg.id}:${pb.key} not in full row`];
        return pb.markets.filter((pm) => !fb.markets.some((fm) => JSON.stringify(fm) === JSON.stringify(pm))).map((pm) => `${pg.id}:${pb.key}:${pm.key}`);
      });
    });
    check("projection adds no book or market", adds, []);

    for (const c of CASES) {
      const viaFull = deriveLedgerFields(full, c.home, c.away, at(c.ref), SPORT_KEY);
      const viaBoard = deriveLedgerFields(board, c.home, c.away, at(c.ref), SPORT_KEY);
      check(`${c.label}: board === full`, viaBoard, viaFull);
      check(`${c.label}: expected value`, viaBoard, c.expected);
    }
  } finally {
    await prisma.oddsSnapshot.delete({ where: { id: row.id } });
  }
  await prisma.$disconnect();
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
