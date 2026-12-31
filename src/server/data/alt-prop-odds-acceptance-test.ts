// NFL and NBA props priced from the alternate ladder, and the NFL stats the day's snapshot doesn't carry
// (nfl-prop-event-odds.ts, nba-prop-odds.ts).
//
// 2026-12-27: 69 NFL props in 30 hours were stored at the -110 placeholder although the player was listed - only at
// another number ("Tuten Over 63.5 rushing yards" against a 64.5 main line). 24 more were stats no NFL market priced
// (pass TDs, rush attempts, interceptions).
//
// The Odds API responses below are HAND-BUILT in the documented shape (`{ name: "Over"|"Under", description, price,
// point }`, the same as the captured main markets in __fixtures__), not live captures: the alternate keys are from
// the Odds API betting-markets page, `<main key>_alternate`.
//
// No database and no network: both pricers run over in-memory deps (store, fetch, clock, credit level). NEVER let
// fetchEvent reach the network here - a real call would spend real credits. Run with:
//   npx tsx src/server/data/alt-prop-odds-acceptance-test.ts
import { findNflPropPrice, matchBookPlayer, type NflPropQuery } from "@/server/data/nfl-prop-event-odds";
import { findNbaPropPrice, type NbaPropOddsDeps, type PropLineRow } from "@/server/data/nba-prop-odds";
import type { OddsGame } from "@/server/data/odds";
import type { RosterPlayer } from "@/server/data/nfl-roster";

const env = process.env as Record<string, string | undefined>;
env.NBA_PROP_ODDS_TIMEOUT_MS = "200";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

type Outcome = { name: string; description: string; price: number; point: number };
type Book = OddsGame["bookmakers"][number];
const ou = (player: string, point: number, over: number, under: number): Outcome[] => [
  { name: "Over", description: player, price: over, point },
  { name: "Under", description: player, price: under, point },
];
const book = (key: string, markets: Record<string, Outcome[]>): Book => ({
  key,
  title: key,
  markets: Object.entries(markets).map(([k, outcomes]) => ({ key: k, outcomes })),
});

const NOW = Date.parse("2026-12-27T17:00:00Z");
const KICK = "2026-12-27T21:25:00.000Z";
const SEA = "Seattle Seahawks";
const JAX = "Jacksonville Jaguars";

// The day's snapshot: main lines only. DraftKings first in the feed, as it often is.
const snapshotGame: OddsGame = {
  id: "nfl-jax-sea",
  sportKey: "americanfootball_nfl",
  homeTeam: SEA,
  awayTeam: JAX,
  commenceTime: KICK,
  bookmakers: [
    book("draftkings", {
      player_rush_yds: [...ou("Bhayshul Tuten", 64.5, -115, -115), ...ou("Kenneth Walker III", 71.5, -112, -118)],
      player_pass_tds: ou("Trevor Lawrence", 1.5, 120, -150),
    }),
    book("fanduel", {
      player_rush_yds: [...ou("Bhayshul Tuten", 64.5, -117, -113), ...ou("Kenneth Walker III", 71.5, -110, -120)],
      player_pass_tds: ou("Trevor Lawrence", 1.5, 118, -152),
    }),
  ],
};
const getOdds = async (sportKey: string) => (sportKey === "americanfootball_nfl" ? [snapshotGame] : []);
const game = { homeTeam: SEA, awayTeam: JAX, commenceTime: KICK };

// The event markets the Odds API would sell for this game, by market key.
const eventMarkets: Record<string, Book[]> = {
  player_rush_yds_alternate: [
    book("fanduel", { player_rush_yds_alternate: [...ou("Bhayshul Tuten", 63.5, -108, -122), ...ou("Bhayshul Tuten", 79.5, 175, -230)] }),
    book("draftkings", { player_rush_yds_alternate: [...ou("Bhayshul Tuten", 63.5, -105, -125), ...ou("Bhayshul Tuten", 59.5, -150, 115)] }),
    // Not stored: only Pinnacle, FanDuel and DraftKings rungs are kept.
    book("betmgm", { player_rush_yds_alternate: ou("Bhayshul Tuten", 61.5, -130, 100) }),
  ],
  player_rush_attempts: [
    book("draftkings", { player_rush_attempts: ou("Kenneth Walker III", 15.5, -105, -125) }),
    book("pinnacle", { player_rush_attempts: ou("Kenneth Walker III", 15.5, -102, -118) }),
  ],
  player_rush_attempts_alternate: [book("fanduel", { player_rush_attempts_alternate: ou("Kenneth Walker III", 17.5, 160, -210) })],
  player_pass_interceptions: [],
};

