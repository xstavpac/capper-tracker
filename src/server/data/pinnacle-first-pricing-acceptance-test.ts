// Import pricing order: Pinnacle, then FanDuel, then feed order (pricing-book.ts), at the pick's exact side and line -
// on snapshot game lines, NBA props, alternate lines, NFL props, anytime goal and the NHL 3-way - with Pinnacle's game
// lines kept out of `bookmakers` so nothing that shows a book changes. FanDuel-facing readers stay FanDuel.
//
// Hand-built books and an in-memory feed. No database and no network.
// Run with: npx tsx src/server/data/pinnacle-first-pricing-acceptance-test.ts
import { fetchMergedOddsListing, findFavoredSide, findMarketPricePoint, findMarketTotalLine, type OddsGame } from "@/server/data/odds";
import { PRICING_REQUEST_BOOKMAKERS, preferredBookRow, pricingBooks } from "@/server/data/pricing-book";
import { firstBookAtLine } from "@/server/data/nba-prop-odds";
import { altLinePointFromBookmakers } from "@/server/data/alt-line-odds";
import { resolvePropPointFromGame } from "@/server/data/nfl-prop-odds";
import { resolveAnytimeGoalPointFromGame, resolveThreeWayPointFromGame } from "@/server/data/nhl-goal-scorer-odds";
import { resolvePickPrice } from "@/lib/odds-source";
import { marketLinesFromBooks } from "@/lib/parlay/market-lines";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

type Book = OddsGame["bookmakers"][number];
type Market = Book["markets"][number];
const book = (key: string, ...markets: Market[]): Book => ({ key, title: key, markets });
const HOME = "Denver Broncos";
const AWAY = "Seattle Seahawks";
const spreads = (point: number, price: number): Market => ({
  key: "spreads",
  outcomes: [
    { name: HOME, price, point },
    { name: AWAY, price: -110, point: -point },
  ],
});
const h2h = (home: number, away: number): Market => ({
  key: "h2h",
  outcomes: [
    { name: HOME, price: home },
    { name: AWAY, price: away },
  ],
});
const total = (point: number): Market => ({
  key: "totals",
  outcomes: [
    { name: "Over", price: -110, point },
    { name: "Under", price: -110, point },
  ],
});

const commenceTime = new Date(Date.now() + 6 * 3600_000).toISOString();
const game = (bookmakers: Book[], sharpBookmakers?: Book[]): OddsGame => ({
  id: "evt",
  sportKey: "americanfootball_nfl",
  homeTeam: HOME,
  awayTeam: AWAY,
  commenceTime,
  bookmakers,
  ...(sharpBookmakers ? { sharpBookmakers } : {}),
});
const spreadAt = async (g: OddsGame, line: number) => {
  const p = await findMarketPricePoint("americanfootball_nfl", g, "SPREAD", "home", { line, period: "FULL_GAME" }, async () => [g]);
  return p ? [p.book, p.price] : null;
};

