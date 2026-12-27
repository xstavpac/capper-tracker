// NHL team-total (team-total-odds.ts) and 3-way pricing (nhl-event-odds.ts, nhl-goal-scorer-odds.ts threeWayBookOrder).
//
// Data:
//   - __fixtures__/odds-api-event-nhl-3way-response.json: a real h2h_3_way capture (Vegas Golden Knights @ Minnesota
//     Wild, 2026-10-12), 3 books - DraftKings first in feed order.
//   - the team_totals response below is HAND-BUILT in the documented outcome shape (`{ name: "Over" | "Under",
//     description: "<team>", price, point }`, as lib/parlay/fanduel-link.ts reads it), not a capture.
//   - the Panthers v Blues 3-way prices are the real 2026-12-21 snapshot prices (DraftKings -110, FanDuel -130).
//
// No database and no network: every lookup runs over in-memory deps. NEVER let fetchEvent reach the network here.
// Run with: npx tsx src/server/data/nhl-event-odds-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  eventLineRowsFromBookmakers,
  findNhlPeriodPrice,
  nhlPeriodMarketKey,
  findNhlThreeWayPrice,
  preferredBookRow,
  threeWayLinesFromBookmakers,
  NHL_TEAM_TOTALS_MARKET_KEY,
} from "@/server/data/nhl-event-odds";
import { resolveThreeWayOddsFromGame, NHL_THREE_WAY_MARKET_KEY } from "@/server/data/nhl-goal-scorer-odds";
import { findTeamTotalPrice } from "@/server/data/team-total-odds";
import type { NbaPropOddsDeps, PropLineRow } from "@/server/data/nba-prop-odds";
import type { OddsGame } from "@/server/data/odds";

const env = process.env as Record<string, string | undefined>;
env.NBA_PROP_ODDS_TIMEOUT_MS = "60";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const FIX = join(__dirname, "__fixtures__");
const threeWayLive = JSON.parse(readFileSync(join(FIX, "odds-api-event-nhl-3way-response.json"), "utf8"));
// FanDuel's NHL event listing with every period market (Detroit Red Wings v New Jersey Devils, 2026-10-13).
const fdNhl = JSON.parse(readFileSync(join(__dirname, "..", "..", "lib", "parlay", "__fixtures__", "fanduel-event-nhl.json"), "utf8"));

const NOW = Date.parse("2026-12-25T17:13:00Z");
const TOMORROW = "2026-12-27T00:00:00Z"; // a game on the next day's slate

type Book = OddsGame["bookmakers"][number];
const tt = (key: string, home: string, away: string, homeLine: [number, number, number], awayLine: [number, number, number]): Book => ({
  key,
  title: key,
  markets: [
    {
      key: NHL_TEAM_TOTALS_MARKET_KEY,
      outcomes: [
        { name: "Over", description: home, price: homeLine[1], point: homeLine[0] },
        { name: "Under", description: home, price: homeLine[2], point: homeLine[0] },
        { name: "Over", description: away, price: awayLine[1], point: awayLine[0] },
        { name: "Under", description: away, price: awayLine[2], point: awayLine[0] },
      ],
    },
  ],
});
// Montreal Canadiens v Toronto Maple Leafs. FanDuel is listed second; DraftKings hangs Toronto at 2.5 only.
const ttResponse = {
  bookmakers: [
    tt("draftkings", "Montreal Canadiens", "Toronto Maple Leafs", [2.5, -150, 120], [2.5, -170, 135]),
    tt("fanduel", "Montreal Canadiens", "Toronto Maple Leafs", [2.5, -140, 110], [3.5, 150, -195]),
    tt("betmgm", "Montreal Canadiens", "Toronto Maple Leafs", [2.5, -145, 115], [3.5, 145, -185]),
  ],
};

