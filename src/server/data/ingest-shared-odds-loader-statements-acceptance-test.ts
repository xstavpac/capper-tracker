// The catalog import (runCatalogImportForUser - the Telegram and bot-API ingest) against a real Postgres: how many
// times each sport's odds snapshot row is read in ONE import that goes through recovery (an unreadable line), the
// ambiguous-team checks (a nickname two leagues share) and pricing (a priced pick).
//
//   default (one request-wide odds loader)       -> NO full-row read: 1 board projection read per sport, at most
//                                                   1 batch read of the matched games per sport, no fallback read
//   the old behavior (every step reads for itself) -> more than 1 full-row read for at least one sport
//
// and the import's output is identical either way: what was imported (teams, bet, line, odds, game time), the
// questions raised, the unresolved lines.
//
// Here getOddsForSport has no Next cache (next/cache is stubbed: no request context), so each unshared call is its own database read -
// the production case this fixes: the shared cache stores a miss's value without waiting, so calls moments apart
// could each read the row.
//
// Query-logging harness: a PrismaClient with query events is installed as the app's client (globalThis.prisma,
// reused by lib/prisma.ts) before any app module loads; drainQueryLog closes each counting window. No network: the
// score feeds are served empty by mockFetch, so games are matched from the odds snapshot rows written here.
//
// DB-backed and WRITING: two throwaway users (prefix __SharedOdds__; everything they own goes with them, ON DELETE
// CASCADE), today's odds snapshot rows for every in-season resolvable sport, deleted by id. Refuses to run unless
// DATABASE_URL is local, and SKIPs if any of today's snapshot rows already exist there.
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/ingest-shared-odds-loader-statements-acceptance-test.ts
import { PrismaClient } from "@prisma/client";
import { drainQueryLog } from "@/server/data/query-log-drain";
import { mockFetch } from "@/server/data/__fixtures__/mock-fetch";

type Logged = { query: string; params: string };
const queries: Logged[] = [];
// drainQueryLog watches the texts for its sentinel; the params ride alongside in `queries`.
const texts: string[] = [];
const logged = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
logged.$on("query", (e) => {
  queries.push({ query: e.query, params: e.params });
  texts.push(e.query);
});
(globalThis as unknown as { prisma: PrismaClient }).prisma = logged;
// No request context here: the import's revalidateTag would throw "static generation store missing", and
// unstable_cache runs the function as is (no Next cache), as in the other import DB tests.
function stub(specifier: string, exports: Record<string, unknown>) {
  const path = require.resolve(specifier);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: <T>(fn: T) => fn });
const drain = async () => {
  await drainQueryLog(logged, texts);
  texts.length = 0;
};

const net = mockFetch((url) => {
  if (url.hostname.endsWith("espn.com")) return { events: [] };
  if (url.hostname === "statsapi.mlb.com") return { dates: [] };
  if (url.hostname.endsWith("nhle.com")) return { gameWeek: [], games: [] };
  return new Response("not found", { status: 404 });
});

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

function hostOf(url: string | undefined): string {
  try {
    return new URL(url ?? "").hostname;
  } catch {
    return "";
  }
}

const PREFIX = "__SharedOdds__";
const NOW = Date.now();
const inHours = (h: number) => new Date(NOW + h * 3600_000).toISOString();
const market = (key: string, outcomes: { name: string; price: number; point?: number }[]) => ({ key, outcomes });
const oddsGame = (id: string, sportKey: string, home: string, away: string, at: string) => ({
  id,
  sport_key: sportKey,
  commenceTime: at,
  homeTeam: home,
  awayTeam: away,
  bookmakers: [
    {
      key: "fanduel",
      title: "FanDuel",
      markets: [
        market("h2h", [{ name: home, price: -150 }, { name: away, price: 130 }]),
        market("spreads", [{ name: home, price: -110, point: -3.5 }, { name: away, price: -110, point: 3.5 }]),
        market("totals", [{ name: "Over", price: -110, point: 221.5 }, { name: "Under", price: -110, point: 221.5 }]),
      ],
    },
  ],
});

