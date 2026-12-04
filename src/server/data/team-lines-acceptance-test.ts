// team_game_lines ingest (team-lines.ts): parsing ESPN core payloads into a home-perspective closing line,
// the status/score/date handling of one event, and the resume / "done" rules the backfill relies on.
// The odds documents are trimmed copies of real ESPN responses read 2026-12-03:
//   NHL 401892642 - Carolina (7) at Nashville (27), DraftKings: CAR -198 / NSH +164, NSH +1.5, total 6.5
//   MLB 401815017 - Detroit (17) at Tampa Bay (30): TB -126 favourite with a REVERSE run line, TB +1.5 at -197
//
// No DB, no network (mockFetch). Run with:
//   npx tsx src/server/data/team-lines-acceptance-test.ts
import { mockFetch } from "@/server/data/__fixtures__/mock-fetch";
import {
  parsePoints,
  parseAmerican,
  statusOf,
  parseClosingLine,
  etDay,
  addDays,
  isDone,
  createLimiter,
  fetchGame,
  fetchSeasonWindow,
  listEventIds,
  ODDS_SETTLE_DAYS,
} from "@/server/data/team-lines";
import { PRO_TEAM_LEAGUES } from "@/lib/team-identity";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const R = "http://sports.core.api.espn.com/v2/sports";
const team = (lg: string, id: string) => ({ $ref: `${R}/${lg}/seasons/2027/teams/${id}?lang=en&region=us` });
const side = (lg: string, id: string, ps: string, ml: string, mlOpen: string) => ({
  team: team(lg, id),
  moneyLine: Number(ml),
  open: { pointSpread: { american: ps }, moneyLine: { american: mlOpen } },
  close: { pointSpread: { american: ps }, moneyLine: { american: ml } },
  current: { pointSpread: { american: ps }, moneyLine: { american: ml } },
});
const NHL_ODDS = {
  count: 1,
  items: [
    {
      provider: { id: "100", name: "Draft Kings", priority: 1 },
      details: "CAR -198",
      overUnder: 6.5,
      spread: 1.5,
      moneylineWinner: false,
      spreadWinner: false,
      awayTeamOdds: side("hockey/leagues/nhl", "7", "-1.5", "-198", "-180"),
      homeTeamOdds: side("hockey/leagues/nhl", "27", "+1.5", "+164", "+150"),
      open: { total: { american: "6.5" } },
      close: { total: { american: "6.5" } },
    },
  ],
};
const MLB_ODDS = {
  count: 1,
  items: [
    {
      provider: { id: "100", name: "DraftKings", priority: 1 },
      overUnder: 8,
      spread: 1.5,
      awayTeamOdds: side("baseball/leagues/mlb", "17", "-1.5", "+104", "+104"),
      homeTeamOdds: side("baseball/leagues/mlb", "30", "+1.5", "-126", "-126"),
      close: { total: { american: "8" } },
    },
  ],
};

