// The import's league check through the REAL resolveGameAndOdds (bulk-import-core.ts) - the one matching step every
// import path shares (paste, screenshot, Telegram, bot API). Replays every pick saved under the wrong league in prod
// (found 2026-12-08), each at its real received time, plus the cases the fix was asked to cover.
//
// The games are HAND-BUILT from the real matchups (teams and start times as prod matched / should have matched them);
// the posted lines are the ones reported for those games where known, otherwise realistic stand-ins (marked "stand-in").
// No database and no network: the odds board is an injected loader, and global fetch answers every feed with an empty
// list and refuses the Odds API. Run with:
//   npx tsx src/server/data/league-line-fit-import-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import type { OddsGame } from "@/server/data/odds";

// The stored schedule (schedule-store.ts) is the only database read on this path: empty here, so matching runs on the
// injected odds board alone. Any other database call fails the test. Listed in PURE_DESPITE_PRISMA_IMPORT.
const client = prisma as unknown as Record<string, unknown>;
client.$queryRaw = async () => [];

const env = process.env as Record<string, string | undefined>;
env.NODE_ENV = "development";
env.ODDS_API_KEY = "test-key-never-sent-anywhere";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

// The clock: each replay runs at the pick's real received time.
let nowMs = Date.parse("2026-12-05T00:00:00Z");
const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(nowMs);
    else super(...(args as [string]));
  }
  static now() {
    return nowMs;
  }
}
(globalThis as { Date: unknown }).Date = FakeDate;