async function main() {
  // ---- snapshot game lines ----
  const us = [book("draftkings", spreads(-3.5, -112)), book("fanduel", spreads(-3.5, -108))];
  expect("Pinnacle at the exact line wins", await spreadAt(game(us, [book("pinnacle", spreads(-3.5, -104))]), -3.5), ["pinnacle", -104]);
  expect("Pinnacle at another number: FanDuel at the exact line", await spreadAt(game(us, [book("pinnacle", spreads(-3, -104))]), -3.5), ["fanduel", -108]);
  expect(
    "neither at the line: the next book in feed order",
    await spreadAt(game([book("betmgm", spreads(-4, -101)), book("draftkings", spreads(-3.5, -112)), book("bovada", spreads(-3.5, -120))], [book("pinnacle", spreads(-3, -104))]), -3.5),
    ["draftkings", -112]
  );
  expect("no book at the line: unpriced", await spreadAt(game(us, [book("pinnacle", spreads(-3, -104))]), -6.5), null);
  expect("a row with no Pinnacle: FanDuel", await spreadAt(game(us), -3.5), ["fanduel", -108]);

  // ---- a capper's stated price ----
  expect("a stated price is never replaced", resolvePickPrice({ odds: -125, hasExplicitOdds: true }, -104), { odds: -125, oddsSource: "STATED" });

  // ---- what screens read is unchanged ----
  const split = game(us, [book("pinnacle", spreads(-9, -104), h2h(120, -140), total(99.5))]);
  expect("favored side reads the US books only", await findFavoredSide("americanfootball_nfl", game([book("fanduel", h2h(-150, 130))], [book("pinnacle", h2h(120, -140))]), async () => [game([book("fanduel", h2h(-150, 130))], [book("pinnacle", h2h(120, -140))])]), "HOME");
  expect("a missing total line is not taken from Pinnacle", await findMarketTotalLine("americanfootball_nfl", split, "over", async () => [split]), null);
  expect("bookmakers never carries Pinnacle", split.bookmakers.map((b) => b.key), ["draftkings", "fanduel"]);
  expect("pricing order over a game", pricingBooks(split).map((b) => b.key), ["pinnacle", "fanduel", "draftkings"]);

  // ---- FanDuel-facing readers ----
  const lines = marketLinesFromBooks([book("draftkings", spreads(-3.5, -112)), book("fanduel", spreads(-3.5, -108))], HOME, AWAY, commenceTime);
  expect("market lines still read FanDuel first", lines?.spreads?.home.price, -108);

  // ---- the request ----
  const realFetch = globalThis.fetch;
  let url = "";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    url = String(input);
    return new Response(
      JSON.stringify([
        { id: "evt", sport_key: "americanfootball_nfl", home_team: HOME, away_team: AWAY, commence_time: commenceTime, bookmakers: [book("pinnacle", h2h(-120, 105)), book("fanduel", h2h(-125, 108))] },
        { id: "two", sport_key: "americanfootball_nfl", home_team: "A", away_team: "B", commence_time: commenceTime, bookmakers: [book("fanduel", h2h(-125, 108))] },
      ]),
      { headers: { "x-requests-last": "3", "x-requests-remaining": "100", "x-requests-used": "1" } }
    );
  }) as typeof fetch;
  const listing = await fetchMergedOddsListing("americanfootball_nfl", ["americanfootball_nfl"], "K", { fetchDate: "2026-12-27" });
  globalThis.fetch = realFetch;
  const params = new URL(url).searchParams;
  expect("ten named books and no region", [PRICING_REQUEST_BOOKMAKERS.length, params.get("bookmakers"), params.has("regions")], [10, PRICING_REQUEST_BOOKMAKERS.join(","), false]);
  expect("the listing keeps Pinnacle apart", [listing.games[0].bookmakers.map((b) => b.key), listing.games[0].sharpBookmakers?.map((b) => b.key)], [["fanduel"], ["pinnacle"]]);
  expect("a game Pinnacle does not list has no sharpBookmakers key", "sharpBookmakers" in listing.games[1], false);

  // ---- NBA / team-total / NHL-period rows ----
  const rows = [
    { bookOrder: 0, bookKey: "draftkings", playerName: "Luka Doncic" },
    { bookOrder: 1, bookKey: "fanduel", playerName: "Luka Doncic" },
    { bookOrder: 2, bookKey: "pinnacle", playerName: "Luka Doncic" },
  ];
  expect("NBA props: Pinnacle's row", firstBookAtLine(rows, "Luka Doncic")?.bookKey, "pinnacle");
  expect("NBA props: FanDuel without Pinnacle", firstBookAtLine(rows.slice(0, 2), "Luka Doncic")?.bookKey, "fanduel");
  expect("an excluded book is never read", preferredBookRow(rows, new Set(["pinnacle", "fanduel"]))?.bookKey, "draftkings");

  // ---- alternate lines ----
  const alt = (price: number, point: number): Market => ({ key: "alternate_spreads", outcomes: [{ name: HOME, price, point }] });
  expect(
    "alternate lines: Pinnacle, later in feed order",
    altLinePointFromBookmakers([book("draftkings", alt(150, -7.5)), book("fanduel", alt(145, -7.5)), book("pinnacle", alt(160, -7.5))], "alternate_spreads", HOME, -7.5),
    { price: 160, book: "pinnacle" }
  );

  // ---- NFL props and anytime goal ----
  const prop = (key: string, price: number, name: string, point?: number): Market => ({ key, outcomes: [{ name, description: "Bo Nix", price, ...(point === undefined ? {} : { point }) }] });
  const props = game([
    book("draftkings", prop("player_pass_yds", -115, "Over", 224.5), prop("player_anytime_td", 300, "Yes")),
    book("pinnacle", prop("player_pass_yds", -105, "Over", 219.5), prop("player_anytime_td", 320, "Yes")),
    book("fanduel", prop("player_pass_yds", -110, "Over", 224.5)),
  ]);
  expect("NFL yards: Pinnacle off the number, FanDuel on it", resolvePropPointFromGame(props, { playerName: "Bo Nix", propMarket: "PASS_YDS", side: "Over", point: 224.5 }), { price: -110, book: "fanduel" });
  expect("NFL anytime TD: Pinnacle", resolvePropPointFromGame(props, { playerName: "Bo Nix", propMarket: "TD" }), { price: 320, book: "pinnacle" });
  const goals = game([book("fanduel", prop("player_goal_scorer_anytime", 200, "Yes")), book("pinnacle", prop("player_goal_scorer_anytime", 215, "Yes"))]);
  expect("anytime goal: Pinnacle", resolveAnytimeGoalPointFromGame(goals, "Bo Nix"), { price: 215, book: "pinnacle" });

  // ---- NHL 3-way ----
  const three = (home: number): Market => ({
    key: "h2h_3_way",
    outcomes: [
      { name: HOME, price: home },
      { name: AWAY, price: 180 },
      { name: "Draw", price: 320 },
    ],
  });
  expect(
    "3-way: Pinnacle from the game's kept-apart lines, DraftKings never",
    resolveThreeWayPointFromGame(game([book("draftkings", three(-65)), book("fanduel", three(-130))], [book("pinnacle", three(-128))]), "HOME"),
    { price: -128, book: "pinnacle" }
  );

  console.log(failures === 0 ? "\nAll assertions passed." : `\n${failures} assertion(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
