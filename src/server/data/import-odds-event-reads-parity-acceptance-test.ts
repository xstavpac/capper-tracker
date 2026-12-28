// Parity: an import prices exactly the same off the layered request loader (projection stubs + matched games read
// whole, createRequestOddsLoader() with no load) as off the old one (the whole row, createRequestOddsLoader(load)).
//
// Fixture day, one board per sport:
//   - NFL: Chiefs/Broncos with the REAL captured anytime-TD and rush/receiving props merged in
//     (__fixtures__/odds-api-event-anytime-td-response.json, odds-api-event-rush-rec-response.json), Rams/Bills
//     (whose alternate lines come from odds-api-event-alt-lines-response.json), and three more games whose
//     books hang DIFFERENT numbers, so an exact line has to be found past the first bookmaker;
//   - NHL: Devils/Senators with the captured anytime goal scorer market, Wild/Golden Knights with the captured
//     3-way moneyline, plus one plain game;
//   - NCAAB and NBA: multi-book main lines, Pinnacle included (the EV check reads it).
// Every price lookup the import path makes is run through both loaders: findMarketPricePoint (moneyline, exact
// spread / total across books, both orientations), findFavoredSide, findMarketSpreadLine / findMarketTotalLine,
// resolvePropOdds (TD and yards), resolveAnytimeGoalOdds, resolveThreeWayOdds, findAltLinePrice, evImportFields.
//
// Beyond parity, the reads themselves:
//   - the projection stubs carry a poisoned bookmaker: a price read off the list instead of the hydrated game
//     shows up as a mismatch ("never price off the trimmed projection");
//   - declared up front: ONE batch read per (sport, day), no fallback;
//   - not declared: the first game is a batch, every other one a fallback read, each logged
//     "[odds-events] fallback read" (console.warn) - the label the DB Monitor counts;
//   - a second import with the entries cached reads nothing;
//   - every per-game entry is cacheKeys.oddsEvent, lives to the end of the ET day, tagged odds(sport, day).
// No database and no network (prisma.oddsAltLineFetch is an in-memory fake; fetch throws).
// Run with:
//   npx tsx src/server/data/import-odds-event-reads-parity-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { prisma } from "@/lib/prisma";
import { cacheKeys } from "@/lib/cache-keys";
import { easternDateKey, secondsUntilEasternMidnight } from "@/lib/dates";
import {
  createRequestOddsLoader,
  declareOddsNicknames,
  findFavoredSide,
  findMarketPricePoint,
  findMarketSpreadLine,
  findMarketTotalLine,
  type OddsGame,
  type OddsLoader,
  type RequestOddsDeps,
} from "./odds";
import { mergePropBookmakersIntoGame, resolvePropOdds } from "./nfl-prop-odds";
import { resolveAnytimeGoalOdds, resolveThreeWayOdds } from "./nhl-goal-scorer-odds";
import { findAltLinePrice } from "./alt-line-odds";
import { evImportFields } from "./ev-check";
import type { OddsEventRow } from "./odds-projections";

