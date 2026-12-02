// Screenshot import against a LOCAL database: the daily-cap SQL (atomic under parallel reads, refunds, per day), the
// SCREENSHOT source and its CHECK constraint, and parking unanswered questions - real parsed picks, the real draft
// builder and review queue - then answering one. Games are a fixed board (as in
// import-far-future-live-entry-acceptance-test.ts). Fixtures live under a throwaway user, deleted by id. Run:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/screenshot-import-db-acceptance-test.ts
import { parseCatalog } from "@/lib/parse-catalog";
import { SCREENSHOT_DAILY_CAP } from "@/lib/screenshot-import";
import type { ScreenshotQuestion } from "@/lib/screenshot-review";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

function stub(relativePath: string, exports: Record<string, unknown>) {
  const path = require.resolve(relativePath);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}

const PREFIX = "__Screenshot__";
const H = 3600000;
const NOW = Date.now();
const at = (ms: number) => new Date(NOW + ms).toISOString();
type Fake = { id: string; sportKey: string; homeTeam: string; awayTeam: string; commenceTime: string; status: string };
const BOARD: Fake[] = [
  { id: "heat", sportKey: "basketball_nba", homeTeam: "Miami Heat", awayTeam: "Orlando Magic", commenceTime: at(5 * H), status: "preview" },
  { id: "knicks-3d", sportKey: "basketball_nba", homeTeam: "New York Knicks", awayTeam: "Boston Celtics", commenceTime: at(72 * H), status: "preview" },
  { id: "ny-giants", sportKey: "americanfootball_nfl", homeTeam: "New York Giants", awayTeam: "Dallas Cowboys", commenceTime: at(6 * H), status: "preview" },
];
const endsWith = (team: string, nick: string) => team.toLowerCase().endsWith(nick.toLowerCase());
const gameFor = (sportKey: string, ...nicks: string[]) => {
  const g = BOARD.find((b) => b.sportKey === sportKey && nicks.every((n) => endsWith(b.homeTeam, n) || endsWith(b.awayTeam, n)));
  return g ? { ...g, scores: null, inningHalf: null, inningOrdinal: null, innings: null, doubleHeaderStatus: "N" } : null;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const realOdds = require("./odds") as Record<string, unknown>;
stub("./odds", {
  ...realOdds,
  // The review row's "Log to" chips / "Other game" search (review-game-choices.ts): offline, no candidates beyond the held game.
  listTeamCandidateGames: async () => [],
  searchLeagueGames: async () => [],
  resolveGameForNickname: async (sportKey: string, nick: string) => ({ game: gameFor(sportKey, nick), doubleheaderBothLegsFinal: false }),
  resolveGameForTeams: async (sportKey: string, a: string, b: string) => ({ game: gameFor(sportKey, a, b), doubleheaderBothLegsFinal: false }),
  findFavoredSide: async () => null,
  findMarketPrice: async () => null,
  findMarketPricePoint: async () => null,
  findMarketSpreadLine: async () => null,
  findMarketTotalLine: async () => null,
  createRequestOddsLoader: () => async () => [],
});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: <T>(fn: T) => fn });