globalThis.fetch = (async (input: unknown) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("the-odds-api.com")) throw new Error("unexpected Odds API call: " + url.replace(/apiKey=[^&]+/, "apiKey=***"));
  return new Response(JSON.stringify({ events: [], dates: [] }), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const NCAAF = "americanfootball_ncaaf";
const NCAAB = "basketball_ncaab";
const NFL = "americanfootball_nfl";
const NBA = "basketball_nba";

// A game with a posted spread (home side) and total, or with no market at all (lines omitted).
let seq = 0;
function game(sportKey: string, away: string, home: string, commenceTime: string, lines?: { homeSpread?: number; total?: number }): OddsGame {
  const markets: OddsGame["bookmakers"][number]["markets"] = [{ key: "h2h", outcomes: [{ name: home, price: -150 }, { name: away, price: 130 }] }];
  if (lines?.homeSpread !== undefined)
    markets.push({ key: "spreads", outcomes: [{ name: home, price: -110, point: lines.homeSpread }, { name: away, price: -110, point: -lines.homeSpread }] });
  if (lines?.total !== undefined)
    markets.push({ key: "totals", outcomes: [{ name: "Over", price: -110, point: lines.total }, { name: "Under", price: -110, point: lines.total }] });
  return { id: "g" + ++seq, sportKey, homeTeam: home, awayTeam: away, commenceTime, bookmakers: lines ? [{ key: "draftkings", title: "DraftKings", markets }] : [] };
}

let board: OddsGame[] = [];
const getOdds = async (sportKey: string) => board.filter((g) => g.sportKey === sportKey);

type Item = {
  sportName: string;
  betType: "SPREAD" | "MONEYLINE" | "TOTAL" | "TEAM_TOTAL";
  description: string;
  raw: string;
  teamNicknames: string[];
  totalSide?: "over" | "under";
  period?: "FULL_GAME" | "FIRST_HALF" | "FIRST_QUARTER";
  leagueHint?: string;
  leagueChosen?: boolean;
};
const item = (i: Item) => ({ hasExplicitOdds: false, odds: -110, gameNumber: null, period: "FULL_GAME" as const, ...i });

async function main() {
  const { resolveGameAndOdds } = await import("@/server/data/bulk-import-core");
  const run = async (receivedAt: string, it: ReturnType<typeof item>, opts: { forceGame?: boolean } = {}) => {
    nowMs = Date.parse(receivedAt);
    const r = await resolveGameAndOdds(it, getOdds, { retryOnMiss: false });
    return {
      sport: r.league.sportName,
      game: r.matched ? r.awayTeam + " @ " + r.homeTeam : null,
      held: r.leagueHold ? r.leagueHold.options.map((o) => o.sport) : null,
      ...(opts.forceGame ? {} : {}),
    };
  };

  // ---- the wrong-league rows, replayed at their received times ----

  // KingCap, received 2026-12-04 22:59:34Z: "cbb Utah Utes over 62.5". Football Texas Tech @ Utah that night, total
  // 61.5; basketball Washington @ Utah the next day (total stand-in 148.5).
  board = [
    game(NCAAF, "Texas Tech Red Raiders", "Utah Utes", "2026-12-05T01:00:00Z", { homeSpread: 2.5, total: 61.5 }),
    game(NCAAB, "Washington Huskies", "Utah Utes", "2026-12-05T20:00:00Z", { homeSpread: -4.5, total: 148.5 }),
  ];
  expect(
    "KingCap cbb Utah Utes over 62.5 -> NCAAF Texas Tech @ Utah",
    await run("2026-12-04T22:59:34Z", item({ sportName: "NCAAB", betType: "TOTAL", totalSide: "over", description: "Utah Utes over 62.5", raw: "cbb Utah Utes over 62.5", teamNicknames: ["utah"] })),
    { sport: "NCAAF", game: "Texas Tech Red Raiders @ Utah Utes", held: null }
  );
  // Utah over 62.5 never saves as a basketball full-game total - not even with no posted line anywhere.
  board = [game(NCAAB, "Washington Huskies", "Utah Utes", "2026-12-05T20:00:00Z")];
  expect(
    "cbb Utah over 62.5, no odds, no football game -> held (impossible for NCAAB)",
    await run("2026-12-04T22:59:34Z", item({ sportName: "NCAAB", betType: "TOTAL", totalSide: "over", description: "Utah Utes over 62.5", raw: "cbb Utah Utes over 62.5", teamNicknames: ["utah"] })),
    { sport: "NCAAB", game: "Washington Huskies @ Utah Utes", held: ["NCAAB", "NCAAF"] }
  );
  board = [game(NCAAF, "Texas Tech Red Raiders", "Utah Utes", "2026-12-05T01:00:00Z"), game(NCAAB, "Washington Huskies", "Utah Utes", "2026-12-05T20:00:00Z")];
  expect(
    "cbb Utah over 62.5, both games, no odds -> held",
    (await run("2026-12-04T22:59:34Z", item({ sportName: "NCAAB", betType: "TOTAL", totalSide: "over", description: "Utah Utes over 62.5", raw: "cbb Utah Utes over 62.5", teamNicknames: ["utah"] }))).held,
    ["NCAAB", "NCAAF"]
  );

  // GAWD (2026-12-05 16:15:55Z) "cbb UCLA Bruins +14.5" and DPATT (22:54:23Z) "cbb UCLA +16": football UCLA @ Indiana,
  // spread 14 / total 39; basketball Gonzaga @ UCLA later that night (stand-in UCLA +2.5, 151.5).
  const uclaDay = () => [
    game(NCAAF, "UCLA Bruins", "Indiana Hoosiers", "2026-12-06T01:00:00Z", { homeSpread: -14, total: 39 }),
    game(NCAAB, "Gonzaga Bulldogs", "UCLA Bruins", "2026-12-06T04:30:00Z", { homeSpread: 2.5, total: 151.5 }),
  ];
  board = uclaDay();
  expect(
    "GAWD cbb UCLA Bruins +14.5 -> NCAAF UCLA @ Indiana",
    await run("2026-12-05T16:15:55Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "UCLA Bruins +14.5", raw: "cbb UCLA Bruins +14.5", teamNicknames: ["ucla"] })),
    { sport: "NCAAF", game: "UCLA Bruins @ Indiana Hoosiers", held: null }
  );
  expect(
    "DPATT cbb UCLA +16 -> NCAAF UCLA @ Indiana",
    await run("2026-12-05T22:54:23Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "UCLA +16", raw: "cbb UCLA +16", teamNicknames: ["ucla"] })),
    { sport: "NCAAF", game: "UCLA Bruins @ Indiana Hoosiers", held: null }
  );
  // 2026-12-17: the code settles a moneyline with both games in the window; without a code it is still asked.
  expect(
    "cbb UCLA ML with both games in the window -> NCAAB (the code), not held",
    await run("2026-12-05T16:15:55Z", item({ sportName: "NCAAB", betType: "MONEYLINE", description: "UCLA ML", raw: "cbb UCLA ML", teamNicknames: ["ucla"] })),
    { sport: "NCAAB", game: "Gonzaga Bulldogs @ UCLA Bruins", held: null }
  );
  expect(
    "UCLA ML (no code) with both games in the window -> held",
    (await run("2026-12-05T16:15:55Z", item({ sportName: "NCAAB", betType: "MONEYLINE", description: "UCLA ML", raw: "UCLA ML", teamNicknames: ["ucla"] }))).held,
    ["NCAAB", "NCAAF"]
  );
  expect(
    "cbb UCLA +2.5 (the basketball line) -> stays NCAAB",
    await run("2026-12-05T16:15:55Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "UCLA +2.5", raw: "cbb UCLA +2.5", teamNicknames: ["ucla"] })),
    { sport: "NCAAB", game: "Gonzaga Bulldogs @ UCLA Bruins", held: null }
  );
  expect(
    "cbb UCLA over 151.5 -> stays NCAAB",
    await run("2026-12-05T16:15:55Z", item({ sportName: "NCAAB", betType: "TOTAL", totalSide: "over", description: "UCLA over 151.5", raw: "cbb UCLA over 151.5", teamNicknames: ["ucla"] })),
    { sport: "NCAAB", game: "Gonzaga Bulldogs @ UCLA Bruins", held: null }
  );
  expect(
    "a chosen league is never second-guessed (UCLA +14.5 answered NCAAB)",
    await run("2026-12-05T16:15:55Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "UCLA Bruins +14.5", raw: "cbb UCLA Bruins +14.5", teamNicknames: ["ucla"], leagueChosen: true })),
    { sport: "NCAAB", game: "Gonzaga Bulldogs @ UCLA Bruins", held: null }
  );
  // A legitimate college basketball first-half total and team total still import as NCAAB.
  expect(
    "cbb UCLA 1H over 70.5 -> NCAAB",
    await run("2026-12-05T16:15:55Z", item({ sportName: "NCAAB", betType: "TOTAL", totalSide: "over", period: "FIRST_HALF", description: "UCLA 1H over 70.5", raw: "cbb UCLA 1H over 70.5", teamNicknames: ["ucla"] })),
    { sport: "NCAAB", game: "Gonzaga Bulldogs @ UCLA Bruins", held: null }
  );
  expect(
    "cbb UCLA TT over 75.5 -> NCAAB",
    await run("2026-12-05T16:15:55Z", item({ sportName: "NCAAB", betType: "TEAM_TOTAL", totalSide: "over", description: "UCLA TT over 75.5", raw: "cbb UCLA TT over 75.5", teamNicknames: ["ucla"] })),
    { sport: "NCAAB", game: "Gonzaga Bulldogs @ UCLA Bruins", held: null }
  );

  // No code (the hierarchy chose a league): UCLA total 62 and spread -14.5 go to football, 151.5 and the basketball
  // spread to basketball. Stand-in day: football UCLA @ USC (UCLA -14, 58.5), basketball UCLA vs Oregon (UCLA -6.5, 151.5).
  board = [
    game(NCAAF, "UCLA Bruins", "USC Trojans", "2026-11-29T01:00:00Z", { homeSpread: 14, total: 58.5 }),
    game(NCAAB, "Oregon Ducks", "UCLA Bruins", "2026-11-29T03:30:00Z", { homeSpread: -6.5, total: 151.5 }),
  ];
  const noCode = (sportName: string, betType: Item["betType"], description: string, totalSide?: "over" | "under") =>
    run("2026-11-28T17:00:00Z", item({ sportName, betType, description, raw: description, teamNicknames: ["ucla"], ...(totalSide ? { totalSide } : {}) }));
  expect("UCLA over 62 (read as NCAAB) -> NCAAF", (await noCode("NCAAB", "TOTAL", "UCLA over 62", "over")).sport, "NCAAF");
  expect("UCLA -14.5 (read as NCAAB) -> NCAAF", (await noCode("NCAAB", "SPREAD", "UCLA -14.5")).sport, "NCAAF");
  expect("UCLA over 151.5 (read as NCAAF) -> NCAAB", (await noCode("NCAAF", "TOTAL", "UCLA over 151.5", "over")).sport, "NCAAB");
  expect("UCLA -6.5 (read as NCAAF) -> NCAAB", (await noCode("NCAAF", "SPREAD", "UCLA -6.5")).sport, "NCAAB");

  // SENSEI Sam, 2026-11-10 22:56:13Z: "cbb Kent State Golden Flashes under 45.5". Football Kent St @ Bowling Green
  // that night (total 44.5); basketball Kent St @ UNCW two days later (stand-in 141.5).
  board = [
    game(NCAAF, "Kent State Golden Flashes", "Bowling Green Falcons", "2026-11-11T00:00:00Z", { homeSpread: -10.5, total: 44.5 }),
    game(NCAAB, "Kent State Golden Flashes", "UNC Wilmington Seahawks", "2026-11-12T00:00:00Z", { homeSpread: -3.5, total: 141.5 }),
  ];
  expect(
    "SENSEI Sam cbb Kent State under 45.5 -> NCAAF Kent St @ Bowling Green",
    await run("2026-11-10T22:56:13Z", item({ sportName: "NCAAB", betType: "TOTAL", totalSide: "under", description: "Kent State Golden Flashes under 45.5", raw: "cbb Kent State Golden Flashes under 45.5", teamNicknames: ["kent state"] })),
    { sport: "NCAAF", game: "Kent State Golden Flashes @ Bowling Green Falcons", held: null }
  );

  // GAWD 2026-11-24 17:55:07Z (over 45.5, and the 1Q line) and the Analytics capper 22:57:45Z (+5.5): football
  // Miami (OH) @ Western Michigan that night (total 45.5, spread 5.5); basketball EKU @ Miami (OH) the next day.
  board = [
    game(NCAAF, "Miami (OH) RedHawks", "Western Michigan Broncos", "2026-11-25T00:00:00Z", { homeSpread: -5.5, total: 45.5 }),
    game(NCAAB, "Eastern Kentucky Colonels", "Miami (OH) RedHawks", "2026-11-25T18:00:00Z", { homeSpread: -6.5, total: 146.5 }),
  ];
  expect(
    "GAWD cbb Miami Ohio RedHawks over 45.5 -> NCAAF Miami (OH) @ Western Michigan",
    await run("2026-11-24T17:55:07Z", item({ sportName: "NCAAB", betType: "TOTAL", totalSide: "over", description: "Miami Ohio RedHawks over 45.5", raw: "cbb Miami Ohio RedHawks over 45.5", teamNicknames: ["miami ohio redhawks"] })),
    { sport: "NCAAF", game: "Miami (OH) RedHawks @ Western Michigan Broncos", held: null }
  );
  expect(
    "Analytics capper cbb Miami (OH) +5.5 -> NCAAF",
    await run("2026-11-24T22:57:45Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "Miami (OH) +5.5", raw: "cbb Miami (OH) +5.5", teamNicknames: ["miami (oh)"] })),
    { sport: "NCAAF", game: "Miami (OH) RedHawks @ Western Michigan Broncos", held: null }
  );
  // The parser reads "cbb ... over 9.5 1Q" as the football pick with the code kept as a hint (basketball has halves).
  expect(
    "GAWD cbb Miami Ohio RedHawks over 9.5 1Q -> held for review",
    (await run("2026-11-24T17:55:07Z", item({ sportName: "NCAAF", leagueHint: "NCAAB", betType: "TOTAL", totalSide: "over", period: "FIRST_QUARTER", description: "Miami Ohio RedHawks over 9.5 1Q", raw: "cbb Miami Ohio RedHawks over 9.5 1Q", teamNicknames: ["miami ohio redhawks"] }))).held,
    ["NCAAF", "NCAAB"]
  );

  // BET Sharper 2026-11-05 17:51:50Z "UT San Antonio Roadrunners -6.5", CBLEZ 22:00:16Z "UT San Antonio -7": football
  // UTSA @ FAU that night (UTSA -6.75 consensus; -6.5 here). The parser now asks football or basketball UTSA (never the
  // Spurs); whichever the hierarchy answers, the line lands on the football game. Basketball UTSA game: stand-in.
  board = [
    game(NCAAF, "UTSA Roadrunners", "Florida Atlantic Owls", "2026-11-06T00:30:00Z", { homeSpread: 6.5, total: 55.5 }),
    game(NCAAB, "UTSA Roadrunners", "Texas State Bobcats", "2026-11-07T00:00:00Z", { homeSpread: -3, total: 139.5 }),
  ];
  expect(
    "UTSA -7 read as NCAAB -> NCAAF UTSA @ FAU",
    await run("2026-11-05T22:00:16Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "UT San Antonio -7", raw: "UT San Antonio -7", teamNicknames: ["utsa roadrunners"] })),
    { sport: "NCAAF", game: "UTSA Roadrunners @ Florida Atlantic Owls", held: null }
  );
  expect(
    "UTSA -6.5 read as NCAAF -> stays NCAAF",
    await run("2026-11-05T17:51:50Z", item({ sportName: "NCAAF", betType: "SPREAD", description: "UT San Antonio Roadrunners -6.5", raw: "UT San Antonio Roadrunners -6.5", teamNicknames: ["utsa roadrunners"] })),
    { sport: "NCAAF", game: "UTSA Roadrunners @ Florida Atlantic Owls", held: null }
  );

  // SENSEI Sam 17:45:20Z / Picks4Dayzzz 23:04:53Z, 2026-11-05: "Texas Longhorns -40.5" / "-41.5". Saved on football
  // Texas @ Missouri; the line is a basketball mismatch (stand-in: Texas -40.5 vs a low-major).
  board = [
    game(NCAAF, "Texas Longhorns", "Missouri Tigers", "2026-11-08T17:00:00Z", { homeSpread: 3, total: 47.5 }),
    game(NCAAB, "Northwestern State Demons", "Texas Longhorns", "2026-11-06T00:00:00Z", { homeSpread: -40.5, total: 148.5 }),
  ];
  expect(
    "Texas -40.5 read as NCAAF -> NCAAB",
    (await run("2026-11-05T17:45:20Z", item({ sportName: "NCAAF", betType: "SPREAD", description: "Texas Longhorns -40.5", raw: "Texas Longhorns -40.5", teamNicknames: ["texas"] }))).sport,
    "NCAAB"
  );
  expect(
    "Texas -41.5 read as NCAAB -> stays NCAAB",
    (await run("2026-11-05T23:04:53Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "Texas -41.5", raw: "Texas -41.5", teamNicknames: ["texas"] }))).sport,
    "NCAAB"
  );

  // ---- a paired game a week out is not a candidate ----
  board = [
    game(NCAAF, "UCLA Bruins", "Boise State Broncos", "2026-12-20T20:00:00Z", { homeSpread: -3, total: 52.5 }),
    game(NCAAB, "Gonzaga Bulldogs", "UCLA Bruins", "2026-12-12T04:30:00Z", { homeSpread: 2.5, total: 151.5 }),
  ];
  expect(
    "cbb UCLA ML with the bowl game a week out -> stays NCAAB, not held",
    await run("2026-12-11T16:00:00Z", item({ sportName: "NCAAB", betType: "MONEYLINE", description: "UCLA ML", raw: "cbb UCLA ML", teamNicknames: ["ucla"] })),
    { sport: "NCAAB", game: "Gonzaga Bulldogs @ UCLA Bruins", held: null }
  );

  // ---- a league code with nothing pointing the other way stands (2026-12-17) ----
  // Matt Severance 2026-12-15 21:28:48Z "ncaaf Tulsa Golden Hurricane ML": football Kennesaw St @ Tulsa that afternoon,
  // basketball Jackson St @ Tulsa that night. Both games in the window; the code settles it, no question.
  board = [
    game(NCAAF, "Kennesaw State Owls", "Tulsa Golden Hurricane", "2026-12-15T22:30:00Z", { homeSpread: -3.5, total: 51.5 }),
    game(NCAAB, "Jackson State Tigers", "Tulsa Golden Hurricane", "2026-12-16T01:00:00Z"),
  ];
  expect(
    "ncaaf Tulsa Golden Hurricane ML, both games -> NCAAF, not held",
    await run("2026-12-15T21:28:48Z", item({ sportName: "NCAAF", betType: "MONEYLINE", description: "Tulsa Golden Hurricane ML", raw: "ncaaf Tulsa Golden Hurricane ML", teamNicknames: ["tulsa"] })),
    { sport: "NCAAF", game: "Kennesaw State Owls @ Tulsa Golden Hurricane", held: null }
  );
  expect(
    "Tulsa Golden Hurricane ML with no code, both games -> held",
    (await run("2026-12-15T21:28:48Z", item({ sportName: "NCAAF", betType: "MONEYLINE", description: "Tulsa Golden Hurricane ML", raw: "Tulsa Golden Hurricane ML", teamNicknames: ["tulsa"] }))).held,
    ["NCAAF", "NCAAB"]
  );
  // MidwestMikeSports 2026-12-15 21:58:52Z "ncaaf North Texas +12.5": football Buffalo @ North Texas that night (stand-in
  // North Texas -9.5, so +12.5 fits neither side's posted number), basketball Winthrop @ North Texas the next night
  // with no line posted. Nothing points at basketball: NCAAF. ALGOPICKS 21:58:21Z "cbb North Texas -11.5" fits only the
  // football number, so it is still asked.
  board = [
    game(NCAAF, "Buffalo Bulls", "North Texas Mean Green", "2026-12-16T02:00:00Z", { homeSpread: -9.5, total: 58.5 }),
    game(NCAAB, "Winthrop Eagles", "North Texas Mean Green", "2026-12-17T01:00:00Z"),
  ];
  expect(
    "ncaaf North Texas +12.5 -> NCAAF Buffalo @ North Texas, not held",
    await run("2026-12-15T21:58:52Z", item({ sportName: "NCAAF", betType: "SPREAD", description: "North Texas +12.5", raw: "ncaaf North Texas +12.5", teamNicknames: ["north texas"] })),
    { sport: "NCAAF", game: "Buffalo Bulls @ North Texas Mean Green", held: null }
  );
  expect(
    "cbb North Texas -11.5 (fits only the football number) -> held",
    (await run("2026-12-15T21:58:21Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "North Texas -11.5", raw: "cbb North Texas -11.5", teamNicknames: ["north texas"] }))).held,
    ["NCAAB", "NCAAF"]
  );

  // ---- the line IS the other league's posted line (2026-12-18) ----
  // TPD, received 2026-12-18 20:57:53Z, two football picks the reader tagged "cbb": Iowa +4 at Tennessee (Sat 17:00Z,
  // posted Iowa +4) and BYU +1.5 vs Indiana (tonight 01:00Z, posted BYU +1.5). Neither basketball game had a posted
  // line (Alabama @ Iowa Mon, BYU @ San Diego State Sat). Both were asked, with the basketball game picked.
  board = [
    game(NCAAF, "Iowa Hawkeyes", "Tennessee Volunteers", "2026-12-19T17:00:00Z", { homeSpread: -4, total: 44.5 }),
    game(NCAAF, "Indiana Hoosiers", "BYU Cougars", "2026-12-19T01:00:00Z", { homeSpread: 1.5, total: 50.5 }),
    game(NCAAB, "Alabama Crimson Tide", "Iowa Hawkeyes", "2026-12-22T00:00:00Z"),
    game(NCAAB, "BYU Cougars", "San Diego State Aztecs", "2026-12-20T03:00:00Z"),
  ];
  expect(
    "TPD cbb Iowa Hawkeyes +4 -> NCAAF Iowa @ Tennessee, not asked",
    await run("2026-12-18T20:57:53Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "Iowa Hawkeyes +4", raw: "cbb Iowa Hawkeyes +4 1.5u", teamNicknames: ["iowa hawkeyes"] })),
    { sport: "NCAAF", game: "Iowa Hawkeyes @ Tennessee Volunteers", held: null }
  );
  expect(
    "TPD cbb BYU Cougars +1.5 -> NCAAF Indiana @ BYU, not asked",
    await run("2026-12-18T20:57:53Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "BYU Cougars +1.5", raw: "cbb BYU Cougars +1.5 1u", teamNicknames: ["byu cougars"] })),
    { sport: "NCAAF", game: "Indiana Hoosiers @ BYU Cougars", held: null }
  );
  // A number that only fits the football line (not its exact posted number) is still asked.
  expect(
    "cbb Iowa Hawkeyes +5.5 (fits, not exact) -> still asked",
    (await run("2026-12-18T20:57:53Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "Iowa Hawkeyes +5.5", raw: "cbb Iowa Hawkeyes +5.5", teamNicknames: ["iowa hawkeyes"] }))).held,
    ["NCAAB", "NCAAF"]
  );

  // ---- the line names its opponent and date (the Telegram reader's form, 2026-12-18) ----
  // The card showed "Iowa @ Tennessee, Dec 19th 12:00 PM EST"; the reader now writes that after the bet. Here neither game
  // has a posted line, so only the opponent / date can say which game it is.
  board = [
    game(NCAAF, "Iowa Hawkeyes", "Tennessee Volunteers", "2026-12-19T17:00:00Z"),
    game(NCAAB, "Alabama Crimson Tide", "Iowa Hawkeyes", "2026-12-22T00:00:00Z"),
    game(NCAAF, "Indiana Hoosiers", "BYU Cougars", "2026-12-19T01:00:00Z"),
    game(NCAAB, "BYU Cougars", "San Diego State Aztecs", "2026-12-20T03:00:00Z"),
  ];
  const sided = async (receivedAt: string, it: ReturnType<typeof item>) => {
    nowMs = Date.parse(receivedAt);
    const r = await resolveGameAndOdds(it, getOdds, { retryOnMiss: false });
    return { sport: r.league.sportName, game: r.matched ? r.awayTeam + " @ " + r.homeTeam : null, held: r.leagueHold ? r.leagueHold.options.map((o) => o.sport) : null, side: r.pickedSide };
  };
  expect(
    "cbb Iowa +4 (vs Tennessee Volunteers 12/19) -> NCAAF Iowa @ Tennessee, Iowa's side",
    await sided("2026-12-18T20:57:53Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "Iowa Hawkeyes +4", raw: "cbb Iowa Hawkeyes +4 (vs Tennessee Volunteers 12/19) 1.5u", teamNicknames: ["tennessee", "iowa"] })),
    { sport: "NCAAF", game: "Iowa Hawkeyes @ Tennessee Volunteers", held: null, side: "AWAY" }
  );
  expect(
    "cbb BYU +1.5 (vs Indiana Hoosiers 12/18) -> NCAAF Indiana @ BYU, BYU's side",
    await sided("2026-12-18T20:57:53Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "BYU Cougars +1.5", raw: "cbb BYU Cougars +1.5 (vs Indiana Hoosiers 12/18) 1u", teamNicknames: ["indiana", "byu"] })),
    { sport: "NCAAF", game: "Indiana Hoosiers @ BYU Cougars", held: null, side: "HOME" }
  );
  expect(
    "cbb Iowa +4 12/19 (date only, no opponent) -> NCAAF, the game on that day",
    await sided("2026-12-18T20:57:53Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "Iowa Hawkeyes +4", raw: "cbb Iowa Hawkeyes +4 12/19", teamNicknames: ["iowa"] })),
    { sport: "NCAAF", game: "Iowa Hawkeyes @ Tennessee Volunteers", held: null, side: "AWAY" }
  );
  expect(
    "cbb Iowa +4 12/21 (the basketball date) -> stays NCAAB",
    (await sided("2026-12-18T20:57:53Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "Iowa Hawkeyes +4", raw: "cbb Iowa Hawkeyes +4 12/21", teamNicknames: ["iowa"] }))).sport,
    "NCAAB"
  );
  expect(
    "ncaaf Iowa ML (vs Tennessee Volunteers 12/19) -> NCAAF, Iowa's side",
    await sided("2026-12-18T20:57:53Z", item({ sportName: "NCAAF", betType: "MONEYLINE", description: "Iowa Hawkeyes ML", raw: "ncaaf Iowa Hawkeyes ML (vs Tennessee Volunteers 12/19)", teamNicknames: ["tennessee", "iowa"] })),
    { sport: "NCAAF", game: "Iowa Hawkeyes @ Tennessee Volunteers", held: null, side: "AWAY" }
  );
  // Pro teams: the opponent only adds the side check, nothing else changes.
  board = [game(NBA, "Los Angeles Lakers", "Minnesota Timberwolves", "2026-12-19T01:00:00Z")];
  expect(
    "Minnesota Timberwolves ML (vs Los Angeles Lakers 12/18) -> the game, Minnesota's side",
    await sided("2026-12-18T20:57:53Z", item({ sportName: "NBA", betType: "MONEYLINE", description: "Minnesota Timberwolves ML", raw: "Minnesota Timberwolves ML (vs Los Angeles Lakers 12/18) 1.5u", teamNicknames: ["timberwolves", "lakers"] })),
    { sport: "NBA", game: "Los Angeles Lakers @ Minnesota Timberwolves", held: null, side: "HOME" }
  );

  // ---- a card's date one day off, opponent named (2026-12-19) ----
  // Porter PICKS, received 2026-12-19 20:32:48Z: "(vs Michigan State Spartans 12/20)" and "(vs Arizona Wildcats 12/20)"
  // for games tipping Dec 19 (22:00Z, 23:30Z). Refused: the named day was matched exactly. With both teams named, a day
  // either side now finds their game.
  board = [
    game(NCAAB, "Gonzaga Bulldogs", "Michigan State Spartans", "2026-12-19T22:00:00Z", { homeSpread: -1.5, total: 150.5 }),
    game(NCAAB, "Arkansas Razorbacks", "Arizona Wildcats", "2026-12-19T23:30:00Z", { homeSpread: -7, total: 160.5 }),
    game(NBA, "Boston Celtics", "Utah Jazz", "2026-12-19T02:00:00Z"),
  ];
  const dated = async (receivedAt: string, it: ReturnType<typeof item>) => {
    nowMs = Date.parse(receivedAt);
    const r = await resolveGameAndOdds(it, getOdds, { retryOnMiss: false });
    return { sport: r.league.sportName, game: r.matched ? r.awayTeam + " @ " + r.homeTeam : null, side: r.pickedSide };
  };
  expect(
    "Porter cbb Gonzaga +1.5 (vs Michigan State Spartans 12/20) -> Dec 19 Gonzaga @ Michigan State",
    await dated("2026-12-19T20:32:48Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "Gonzaga Bulldogs +1.5", raw: "cbb Gonzaga Bulldogs +1.5 (vs Michigan State Spartans 12/20)", teamNicknames: ["michigan state", "gonzaga"] })),
    { sport: "NCAAB", game: "Gonzaga Bulldogs @ Michigan State Spartans", side: "AWAY" }
  );
  expect(
    "Porter cbb Arkansas +7 (vs Arizona Wildcats 12/20) -> Dec 19 Arkansas @ Arizona",
    await dated("2026-12-19T20:32:48Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "Arkansas Razorbacks +7", raw: "cbb Arkansas Razorbacks +7 (vs Arizona Wildcats 12/20)", teamNicknames: ["arizona", "arkansas"] })),
    { sport: "NCAAB", game: "Arkansas Razorbacks @ Arizona Wildcats", side: "AWAY" }
  );
  expect(
    "one team named, date one day off -> still refused (no opponent to confirm it)",
    (await dated("2026-12-19T20:32:48Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "Gonzaga Bulldogs +1.5", raw: "cbb Gonzaga Bulldogs +1.5 12/20", teamNicknames: ["gonzaga"] }))).game,
    null
  );
  expect(
    "both teams named, date two days off -> still refused",
    (await dated("2026-12-19T20:32:48Z", item({ sportName: "NCAAB", betType: "SPREAD", description: "Gonzaga Bulldogs +1.5", raw: "cbb Gonzaga Bulldogs +1.5 (vs Michigan State Spartans 12/21)", teamNicknames: ["michigan state", "gonzaga"] }))).game,
    null
  );
  // A series sport: the same teams on back-to-back days, so the date stays exact.
  board = [game("baseball_mlb", "St. Louis Cardinals", "Chicago Cubs", "2027-06-11T18:00:00Z")];
  expect(
    "MLB Cubs -1.5 (vs St. Louis Cardinals 6/12) with only the 6/11 game listed -> refused (series)",
    (await dated("2027-06-11T15:00:00Z", item({ sportName: "MLB", betType: "SPREAD", description: "Chicago Cubs -1.5", raw: "Chicago Cubs -1.5 (vs St. Louis Cardinals 6/12)", teamNicknames: ["st. louis cardinals", "cubs"] }))).game,
    null
  );

  // ---- a football code on a team with no football game (2026-12-19) ----
  // PROPJOE, received 19:16:14Z: "ncaaf Kentucky Wildcats -1 10u" and "ncaaf Tulsa Golden Hurricane +12.5". Football was
  // over for both; the games were basketball (North Carolina @ Kentucky 19:30Z, Utah State @ Tulsa 01:30Z next day).
  // Refused: the code's league stood although it had no game. Kentucky's posted line is a stand-in, Tulsa has none.
  board = [
    game(NCAAB, "North Carolina Tar Heels", "Kentucky Wildcats", "2026-12-19T19:30:00Z", { homeSpread: -1, total: 152.5 }),
    game(NCAAB, "Utah State Aggies", "Tulsa Golden Hurricane", "2026-12-20T01:30:00Z"),
  ];
  expect(
    "PROPJOE ncaaf Kentucky Wildcats -1 -> NCAAB North Carolina @ Kentucky",
    await run("2026-12-19T19:16:14Z", item({ sportName: "NCAAF", betType: "SPREAD", description: "Kentucky Wildcats -1", raw: "ncaaf Kentucky Wildcats -1 10u", teamNicknames: ["kentucky"] })),
    { sport: "NCAAB", game: "North Carolina Tar Heels @ Kentucky Wildcats", held: null }
  );
  expect(
    "PROPJOE ncaaf Tulsa +12.5 (no posted line) -> NCAAB Utah State @ Tulsa",
    await run("2026-12-19T19:16:14Z", item({ sportName: "NCAAF", betType: "SPREAD", description: "Tulsa Golden Hurricane +12.5", raw: "ncaaf Tulsa Golden Hurricane +12.5", teamNicknames: ["tulsa"] })),
    { sport: "NCAAB", game: "Utah State Aggies @ Tulsa Golden Hurricane", held: null }
  );
  expect(
    "ncaaf Kentucky -14.5 against a posted basketball -1 -> not moved (refused as before)",
    (await run("2026-12-19T19:16:14Z", item({ sportName: "NCAAF", betType: "SPREAD", description: "Kentucky Wildcats -14.5", raw: "ncaaf Kentucky Wildcats -14.5", teamNicknames: ["kentucky"] }))).sport,
    "NCAAF"
  );

  // ---- an opponent that is not in a game with the team (2026-12-20) ----
  // SENSEI Sam, received 16:40:22Z: "New York Giants ML (vs Dallas Cowboys)" and "Dallas Cowboys +6.5 (vs New York
  // Giants)" - two picks on one card, each read as the other's opponent. That day: Browns @ Giants 18:00Z, Cowboys @ Rams
  // 21:25Z. Refused: no Giants-Cowboys game. The team the bet names now keeps its own game that day.
  board = [
    game(NFL, "Cleveland Browns", "New York Giants", "2026-12-20T18:00:00Z", { homeSpread: -3, total: 41.5 }),
    game(NFL, "Dallas Cowboys", "Los Angeles Rams", "2026-12-20T21:25:00Z", { homeSpread: -6.5, total: 47.5 }),
    game(NFL, "Dallas Cowboys", "New York Giants", "2027-01-03T18:00:00Z"),
  ];
  const opp = async (receivedAt: string, it: ReturnType<typeof item>) => {
    nowMs = Date.parse(receivedAt);
    const r = await resolveGameAndOdds(it, getOdds, { retryOnMiss: false });
    return { sport: r.league.sportName, game: r.matched ? r.awayTeam + " @ " + r.homeTeam : null, side: r.pickedSide };
  };
  expect(
    "SENSEI Sam Giants ML (vs Dallas Cowboys) -> Browns @ Giants, Giants' side",
    await opp("2026-12-20T16:40:22Z", item({ sportName: "NFL", betType: "MONEYLINE", description: "New York Giants ML", raw: "New York Giants ML (vs Dallas Cowboys)", teamNicknames: ["giants", "cowboys"] })),
    { sport: "NFL", game: "Cleveland Browns @ New York Giants", side: "HOME" }
  );
  expect(
    "SENSEI Sam Cowboys +6.5 (vs New York Giants) -> Cowboys @ Rams, Cowboys' side",
    await opp("2026-12-20T16:40:22Z", item({ sportName: "NFL", betType: "SPREAD", description: "Dallas Cowboys +6.5", raw: "Dallas Cowboys +6.5 (vs New York Giants)", teamNicknames: ["cowboys", "giants"] })),
    { sport: "NFL", game: "Dallas Cowboys @ Los Angeles Rams", side: "AWAY" }
  );
  // The team's game must be that day: a two-team line whose team plays only later is still refused (here the real
  // Giants-Cowboys game two weeks out is outside the window, and no Eagles game exists).
  board = [game(NFL, "Dallas Cowboys", "Los Angeles Rams", "2026-12-22T01:00:00Z")];
  expect(
    "Cowboys +6.5 (vs Philadelphia Eagles), Cowboys' game is the next day -> refused",
    (await opp("2026-12-20T16:40:22Z", item({ sportName: "NFL", betType: "SPREAD", description: "Dallas Cowboys +6.5", raw: "Dallas Cowboys +6.5 (vs Philadelphia Eagles)", teamNicknames: ["cowboys", "eagles"] }))).game,
    null
  );

  // ---- a named date past the week (2026-12-20) ----
  // Eric Cohen, received 16:08:27Z: "ncaaf Arizona Wildcats -4.5 (vs Duke Blue Devils 12/28)". The Odds API lists Duke @
  // Arizona 2026-12-28T22:00Z, eight days out - past the 7-day window, so refused. A named day reaches up to 21 days.
  board = [game(NCAAF, "Duke Blue Devils", "Arizona Wildcats", "2026-12-28T22:00:00Z", { homeSpread: -4.5, total: 52.5 })];
  expect(
    "Eric Cohen ncaaf Arizona -4.5 (vs Duke 12/28) -> Duke @ Arizona",
    await opp("2026-12-20T16:08:27Z", item({ sportName: "NCAAF", betType: "SPREAD", description: "Arizona Wildcats -4.5", raw: "ncaaf Arizona Wildcats -4.5 (vs Duke Blue Devils 12/28)", teamNicknames: ["duke", "arizona"] })),
    { sport: "NCAAF", game: "Duke Blue Devils @ Arizona Wildcats", side: "HOME" }
  );
  expect(
    "the same line with no date -> still outside the week, refused",
    (await opp("2026-12-20T16:08:27Z", item({ sportName: "NCAAF", betType: "SPREAD", description: "Arizona Wildcats -4.5", raw: "ncaaf Arizona Wildcats -4.5 (vs Duke Blue Devils)", teamNicknames: ["duke", "arizona"] }))).game,
    null
  );

  // ---- NFL / NBA shared city ----
  board = [
    game(NFL, "Philadelphia Eagles", "Dallas Cowboys", "2026-12-06T21:25:00Z", { homeSpread: 3.5, total: 46.5 }),
    game(NBA, "Philadelphia 76ers", "Boston Celtics", "2026-12-07T00:30:00Z", { homeSpread: -6, total: 224.5 }),
  ];
  const philly = (sportName: string, nickname: string, betType: Item["betType"], raw: string, totalSide?: "over" | "under") =>
    run("2026-12-06T15:00:00Z", item({ sportName, betType, description: raw, raw, teamNicknames: [nickname], ...(totalSide ? { totalSide } : {}) }));
  expect("Philadelphia -3.5 read as NFL -> stays NFL", (await philly("NFL", "philadelphia eagles", "SPREAD", "Philadelphia -3.5")).sport, "NFL");
  expect("Philadelphia over 224.5 read as NFL -> NBA 76ers", await philly("NFL", "philadelphia eagles", "TOTAL", "Philadelphia over 224.5", "over"), { sport: "NBA", game: "Philadelphia 76ers @ Boston Celtics", held: null });
  expect("Philadelphia +6 read as NFL -> NBA (fits the 76ers, not the Eagles)", (await philly("NFL", "philadelphia eagles", "SPREAD", "Philadelphia +6")).sport, "NBA");
  expect("Philadelphia over 46.5 read as NBA -> NFL", (await philly("NBA", "philadelphia 76ers", "TOTAL", "Philadelphia over 46.5", "over")).sport, "NFL");
  expect("Philadelphia ML with both games -> held", (await philly("NFL", "philadelphia eagles", "MONEYLINE", "Philadelphia ML")).held, ["NFL", "NBA"]);
  expect("Philadelphia Eagles ML (mascot written) -> not checked", (await philly("NFL", "philadelphia eagles", "MONEYLINE", "Philadelphia Eagles ML")).held, null);

  // ---- slash matchup with one team recognized ----
  board = [game(NBA, "Golden State Warriors", "Los Angeles Lakers", "2026-12-07T03:30:00Z", { homeSpread: -4.5, total: 228.5 })];
  nowMs = Date.parse("2026-12-06T15:00:00Z");
  const slash = await resolveGameAndOdds(
    item({ sportName: "NBA", betType: "TOTAL", totalSide: "over", description: "Lakers/Clippers o228.5", raw: "Lakers/Clippers o228.5", teamNicknames: ["lakers"] }),
    getOdds,
    { retryOnMiss: false }
  );
  expect("Lakers/Clippers o228.5 matched Warriors @ Lakers -> opponent hold", [slash.matched, slash.opponentHold], [true, true]);
  const slashOk = await resolveGameAndOdds(
    item({ sportName: "NBA", betType: "TOTAL", totalSide: "over", description: "Lakers/Warriors o228.5", raw: "Lakers/Warriors o228.5", teamNicknames: ["lakers"] }),
    getOdds,
    { retryOnMiss: false }
  );
  expect("Lakers/Warriors o228.5 -> no hold", [slashOk.matched, slashOk.opponentHold], [true, false]);
}

main()
  .catch((err) => {
    console.error(err);
    failures++;
  })
  .finally(() => {
    if (failures > 0) {
      console.log(`\n${failures} FAILED`);
      process.exit(1);
    }
    console.log("\nall passed");
    process.exit(0);
  });