process.env.ODDS_API_KEY = "test-key-never-sent-anywhere";
globalThis.fetch = (async (input: RequestInfo | URL) => {
  throw new Error("unexpected fetch: " + String(input));
}) as typeof fetch;

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}
function ok(label: string, cond: boolean, detail?: unknown) {
  console.log(`${cond ? "PASS" : "FAIL"}: ${label}${cond || detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
  if (!cond) failures++;
}

// ---------------------------------------------------------------------------
// The fixture day
// ---------------------------------------------------------------------------
const fixture = (name: string) => JSON.parse(readFileSync(join(__dirname, "__fixtures__", `${name}.json`), "utf8"));
type Capture = { id: string; home_team: string; away_team: string; bookmakers: OddsGame["bookmakers"] };
const unwrap = (j: Capture | { data: Capture }): Capture => ("data" in j ? j.data : j);
const tdCap = unwrap(fixture("odds-api-event-anytime-td-response"));
const rushRecCap = unwrap(fixture("odds-api-event-rush-rec-response"));
const goalCap = unwrap(fixture("odds-api-event-nhl-goal-scorer-response"));
const threeWayCap = unwrap(fixture("odds-api-event-nhl-3way-response"));
const altCap = unwrap(fixture("odds-api-event-alt-lines-response"));

const NOW = new Date();
const TODAY = easternDateKey(NOW);
// A few minutes ahead: still today's (not started) games, without crossing ET midnight at night.
const soon = (minutes: number) => new Date(NOW.getTime() + minutes * 60000).toISOString();

type Line = { spread: number; total: number; juice: number; ml: [number, number] };
function mainBook(key: string, home: string, away: string, l: Line): OddsGame["bookmakers"][number] {
  return {
    key,
    title: key,
    markets: [
      { key: "h2h", outcomes: [{ name: home, price: l.ml[0] }, { name: away, price: l.ml[1] }] },
      { key: "spreads", outcomes: [{ name: home, price: l.juice, point: l.spread }, { name: away, price: -220 - l.juice, point: -l.spread }] },
      { key: "totals", outcomes: [{ name: "Over", price: l.juice, point: l.total }, { name: "Under", price: -220 - l.juice, point: l.total }] },
    ],
  };
}
function game(sportKey: string, id: string, home: string, away: string, minutes: number, books: [string, Line][]): OddsGame {
  return { id, sportKey, homeTeam: home, awayTeam: away, commenceTime: soon(minutes), bookmakers: books.map(([k, l]) => mainBook(k, home, away, l)) };
}
// Three books, three numbers: -3 is only at fanduel, 47 only at betmgm.
const spreadBooks = (s: number, t: number): [string, Line][] => [
  ["draftkings", { spread: s, total: t, juice: -110, ml: [-150, 130] }],
  ["fanduel", { spread: s + 0.5, total: t + 0.5, juice: -118, ml: [-145, 125] }],
  ["betmgm", { spread: s, total: t - 0.5, juice: -105, ml: [-155, 135] }],
  ["pinnacle", { spread: s, total: t, juice: -108, ml: [-148, 136] }],
];

const NFL = "americanfootball_nfl";
const NHL = "icehockey_nhl";
const NCAAB = "basketball_ncaab";
const NBA = "basketball_nba";

const kcDen = mergePropBookmakersIntoGame(
  mergePropBookmakersIntoGame(game(NFL, tdCap.id, tdCap.home_team, tdCap.away_team, 30, spreadBooks(-3.5, 47.5)), tdCap.bookmakers),
  rushRecCap.bookmakers
);
const BOARDS: Record<string, OddsGame[]> = {
  [NFL]: [
    game(NFL, "nfl-dal-phi", "Philadelphia Eagles", "Dallas Cowboys", 20, spreadBooks(-6.5, 44.5)),
    kcDen,
    game(NFL, altCap.id, altCap.home_team, altCap.away_team, 40, spreadBooks(2.5, 47.5)),
    game(NFL, "nfl-gb-chi", "Chicago Bears", "Green Bay Packers", 50, spreadBooks(1.5, 41.5)),
    game(NFL, "nfl-sf-sea", "Seattle Seahawks", "San Francisco 49ers", 60, spreadBooks(-1.5, 45.5)),
  ],
  [NHL]: [
    mergePropBookmakersIntoGame(game(NHL, goalCap.id, goalCap.home_team, goalCap.away_team, 20, spreadBooks(-1.5, 6.5)), goalCap.bookmakers),
    mergePropBookmakersIntoGame(game(NHL, threeWayCap.id, threeWayCap.home_team, threeWayCap.away_team, 30, spreadBooks(1.5, 5.5)), threeWayCap.bookmakers),
    game(NHL, "nhl-bos-tor", "Toronto Maple Leafs", "Boston Bruins", 40, spreadBooks(-1.5, 6)),
  ],
  [NCAAB]: [
    game(NCAAB, "ncaab-duke-unc", "North Carolina Tar Heels", "Duke Blue Devils", 20, spreadBooks(3.5, 151.5)),
    game(NCAAB, "ncaab-uk-ku", "Kansas Jayhawks", "Kentucky Wildcats", 30, spreadBooks(-4.5, 146.5)),
    game(NCAAB, "ncaab-lsu-aub", "Auburn Tigers", "LSU Tigers", 40, spreadBooks(-8.5, 139.5)),
    game(NCAAB, "ncaab-mizzou-mem", "Memphis Tigers", "Missouri Tigers", 50, spreadBooks(-2.5, 155.5)),
  ],
  [NBA]: [
    game(NBA, "nba-bos-tor", "Toronto Raptors", "Boston Celtics", 20, spreadBooks(7.5, 224.5)),
    game(NBA, "nba-lal-gsw", "Golden State Warriors", "Los Angeles Lakers", 30, spreadBooks(-2.5, 231.5)),
    game(NBA, "nba-den-okc", "Oklahoma City Thunder", "Denver Nuggets", 40, spreadBooks(-5.5, 228.5)),
  ],
};

// Prop identities taken off the captures themselves, so the check prices what was really posted.
const firstOutcome = (bms: OddsGame["bookmakers"], market: string) => {
  for (const b of bms) for (const m of b.markets) if (m.key === market && m.outcomes[0]) return m.outcomes[0];
  throw new Error("fixture has no " + market);
};
const td = firstOutcome(tdCap.bookmakers, "player_anytime_td");
const rushYds = firstOutcome(rushRecCap.bookmakers, "player_rush_yds");
const recYds = firstOutcome(rushRecCap.bookmakers, "player_reception_yds");
const goal = firstOutcome(goalCap.bookmakers, "player_goal_scorer_anytime");
const altSpread = firstOutcome(altCap.bookmakers, "alternate_spreads");
const altTotal = firstOutcome(altCap.bookmakers, "alternate_totals");

// ---------------------------------------------------------------------------
// The two loaders' sources
// ---------------------------------------------------------------------------
const fullLoad: OddsLoader = async (sportKey) => BOARDS[sportKey] ?? [];

// What getBoardGamesProjection gives: every top-level field, bookmakers trimmed - here poisoned, so a price read
// off the list instead of the hydrated game cannot match the old path.
const poisoned = (g: OddsGame): OddsGame => ({
  ...g,
  bookmakers: [{ key: "poison", title: "poison", markets: [{ key: "h2h", outcomes: [{ name: g.homeTeam, price: 999 }, { name: g.awayTeam, price: 999 }] }] }],
});

type CacheEntry = { value: Promise<unknown>; ttl: number; tags: string[] };
type Reads = { kind: "batch" | "fallback"; sportKey: string; fetchDate: string; ids: string[] }[];
function newDeps(cache: Map<string, CacheEntry>, reads: Reads): RequestOddsDeps {
  return {
    readList: async (sportKey) => ({ games: (BOARDS[sportKey] ?? []).map(poisoned), fetchDate: TODAY, full: false }),
    readEvents: async (sportKey, fetchDate, ids, kind) => {
      reads.push({ kind, sportKey, fetchDate, ids: [...ids].sort() });
      const rows: OddsEventRow[] = [];
      (BOARDS[sportKey] ?? []).forEach((g, i) => {
        if (ids.includes(g.id)) rows.push({ ord: i + 1, game: JSON.parse(JSON.stringify(g)) });
      });
      return rows;
    },
    // unstable_cache's contract as the loader relies on it: single-flight per key, a rejection is not stored.
    cached: <T,>(key: string, ttl: number, fn: () => Promise<T>, tags: string[]) => {
      const held = cache.get(key);
      if (held) return held.value as Promise<T>;
      const value = fn();
      cache.set(key, { value, ttl, tags });
      value.catch(() => {
        if (cache.get(key)?.value === value) cache.delete(key);
      });
      return value;
    },
    now: () => NOW,
  };
}

// ---------------------------------------------------------------------------
// The import's lookups
// ---------------------------------------------------------------------------
type G = { homeTeam: string; awayTeam: string; commenceTime: string };
const asked = (sportKey: string, id: string, reversed = false): G => {
  const g = BOARDS[sportKey]!.find((x) => x.id === id)!;
  return reversed ? { homeTeam: g.awayTeam, awayTeam: g.homeTeam, commenceTime: g.commenceTime } : { homeTeam: g.homeTeam, awayTeam: g.awayTeam, commenceTime: g.commenceTime };
};
const FG = { period: "FULL_GAME" };
type Lookup = { name: string; sportKey: string; eventId: string; run: (l: OddsLoader) => Promise<unknown> };
const lookups: Lookup[] = [];
const add = (name: string, sportKey: string, eventId: string, run: (l: OddsLoader) => Promise<unknown>) => lookups.push({ name, sportKey, eventId, run });

for (const [sportKey, games] of Object.entries(BOARDS)) {
  for (const g of games) {
    const s = (g.bookmakers[0]!.markets.find((m) => m.key === "spreads")!.outcomes[0]!.point as number) ?? 0;
    const t = g.bookmakers[0]!.markets.find((m) => m.key === "totals")!.outcomes[0]!.point as number;
    const at = asked(sportKey, g.id);
    const rev = asked(sportKey, g.id, true);
    add(`${sportKey} ${g.id}: moneyline home`, sportKey, g.id, (l) => findMarketPricePoint(sportKey, at, "MONEYLINE", "home", { line: null, ...FG }, l));
    add(`${sportKey} ${g.id}: moneyline, teams asked the other way round`, sportKey, g.id, (l) => findMarketPricePoint(sportKey, rev, "MONEYLINE", "home", { line: null, ...FG }, l));
    add(`${sportKey} ${g.id}: spread at the first book's number`, sportKey, g.id, (l) => findMarketPricePoint(sportKey, at, "SPREAD", "home", { line: s, ...FG }, l));
    add(`${sportKey} ${g.id}: exact spread only the SECOND book hangs`, sportKey, g.id, (l) => findMarketPricePoint(sportKey, at, "SPREAD", "home", { line: s + 0.5, ...FG }, l));
    add(`${sportKey} ${g.id}: exact total only the THIRD book hangs (under)`, sportKey, g.id, (l) => findMarketPricePoint(sportKey, at, "TOTAL", "under", { line: t - 0.5, ...FG }, l));
    add(`${sportKey} ${g.id}: a total no book hangs -> no price`, sportKey, g.id, (l) => findMarketPricePoint(sportKey, at, "TOTAL", "over", { line: t + 10, ...FG }, l));
    add(`${sportKey} ${g.id}: away spread, reversed orientation`, sportKey, g.id, (l) => findMarketPricePoint(sportKey, rev, "SPREAD", "home", { line: -s, ...FG }, l));
    add(`${sportKey} ${g.id}: favored side`, sportKey, g.id, (l) => findFavoredSide(sportKey, at, l));
    add(`${sportKey} ${g.id}: favored side, reversed`, sportKey, g.id, (l) => findFavoredSide(sportKey, rev, l));
    add(`${sportKey} ${g.id}: spread line (MLP leg)`, sportKey, g.id, (l) => findMarketSpreadLine(sportKey, at, "away", l));
    add(`${sportKey} ${g.id}: total line (missing-total prompt)`, sportKey, g.id, (l) => findMarketTotalLine(sportKey, at, "over", l));
    for (const [betType, pickedSide, totalSide, line] of [
      ["MONEYLINE", "HOME", undefined, null],
      ["SPREAD", "AWAY", undefined, -s],
      ["TOTAL", null, "over", t],
    ] as const) {
      add(`${sportKey} ${g.id}: EV at import (${betType})`, sportKey, g.id, (l) =>
        evImportFields({ sportKey, game: at, betType, period: "FULL_GAME", pickedSide, totalSide, line, odds: -110, loader: l })
      );
    }
  }
}
// NFL props off the captured markets.
add("NFL props: anytime TD (captured)", NFL, kcDen.id, (l) => resolvePropOdds(NFL, asked(NFL, kcDen.id), { playerName: td.description!, propMarket: "TD" }, l));
add("NFL props: anytime TD, teams reversed", NFL, kcDen.id, (l) => resolvePropOdds(NFL, asked(NFL, kcDen.id, true), { playerName: td.description!, propMarket: "TD" }, l));
add("NFL props: rushing yards over (captured line)", NFL, kcDen.id, (l) =>
  resolvePropOdds(NFL, asked(NFL, kcDen.id), { playerName: rushYds.description!, propMarket: "RUSH_YDS", side: rushYds.name as "Over" | "Under", point: rushYds.point }, l)
);
add("NFL props: receiving yards (captured line)", NFL, kcDen.id, (l) =>
  resolvePropOdds(NFL, asked(NFL, kcDen.id), { playerName: recYds.description!, propMarket: "REC_YDS", side: recYds.name as "Over" | "Under", point: recYds.point }, l)
);
add("NFL props: a line nobody posted -> no price", NFL, kcDen.id, (l) =>
  resolvePropOdds(NFL, asked(NFL, kcDen.id), { playerName: rushYds.description!, propMarket: "RUSH_YDS", side: "Over", point: 999.5 }, l)
);
// NHL event markets off the captures.
add("NHL: anytime goal scorer (captured)", NHL, goalCap.id, (l) => resolveAnytimeGoalOdds(NHL, asked(NHL, goalCap.id), goal.description!, l));
for (const side of ["HOME", "AWAY", "DRAW"] as const) add(`NHL: 3-way ${side} (captured)`, NHL, threeWayCap.id, (l) => resolveThreeWayOdds(NHL, asked(NHL, threeWayCap.id), side, l));
add("NHL: 3-way on a game without the market -> no price", NHL, "nhl-bos-tor", (l) => resolveThreeWayOdds(NHL, asked(NHL, "nhl-bos-tor"), "DRAW", l));
// Alternate lines (bought on demand; here already stored for the day).
const sideOf = (name: string): "home" | "away" | "over" | "under" => (name === altCap.home_team ? "home" : name === altCap.away_team ? "away" : name === "Over" ? "over" : "under");
add("alt lines: alternate spread (captured)", NFL, altCap.id, (l) => findAltLinePrice(NFL, asked(NFL, altCap.id), "SPREAD", sideOf(altSpread.name), altSpread.point!, l));
add("alt lines: alternate total (captured)", NFL, altCap.id, (l) => findAltLinePrice(NFL, asked(NFL, altCap.id), "TOTAL", sideOf(altTotal.name), altTotal.point!, l));
// A pair not on the board.
add("no such game -> null", NBA, "", (l) => findMarketPricePoint(NBA, { homeTeam: "Miami Heat", awayTeam: "Utah Jazz", commenceTime: soon(30) }, "MONEYLINE", "home", { line: null, ...FG }, l));