// The day's snapshot: the game is listed (ids, teams) with game lines only - no team totals, no h2h_3_way.
const twoWay = (home: string, away: string): Book["markets"][number] => ({
  key: "h2h",
  outcomes: [
    { name: home, price: -150 },
    { name: away, price: 125 },
  ],
});
const habs: OddsGame = {
  id: "evt-mtl-tor",
  sportKey: "icehockey_nhl",
  homeTeam: "Montreal Canadiens",
  awayTeam: "Toronto Maple Leafs",
  commenceTime: TOMORROW,
  bookmakers: [{ key: "fanduel", title: "FanDuel", markets: [twoWay("Montreal Canadiens", "Toronto Maple Leafs")] }],
};
const wild: OddsGame = {
  id: threeWayLive.id,
  sportKey: "icehockey_nhl",
  homeTeam: threeWayLive.home_team,
  awayTeam: threeWayLive.away_team,
  commenceTime: TOMORROW,
  bookmakers: [{ key: "fanduel", title: "FanDuel", markets: [twoWay(threeWayLive.home_team, threeWayLive.away_team)] }],
};
const wings: OddsGame = {
  id: fdNhl.id,
  sportKey: "icehockey_nhl",
  homeTeam: fdNhl.home_team,
  awayTeam: fdNhl.away_team,
  commenceTime: TOMORROW,
  bookmakers: [{ key: "fanduel", title: "FanDuel", markets: [twoWay(fdNhl.home_team, fdNhl.away_team)] }],
};
const getOdds = async () => [habs, wild, wings];

type Fetch = { id: string; eventId: string; marketKey: string; bucket: number; createdAt: number; fetchedAt: Date | null; lines: PropLineRow[] };
let fetches: Fetch[] = [];
let calls: string[] = [];
let usage: { sportKey: string; marketsRequested: string[] }[] = [];
let seq = 0;
let nowMs = NOW;
const deps: NbaPropOddsDeps = {
  now: () => nowMs,
  apiKey: () => "test-key-never-sent-anywhere",
  creditLevel: async () => "ok",
  fetchEvent: async (url) => {
    calls.push(url);
    if (url.includes("markets=" + NHL_TEAM_TOTALS_MARKET_KEY + "&")) return new Response(JSON.stringify(ttResponse), { status: 200 });
    if (url.includes("markets=" + NHL_THREE_WAY_MARKET_KEY)) return new Response(JSON.stringify(threeWayLive), { status: 200 });
    if (/markets=(h2h|spreads|totals|team_totals)_p\d/.test(url)) return new Response(JSON.stringify(fdNhl), { status: 200 });
    return new Response("{}", { status: 404 });
  },
  logUsage: async (input) => {
    usage.push({ sportKey: input.sportKey, marketsRequested: input.marketsRequested });
  },
  getRoster: async () => [],
  store: {
    findReusable: async (eventId, marketKey, since) => {
      const hit = fetches.filter((f) => f.eventId === eventId && f.marketKey === marketKey && f.createdAt >= since.getTime() && f.fetchedAt).sort((a, b) => b.createdAt - a.createdAt)[0];
      return hit ? { id: hit.id, fetchedAt: hit.fetchedAt! } : null;
    },
    claim: async (row) => {
      if (fetches.some((f) => f.eventId === row.eventId && f.marketKey === row.marketKey && f.bucket === row.bucket)) return "taken";
      const f: Fetch = { id: "f" + ++seq, eventId: row.eventId, marketKey: row.marketKey, bucket: row.bucket, createdAt: nowMs, fetchedAt: null, lines: [] };
      fetches.push(f);
      return { id: f.id };
    },
    findClaim: async (eventId, marketKey, bucket) => {
      const f = fetches.find((x) => x.eventId === eventId && x.marketKey === marketKey && x.bucket === bucket);
      return f ? { id: f.id, fetchedAt: f.fetchedAt } : null;
    },
    saveLines: async (fetchId, lines, fetchedAt) => {
      const f = fetches.find((x) => x.id === fetchId)!;
      f.lines = lines;
      f.fetchedAt = fetchedAt;
    },
    release: async (fetchId) => {
      fetches = fetches.filter((f) => f.id !== fetchId);
    },
    playerNames: async (fetchId) => [...new Set(fetches.find((f) => f.id === fetchId)!.lines.map((l) => l.playerName))],
    exactLine: async (fetchId, side, point) =>
      fetches
        .find((f) => f.id === fetchId)!
        .lines.filter((l) => l.side === side && l.point === point)
        .sort((a, b) => a.bookOrder - b.bookOrder)
        .map(({ bookOrder, bookKey, playerName, price }) => ({ bookOrder, bookKey, playerName, price })),
  },
};
const reset = () => {
  fetches = [];
  calls = [];
  usage = [];
  nowMs = NOW;
};
const priceOf = (r: { price: number | null; book?: string | null }) => (r.price === null ? null : { price: r.price, book: r.book ?? null });