async function main() {
  // ---- 1. Number parsing ----
  expect("parsePoints", ["+1.5", "-4.5", "PK", "even", "8", 7.5, "", "n/a", null].map(parsePoints), [1.5, -4.5, 0, 0, 8, 7.5, null, null, null]);
  expect("parseAmerican", ["+164", "-198", "EVEN", "+100", "50", "0", undefined].map(parseAmerican), [164, -198, 100, 100, null, null, null]);
  expect("statusOf", [
    statusOf({ type: { name: "STATUS_FINAL", state: "post", completed: true } }),
    statusOf({ type: { name: "STATUS_SCHEDULED", state: "pre", completed: false } }),
    statusOf({ type: { name: "STATUS_IN_PROGRESS", state: "in", completed: false } }),
    statusOf({ type: { name: "STATUS_POSTPONED", state: "post", completed: false } }),
    statusOf(null),
  ], ["final", "scheduled", "in_progress", "postponed", "unknown"]);

  // ---- 2. Closing line, home perspective ----
  expect("NHL: home underdog +1.5, total 6.5, ML both sides, provider normalized", parseClosingLine(NHL_ODDS, "27", "7"), {
    closeSpreadHome: 1.5,
    closeTotal: 6.5,
    closeMlHome: 164,
    closeMlAway: -198,
    provider: "DraftKings",
  });
  expect("MLB reverse run line: home favourite at +1.5 is read as +1.5 (never assumed from the favourite)", parseClosingLine(MLB_ODDS, "30", "17"), {
    closeSpreadHome: 1.5,
    closeTotal: 8,
    closeMlHome: -126,
    closeMlAway: 104,
    provider: "DraftKings",
  });
  const swappedDoc = { items: [{ ...NHL_ODDS.items[0], homeTeamOdds: NHL_ODDS.items[0].awayTeamOdds, awayTeamOdds: NHL_ODDS.items[0].homeTeamOdds }] };
  expect("ESPN listing the sides the other way round is swapped back by team id", parseClosingLine(swappedDoc, "27", "7"), parseClosingLine(NHL_ODDS, "27", "7"));
  const closeOnlyCurrent = { items: [{ ...NHL_ODDS.items[0], close: {}, homeTeamOdds: { ...NHL_ODDS.items[0].homeTeamOdds, close: {} } }] };
  expect("no close block -> falls back to current, then the top-level total", parseClosingLine(closeOnlyCurrent, "27", "7"), {
    closeSpreadHome: 1.5,
    closeTotal: 6.5,
    closeMlHome: 164,
    closeMlAway: -198,
    provider: "DraftKings",
  });
  expect("no odds (count 0 / 404) -> all null", [parseClosingLine({ count: 0, items: [] }, "1", "2"), parseClosingLine(null, "1", "2")], [
    { closeSpreadHome: null, closeTotal: null, closeMlHome: null, closeMlAway: null, provider: null },
    { closeSpreadHome: null, closeTotal: null, closeMlHome: null, closeMlAway: null, provider: null },
  ]);
  const twoBooks = { items: [{ ...NHL_ODDS.items[0], provider: { id: "58", name: "ESPN BET", priority: 0 }, overUnder: 5.5, close: { total: { american: "5.5" } } }, NHL_ODDS.items[0]] };
  expect("DraftKings is preferred when several books are listed", parseClosingLine(twoBooks, "27", "7").closeTotal, 6.5);

  // ---- 3. ET days ----
  expect("a 7 pm ET game (00:00Z) is the previous ET day", etDay(new Date("2026-12-02T00:00:00Z")), "2026-12-01");
  expect("addDays across a month / year", [addDays("2026-11-30", 1), addDays("2026-12-31", 1), addDays("2026-03-01", -1)], ["2026-12-01", "2027-01-01", "2026-02-28"]);

  // ---- 4. Done rule ----
  const now = new Date("2026-12-03T12:00:00Z");
  const old = new Date(now.getTime() - (ODDS_SETTLE_DAYS + 1) * 86_400_000);
  const base = { espnEventId: "1", closeSpreadHome: null, closeTotal: null, closeMlHome: null };
  expect("done: final with a line / final, no line, old / not: final, no line, recent / not final", [
    isDone({ ...base, status: "final", gameDate: now, closeSpreadHome: -1.5 }, now),
    isDone({ ...base, status: "final", gameDate: old }, now),
    isDone({ ...base, status: "final", gameDate: now }, now),
    isDone({ ...base, status: "in_progress", gameDate: old, closeTotal: 6 }, now),
  ], [true, true, false, false]);

  // ---- 5. Throttle ----
  {
    const limited = createLimiter(3);
    let active = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 12 }, () =>
        limited(async () => {
          active++;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 5));
          active--;
        })
      )
    );
    expect("never more than 3 in flight", peak, 3);
  }

  // ---- 6. One event end to end (mocked ESPN) ----
  const nhl = PRO_TEAM_LEAGUES.find((l) => l.sportKey === "icehockey_nhl")!;
  const B = "/v2/sports/hockey/leagues/nhl";
  const event = (id: string, date: string, type = "2", season = "2027", compType = "standard") => ({
    id,
    date,
    season: { $ref: `${R}/hockey/leagues/nhl/seasons/${season}?lang=en` },
    seasonType: { $ref: `${R}/hockey/leagues/nhl/seasons/${season}/types/${type}?lang=en` },
    competitions: [{ id, type: { id: "1", slug: compType, type: compType }, competitors: [{ id: "27", homeAway: "home" }, { id: "7", homeAway: "away" }] }],
  });
  const { unexpected, served } = mockFetch((url) => {
    if (url.hostname !== "sports.core.api.espn.com") return undefined;
    const p = url.pathname;
    if (p === B) return { season: { year: 2027 } };
    if (p === `${B}/seasons/2027/types/2`) return { startDate: "2026-09-28T07:00Z", endDate: "2027-04-11T06:59Z" };
    if (p === `${B}/events` && url.searchParams.get("dates") === "20261201")
      return { count: 3, items: ["401892642", "401892642", "401000001"].map((id) => ({ $ref: `${R}/hockey/leagues/nhl/events/${id}?lang=en` })) };
    if (p === `${B}/events/401892642`) return event("401892642", "2026-11-20T01:00Z");
    if (p === `${B}/events/401000001`) return event("401000001", "2026-12-10T00:00Z"); // future
    if (p === `${B}/events/401000002`) return event("401000002", "2026-09-22T23:00Z", "1"); // preseason
    if (p === `${B}/events/401000003`) return event("401000003", "2026-04-01T23:00Z", "2", "2026"); // last season
    // Typed regular season by ESPN but outside the standings (real shapes: NBA Cup final 401809839, MLB ASG 401817370).
    if (p === `${B}/events/401000004`) return event("401000004", "2026-11-20T01:00Z", "2", "2027", "commissioners-cup");
    if (p === `${B}/events/401000005`) return event("401000005", "2026-11-20T01:00Z", "2", "2027", "allstar");
    if (p === `${B}/events/401892642/competitions/401892642/status`) return { type: { name: "STATUS_FINAL", state: "post", completed: true } };
    if (p === `${B}/events/401892642/competitions/401892642/competitors/27/score`) return { value: 3.0 };
    if (p === `${B}/events/401892642/competitions/401892642/competitors/7/score`) return { value: 1.0, winner: false };
    if (p === `${B}/events/401892642/competitions/401892642/odds`) return NHL_ODDS;
    return undefined;
  });
  const limited = createLimiter(8);
  // ESPN's end marker (06:59Z) is just before midnight Pacific, i.e. early the next ET day - one extra day is
  // scanned at the end of the season, harmlessly (any playoff event on it is filtered out by season type).
  expect("season window = ET days of ESPN's regular-season bounds", await fetchSeasonWindow(nhl, limited), { year: 2027, firstDay: "2026-09-28", lastDay: "2027-04-11" });
  expect("a day's event ids, de-duplicated", await listEventIds(nhl, "2026-12-01", limited), ["401892642", "401000001"]);
  const got = await fetchGame(nhl, 2027, "401892642", limited, now);
  expect("a final game becomes one home-perspective row", got, {
    kind: "row",
    row: {
      sportKey: "icehockey_nhl",
      espnEventId: "401892642",
      season: 2027,
      seasonType: 2,
      gameDate: "2026-11-20T01:00:00.000Z",
      homeEspnId: "27",
      awayEspnId: "7",
      homeScore: 3,
      awayScore: 1,
      status: "final",
      closeSpreadHome: 1.5,
      closeTotal: 6.5,
      closeMlHome: 164,
      closeMlAway: -198,
      provider: "DraftKings",
    },
  });
  const before = served.length;
  expect("a future game is skipped after one read", [await fetchGame(nhl, 2027, "401000001", limited, now), served.length - before], [{ kind: "skip", reason: "future" }, 1]);
  expect("preseason is skipped", await fetchGame(nhl, 2027, "401000002", limited, now), { kind: "skip", reason: "not_regular_season" });
  expect("another season is skipped", await fetchGame(nhl, 2027, "401000003", limited, now), { kind: "skip", reason: "other_season" });
  expect("cup championship / All-Star (not in the standings) are skipped after one read", [
    await fetchGame(nhl, 2027, "401000004", limited, now),
    await fetchGame(nhl, 2027, "401000005", limited, now),
  ], [{ kind: "skip", reason: "not_standings_game" }, { kind: "skip", reason: "not_standings_game" }]);
  // ESPN types All-Star games (MLB AL 31 vs NL 32, WNBA) as regular season: a side that isn't a real team skips.
  const b2 = served.length;
  expect("a game with a non-team side is skipped after one read", [await fetchGame(nhl, 2027, "401892642", limited, now, new Set(["7", "10"])), served.length - b2], [{ kind: "skip", reason: "not_team_game" }, 1]);
  expect("both sides real teams -> stored", (await fetchGame(nhl, 2027, "401892642", limited, now, new Set(["7", "27"]))).kind, "row");
  expect("no request left the fixture", unexpected, []);
  expect("ESPN's spreadWinner / moneylineWinner are never read", /spreadWinner|moneylineWinner/.test(
    (await import("node:fs")).readFileSync(require.resolve("@/server/data/team-lines"), "utf8").replace(/\/\/.*$/gm, "")
  ), false);
}

main().then(
  () => {
    if (failures > 0) {
      console.log(`\n${failures} FAILED`);
      process.exit(1);
    }
    console.log("\nALL CHECKS PASSED");
  },
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
