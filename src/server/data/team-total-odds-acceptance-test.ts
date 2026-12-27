// Team-total pricing for every league (team-total-odds.ts) and the one preferred-book setting (pricing-book.ts).
//
// Data: lib/parlay/__fixtures__/fanduel-event-nfl.json and fanduel-event-ncaaf.json - real FanDuel-only Odds API event
// captures (Seattle Seahawks @ Denver Broncos 2026-10-16, Florida International @ Jacksonville State 2026-10-14) with
// team_totals, team_totals_h1 and the alternate ladders. A DraftKings book is HAND-BUILT in front of FanDuel in feed
// order to pin the FanDuel-first rule.
//
// No database and no network: every lookup runs over in-memory deps. NEVER let fetchEvent reach the network here.
// Run with: npx tsx src/server/data/team-total-odds-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TEAM_TOTAL_MARKETS, findTeamTotalPrice, teamTotalMarkets } from "@/server/data/team-total-odds";
import { PRICING_BOOK, preferredBookRow } from "@/server/data/pricing-book";
import { PREFERRED_BOOK } from "@/server/data/nhl-goal-scorer-odds";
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

const FD_FIX = join(__dirname, "..", "..", "lib", "parlay", "__fixtures__");
const fdNfl = JSON.parse(readFileSync(join(FD_FIX, "fanduel-event-nfl.json"), "utf8"));
const fdNcaaf = JSON.parse(readFileSync(join(FD_FIX, "fanduel-event-ncaaf.json"), "utf8"));

type Book = OddsGame["bookmakers"][number];
// DraftKings, first in feed order: Broncos at 19.5 too (a different price) and nothing else.
const dkNfl: Book = {
  key: "draftkings",
  title: "DraftKings",
  markets: [
    {
      key: "team_totals",
      outcomes: [
        { name: "Over", description: "Denver Broncos", price: -115, point: 19.5 },
        { name: "Under", description: "Denver Broncos", price: -105, point: 19.5 },
      ],
    },
  ],
};
const nflResponse = { ...fdNfl, bookmakers: [dkNfl, ...fdNfl.bookmakers] };

const NOW = Date.parse("2026-10-15T17:00:00Z");
const listing = (fix: { id: string; home_team: string; away_team: string; commence_time: string }, sportKey: string): OddsGame => ({
  id: fix.id,
  sportKey,
  homeTeam: fix.home_team,
  awayTeam: fix.away_team,
  commenceTime: fix.commence_time,
  bookmakers: [{ key: "fanduel", title: "FanDuel", markets: [{ key: "h2h", outcomes: [{ name: fix.home_team, price: -150 }, { name: fix.away_team, price: 125 }] }] }],
});
const broncos = listing(fdNfl, "americanfootball_nfl");
// Moved a day later than the capture so the game is still ahead at NOW.
const gamecocks = { ...listing(fdNcaaf, "americanfootball_ncaaf"), commenceTime: "2026-10-16T00:00:00Z" };
const getOdds = async (sportKey: string) => (sportKey === "americanfootball_nfl" ? [broncos] : sportKey === "americanfootball_ncaaf" ? [gamecocks] : []);