// Lakers: an NBA pick to price. Kings: NBA (Sacramento) and NHL (Los Angeles) both play - the ambiguous-team checks
// read both boards. The last line reads as nothing, so recovery runs (it reads every resolvable sport's board).
const BOARDS: Record<string, unknown[]> = {
  basketball_nba: [
    oddsGame("so-nba-lakers", "basketball_nba", "Los Angeles Lakers", "Boston Celtics", inHours(6)),
    oddsGame("so-nba-kings", "basketball_nba", "Sacramento Kings", "Phoenix Suns", inHours(7)),
  ],
  icehockey_nhl: [oddsGame("so-nhl-kings", "icehockey_nhl", "Los Angeles Kings", "Vegas Golden Knights", inHours(30))],
};
const TEXT = ["Shared Odds Capper", "Lakers -3.5", "Kings ML", "zqxv blorp wump 7.5"].join("\n");

// The four ways an import can read a snapshot row:
//   full     - the whole row's `data` through Prisma (readSnapshotData: getOddsForSport's read; the old import path);
//   board    - the board projection (getBoardGamesProjection: every top-level field, bookmakers trimmed);
//   batch    - matched games only, one statement per sport-day (readOddsEvents "batch");
//   fallback - one game the batch did not carry (readOddsEvents "fallback", logged "[odds-events] fallback read").
type ReadKind = "full" | "board" | "batch" | "fallback";
function kindOf(q: string): ReadKind | null {
  const s = q.trim();
  if (/^SELECT/.test(s) && /"odds_snapshots"\."data"/.test(s)) return "full";
  if (/AS games\s+FROM odds_snapshots s\b/.test(s)) return "board";
  if (/FROM odds_snapshots s\b/.test(s) && /= ANY\(/.test(s) && /g\.elem AS game\b/.test(s)) return "batch";
  if (/FROM odds_snapshots s\b/.test(s) && /IN \(SELECT unnest\(/.test(s) && /g\.elem AS game\b/.test(s)) return "fallback";
  return null;
}
type Reads = Record<ReadKind, Record<string, number>>;
function readsBySport(window: Logged[]): Reads {
  const out: Reads = { full: {}, board: {}, batch: {}, fallback: {} };
  for (const q of window) {
    const kind = kindOf(q.query);
    if (!kind) continue;
    // Prisma batches concurrent findUniques into one `IN (...)` statement: count every sport key it carries.
    const sports = [...q.params.matchAll(/"([a-z]+_[a-z_]+)"/g)].map((m) => m[1]);
    for (const sport of sports.length ? sports : ["?"]) out[kind][sport] = (out[kind][sport] ?? 0) + 1;
  }
  return out;
}

const created = { users: [] as string[], snapshots: [] as string[] };

async function cleanup() {
  if (created.users.length) await logged.user.deleteMany({ where: { id: { in: created.users } } });
  if (created.snapshots.length) await logged.oddsSnapshot.deleteMany({ where: { id: { in: created.snapshots } } });
}

async function main() {
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostOf(process.env.DATABASE_URL))) {
    console.log("SKIP: DATABASE_URL is not a local database - this test writes fixtures and only runs against localhost/127.0.0.1.");
    return;
  }
  const { easternDateKey } = await import("@/lib/dates");
  const { isSportInSeason } = await import("@/lib/sport-seasons");
  const { RESOLVABLE_SPORT_KEYS, getOddsForSport } = await import("@/server/data/odds");
  const { runCatalogImportForUser } = await import("@/server/data/catalog-import-orchestrator");

  const today = easternDateKey(new Date(NOW));
  // A row for every in-season resolvable sport, so no read falls through to an on-demand seed.
  const sports = RESOLVABLE_SPORT_KEYS.filter((k) => isSportInSeason(k, new Date(NOW)));
  const existing = await logged.oddsSnapshot.findMany({ where: { fetchDate: today, sportKey: { in: sports } }, select: { id: true } });
  if (existing.length > 0) {
    console.log(`SKIP: ${existing.length} odds snapshot row(s) for ${today} already exist locally - not touching them.`);
    return;
  }
  for (const sportKey of sports) {
    const row = await logged.oddsSnapshot.create({ data: { sportKey, fetchDate: today, data: (BOARDS[sportKey] ?? []) as never }, select: { id: true } });
    created.snapshots.push(row.id);
  }
  check("fixture: NBA in season today (the scenario needs it)", sports.includes("basketball_nba"), true);

  const mkUser = async (tag: string) => {
    const u = await logged.user.create({ data: { supabaseId: PREFIX + tag, email: `${PREFIX}${tag}@example.invalid` }, select: { id: true } });
    created.users.push(u.id);
    return u.id;
  };
  const userUnshared = await mkUser("unshared");
  const userShared = await mkUser("shared");

  async function run(userId: string, hooks: Parameters<typeof runCatalogImportForUser>[3]) {
    await drain();
    queries.length = 0;
    const result = await runCatalogImportForUser(userId, TEXT, today, hooks);
    await drain();
    const window = queries.splice(0);
    const picks = await logged.pick.findMany({
      where: { userId },
      select: { homeTeam: true, awayTeam: true, betType: true, line: true, odds: true, gameTime: true, pickedSide: true, status: true },
      orderBy: [{ homeTeam: "asc" }, { betType: "asc" }],
    });
    return {
      reads: readsBySport(window),
      out: {
        imported: picks.map((p) => ({ ...p, gameTime: p.gameTime.toISOString() })),
        questions: result.questions.map((q) => ({ type: q.type, key: "key" in q ? (q as { key?: string }).key ?? null : null })),
        unresolved: [...result.unresolvedLines].sort(),
        noCapper: result.noCapperLines,
        duplicatesSkipped: result.duplicatesSkipped,
      },
    };
  }

  // The old behavior: every step reads for itself (a loader with no memo, straight to getOddsForSport).
  const unshared = await run(userUnshared, { oddsLoader: (k, d) => (d === undefined ? getOddsForSport(k) : getOddsForSport(k, d)) });
  // Default: the import's own request-wide loader.
  const shared = await run(userShared, {});

  console.log("  reads per sport, unshared:", JSON.stringify(unshared.reads));
  console.log("  reads per sport, shared:  ", JSON.stringify(shared.reads));

  check("identical import output with and without the shared loader", shared.out, unshared.out);
  check("the scenario priced and imported the Lakers pick", shared.out.imported.some((p) => p.homeTeam === "Los Angeles Lakers"), true);
  check("recovery ran (the unreadable line stayed unresolved)", shared.out.unresolved.includes("zqxv blorp wump 7.5"), true);

  const total = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);
  // Default: the row's blob never leaves Postgres whole. Each sport's board comes from its projection, once; the
  // games the import prices come in at most one batch per sport-day; nothing falls back to a one-game read.
  check("shared: no full-row odds_snapshots read at all", shared.reads.full, {});
  check("shared: every in-season sport's board was listed", Object.keys(shared.reads.board).sort(), [...sports].sort());
  check("shared: exactly one board projection read per sport", Object.values(shared.reads.board).every((n) => n === 1), true);
  check("shared: NBA's priced game was read in a batch", (shared.reads.batch.basketball_nba ?? 0) === 1, true);
  check("shared: at most one batch read per sport", Object.values(shared.reads.batch).every((n) => n === 1), true);
  check("shared: no fallback read (every line was declared before pricing)", shared.reads.fallback, {});
  // The old behavior for contrast: every step reads the whole row for itself.
  check("unshared: the same import read NBA's whole row more than once", (unshared.reads.full.basketball_nba ?? 0) > 1, true);
  check("unshared reads more statements than shared in all", total(shared.reads.board) + total(shared.reads.batch) < total(unshared.reads.full), true);

  if (net.unexpected.length) console.log("  (network requests refused by the mock, tolerated by the feeds):", net.unexpected.length);
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(async () => {
    await cleanup().catch((e) => console.error("cleanup failed", e));
    await logged.$disconnect();
    console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
    process.exit(failures === 0 ? 0 : 1);
  });
