// The namesake check through the REAL resolveGameAndOdds (bulk-import-core.ts): a school named by a place another
// Division I school shares ("Charleston" / "Charleston Southern") is moved to the namesake's game when the named school
// has no game on the pick's day and the namesake does, at the pick's line (lib/namesake-schools.ts).
//
// Replays TheSharpSheets 2026-12-28 21:43:30Z "cbb College of Charleston Cougars +12.5 3u" - the capper posted
// "Charleston +12.5" for Charleston Southern @ Old Dominion (tip 22:00Z, Charleston Southern +12.5 at every book in that
// day's snapshot); the bot wrote College of Charleston, whose next game was Northeastern on Dec 31. Games are
// hand-built from those matchups; the Dec 31 line and the other cases' lines are stand-ins. No database and no network,
// same harness as league-line-fit-import-acceptance-test.ts. Run with:
//   npx tsx src/server/data/namesake-school-import-acceptance-test.ts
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
  const run = async (receivedAt: string, it: ReturnType<typeof item>, realTimeIngest = true) => {
    nowMs = Date.parse(receivedAt);
    const r = await resolveGameAndOdds(it, getOdds, { retryOnMiss: false, realTimeIngest });
    return {
      game: r.matched ? r.awayTeam + " @ " + r.homeTeam : null,
      side: r.pickedSide,
      detail: r.league.description ?? it.description,
      farFuture: r.farFuture,
    };
  };
  const at = "2026-12-28T21:43:30Z";
  const csuOdu = () => game(NCAAB, "Charleston Southern Buccaneers", "Old Dominion Monarchs", "2026-12-28T22:00:00Z", { homeSpread: -12.5, total: 147.5 });
  const cofcNeu = () => game(NCAAB, "Northeastern Huskies", "Charleston Cougars", "2026-12-31T21:00:00Z", { homeSpread: -6.5, total: 141.5 });
  const cofc = (description: string, betType: Item["betType"] = "SPREAD", totalSide?: "over" | "under") =>
    item({ sportName: "NCAAB", betType, description, raw: "cbb " + description + " 3u", teamNicknames: ["charleston cougars"], ...(totalSide ? { totalSide } : {}) });

  // ---- the replay ----
  board = [csuOdu(), cofcNeu()];
  expect("TheSharpSheets College of Charleston Cougars +12.5 -> Charleston Southern @ Old Dominion, today", await run(at, cofc("College of Charleston Cougars +12.5")), {
    game: "Charleston Southern Buccaneers @ Old Dominion Monarchs",
    side: "AWAY",
    detail: "Charleston Southern Buccaneers +12.5",
    farFuture: false,
  });
  expect("Charleston +11.5 (an alternate number) still fits Charleston Southern's +12.5", (await run(at, cofc("Charleston +11.5"))).game, "Charleston Southern Buccaneers @ Old Dominion Monarchs");
  expect("Charleston over 147.5 -> Charleston Southern's game", (await run(at, cofc("Charleston over 147.5", "TOTAL", "over"))).game, "Charleston Southern Buccaneers @ Old Dominion Monarchs");

  // ---- kept where it was ----
  expect("Charleston -6.5 (fits neither today) -> College of Charleston's Dec 31 game, far future as before", await run(at, cofc("College of Charleston Cougars -6.5")), {
    game: "Northeastern Huskies @ Charleston Cougars",
    side: "HOME",
    detail: "College of Charleston Cougars -6.5",
    farFuture: true,
  });
  expect("a moneyline has no line to go on -> stays on the named school", (await run(at, cofc("College of Charleston Cougars ML", "MONEYLINE"))).game, "Northeastern Huskies @ Charleston Cougars");
  expect("a first-half spread is not compared -> stays", (await run(at, { ...cofc("College of Charleston Cougars 1H +6.5"), period: "FIRST_HALF" })).game, "Northeastern Huskies @ Charleston Cougars");
  board = [csuOdu(), game(NCAAB, "Northeastern Huskies", "Charleston Cougars", "2026-12-29T00:00:00Z", { homeSpread: -6.5, total: 141.5 })];
  expect("the named school plays that day too -> its own game, whatever the namesake's line", (await run(at, cofc("College of Charleston Cougars +12.5"))).game, "Northeastern Huskies @ Charleston Cougars");
  board = [csuOdu(), game(NCAAB, "Northeastern Huskies", "Charleston Cougars", "2026-12-29T23:00:00Z", { homeSpread: -12.5, total: 141.5 })];
  board[1].bookmakers[0].markets[1].outcomes = [{ name: "Charleston Cougars", price: -110, point: 11.5 }, { name: "Northeastern Huskies", price: -110, point: -11.5 }];
  expect(
    "the named school's next game posts the exact number, the namesake's only fits -> stays",
    (await run(at, cofc("College of Charleston Cougars +11.5"))).game,
    "Northeastern Huskies @ Charleston Cougars"
  );
  board = [cofcNeu()];
  expect("no namesake game that day -> stays", (await run(at, cofc("College of Charleston Cougars +12.5"))).game, "Northeastern Huskies @ Charleston Cougars");

  // ---- the other way round, and more than one namesake ----
  board = [csuOdu(), cofcNeu()];
  board.push(game(NCAAB, "Hofstra Pride", "Charleston Cougars", "2026-12-28T23:00:00Z", { homeSpread: -3, total: 140.5 }));
  expect(
    "Charleston Southern -3 while College of Charleston also plays at -3 that day -> its own game",
    (await run(at, item({ sportName: "NCAAB", betType: "SPREAD", description: "Charleston Southern -3", raw: "cbb Charleston Southern -3", teamNicknames: ["charleston southern buccaneers"] }))).game,
    "Charleston Southern Buccaneers @ Old Dominion Monarchs"
  );
  const kansasDay = "2026-12-28T17:00:00Z";
  board = [
    game(NCAAB, "Kansas Jayhawks", "Missouri Tigers", "2026-12-30T01:00:00Z", { homeSpread: 4, total: 150.5 }),
    game(NCAAB, "Kansas State Wildcats", "Baylor Bears", "2026-12-29T00:00:00Z", { homeSpread: -5, total: 146.5 }),
    game(NCAAB, "Kansas City Roos", "Denver Pioneers", "2026-12-29T01:00:00Z", { homeSpread: -5.5, total: 139.5 }),
  ];
  const kansas = (description: string) => item({ sportName: "NCAAB", betType: "SPREAD", description, raw: description, teamNicknames: ["kansas jayhawks"] });
  expect("Kansas +5 with two namesakes fitting -> the one posting +5 exactly (Kansas State)", await run(kansasDay, kansas("Kansas Jayhawks +5")), {
    game: "Kansas State Wildcats @ Baylor Bears",
    side: "AWAY",
    detail: "Kansas State Wildcats +5",
    farFuture: false,
  });
  expect("Kansas +4.5 fits both, exact for neither -> stays on Kansas", (await run(kansasDay, kansas("Kansas Jayhawks +4.5"))).game, "Kansas Jayhawks @ Missouri Tigers");
  expect("a school with no namesake (Duke) is never looked past", (await run(kansasDay, item({ sportName: "NCAAB", betType: "SPREAD", description: "Duke -5", raw: "Duke -5", teamNicknames: ["duke blue devils"] }))).game, null);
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
