// GameResult.isPreseason comes from the score feed's own season type - run with:
//   npx tsx src/server/data/preseason-flag-acceptance-test.ts
//
// It used to come only from SPORT_SEASON_CONFIG's hand-typed dates, so a new
// season whose regularSeasonStart wasn't rolled forward stored every preseason
// game as a real one. This runs persistFinalScores over a stubbed ESPN NFL
// scoreboard in exactly that state (season window moved to 2027,
// regularSeasonStart still 2026) and reads what it would write.
//
// No database, no network: the prisma calls persistFinalScores makes are
// swapped for spies, global fetch serves the scoreboard, and the clock is frozen.
import { prisma } from "@/lib/prisma";
import { SPORT_SEASON_CONFIG } from "@/lib/sport-seasons";
import { getNflLiveScores, toClientScores } from "./odds";
import { persistFinalScores } from "./grading";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

const NOW = Date.parse("2027-08-13T16:00:00Z");
const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(NOW);
    else super(...(args as [string]));
  }
  static now() {
    return NOW;
  }
}
(globalThis as { Date: unknown }).Date = FakeDate;

const event = (id: string, date: string, season?: { type: number; slug: string }) => ({
  id,
  date,
  ...(season ? { season } : {}),
  status: { period: 4, displayClock: "0:00", type: { name: "STATUS_FINAL", state: "post", completed: true } },
  competitions: [
    {
      competitors: [
        { homeAway: "home", score: "20", team: { displayName: "Home " + id } },
        { homeAway: "away", score: "17", team: { displayName: "Away " + id } },
      ],
    },
  ],
});

let events: ReturnType<typeof event>[] = [];
globalThis.fetch = (async (input: unknown) => {
  const url = String(input instanceof Request ? input.url : input);
  const body = url.includes("/scoreboard") ? { events } : {};
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

type Delegate = Record<string, (...args: unknown[]) => Promise<unknown>>;
const db = prisma as unknown as Record<string, Delegate> & { $queryRaw: unknown; $executeRaw: unknown };
const created = new Map<string, boolean>();
db.$queryRaw = async () => [];
db.$executeRaw = async () => 0;
db.oddsSnapshot.findUnique = async () => null;
db.sport.findUnique = async () => ({ id: "sport-nfl" });
db.gameResult.upsert = async (args: unknown) => {
  const { create } = args as { create: { externalId: string; isPreseason: boolean } };
  created.set(create.externalId, create.isPreseason);
  return {};
};

const NFL = "americanfootball_nfl";

async function main() {
  const original = SPORT_SEASON_CONFIG[NFL];
  // Next season, with regularSeasonStart forgotten.
  SPORT_SEASON_CONFIG[NFL] = { ...original, seasonStart: "2027-08-05", seasonEnd: "2028-02-15" };

  events = [
    event("pre", "2027-08-13T00:00Z", { type: 1, slug: "preseason" }),
    event("reg", "2027-08-13T01:00Z", { type: 2, slug: "regular-season" }),
    event("post", "2027-08-13T02:00Z", { type: 3, slug: "post-season" }),
    event("none", "2027-08-13T03:00Z"),
  ];

  const feed = await getNflLiveScores();
  check("the ESPN mapping carries the season type (absent when the feed sends none)", feed.map((g) => g.preseason ?? "absent"), [true, false, false, "absent"]);
  check("browsers don't get the field", toClientScores(feed).some((g) => "preseason" in g), false);

  await persistFinalScores(NFL);
  check("a preseason game is stored as preseason although the date window says otherwise", created.get("pre"), true);
  check("regular season and postseason are not", [created.get("reg"), created.get("post")], [false, false]);
  check("with no season type, the (stale) date window decides, as before", created.get("none"), false);

  // The configured window still applies to a game the feed didn't classify, and
  // the feed wins over it in both directions.
  SPORT_SEASON_CONFIG[NFL] = { ...original, seasonStart: "2027-08-05", seasonEnd: "2028-02-15", regularSeasonStart: "2027-09-08" };
  created.clear();
  await persistFinalScores(NFL);
  check("rolled-forward window: unclassified game falls back to it", created.get("none"), true);
  check("the feed's regular-season type beats the window", created.get("reg"), false);

  SPORT_SEASON_CONFIG[NFL] = original;
  if (failures > 0) {
    console.error(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log("\nALL PASS");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
