// Proof for the Hedge tab's market lines on the snapshot: marketLinesFromBooks / newerMarketLines (market-lines.ts)
// and addHedgeMarketLines (generator-snapshot.ts) with the fresh-listing read injected.
//   - the board's lines (05:05 UTC) are replaced market by market by the import's newer listing;
//   - a started game carries only FanDuel's live listing lines (never the stale pre-game ones), or none;
//   - the fresh listing is read once per sport, and only for a sport with an upcoming game.
// No DB, no network. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/swap-market-lines-acceptance-test.ts
import { addHedgeMarketLines } from "@/server/data/generator-snapshot";
import { marketLinesFromBooks, newerMarketLines, type MarketLines } from "@/lib/parlay/market-lines";
import type { GeneratorGame } from "@/lib/parlay/auto-generate";
import type { LiveListingGame } from "@/lib/parlay/live-price";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const eq = (label: string, actual: unknown, expected: unknown) => check(label, JSON.stringify(actual) === JSON.stringify(expected), `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);

const NOW = new Date("2099-03-01T20:00:00.000Z");
const BOARD_AT = "2099-03-01T05:05:00.000Z";
const FRESH_AT = "2099-03-01T19:40:00.000Z";
const H = "Chicago Bulls";
const A = "Brooklyn Nets";
const book = (key: string, at: string | undefined, spread: number, total: number) => ({
  key,
  title: key === "fanduel" ? "FanDuel" : "DraftKings",
  markets: [
    { key: "h2h", ...(at ? { last_update: at } : {}), outcomes: [{ name: H, price: -160 }, { name: A, price: 140 }] },
    { key: "spreads", ...(at ? { last_update: at } : {}), outcomes: [{ name: H, price: -110, point: -spread }, { name: A, price: -110, point: spread }] },
    { key: "totals", ...(at ? { last_update: at } : {}), outcomes: [{ name: "Over", price: -110, point: total }, { name: "Under", price: -110, point: total }] },
  ],
});

async function main() {
  // ---- marketLinesFromBooks ----
  const board = marketLinesFromBooks([book("draftkings", BOARD_AT, 4, 231), book("fanduel", BOARD_AT, 3.5, 230.5)], H, A, null)!;
  eq("FanDuel first, whatever the book order", [board.spreads?.away.book, board.spreads?.away.point, board.totals?.over.point], ["FanDuel", 3.5, 230.5]);
  eq("each market stamped with its own last_update", board.h2h?.home.asOf, BOARD_AT);
  eq("no last_update and no asOf: the market is skipped (its age unknown)", marketLinesFromBooks([book("fanduel", undefined, 3.5, 230.5)], H, A, null), undefined);
  eq("a live listing is stamped now and marked live", marketLinesFromBooks([book("fanduel", undefined, 3.5, 230.5)], H, A, NOW.toISOString(), true)?.live, true);

  // ---- newerMarketLines ----
  const fresh: MarketLines = { spreads: { home: { book: "FanDuel", price: -110, point: -4, asOf: FRESH_AT }, away: { book: "FanDuel", price: -110, point: 4, asOf: FRESH_AT } } };
  const merged = newerMarketLines(board, fresh)!;
  eq("newer by market: the fresh spread, the board's ML and total kept", [merged.spreads?.away.point, merged.spreads?.away.asOf, merged.h2h?.home.asOf, merged.totals?.over.point], [4, FRESH_AT, BOARD_AT, 230.5]);
  eq("an older 'fresh' market never replaces a newer one", newerMarketLines(fresh, { spreads: { home: { ...fresh.spreads!.home, asOf: BOARD_AT, point: -9 }, away: { ...fresh.spreads!.away, asOf: BOARD_AT, point: 9 } } })?.spreads?.away.point, 4);

  // ---- addHedgeMarketLines ----
  const game = (id: string, league: string, gameTime: string, lines?: MarketLines): GeneratorGame => ({ gameId: id, gameLabel: A + " @ " + H, gameTime, leagueName: league, picks: [], ...(lines ? { marketLines: lines } : {}) });
  const upcoming = game("e1", "NBA", "2099-03-01T23:00:00.000Z", board);
  const started = game("e2", "NBA", "2099-03-01T19:00:00.000Z", board);
  const startedUnlisted = game("e3", "NBA", "2099-03-01T19:00:00.000Z", board);
  const nhlStarted = game("e4", "NHL", "2099-03-01T19:00:00.000Z");
  const games = [upcoming, started, startedUnlisted, nhlStarted];
  const listing: LiveListingGame = { id: "e2", homeTeam: H, awayTeam: A, markets: book("fanduel", undefined, 12.5, 240.5).markets as never };
  const reads: string[] = [];
  const readFresh = async (s: string) => {
    reads.push(s);
    return new Map([["e1", fresh]]);
  };
  const sportKeyOf = new Map([["NBA", "basketball_nba"], ["NHL", "icehockey_nhl"]]);
  await addHedgeMarketLines(games, new Map([["NBA", [listing]]]), sportKeyOf, NOW, readFresh);
  eq("upcoming game: the newer listing's spread, the board's other markets", [upcoming.marketLines?.spreads?.away.point, upcoming.marketLines?.h2h?.home.asOf], [4, BOARD_AT]);
  eq("started game in the live listing: only the live lines, marked live", [started.marketLines?.live, started.marketLines?.spreads?.away.point, started.marketLines?.totals?.over.point], [true, 12.5, 240.5]);
  eq("started game not in the live listing: no lines (never the stale pre-game ones)", startedUnlisted.marketLines, undefined);
  eq("the fresh listing read once, only for the sport with an upcoming game", reads, ["basketball_nba"]);

  const none: string[] = [];
  await addHedgeMarketLines([game("e9", "NHL", "2099-03-01T19:00:00.000Z")], new Map(), sportKeyOf, NOW, async (s) => (none.push(s), new Map()));
  eq("every game started: no fresh-listing read at all", none, []);

  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