type Fetch = { id: string; eventId: string; marketKey: string; bucket: number; createdAt: number; fetchedAt: Date | null; lines: PropLineRow[] };
let fetches: Fetch[] = [];
let calls: string[] = [];
let usage: { sportKey: string; marketsRequested: string[] }[] = [];
let seq = 0;
let nowMs = NOW;
const marketOf = (url: string) => /markets=([^&]+)/.exec(url)?.[1] ?? "";
const deps: NbaPropOddsDeps = {
  now: () => nowMs,
  apiKey: () => "test-key-never-sent-anywhere",
  creditLevel: async () => "ok",
  fetchEvent: async (url) => {
    calls.push(marketOf(url));
    if (url.includes("/americanfootball_nfl/")) return new Response(JSON.stringify(nflResponse), { status: 200 });
    if (url.includes("/americanfootball_ncaaf/")) return new Response(JSON.stringify(fdNcaaf), { status: 200 });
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
const priceOf = (r: { price: number | null; book?: string | null }) => (r.price === null ? r : { price: r.price, book: r.book ?? null });
const NFL = "americanfootball_nfl";

async function main() {
  // ---- the one book setting ----
  expect("pricing-book: one setting, FanDuel today", PRICING_BOOK, "fanduel");
  expect("pricing-book: the NHL 3-way order reads the same setting", PREFERRED_BOOK, PRICING_BOOK);
  expect(
    "preferredBookRow: the preferred book wins over a book earlier in feed order",
    preferredBookRow([
      { bookOrder: 0, bookKey: "draftkings" },
      { bookOrder: 1, bookKey: PRICING_BOOK },
    ])?.bookKey,
    PRICING_BOOK
  );

  // ---- which markets ----
  expect("markets: NFL full game -> team_totals, alternate on a miss", teamTotalMarkets(NFL, "FULL_GAME"), { main: "team_totals", alternate: "alternate_team_totals" });
  expect("markets: NFL first half -> team_totals_h1 + its alternate", teamTotalMarkets(NFL, "FIRST_HALF"), { main: "team_totals_h1", alternate: "alternate_team_totals_h1" });
  expect("markets: NCAAF first half -> team_totals_h1, no alternate (FanDuel lists none)", teamTotalMarkets("americanfootball_ncaaf", "FIRST_HALF"), { main: "team_totals_h1", alternate: null });
  expect("markets: NBA and NCAAB full game are priced", [teamTotalMarkets("basketball_nba", "FULL_GAME")?.main, teamTotalMarkets("basketball_ncaab", "FULL_GAME")?.main], ["team_totals", "team_totals"]);
  expect("markets: NHL full game here; its 1st period stays in nhl-event-odds.ts", [teamTotalMarkets("icehockey_nhl", "FULL_GAME")?.main, teamTotalMarkets("icehockey_nhl", "FIRST_PERIOD")], ["team_totals", null]);
  expect("markets: a quarter, MLB, an unknown league -> not priced", [teamTotalMarkets(NFL, "FIRST_QUARTER"), teamTotalMarkets("baseball_mlb", "FULL_GAME"), teamTotalMarkets(null, "FULL_GAME")], [null, null, null]);
  expect("markets: five leagues", Object.keys(TEAM_TOTAL_MARKETS).sort(), ["americanfootball_ncaaf", "americanfootball_nfl", "basketball_ncaab", "basketball_nba", "icehockey_nhl"].sort());

  // ---- NFL full game ----
  reset();
  const main19 = await findTeamTotalPrice(NFL, broncos, { team: "HOME", side: "Over", point: 19.5, period: "FULL_GAME" }, getOdds, deps);
  expect("NFL: Broncos over 19.5 -> FanDuel's -122, not DraftKings' -115 listed first", priceOf(main19), { price: -122, book: "fanduel" });
  expect("NFL: one team_totals request, logged under NFL", [calls, usage], [["team_totals"], [{ sportKey: NFL, marketsRequested: ["team_totals"] }]]);
  const under19 = await findTeamTotalPrice(NFL, broncos, { team: "HOME", side: "Under", point: 19.5, period: "FULL_GAME" }, getOdds, deps);
  expect("NFL: Broncos under 19.5 from the same fetch -> -104, no second call", [priceOf(under19), calls.length], [{ price: -104, book: "fanduel" }, 1]);

  const alt16 = await findTeamTotalPrice(NFL, broncos, { team: "HOME", side: "Under", point: 16.5, period: "FULL_GAME" }, getOdds, deps);
  expect("NFL: Broncos under 16.5 (off the main line) -> the alternate ladder's +162", priceOf(alt16), { price: 162, book: "fanduel" });
  expect("NFL: the alternate bought only on the miss", calls, ["team_totals", "alternate_team_totals"]);
  const alt17 = await findTeamTotalPrice(NFL, broncos, { team: "HOME", side: "Under", point: 17.5, period: "FULL_GAME" }, getOdds, deps);
  expect("NFL: a second off-main line reuses both fetches", [priceOf(alt17), calls.length], [{ price: 120, book: "fanduel" }, 2]);

  const none = await findTeamTotalPrice(NFL, broncos, { team: "HOME", side: "Over", point: 45.5, period: "FULL_GAME" }, getOdds, deps);
  expect("NFL: a number no book hangs -> no_exact_line, never the nearest line, nothing new bought", [none, calls.length], [{ price: null, reason: "no_exact_line" }, 2]);

  const reversed = { ...broncos, homeTeam: broncos.awayTeam, awayTeam: broncos.homeTeam };
  const broncosRev = await findTeamTotalPrice(NFL, reversed, { team: "AWAY", side: "Over", point: 19.5, period: "FULL_GAME" }, getOdds, deps);
  expect("NFL: the schedule lists the game the other way round -> still Denver's price", priceOf(broncosRev), { price: -122, book: "fanduel" });

  // ---- NFL first half ----
  reset();
  const h1 = await findTeamTotalPrice(NFL, broncos, { team: "HOME", side: "Under", point: 9.5, period: "FIRST_HALF" }, getOdds, deps);
  expect("NFL 1H: Broncos under 9.5 1H -> team_totals_h1 +102", [priceOf(h1), calls], [{ price: 102, book: "fanduel" }, ["team_totals_h1"]]);
  const h1alt = await findTeamTotalPrice(NFL, broncos, { team: "HOME", side: "Under", point: 6.5, period: "FIRST_HALF" }, getOdds, deps);
  expect("NFL 1H: under 6.5 1H -> alternate_team_totals_h1 +190", [priceOf(h1alt), calls], [{ price: 190, book: "fanduel" }, ["team_totals_h1", "alternate_team_totals_h1"]]);

  // ---- NCAAF ----
  reset();
  const ncaaf = await findTeamTotalPrice("americanfootball_ncaaf", gamecocks, { team: "HOME", side: "Under", point: 23.5, period: "FULL_GAME" }, getOdds, deps);
  expect("NCAAF: Jacksonville State under 23.5 -> -120", priceOf(ncaaf), { price: -120, book: "fanduel" });
  const ncaafH1Off = await findTeamTotalPrice("americanfootball_ncaaf", gamecocks, { team: "HOME", side: "Under", point: 6.5, period: "FIRST_HALF" }, getOdds, deps);
  expect("NCAAF 1H: off the main line -> no_exact_line, no alternate bought", [ncaafH1Off, calls], [{ price: null, reason: "no_exact_line" }, ["team_totals", "team_totals_h1"]]);

  // ---- not bought ----
  reset();
  nowMs = Date.parse(broncos.commenceTime) + 60_000;
  const started = await findTeamTotalPrice(NFL, broncos, { team: "HOME", side: "Over", point: 19.5, period: "FULL_GAME" }, getOdds, deps);
  expect("a started game buys nothing", [started, calls.length], [{ price: null, reason: null }, 0]);
  reset();
  const quarter = await findTeamTotalPrice(NFL, broncos, { team: "HOME", side: "Over", point: 4.5, period: "FIRST_QUARTER" }, getOdds, deps);
  expect("a quarter team total is not priced and buys nothing", [quarter, calls.length], [{ price: null, reason: null }, 0]);
  const failing = await findTeamTotalPrice("basketball_nba", { homeTeam: "Nobody", awayTeam: "Nowhere", commenceTime: "2026-10-16T00:00:00Z" }, { team: "HOME", side: "Over", point: 110.5, period: "FULL_GAME" }, getOdds, deps);
  expect("a game the odds feed doesn't list -> no_market, nothing bought", [failing, calls.length], [{ price: null, reason: "no_market" }, 0]);

  // ---- wiring ----
  const core = readFileSync(join(__dirname, "bulk-import-core.ts"), "utf8");
  expect("wiring: the import's team-total branch covers every league in TEAM_TOTAL_MARKETS", /item\.betType === "TEAM_TOTAL" && teamTotalMarkets\(liveSportKey, item\.period\) !== null/.test(core), true);
  expect("wiring: it prices through findTeamTotalPrice", /const tt = await findTeamTotalPrice\(/.test(core), true);
  expect("wiring: the old NHL-only team-total call is gone", core.includes("findNhlTeamTotalPrice"), false);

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