// ---- in-memory deps, shared store; usage per deps so the caller each call is logged under shows ----
type Fetch = { id: string; eventId: string; marketKey: string; bucket: number; createdAt: number; fetchedAt: Date | null; lines: PropLineRow[] };
let fetches: Fetch[] = [];
let calls: string[] = [];
let nowMs = NOW;
let seq = 0;
let respond: (url: string) => Promise<Response> = async (url) => {
  const market = /[?&]markets=([^&]+)/.exec(url)?.[1] ?? "";
  if (!(market in eventMarkets)) throw new Error("unexpected market: " + market);
  return new Response(JSON.stringify({ id: "nfl-jax-sea", bookmakers: eventMarkets[market] }), { status: 200 });
};
const usage: { caller: string; markets: string[] }[] = [];
function makeDeps(caller: string, roster: RosterPlayer[] = []): NbaPropOddsDeps {
  return {
    now: () => nowMs,
    apiKey: () => "test-key-never-sent-anywhere",
    creditLevel: async () => "ok",
    fetchEvent: async (url) => {
      calls.push(url);
      return respond(url);
    },
    logUsage: async (input) => {
      usage.push({ caller, markets: input.marketsRequested });
    },
    getRoster: async () => roster,
    store: {
      findReusable: async (eventId, marketKey, since) => {
        const hit = fetches
          .filter((f) => f.eventId === eventId && f.marketKey === marketKey && f.createdAt >= since.getTime() && f.fetchedAt)
          .sort((a, b) => b.createdAt - a.createdAt)[0];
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
}
const mainDeps = makeDeps("nfl-prop-odds");
const altDeps = makeDeps("alt-prop-odds");
const nfl = (prop: NflPropQuery, buy = true) => findNflPropPrice(game, prop, getOdds, { buy, deps: mainDeps, altDeps });
const shown = (r: { price: number | null; book?: string; capturedAt?: Date | null; reason?: unknown }) =>
  r.price === null ? { reason: r.reason } : { price: r.price, book: r.book, fromSnapshot: r.capturedAt === null };
const marketsCalled = () => calls.map((u) => /[?&]markets=([^&]+)/.exec(u)?.[1]);
const reset = () => {
  fetches = [];
  calls = [];
  usage.length = 0;
  nowMs = NOW;
};

async function main() {
  // ---- 1. the snapshot still prices a main line, with no request ----
  reset();
  expect("main line: Tuten Over 64.5 from the snapshot, FanDuel ahead of DraftKings", shown(await nfl({ playerName: "Bhayshul Tuten", propMarket: "RUSH_YDS", side: "Over", point: 64.5 })), {
    price: -117,
    book: "fanduel",
    fromSnapshot: true,
  });
  expect("  and no request", calls.length, 0);

  // ---- 2. listed at another number: the alternate ladder, FanDuel first ----
  expect("off-number: Tuten Over 63.5 from FanDuel's alternate ladder", shown(await nfl({ playerName: "Bhayshul Tuten", propMarket: "RUSH_YDS", side: "Over", point: 63.5 })), {
    price: -108,
    book: "fanduel",
    fromSnapshot: false,
  });
  expect("  one request, for player_rush_yds_alternate only", marketsCalled(), ["player_rush_yds_alternate"]);
  expect("  named-book request, never a region", calls[0]?.includes("&bookmakers=pinnacle,fanduel,") && !calls[0]?.includes("regions="), true);
  expect("  logged under alt-prop-odds", usage, [{ caller: "alt-prop-odds", markets: ["player_rush_yds_alternate"] }]);
  expect("a second pick on that ladder is read from the stored fetch", shown(await nfl({ playerName: "Bhayshul Tuten", propMarket: "RUSH_YDS", side: "Over", point: 59.5 })), {
    price: -150,
    book: "draftkings",
    fromSnapshot: false,
  });
  expect("  still one request", calls.length, 1);
  expect("listed, but only an unstored book's rung has 61.5 -> no_exact_line", shown(await nfl({ playerName: "Bhayshul Tuten", propMarket: "RUSH_YDS", side: "Over", point: 61.5 })), {
    reason: "no_exact_line",
  });
  expect("  still one request", calls.length, 1);
  expect("  only the Pinnacle / FanDuel / DraftKings rungs were stored", [...new Set(fetches.flatMap((f) => f.lines.map((l) => l.bookKey)))].sort(), ["draftkings", "fanduel"]);

  // ---- 3. a player no book lists: no credit spent ----
  expect("not listed -> no_market", shown(await nfl({ playerName: "George Holani", propMarket: "RUSH_YDS", side: "Over", point: 20.5 })), { reason: "no_market" });
  expect("  and no request for the ladder", calls.length, 1);

  // ---- 4. the paid lookups off: snapshot only ----
  reset();
  expect("buy off: off-number -> no_exact_line", shown(await nfl({ playerName: "Bhayshul Tuten", propMarket: "RUSH_YDS", side: "Over", point: 63.5 }, false)), { reason: "no_exact_line" });
  expect("buy off: no request", calls.length, 0);

  // ---- 5. pass TDs: in the seeded snapshot, priced now ----
  expect("Lawrence Over 1.5 pass TDs from the snapshot", shown(await nfl({ playerName: "Trevor Lawrence", propMarket: "PASS_TDS", side: "Over", point: 1.5 })), {
    price: 118,
    book: "fanduel",
    fromSnapshot: true,
  });

  // ---- 6. rush attempts: not seeded, its main market bought per event ----
  reset();
  expect("Walker Over 15.5 rush attempts: the main market bought, Pinnacle ahead of DraftKings", shown(await nfl({ playerName: "Kenneth Walker", propMarket: "RUSH_ATTEMPTS", side: "Over", point: 15.5 })), {
    price: -102,
    book: "pinnacle",
    fromSnapshot: false,
  });
  expect("  logged under nfl-prop-odds", usage, [{ caller: "nfl-prop-odds", markets: ["player_rush_attempts"] }]);
  expect("Walker Over 17.5 rush attempts: then its alternate ladder", shown(await nfl({ playerName: "Kenneth Walker III", propMarket: "RUSH_ATTEMPTS", side: "Over", point: 17.5 })), {
    price: 160,
    book: "fanduel",
    fromSnapshot: false,
  });
  expect("  two requests in all", marketsCalled(), ["player_rush_attempts", "player_rush_attempts_alternate"]);

  // ---- 7. interceptions: nobody sells it -> no_market, and no ladder bought ----
  expect("Lawrence Under 0.5 interceptions -> no_market", shown(await nfl({ playerName: "Trevor Lawrence", propMarket: "PASS_INTERCEPTIONS", side: "Under", point: 0.5 })), {
    reason: "no_market",
  });
  expect("  the empty main market only", marketsCalled(), ["player_rush_attempts", "player_rush_attempts_alternate", "player_pass_interceptions"]);

  // ---- 8. a started game: nothing bought, the caller's own reason stands ----
  reset();
  nowMs = Date.parse(KICK) + 60_000;
  expect("started game: nothing bought, listed off-number -> no_exact_line (the import stores game_started)", shown(await nfl({ playerName: "Bhayshul Tuten", propMarket: "RUSH_YDS", side: "Over", point: 63.5 })), { reason: "no_exact_line" });
  expect("  and no request", calls.length, 0);

  // ---- 9. names ----
  expect("matchBookPlayer: a suffix and punctuation don't count", matchBookPlayer("Kenneth Walker", ["Kenneth Walker III", "Jaxon Smith-Njigba"]), "Kenneth Walker III");
  expect("matchBookPlayer: one typo is the same player", matchBookPlayer("Jalen Wiliams", ["Jalen Williams", "Jaylin Williams"]), "Jalen Williams");
  expect("matchBookPlayer: two books' spellings of one player are one", matchBookPlayer("Jalen Williams", ["Jalen Williams Jr.", "Jalen Williams"]), "Jalen Williams");
  expect("matchBookPlayer: two different near names -> none", matchBookPlayer("Jon Smith", ["John Smith", "Jon Smyth"]), null);

  // ---- 10. NBA: listed in the main market off the number -> its alternate ladder ----
  reset();
  const GSW = "Golden State Warriors";
  const LAL = "Los Angeles Lakers";
  const nbaGame: OddsGame = { id: "nba-lal-gsw", sportKey: "basketball_nba", homeTeam: GSW, awayTeam: LAL, commenceTime: KICK, bookmakers: [] };
  const nbaMarkets: Record<string, Book[]> = {
    player_points: [book("draftkings", { player_points: ou("Stephen Curry", 24.5, -110, -110) }), book("fanduel", { player_points: ou("Stephen Curry", 25.5, -114, -106) })],
    player_points_alternate: [book("fanduel", { player_points_alternate: ou("Stephen Curry", 19.5, -400, 290) })],
  };
  respond = async (url) => {
    const market = /[?&]markets=([^&]+)/.exec(url)?.[1] ?? "";
    return new Response(JSON.stringify({ id: "nba-lal-gsw", bookmakers: nbaMarkets[market] ?? [] }), { status: 200 });
  };
  const roster: RosterPlayer[] = [{ externalPlayerId: "3", playerName: "Stephen Curry", lastName: "Curry", team: GSW } as unknown as RosterPlayer];
  const nbaMain = makeDeps("nba-prop-odds", roster);
  const nbaAlt = makeDeps("alt-prop-odds", roster);
  const nbaGetOdds = async (sportKey: string) => (sportKey === "basketball_nba" ? [nbaGame] : []);
  const nba = await findNbaPropPrice(
    { homeTeam: GSW, awayTeam: LAL, commenceTime: KICK },
    { playerName: "Steph Curry", propMarket: "POINTS", side: "Over", point: 19.5 },
    nbaGetOdds,
    nbaMain,
    nbaAlt
  );
  expect("NBA Curry Over 19.5 (main 24.5/25.5) from FanDuel's alternate ladder", nba.price === null ? { reason: nba.reason } : { price: nba.price, book: nba.book }, { price: -400, book: "fanduel" });
  expect("  main market, then its ladder", marketsCalled(), ["player_points", "player_points_alternate"]);
  const nbaMiss = await findNbaPropPrice(
    { homeTeam: GSW, awayTeam: LAL, commenceTime: KICK },
    { playerName: "Stephen Curry", propMarket: "POINTS", side: "Over", point: 21.5 },
    nbaGetOdds,
    nbaMain,
    nbaAlt
  );
  expect("NBA: on neither -> no_exact_line, nothing bought again", [nbaMiss.price === null ? nbaMiss.reason : nbaMiss.price, calls.length], ["no_exact_line", 2]);

  console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