// The stored alternate markets (prisma.oddsAltLineFetch): an in-memory fake, so findAltLinePrice never fetches.
(prisma as unknown as { oddsAltLineFetch: unknown }).oddsAltLineFetch = {
  // The newest purchase inside the reuse window (loadAltLineMarket's first read), then this window's claim.
  findFirst: async ({ where }: { where: { eventId: string } }) =>
    where.eventId === altCap.id ? { bookmakers: altCap.bookmakers, createdAt: new Date() } : null,
  findUnique: async ({ where }: { where: { eventId_marketKey_fetchDate_bucket: { eventId: string } } }) =>
    where.eventId_marketKey_fetchDate_bucket.eventId === altCap.id ? { bookmakers: altCap.bookmakers, createdAt: new Date() } : null,
  create: async () => {
    throw new Error("unexpected alt-line claim");
  },
};

// The import declares its items' teams before any lookup (declareImportItems): one set per item.
function declareAll(loader: OddsLoader) {
  for (const [sportKey, games] of Object.entries(BOARDS)) declareOddsNicknames(loader, sportKey, games.map((g) => [g.homeTeam, g.awayTeam]));
}

const realLog = console.log;
const realWarn = console.warn;
function captureOddsEventLogs(): { batch: string[]; fallback: string[]; restore: () => void } {
  const out = { batch: [] as string[], fallback: [] as string[] };
  console.log = (...a: unknown[]) => {
    if (a[0] === "[odds-events] batch read") out.batch.push(String(a[1]));
    else realLog(...a);
  };
  console.warn = (...a: unknown[]) => {
    if (a[0] === "[odds-events] fallback read") out.fallback.push(String(a[1]));
    else realWarn(...a);
  };
  return { ...out, restore: () => ((console.log = realLog), (console.warn = realWarn)) };
}