async function main() {
  // ---- pure ----
  expect(
    "preferredBookRow: FanDuel wins over a book earlier in feed order",
    preferredBookRow([
      { bookOrder: 0, bookKey: "draftkings" },
      { bookOrder: 1, bookKey: "fanduel" },
    ])?.bookKey,
    "fanduel"
  );
  expect("preferredBookRow: no FanDuel -> first in feed order", preferredBookRow([{ bookOrder: 3, bookKey: "betmgm" }, { bookOrder: 2, bookKey: "bovada" }])?.bookKey, "bovada");
  expect("preferredBookRow: an excluded book is never read", preferredBookRow([{ bookOrder: 0, bookKey: "draftkings" }], new Set(["draftkings"])), null);
  const rows3 = threeWayLinesFromBookmakers(threeWayLive.bookmakers, NHL_THREE_WAY_MARKET_KEY);
  expect("threeWayLinesFromBookmakers: 3 books x 3 outcomes, side Yes, no point", [rows3.length, rows3.every((r) => r.side === "Yes" && r.point === null)], [9, true]);

  // Snapshot 3-way: FanDuel first, DraftKings never (the real Panthers v Blues prices, 2026-12-21).
  const panthers: OddsGame = {
    id: "evt-fla-stl",
    sportKey: "icehockey_nhl",
    homeTeam: "Florida Panthers",
    awayTeam: "St Louis Blues",
    commenceTime: TOMORROW,
    bookmakers: [
      { key: "draftkings", title: "DraftKings", markets: [{ key: "h2h_3_way", outcomes: [{ name: "Florida Panthers", price: -110 }, { name: "St Louis Blues", price: 240 }, { name: "Draw", price: 280 }] }] },
      { key: "fanatics", title: "Fanatics", markets: [{ key: "h2h_3_way", outcomes: [{ name: "Florida Panthers", price: -125 }, { name: "St Louis Blues", price: 240 }, { name: "Draw", price: 290 }] }] },
      { key: "fanduel", title: "FanDuel", markets: [{ key: "h2h_3_way", outcomes: [{ name: "Florida Panthers", price: -130 }, { name: "St Louis Blues", price: 250 }, { name: "Draw", price: 360 }] }] },
    ],
  };
  expect("snapshot 3-way: Panthers regulation is FanDuel's -130, not DraftKings' -110", resolveThreeWayOddsFromGame(panthers, "HOME"), -130);
  expect("snapshot 3-way: the draw is FanDuel's +360", resolveThreeWayOddsFromGame(panthers, "DRAW"), 360);
  const noFd = { ...panthers, bookmakers: panthers.bookmakers.filter((b) => b.key !== "fanduel") };
  expect("snapshot 3-way: no FanDuel -> the next book (Fanatics -125), still never DraftKings", resolveThreeWayOddsFromGame(noFd, "HOME"), -125);
  const dkOnly = { ...panthers, bookmakers: panthers.bookmakers.filter((b) => b.key === "draftkings") };
  expect("snapshot 3-way: DraftKings alone -> no price", resolveThreeWayOddsFromGame(dkOnly, "HOME"), null);

  // ---- team totals ----
  reset();
  const tor = await findTeamTotalPrice("icehockey_nhl", habs, { team: "AWAY", side: "Under", point: 3.5, period: "FULL_GAME" }, getOdds, deps);
  expect("team total: Maple Leafs under 3.5 -> FanDuel's -195 (DraftKings has no 3.5)", priceOf(tor), { price: -195, book: "fanduel" });
  expect("team total: one team_totals request, logged under NHL", [calls.length, usage], [1, [{ sportKey: "icehockey_nhl", marketsRequested: ["team_totals"] }]]);
  const mtl = await findTeamTotalPrice("icehockey_nhl", habs, { team: "HOME", side: "Over", point: 2.5, period: "FULL_GAME" }, getOdds, deps);
  expect("team total: Canadiens over 2.5 -> FanDuel's -140, the first fetch reused (no second call)", [priceOf(mtl), calls.length], [{ price: -140, book: "fanduel" }, 1]);
  const off = await findTeamTotalPrice("icehockey_nhl", habs, { team: "HOME", side: "Over", point: 4.5, period: "FULL_GAME" }, getOdds, deps);
  expect("team total: a line no book hangs -> no_exact_line, never the nearest line", off, { price: null, reason: "no_exact_line" });
  const reversed = { ...habs, homeTeam: habs.awayTeam, awayTeam: habs.homeTeam };
  const torRev = await findTeamTotalPrice("icehockey_nhl", reversed, { team: "HOME", side: "Under", point: 3.5, period: "FULL_GAME" }, getOdds, deps);
  expect("team total: the schedule lists the game the other way round -> still Toronto's price", priceOf(torRev), { price: -195, book: "fanduel" });

  reset();
  nowMs = Date.parse(TOMORROW) + 60_000;
  const started = await findTeamTotalPrice("icehockey_nhl", habs, { team: "AWAY", side: "Under", point: 3.5, period: "FULL_GAME" }, getOdds, deps);
  expect("team total: a started game buys nothing", [started, calls.length], [{ price: null, reason: null }, 0]);

  // ---- 3-way on demand ----
  reset();
  const wildHome = await findNhlThreeWayPrice(wild, "HOME", getOdds, { buy: true, deps });
  expect("3-way, game on tomorrow's slate: bought once, Wild = FanDuel's +130 (DraftKings' +140 ignored)", [priceOf(wildHome), calls.length], [{ price: 130, book: "fanduel" }, 1]);
  const draw = await findNhlThreeWayPrice(wild, "DRAW", getOdds, { buy: true, deps });
  expect("3-way: the draw from the same fetch, FanDuel's +330", [priceOf(draw), calls.length], [{ price: 330, book: "fanduel" }, 1]);
  reset();
  const noBuy = await findNhlThreeWayPrice(wild, "AWAY", getOdds, { buy: false, deps });
  expect("3-way: buy off (a caller that only wants the matched game) -> no call, no price", [noBuy, calls.length], [{ price: null, reason: "no_market" }, 0]);
  reset();
  const snap = await findNhlThreeWayPrice(panthers, "HOME", async () => [panthers], { buy: true, deps });
  expect("3-way: a game whose snapshot has the market is priced from it, no call", [priceOf(snap), calls.length], [{ price: -130, book: "fanduel" }, 0]);

  // ---- period bets (FanDuel's real period markets) ----
  expect(
    "nhlPeriodMarketKey: the period market each bet is priced from",
    [
      nhlPeriodMarketKey("TOTAL", "FIRST_PERIOD"),
      nhlPeriodMarketKey("MONEYLINE", "SECOND_PERIOD"),
      nhlPeriodMarketKey("SPREAD", "THIRD_PERIOD"),
      nhlPeriodMarketKey("TEAM_TOTAL", "FIRST_PERIOD"),
      nhlPeriodMarketKey("TEAM_TOTAL", "SECOND_PERIOD"),
      nhlPeriodMarketKey("TOTAL", "FULL_GAME"),
      nhlPeriodMarketKey("MONEYLINE", "REGULATION"),
    ],
    ["totals_p1", "h2h_p2", "spreads_p3", "team_totals_p1", null, null, null]
  );
  const t1 = eventLineRowsFromBookmakers(fdNhl.bookmakers, "totals_p1");
  expect("eventLineRowsFromBookmakers: a game total has no team", t1.map((r) => [r.playerName, r.side, r.point, r.price]), [["", "Over", 1.5, -122], ["", "Under", 1.5, -104]]);
  reset();
  const over15 = await findNhlPeriodPrice(wings, { betType: "TOTAL", period: "FIRST_PERIOD", team: null, side: "Over", point: 1.5 }, getOdds, deps);
  expect("1P total: 'Red Wings over 1.5 1P' -> FanDuel's -122, one totals_p1 request", [priceOf(over15), calls.length, usage.map((u) => u.marketsRequested[0])], [{ price: -122, book: "fanduel" }, 1, ["totals_p1"]]);
  const over05 = await findNhlPeriodPrice(wings, { betType: "TOTAL", period: "FIRST_PERIOD", team: null, side: "Over", point: 0.5 }, getOdds, deps);
  expect("1P total: a number the main market doesn't hang -> no_exact_line, no second call", [over05, calls.length], [{ price: null, reason: "no_exact_line" }, 1]);
  const ml2 = await findNhlPeriodPrice(wings, { betType: "MONEYLINE", period: "SECOND_PERIOD", team: "AWAY", side: null, point: null }, getOdds, deps);
  expect("2P moneyline: Devils -> FanDuel's 2-way h2h_p2 -108", priceOf(ml2), { price: -108, book: "fanduel" });
  const sp1 = await findNhlPeriodPrice(wings, { betType: "SPREAD", period: "FIRST_PERIOD", team: "HOME", side: null, point: -0.5 }, getOdds, deps);
  expect("1P spread: Red Wings -0.5 -> FanDuel's +180", priceOf(sp1), { price: 180, book: "fanduel" });
  const spWrong = await findNhlPeriodPrice(wings, { betType: "SPREAD", period: "FIRST_PERIOD", team: "HOME", side: null, point: 0.5 }, getOdds, deps);
  expect("1P spread: Red Wings +0.5 (the other team's number) -> no price", spWrong.price, null);
  const tt1 = await findNhlPeriodPrice(wings, { betType: "TEAM_TOTAL", period: "FIRST_PERIOD", team: "AWAY", side: "Under", point: 0.5 }, getOdds, deps);
  expect("1P team total: Devils under 0.5 -> FanDuel's +120", priceOf(tt1), { price: 120, book: "fanduel" });
  const noSide = await findNhlPeriodPrice(wings, { betType: "TOTAL", period: "FIRST_PERIOD", team: null, side: null, point: 1.5 }, getOdds, deps);
  const callsBefore = calls.length;
  expect("1P total with no over/under -> no price, nothing bought", [noSide, calls.length], [{ price: null, reason: null }, callsBefore]);
  reset();
  nowMs = Date.parse(TOMORROW) + 60_000;
  const late = await findNhlPeriodPrice(wings, { betType: "TOTAL", period: "FIRST_PERIOD", team: null, side: "Over", point: 1.5 }, getOdds, deps);
  expect("period bet on a started game buys nothing", [late, calls.length], [{ price: null, reason: null }, 0]);

  if (failures > 0) {
    console.log(`\n${failures} FAILURE(S)`);
    process.exit(1);
  }
  console.log("\nALL PASS");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
