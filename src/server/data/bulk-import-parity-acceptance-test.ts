// PR 1a parity proof: the import pipeline was moved out of the "use server" action
// (actions/bulk-picks.ts) into server/data/bulk-import-core.ts. This runs the SAME fixture text through
//   A) the ORIGINAL bulkImportPicksAction, read out of git at commit fa12b30 (the last commit before the
//      extraction) with only requireUser / next/cache stubbed,
//   B) the extracted importPicksForUser, fed the same items, and
//   C) the new non-interactive orchestrator runCatalogImportForUser, fed the raw text,
// each under its own throwaway user, and asserts identical inserted picks, skipped-line log and ImportRun.
//
// No network: every score feed is mocked empty (the fixture board is the only
// schedule), and any other request fails the test. The import reads today's odds for every sport a pasted line
// can reach (the `zzqq` line makes it try them all), and the odds loader fetches the Odds API when today's
// snapshot row is missing - so the test seeds today's row for EVERY LIVE_SPORTS sport that has none (the NFL
// fixture board, an empty board for the rest). Which sports are in season changes through the year, so it
// seeds the whole list rather than the ones a given date happens to reach.
//
// DB-backed and writes fixtures: runs only against a LOCAL database. It first removes its own `__Parity__`
// snapshots left by a killed run (one of those used to trip the skip below and hide failures), then skips only
// when a REAL NFL snapshot for today exists (odds_snapshots is unique on sport + date, so seeding the fixture
// board would mean overwriting real data). Every row it creates is deleted by id. Run with:
//   npx tsx src/server/data/bulk-import-parity-acceptance-test.ts
import { execFileSync } from "node:child_process";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Prisma } from "@prisma/client";
import type { OddsGame } from "@/server/data/odds";
import { mockFetch } from "./__fixtures__/mock-fetch";

// Installed before the app modules load (they are imported inside main).
const feed = mockFetch((url) => {
  if (url.hostname === "site.api.espn.com" && url.pathname.endsWith("/scoreboard")) return { events: [] };
  if (url.hostname === "statsapi.mlb.com" && url.pathname === "/api/v1/schedule") return { dates: [] };
  return undefined;
});

const LEGACY_COMMIT = "fa12b30";
const PREFIX = "__Parity__";
const H = 3600000;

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
let currentUser = "";
stub("../auth", { requireUser: async () => ({ id: currentUser }) });
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: <T>(fn: T) => fn });

function isLocal(url: string | undefined): boolean {
  try {
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url ?? "").hostname);
  } catch {
    return false;
  }
}

const FIXTURE = [
  "Parity Pete",
  "Chiefs ML",
  "Bills -3 -110",
  "Over 44.5 Lions/Bears",
  "Chiefs ML", // same pick twice in one paste: the in-paste duplicate rule decides
  "zzqq nonsense line 99",
].join("\n");