function isLocal(url: string | undefined): boolean {
  try {
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url ?? "").hostname);
  } catch {
    return false;
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    try {
      process.loadEnvFile(".env");
    } catch {
      /* no .env */
    }
  }
  if (!isLocal(process.env.DATABASE_URL)) {
    console.log("SKIP: DATABASE_URL is not a local database - this test writes fixtures.");
    return;
  }
  const { prisma } = await import("@/lib/prisma");
  const { databaseUsage, getScreenshotReadsLeft } = await import("@/server/data/screenshot-read");
  const { parkScreenshotQuestionsForUser } = await import("@/server/data/screenshot-review");
  const { getPendingReviewCards } = await import("@/server/data/ingest-review-queue");
  const { resolveReviewItem } = await import("@/server/data/ingest-review");
  const { reviewSourceLine } = await import("@/lib/review-card-labels");

  const userId = PREFIX + "user";
  const sportsBefore = new Set((await prisma.sport.findMany({ select: { name: true } })).map((s) => s.name));
  const quietLog = console.log;
  const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
    console.log = () => {};
    try {
      return await fn();
    } finally {
      console.log = quietLog;
    }
  };

  try {
    await prisma.user.create({ data: { id: userId, supabaseId: userId + "-sb", email: userId + "@example.invalid" } });

    // ---- 1. The daily cap ----
    const noon = new Date("2026-11-30T17:00:00.000Z");
    const day = "2026-11-30";
    expect("a new user has the whole cap", await getScreenshotReadsLeft(userId, noon), SCREENSHOT_DAILY_CAP);
    const reserved = await Promise.all(Array.from({ length: SCREENSHOT_DAILY_CAP + 5 }, () => databaseUsage.reserve(userId, day, SCREENSHOT_DAILY_CAP)));
    expect(
      "parallel reads never pass the cap",
      [reserved.filter((n) => n !== null).sort((a, b) => a! - b!), reserved.filter((n) => n === null).length],
      [Array.from({ length: SCREENSHOT_DAILY_CAP }, (_, i) => i + 1), 5]
    );
    expect("nothing left at the cap", await getScreenshotReadsLeft(userId, noon), 0);
    await databaseUsage.refund(userId, day);
    expect("a refund gives one back", await getScreenshotReadsLeft(userId, noon), 1);
    expect("the next Eastern day starts fresh", await getScreenshotReadsLeft(userId, new Date("2026-12-01T17:00:00.000Z")), SCREENSHOT_DAILY_CAP);
    await databaseUsage.refund(userId, "2026-01-01");
    expect("a refund with no row writes nothing", await prisma.screenshotReadUsage.count({ where: { userId } }), 1);

    // ---- 2. The source CHECK ----
    const refused = await prisma.ingestBatch
      .create({ data: { sourceType: "SCREENSHOT", day, text: PREFIX } })
      .then(() => false)
      .catch((e: Error) => e.message.includes("ingest_batches_source_check"));
    expect("a SCREENSHOT batch without sourceKey is refused", refused, true);

    // ---- 3. Parking ----
    const text = "Five Star\nGiants +6.5\nHeat total\nKnicks -4\nBengals +3\n";
    const parsed = parseCatalog(text, ["Five Star"]).picks;
    const ambiguous = parsed.find((p) => p.ambiguous);
    const knicks = parsed.find((p) => p.description.startsWith("Knicks"))!;
    const bengals = parsed.find((p) => p.description.startsWith("Bengals"))!;
    expect("fixture: Giants is asked", ambiguous?.ambiguousKey !== undefined, true);
    const heat = { ...knicks, betType: "TOTAL" as const, totalSide: "over" as const, description: "Heat Over", raw: "Heat total", teamNicknames: ["Heat"] };
    const questions: ScreenshotQuestion[] = [
      { type: "AMBIGUOUS", pick: ambiguous! },
      { type: "MISSING_TOTAL_LINE", pick: heat, inferredLine: 221.5, reason: "missing" },
      { type: "FAR_FUTURE_GAME", pick: knicks },
      // No Bengals game on the board: nothing can be asked about it.
      { type: "FAR_FUTURE_GAME", pick: bengals },
    ];
    const input = { requestId: "request-0001", text, importedCount: 2, questions };
    const parked = await quiet(() => parkScreenshotQuestionsForUser(userId, input));
    expect("three queued, the unmatched one reported", parked.ok && [parked.queued, parked.notQueued.map((n) => n.index)], [[0, 1, 2], [3]]);
    const batches = await prisma.ingestBatch.findMany({
      where: { sourceKey: `shot:${userId}:request-0001` },
      select: { sourceType: true, status: true, importedCount: true, pendingReviewCount: true, channelId: true, tokenId: true },
    });
    expect("one SCREENSHOT batch", batches, [{ sourceType: "SCREENSHOT", status: "PARTIAL", importedCount: 2, pendingReviewCount: 3, channelId: null, tokenId: null }]);
    const cards = await getPendingReviewCards(userId);
    expect("three cards, from a screenshot", cards.map((c) => [c.questionType, c.source.type]), [
      ["AMBIGUOUS_TEAM", "SCREENSHOT"],
      ["MISSING_TOTAL_LINE", "SCREENSHOT"],
      ["FAR_FUTURE_GAME", "SCREENSHOT"],
    ]);
    expect("the card's source line", reviewSourceLine(cards[0], false), "Five Star · Screenshot");

    const again = await parkScreenshotQuestionsForUser(userId, input);
    expect("the same request again adds nothing", [again.ok, await prisma.ingestReviewItem.count({ where: { userId } })], [true, 3]);
    expect("a malformed request writes nothing", (await parkScreenshotQuestionsForUser(userId, { ...input, requestId: "x" })).ok, false);

    // ---- 4. Answering ----
    const nfl = cards[0].choices.find((c) => c.playable)!;
    const answered = await quiet(() => resolveReviewItem(userId, cards[0].id, nfl.id));
    expect("answering the team question logs the pick", answered.ok, true);
    const picks = await prisma.pick.findMany({ where: { userId }, select: { homeTeam: true, capper: { select: { name: true } } } });
    expect("under the capper, on the chosen game", picks.map((p) => [p.homeTeam, p.capper.name]), [["New York Giants", "Five Star"]]);
  } finally {
    await prisma.ingestBatch.deleteMany({ where: { sourceKey: { startsWith: `shot:${userId}:` } } });
    await prisma.importSkippedLine.deleteMany({ where: { userId } }).catch(() => {});
    await prisma.pick.deleteMany({ where: { userId } });
    await prisma.capper.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    const newSports = (await prisma.sport.findMany({ select: { id: true, name: true } })).filter((s) => !sportsBefore.has(s.name));
    if (newSports.length > 0) await prisma.sport.deleteMany({ where: { id: { in: newSports.map((s) => s.id) } } }).catch(() => {});
    await prisma.$disconnect();
  }

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
