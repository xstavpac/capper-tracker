// The side of a two-team line ("<team> <bet> (vs <opponent>)", the Telegram reader's form) through the REAL parser and
// the REAL resolveGameAndOdds (bulk-import-core.ts). 2026-12-22: "cbb Penn State ML (vs Saint Joseph's)" and "cbb Penn
// Quakers ML (vs American Eagles 12/22)" were saved with no side: leadNickname looked for the canonical full feed name
// ("penn state nittany lions", "pennsylvania quakers") in the bet text, found neither, so the pick was left at the -110
// default with no Fav/Dog category, though the odds board priced the game.
//
// No database and no network: the odds board is an injected loader, global fetch answers every feed with an empty list
// and refuses the Odds API. Listed in PURE_DESPITE_PRISMA_IMPORT. Run with:
//   npx tsx src/server/data/vs-opponent-side-import-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import type { OddsGame } from "@/server/data/odds";
import { parseCatalog } from "@/lib/parse-catalog";
import { NCAAB_LISTED_TEAMS } from "@/lib/college-teams";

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

let nowMs = Date.parse("2026-12-22T17:15:07Z");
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

const NCAAB = "basketball_ncaab";
const NHL = "icehockey_nhl";

let seq = 0;
// h2h at the real prices read off the 2026-12-22 snapshot where known; spreads are stand-ins.
function game(sportKey: string, away: string, home: string, commenceTime: string, prices: { home: number; away: number }, homeSpread?: number): OddsGame {
  const markets: OddsGame["bookmakers"][number]["markets"] = [{ key: "h2h", outcomes: [{ name: home, price: prices.home }, { name: away, price: prices.away }] }];
  if (homeSpread !== undefined)
    markets.push({ key: "spreads", outcomes: [{ name: home, price: -110, point: homeSpread }, { name: away, price: -110, point: -homeSpread }] });
  return { id: "g" + ++seq, sportKey, homeTeam: home, awayTeam: away, commenceTime, bookmakers: [{ key: "draftkings", title: "DraftKings", markets }] };
}

let board: OddsGame[] = [];
const getOdds = async (sportKey: string) => board.filter((g) => g.sportKey === sportKey);

async function main() {
  const { resolveGameAndOdds, leadNickname, teamsNamedIn } = await import("@/server/data/bulk-import-core");
  const { pickCategory } = await import("@/server/data/stats");

  // Parse a capper block exactly as the import does (the static Division I list stands in for getImportFeedTeams).
  const parse = (text: string) => parseCatalog(text, [], undefined, NCAAB_LISTED_TEAMS).picks;
  const resolve = async (text: string) => {
    const [p] = parse(text);
    if (!p) return null;
    const r = await resolveGameAndOdds({ ...p, raw: p.raw ?? text }, getOdds, { retryOnMiss: false });
    const category = r.matched
      ? pickCategory({ betType: p.betType, period: p.period ?? "FULL_GAME", betDetail: p.description, odds: r.odds, line: null, sportName: p.sportName, pickedSide: r.pickedSide, mlFavoredSide: r.mlFavoredSide, oddsSource: r.oddsSource })
      : null;
    return { game: r.matched ? r.awayTeam + " @ " + r.homeTeam : null, side: r.pickedSide, fav: r.mlFavoredSide, odds: r.odds, source: r.oddsSource, category };
  };

  board = [
    game(NCAAB, "American Eagles", "Pennsylvania Quakers", "2026-12-22T23:00:00Z", { home: -171, away: 141 }, -3.5),
    game(NCAAB, "Saint Joseph's Hawks", "Penn State Nittany Lions", "2026-12-22T19:00:00Z", { home: 120, away: -142 }, 2.5),
    game(NCAAB, "Coastal Carolina Chanticleers", "William & Mary Tribe", "2026-12-22T19:00:00Z", { home: -330, away: 260 }, -7.5),
    game(NHL, "Winnipeg Jets", "Nashville Predators", "2026-12-23T01:00:00Z", { home: -120, away: 100 }),
  ];

  // ---- the two reported picks, as the Telegram reader wrote them ----
  expect(
    "Matt Severance: cbb Penn Quakers ML (vs American Eagles 12/22) -> Penn's side, priced, FAV_ML",
    await resolve("Matt Severance\ncbb Penn Quakers ML (vs American Eagles 12/22)"),
    { game: "American Eagles @ Pennsylvania Quakers", side: "HOME", fav: "HOME", odds: -171, source: "MARKET", category: "FAV_ML" }
  );
  expect(
    "MrBigBets: cbb Penn State ML (vs Saint Joseph's) 1u -> Penn State's side, priced, DOG_ML",
    await resolve("MrBigBets\ncbb Penn State ML (vs Saint Joseph's) 1u"),
    { game: "Saint Joseph's Hawks @ Penn State Nittany Lions", side: "HOME", fav: "AWAY", odds: 120, source: "MARKET", category: "DOG_ML" }
  );
  // Same card, a spread: the side is what prices it at all.
  expect(
    "MrBigBets: cbb Coastal Carolina +7.5 (vs William and Mary) -> Coastal's side, priced",
    (await resolve("MrBigBets\ncbb Coastal Carolina +7.5 (vs William and Mary) 1u"))?.side,
    "AWAY"
  );

  // ---- forms that worked before keep working ----
  expect(
    "pro: Nashville Predators ML (vs Winnipeg Jets 12/22) -> Predators",
    (await resolve("Matt Severance\nNashville Predators ML (vs Winnipeg Jets 12/22)"))?.side,
    "HOME"
  );
  expect("full feed name written out still found by the plain test", leadNickname("Penn State Nittany Lions ML", ["penn state nittany lions", "saint joseph's hawks"]), "penn state nittany lions");

  // ---- leadNickname, pure ----
  const pennPair = ["pennsylvania quakers", "american university eagles"];
  expect("no sport given: unchanged (no lead for a short school name)", leadNickname("Penn Quakers ML", pennPair), null);
  expect("Penn Quakers ML -> pennsylvania quakers", leadNickname("Penn Quakers ML", pennPair, "NCAAB"), "pennsylvania quakers");
  expect("Penn ML -> pennsylvania quakers", leadNickname("Penn ML", pennPair, "NCAAB"), "pennsylvania quakers");
  expect("American ML -> american university eagles", leadNickname("American ML", pennPair, "NCAAB"), "american university eagles");
  // "Penn" is not found inside "Penn State": the longest reading wins.
  expect(
    "Penn State ML against a Penn (Quakers) / Penn State pair -> penn state",
    leadNickname("Penn State ML", ["pennsylvania quakers", "penn state nittany lions"], "NCAAB"),
    "penn state nittany lions"
  );
  expect("text naming both teams -> null", leadNickname("Penn State vs Saint Joseph's ML", ["penn state nittany lions", "saint joseph's hawks"], "NCAAB"), null);
  expect("text naming neither -> null", leadNickname("Over 141.5", ["penn state nittany lions", "saint joseph's hawks"], "NCAAB"), null);
  expect("text naming a third team -> null", leadNickname("Villanova ML", ["penn state nittany lions", "saint joseph's hawks"], "NCAAB"), null);
  expect("teamsNamedIn: Penn Quakers ML", teamsNamedIn("Penn Quakers ML", "NCAAB"), ["pennsylvania quakers"]);
  expect("teamsNamedIn: pro league reads nothing new", teamsNamedIn("Penn State ML", "NBA"), []);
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