async function main() {
  // Same .env the Prisma client would read, loaded now so the host check below sees it.
  if (!process.env.DATABASE_URL) {
    try {
      process.loadEnvFile(".env");
    } catch {
      /* no .env */
    }
  }
  const { prisma } = await import("@/lib/prisma");
  if (!isLocal(process.env.DATABASE_URL)) {
    console.log("SKIP: DATABASE_URL is not a local database - this test writes fixtures.");
    return;
  }
  const { easternDateKey } = await import("@/lib/dates");
  const { LIVE_SPORTS } = await import("@/server/data/odds");
  const todayKey = easternDateKey(new Date());
  // This test's own snapshots left behind by a killed run: removed first, so they can never pass for real data.
  await prisma.oddsSnapshot.deleteMany({ where: { id: { startsWith: PREFIX } } });
  if (await prisma.oddsSnapshot.findUnique({ where: { sportKey_fetchDate: { sportKey: "americanfootball_nfl", fetchDate: todayKey } } })) {
    console.log(`SKIP: a real NFL odds snapshot for ${todayKey} exists locally - not overwriting it.`);
    return;
  }

  // The original action, from git, with its imports unchanged (so it resolves the same modules).
  let legacySource: string;
  try {
    legacySource = execFileSync("git", ["show", `${LEGACY_COMMIT}:src/server/actions/bulk-picks.ts`], { encoding: "utf8", maxBuffer: 1 << 26 });
  } catch {
    console.log(`SKIP: commit ${LEGACY_COMMIT} is not available in this checkout (shallow clone?).`);
    return;
  }
  // Written inside the try below, so the finally always removes it - even when the write itself, the sport
  // lookup or anything after it throws (a stray copy fails capper-roster-guard and pick-read-guard).
  const legacyPath = join(process.cwd(), "src", "server", "actions", "legacy-bulk-picks.generated.ts");

  const NOW = Date.now();
  const board = [
    ["Kansas City Chiefs", "Los Angeles Chargers"],
    ["Buffalo Bills", "Miami Dolphins"],
    ["Detroit Lions", "Chicago Bears"],
  ].map(([home, away], i) => ({
    id: `${PREFIX}g${i}`,
    sportKey: "americanfootball_nfl",
    sport_title: "NFL",
    homeTeam: home,
    awayTeam: away,
    commenceTime: new Date(NOW + (3 + i) * H).toISOString(),
    bookmakers: [
      {
        key: "fanduel",
        title: "FanDuel",
        last_update: new Date(NOW).toISOString(),
        markets: [
          { key: "h2h", outcomes: [{ name: home, price: -150 }, { name: away, price: 130 }] },
          { key: "spreads", outcomes: [{ name: home, price: -110, point: -3 }, { name: away, price: -110, point: 3 }] },
          { key: "totals", outcomes: [{ name: "Over", price: -110, point: 44.5 }, { name: "Under", price: -110, point: 44.5 }] },
        ],
      },
    ],
  })) as unknown as OddsGame[];
  const users = { legacy: `${PREFIX}legacy`, core: `${PREFIX}core`, orch: `${PREFIX}orch` };
  let createdSportId: string | null = null;
  // Every snapshot id this run created, for the finally.
  const seededSnapIds: string[] = [];

  try {
    writeFileSync(legacyPath, legacySource);
    const existingSport = await prisma.sport.findUnique({ where: { name: "NFL" } });
    // Today's row for every sport: the NFL fixture board, an empty board for the rest. A sport that already has a
    // real row for today keeps it (the loader then reads it, no request), and it is not touched.
    for (const { key } of LIVE_SPORTS) {
      const id = `${PREFIX}snap-${key}`;
      if (key !== "americanfootball_nfl" && (await prisma.oddsSnapshot.findUnique({ where: { sportKey_fetchDate: { sportKey: key, fetchDate: todayKey } }, select: { id: true } }))) continue;
      const games = key === "americanfootball_nfl" ? board : [];
      await prisma.oddsSnapshot.create({ data: { id, sportKey: key, fetchDate: todayKey, data: games as unknown as Prisma.InputJsonValue } });
      seededSnapIds.push(id);
    }
    if (!existingSport) createdSportId = (await prisma.sport.create({ data: { name: "NFL" } })).id;
    for (const id of Object.values(users)) {
      await prisma.user.create({ data: { id, supabaseId: id + "-sb", email: id + "@example.invalid" } });
    }

    const { parseCatalog } = await import("@/lib/parse-catalog");
    const { bulkImportPicksAction: legacyAction } = (await import(pathToFileURL(legacyPath).href)) as typeof import("@/server/actions/bulk-picks");
    const { importPicksForUser } = await import("@/server/data/bulk-import-core");
    const { runCatalogImportForUser } = await import("@/server/data/catalog-import-orchestrator");

    // Input prepared the way the form prepares it before it calls the import action: ambiguous teams settled by
    // the hierarchy, flagged duplicates taken out and passed as skippedDuplicates.
    const { autoResolveAmbiguousPicksForServer } = await import("@/server/data/catalog-import-orchestrator");
    const { checkDuplicatePicksForUser } = await import("@/server/data/bulk-import-core");
    const parsed = parseCatalog(FIXTURE, []);
    const auto = await autoResolveAmbiguousPicksForServer(parsed.picks);
    const settled = auto.picks.filter((p) => !p.ambiguous);
    const ambiguityLog = auto.logs.map((l) => ({ key: l.ambiguousName, sport: l.resolvedSport, method: l.method, count: l.pickCount }));
    const toItem = (p: (typeof settled)[number]) => ({
      capperName: p.capperName,
      sportName: p.sportName,
      description: p.description,
      betType: p.betType,
      odds: p.odds,
      hasExplicitOdds: p.hasExplicitOdds,
      totalSide: p.totalSide,
      teamNicknames: p.teamNicknames,
      units: p.units,
      period: p.period,
      gameNumber: p.gameNumber,
      raw: p.raw,
      overrideDuplicate: false,
    });
    expect("fixture parses into picks", settled.length >= 3, true);
    const prepare = async (userId: string) => {
      const flags = await checkDuplicatePicksForUser(userId, settled.map((p) => ({ ...toItem(p), period: p.period })));
      return {
        items: settled.filter((_, i) => !flags[i]).map(toItem),
        skippedDuplicates: settled.flatMap((p, i) => (flags[i] ? [{ capperName: p.capperName, sportName: p.sportName, raw: p.raw }] : [])),
      };
    };

    currentUser = users.legacy;
    const prepA = await prepare(users.legacy);
    const prepB = await prepare(users.core);
    expect("the in-paste duplicate was flagged", prepA.skippedDuplicates.length, 1);
    const resA = await legacyAction(prepA.items, prepA.skippedDuplicates, ambiguityLog);
    const resB = await importPicksForUser(users.core, prepB.items, prepB.skippedDuplicates, ambiguityLog);
    const resC = await runCatalogImportForUser(users.orch, FIXTURE, todayKey);

    // farFutureHeld and enteredLive were added to the result after the frozen
    // action: they must be empty for this fixture, and the rest must match it.
    const normalizeResult = (r: object) => {
      const { farFutureHeld, enteredLive, ...shared } = r as Record<string, unknown>;
      return JSON.stringify(shared);
    };
    const laterFields = (r: object) => [(r as Record<string, unknown>).farFutureHeld, (r as Record<string, unknown>).enteredLive];
    expect("A and B return the same result", normalizeResult(resB), normalizeResult(resA));
    expect("C imported through the same pipeline", resC.importResult ? normalizeResult(resC.importResult) : null, normalizeResult(resA));
    expect("B and C hold nothing as far-future or entered-live", [laterFields(resB), resC.importResult ? laterFields(resC.importResult) : null], [[[], []], [[], []]]);

    const picksOf = async (userId: string) =>
      (
        await prisma.pick.findMany({
          where: { userId },
          select: {
            betType: true, betDetail: true, odds: true, homeTeam: true, awayTeam: true, gameTime: true, pickedSide: true,
            line: true, units: true, period: true, oddsSource: true, mlFavoredSide: true,
            capper: { select: { name: true } }, sport: { select: { name: true } },
          },
          orderBy: [{ betDetail: "asc" }, { betType: "asc" }],
        })
      ).map((p) => JSON.stringify(p.awayTeam === "-" ? { ...p, gameTime: "placeholder" } : p));
    const a = await picksOf(users.legacy);
    expect("legacy inserted at least one pick", a.length > 0, true);
    expect("B inserted rows identical to A", await picksOf(users.core), a);
    expect("C inserted rows identical to A", await picksOf(users.orch), a);

    const skippedOf = async (userId: string) =>
      (await prisma.importSkippedLine.findMany({ where: { userId }, select: { stage: true, rawText: true, reason: true, capperName: true }, orderBy: [{ rawText: "asc" }, { stage: "asc" }] })).map((s) => JSON.stringify(s));
    const sa = await skippedOf(users.legacy);
    expect("B skipped-line log identical to A", await skippedOf(users.core), sa);
    // C also logs the parse-time unresolved line, which A/B were never given (the form logs that separately);
    // every line A logged is in C's log, and the extra ones are parse-stage only.
    const sc = await prisma.importSkippedLine.findMany({ where: { userId: users.orch }, select: { stage: true, rawText: true, reason: true, capperName: true } });
    const scStrings = sc.map((s) => JSON.stringify(s));
    expect("C log contains every line A logged", sa.every((s) => scStrings.includes(s)), true);
    expect(
      "C's extra lines are parse-stage only",
      sc.filter((s) => !sa.includes(JSON.stringify(s))).every((s) => ["PARSE_SILENT", "PARSE_UNRESOLVED", "PROP_UNSUPPORTED", "RECOVERY_UNRESOLVED"].includes(s.stage)),
      true
    );

    const runOf = async (userId: string) => {
      const r = await prisma.importRun.findMany({
        where: { userId },
        select: { itemsSubmitted: true, picksInserted: true, skipped: true, fallbackUnmatched: true, ambiguousAuto: true, ambiguousAsked: true },
      });
      return r.map((x) => JSON.stringify(x));
    };
    const ra = await runOf(users.legacy);
    expect("one ImportRun for A", ra.length, 1);
    expect("B ImportRun identical to A", await runOf(users.core), ra);
    expect("C ImportRun identical to A", await runOf(users.orch), ra);
    expect("the score feeds came from the mock", feed.served.length > 0, true);
    expect("no other network request", feed.unexpected, []);
  } finally {
    if (existsSync(legacyPath)) unlinkSync(legacyPath);
    const ids = Object.values(users);
    await prisma.importSkippedLine.deleteMany({ where: { userId: { in: ids } } });
    await prisma.importRun.deleteMany({ where: { userId: { in: ids } } });
    await prisma.pick.deleteMany({ where: { userId: { in: ids } } });
    await prisma.capper.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    if (seededSnapIds.length > 0) await prisma.oddsSnapshot.deleteMany({ where: { id: { in: seededSnapIds } } });
    if (createdSportId) await prisma.sport.deleteMany({ where: { id: createdSportId } });
    await prisma.$disconnect();
  }
  if (failures > 0) {
    console.log(`${failures} FAILED`);
    process.exit(1);
  }
  console.log("ALL PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