async function main() {
  // ---- old path: whole rows ----
  const oldLoader = createRequestOddsLoader(fullLoad);
  const oldResults = await Promise.all(lookups.map((q) => q.run(oldLoader)));
  ok("the old path really prices: most lookups found something", oldResults.filter((r) => r !== null && JSON.stringify(r) !== "{}").length > lookups.length / 2);
  ok("the captured props priced on the old path", oldResults.filter((_, i) => /captured/.test(lookups[i]!.name)).every((r) => typeof r === "number"), oldResults);

  // ---- new path, declared up front (an import) ----
  const cache = new Map<string, CacheEntry>();
  const reads: Reads = [];
  const logs = captureOddsEventLogs();
  const newLoader = createRequestOddsLoader(undefined, newDeps(cache, reads));
  declareAll(newLoader);
  const newResults = await Promise.all(lookups.map((q) => q.run(newLoader)));
  logs.restore();
  lookups.forEach((q, i) => expect(`parity: ${q.name}`, newResults[i], oldResults[i]));
  for (const sportKey of Object.keys(BOARDS)) {
    const mine = reads.filter((r) => r.sportKey === sportKey);
    expect(`declared ${sportKey}: one batch read for the sport-day, no fallback`, mine.map((r) => r.kind), ["batch"]);
    expect(`declared ${sportKey}: the batch carries exactly the games the items name`, mine[0]?.ids, BOARDS[sportKey]!.map((g) => g.id).sort());
  }
  expect("declared: one '[odds-events] batch read' log per sport-day, no fallback log", [logs.batch.length, logs.fallback.length], [Object.keys(BOARDS).length, 0]);

  // ---- the per-game entries ----
  const eventEntries = [...cache.entries()].filter(([k]) => k.startsWith("odds-event:"));
  expect("one cache entry per game read", eventEntries.length, Object.values(BOARDS).flat().length);
  ok(
    "each entry is cacheKeys.oddsEvent, tagged odds(sport, day) - every write path's invalidation reaches it",
    eventEntries.every(([k, e]) => {
      const [, sportKey, day, id] = k.split(":");
      return k === cacheKeys.oddsEvent(sportKey!, day!, id!) && day === TODAY && JSON.stringify(e.tags) === JSON.stringify([cacheKeys.odds(sportKey!, TODAY)]);
    }),
    eventEntries.map(([k, e]) => [k, e.tags])
  );
  ok(
    "each entry lives until the end of the ET day (not 1 h)",
    eventEntries.every(([, e]) => e.ttl === secondsUntilEasternMidnight(NOW)),
    [eventEntries[0]?.[1].ttl, secondsUntilEasternMidnight(NOW)]
  );

  // ---- a second import, entries warm: no read at all ----
  const reads2: Reads = [];
  const warm = createRequestOddsLoader(undefined, newDeps(cache, reads2));
  declareAll(warm);
  const warmResults = await Promise.all(lookups.map((q) => q.run(warm)));
  expect("warm cache: a second import reads no game", reads2.length, 0);
  expect("warm cache: same prices", warmResults, oldResults);

  // ---- nothing declared (a review chip, an ambiguity choice): still priced, the extra games as fallbacks ----
  const reads3: Reads = [];
  const logs3 = captureOddsEventLogs();
  const undeclared = createRequestOddsLoader(undefined, newDeps(new Map(), reads3));
  const undeclaredResults: unknown[] = [];
  for (const q of lookups) undeclaredResults.push(await q.run(undeclared));
  logs3.restore();
  expect("undeclared: same prices", undeclaredResults, oldResults);
  const gamesAsked = new Set(lookups.filter((q) => q.eventId).map((q) => `${q.sportKey}|${q.eventId}`)).size;
  expect(
    "undeclared: one batch per sport-day (its first game), every other game a fallback read",
    [reads3.filter((r) => r.kind === "batch").length, reads3.filter((r) => r.kind === "fallback").length],
    [Object.keys(BOARDS).length, gamesAsked - Object.keys(BOARDS).length]
  );
  ok("undeclared: a fallback read is ONE game", reads3.filter((r) => r.kind === "fallback").every((r) => r.ids.length === 1));
  expect("undeclared: each fallback logged '[odds-events] fallback read'", logs3.fallback.length, gamesAsked - Object.keys(BOARDS).length);

  // ---- declared in part: the game no item named is the only fallback ----
  const reads4: Reads = [];
  const partial = createRequestOddsLoader(undefined, newDeps(new Map(), reads4));
  declareOddsNicknames(partial, NFL, [[kcDen.homeTeam, kcDen.awayTeam]]);
  await findMarketPricePoint(NFL, asked(NFL, kcDen.id), "MONEYLINE", "home", { line: null, ...FG }, partial);
  const gb = await findMarketPricePoint(NFL, asked(NFL, "nfl-gb-chi"), "MONEYLINE", "away", { line: null, ...FG }, partial);
  expect("partly declared: batch for the named game, fallback for the other", reads4.map((r) => [r.kind, r.ids]), [["batch", [kcDen.id]], ["fallback", ["nfl-gb-chi"]]]);
  expect("partly declared: the fallback game still prices like the old path", gb, await findMarketPricePoint(NFL, asked(NFL, "nfl-gb-chi"), "MONEYLINE", "away", { line: null, ...FG }, oldLoader));

  // ---- a later declare (a staged import) batches only the new candidates ----
  const reads5: Reads = [];
  const staged = createRequestOddsLoader(undefined, newDeps(new Map(), reads5));
  declareOddsNicknames(staged, NCAAB, [["Duke Blue Devils", "North Carolina Tar Heels"]]);
  await findFavoredSide(NCAAB, asked(NCAAB, "ncaab-duke-unc"), staged);
  declareOddsNicknames(staged, NCAAB, [["Kentucky Wildcats", "Kansas Jayhawks"]]);
  await findFavoredSide(NCAAB, asked(NCAAB, "ncaab-uk-ku"), staged);
  await findFavoredSide(NCAAB, asked(NCAAB, "ncaab-duke-unc"), staged);
  expect("staged declares: two batches, each only its new game, no re-read", reads5.map((r) => [r.kind, r.ids]), [["batch", ["ncaab-duke-unc"]], ["batch", ["ncaab-uk-ku"]]]);

  // ---- the candidate filter is a superset: four "Tigers" games, two named ----
  const reads6: Reads = [];
  const tigers = createRequestOddsLoader(undefined, newDeps(new Map(), reads6));
  declareOddsNicknames(tigers, NCAAB, [["LSU Tigers", "Auburn Tigers"]]);
  await findFavoredSide(NCAAB, asked(NCAAB, "ncaab-lsu-aub"), tigers);
  ok("mascot filter: every game both of whose teams are Tigers is a candidate (superset, never a miss)", reads6[0]?.ids.includes("ncaab-lsu-aub") === true && reads6[0]?.ids.includes("ncaab-mizzou-mem") === true, reads6);

  // ---- wiring: the unmatched-line retry reuses the import's loader (its reads are already held: no re-read) ----
  {
    const core = readFileSync(join(__dirname, "bulk-import-core.ts"), "utf8").replace(/\r\n/g, "\n");
    const start = core.indexOf("export async function importPicksForUser(");
    const body = core.slice(start, core.indexOf("\n}\n", start));
    expect("importPicksForUser found", start > 0 && body.length > 500, true);
    expect("importPicksForUser: the only loader is its parameter's default (no fresh loader for the retry)", body.match(/createRequestOddsLoader\(/g)?.length ?? 0, 1);
    expect("importPicksForUser: the retry wave resolves on the same loader and pricing", /missed\.map\(\(i\) => resolveOne\(items\[i\], getOdds, pricingOdds\)\)/.test(body), true);
    expect("importPicksForUser: items declared before the first wave", body.indexOf("declareImportItems(getOdds, items)") < body.indexOf("items.map((item) => resolveOne("), true);
  }

  console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} CHECK(S) FAILED`} (${lookups.length} lookups)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
