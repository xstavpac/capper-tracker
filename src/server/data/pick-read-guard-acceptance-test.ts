// Static guard: every `pick.findMany(` in production code is a reviewed, bounded
// read. Two checks:
//
//   1. ALLOWLIST - each production file's findMany call sites, one entry per call
//      in source order, each naming what bounds it. A new call (or a removed one)
//      fails until someone writes down its bound here. That is the point: the
//      full-history reads that dominated Supabase egress (2026-10, docs/design/
//      picks-by-capper-egress.md and the follow-up board-window work) were each
//      added without anyone stating what kept them small.
//   2. BANNED SHAPES - the three unbounded shapes seen in pg_stat_statements, by
//      their call text, anywhere in production code:
//        A  where { userId, capperId: { in: [...] } } with nothing else bounding it
//        B  where { userId, sport: { name } } with nothing else bounding it
//        C  where { userId } alone (whole history)
//      "Bounding" = a take, a gameTime/datePosted/gradedAt range, a status, or an
//      id list.
//   3. RAW_ALLOWLIST - a read moved from findMany to $queryRaw keeps its guard:
//      the file's `FROM picks` statements are listed with their bounds, and the
//      grading due read's statements are checked for those bounds directly.
//
// Test files, the legacy reference modules (legacy-reference-import-guard-
// acceptance-test.ts keeps those out of production) and scripts/ are not scanned.
//
// Pure (no database). Run with:
//   npx tsx src/server/data/pick-read-guard-acceptance-test.ts
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const repoRoot = process.cwd();

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}

// Must match legacy-reference-import-guard-acceptance-test.ts's GUARDED_MODULES.
const LEGACY_MODULES = [
  "picks-by-capper-legacy",
  "sport-category-panel-legacy",
  "dashboard-summary-legacy",
  "capper-detail-legacy",
  "cappers-legacy",
  "pick-aggregates-legacy",
  "pick-aggregates-cappers-adapter-legacy",
  "units-series-parity",
  "board-picks-legacy",
  "board-odds-legacy",
];

// One entry per findMany call, in source order.
const ALLOWLIST: Record<string, string[]> = {
  "src/server/actions/ingest-review.ts": [
    "resolveNewCapperReviewItemsAction: id IN the picks one Create capper answer just logged (<= NEW_CAPPER_BATCH_MAX), 6 columns, for labels + one grading pass",
  ],
  "src/server/data/bulk-import-core.ts": ["existingPicksWhere: the paste's cappers x sports x its gameTime span +- drift"],
  "src/server/data/backfill-pick-category.ts": ["keyset batches, take: batchSize", "keyset batches, take: batchSize (in a transaction)"],
  "src/server/data/backfill-ml-side.ts": ["keyset batches, take: batchSize (one-off CLI backfill, full-game moneylines with no mlFavoredSide)"],
  "src/server/data/capper-comparison.ts": ["ONE capper's history (userId + capperId), 15 columns - grows with that capper's history; an explicit comparison click"],
  "src/server/data/cappers.ts": ["mergeCappers: the primary capper's picks, select-only", "mergeCappers: the duplicate capper's picks, select-only"],
  "src/server/data/pick-recipients.ts": ["listRecipientCopyIds: ONE recipient's isRecipientCopy rows, id only, take COPY_ID_PAGE; admin cleanup helper, not on any page"],
  "src/server/data/heavy-consensus.ts": [
    "loadHeavyConsensusInstances: full-game ML/spread/total, not CANCELLED, 13 columns; nightly = the last HEAVY_CONSENSUS_WINDOW_DAYS + 1 days of gameTime, every user; ALL history only from the hand-run backfill script",
  ],
  "src/server/data/grading.ts": [
    "one user + sport: fuzzy-graded within the lookback, take REGRADE_MAX_ROWS",
    "one sport: fuzzy-graded within the lookback, take REGRADE_MAX_ROWS",
  ],
  "src/server/data/parlay-slip-picks.ts": ["id IN the slip's pick ids (<= MAX_POOL_REQUEST_PICKS)"],
  "src/server/data/parlays.ts": [
    "carryManualLegGradeToCopies: one MLP pick's recipient copies (sourcePickId + betType MLP + the source's recipient ids), id + userId",
  ],
  "src/server/data/my-parlays.ts": [
    "getLegPickStatuses: id IN the saved tickets' pick ids (<= MAX_TICKETS_READ x MAX_PARLAY_LEGS), select id + status",
    "readPickBetRows: id IN one ticket's pick ids (<= MAX_PARLAY_LEGS), select the bet columns",
  ],
  "src/server/data/pick-unique-key.ts": [
    "restampUniqueKeys: id IN the ids a backfill just wrote, chunks of 500, key columns only",
    "backfillUniqueKeys: keyset batches by id, take: batchSize, key columns only, optionally only TEXT: keys (one-off CLI backfill)",
    "verifyUniqueKeys: id IN a stratified random sample, chunks of 500, read-only CLI check",
  ],
  "src/server/data/pick-dedup.ts": ["existingPicksWhere, inside the insert transaction"],
  "src/server/data/picks-older.ts": ["Load older picks: keyset page, take: 51, at most 3 per click (18 columns)"],
  "src/server/data/picks.ts": [
    "carryManualGradeToCopies: one pick's PENDING recipient copies (sourcePickId + status + the source's recipient ids), id + userId",
    "status PENDING (the pending-triage list)",
    "the Picks page's Eastern date range",
    "boardPicksInWindow (getPicksForGame / getPicksForGames): one sport, [earliest game - 6h, latest game + 6h]",
    "cardHasTeamNamedPick (Parlay slip state, only for a card a slip pick reached by nickname alone): one sport, one card +-6h, homeTeam + awayTeam",
  ],
  "src/server/data/sharp-money.ts": ["one Eastern day (no importer - dead)"],
};

// Raw-SQL pick reads (`FROM picks` in a $queryRaw statement) that replaced an allowlisted
// pick.findMany, one entry per statement in source order. The findMany scan above can't see
// them, so a file listed here is scanned for `FROM picks` and each statement must name its
// bound. Only files listed here are held to it (other files' raw SQL is aggregate-only and
// outside this guard).
const RAW_ALLOWLIST: Record<string, string[]> = {
  "src/server/data/grading.ts": [
    "fetchPendingPickTeamPairs: DISTINCT homeTeam/awayTeam, one sport, PENDING, a [from, to) gameTime window",
    "dueCandidateReadSql (was the PENDING findMany for one sport / one user + sport): PENDING, gameTime in [lookback, now + 6h], not in backoff; the cron passes LIMIT maxPicks + 1, and outside its sweeps the finals-first gate (finalsFirstSql), which only narrows",
    "dueCandidateCountSql: count(*) only, the same predicate (gate included), run only when the capped read overflows",
  ],
};

function stripComments(input: string): string {
  const src = input.replace(/\r\n/g, "\n");
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:\w"'`])\/\/.*$/gm, (_m, pre) => pre);
}

// The argument text of every `<x>.pick.findMany(` / `tx.pick.findMany(` call.
function findManyCalls(source: string): string[] {
  const src = stripComments(source);
  const calls: string[] = [];
  const re = /\bpick\s*\.\s*findMany\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")") depth--;
    }
    calls.push(src.slice(start, i - 1).replace(/\s+/g, " "));
  }
  return calls;
}

// How many `FROM picks` (the table itself, not picks_*) a source names outside comments.
function rawPickReads(source: string): number {
  return (stripComments(source).match(/\bFROM\s+picks\b(?!_)/gi) ?? []).length;
}

const BOUNDED =/\btake\s*:|\bgameTime\s*:|\bdatePosted\s*:|\bgradedAt\s*:|\bstatus\s*:|\bid\s*:\s*\{\s*in\s*:/;
function bannedShape(call: string): "A" | "B" | "C" | null {
  if (/where\s*:\s*\{\s*userId\s*\}/.test(call)) return "C";
  if (BOUNDED.test(call)) return null;
  if (/\bcapperId\s*:\s*\{\s*in\s*:/.test(call)) return "A";
  if (/\bsport\s*:\s*\{\s*name\s*:/.test(call)) return "B";
  return null;
}

// ---- 1. The scanner itself ----
check("scanner: finds a prisma call", findManyCalls(`await prisma.pick.findMany({ where: { userId } });`).length === 1);
check("scanner: finds a tx call", findManyCalls(`await tx.pick.findMany({ where });`).length === 1);
check("scanner: ignores a comment", findManyCalls(`// prisma.pick.findMany({ where: { userId } })`).length === 0);
check("scanner: ignores other models", findManyCalls(`await prisma.capper.findMany({ where: { userId } });`).length === 0);
check("scanner: nested parens stay in one call", findManyCalls(`prisma.pick.findMany({ where: { id: { in: f(a, b) } } })`)[0]?.includes("f(a, b)") === true);
const shape = (s: string) => bannedShape(findManyCalls(s)[0] ?? "");
check("shape C: where { userId } alone", shape(`prisma.pick.findMany({ where: { userId }, orderBy: { gameTime: "desc" } })`) === "C");
check("shape A: capper list, nothing else", shape(`prisma.pick.findMany({ where: { userId, capperId: { in: ids } } })`) === "A");
check("shape B: sport name, nothing else", shape(`prisma.pick.findMany({ where: { userId, sport: { name: s } }, include: { sport: true } })`) === "B");
check("not banned: capper list + a date range", shape(`prisma.pick.findMany({ where: { userId, capperId: { in: ids }, datePosted: { gte: d } } })`) === null);
check("not banned: sport name + status + take", shape(`prisma.pick.findMany({ where: { userId, status: "PENDING", sport: { name: s } }, take: 5 })`) === null);
check("not banned: one capper", shape(`prisma.pick.findMany({ where: { userId, capperId } })`) === null);

// ---- 2. The real tree ----
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) out.push(full);
  }
  return out;
}
const rel = (f: string) => relative(repoRoot, f).split("\\").join("/");
const files = walk(join(repoRoot, "src")).filter((f) => !/-test\.ts$/.test(f) && !LEGACY_MODULES.some((name) => f.endsWith(`${name}.ts`)));
check(`scanned ${files.length} production source files under src/`, files.length > 100);

const found: Record<string, string[]> = {};
for (const file of files) {
  const calls = findManyCalls(readFileSync(file, "utf8"));
  if (calls.length > 0) found[rel(file)] = calls;
}

const countDiffs: string[] = [];
for (const file of new Set([...Object.keys(found), ...Object.keys(ALLOWLIST)])) {
  const have = found[file]?.length ?? 0;
  const listed = ALLOWLIST[file]?.length ?? 0;
  if (have !== listed) countDiffs.push(`${file}: ${have} pick.findMany call(s) in source, ${listed} in ALLOWLIST`);
}
check(
  "every production pick.findMany is on the ALLOWLIST with its bound (add/remove entries when you add/remove a read)",
  countDiffs.length === 0,
  "\n    " + countDiffs.join("\n    ")
);

const banned: string[] = [];
for (const [file, calls] of Object.entries(found)) {
  calls.forEach((call, i) => {
    const s = bannedShape(call);
    if (s) banned.push(`${file} call #${i + 1}: shape ${s}: ${call.slice(0, 140)}`);
  });
}
check("no production pick.findMany has an unbounded shape A/B/C", banned.length === 0, "\n    " + banned.join("\n    "));

// ---- 3. Raw-SQL pick reads in the files that moved a findMany to SQL ----
check("raw scanner: finds FROM picks, not FROM picks_x or a comment", rawPickReads(`SELECT 1 FROM picks p; FROM picks_extra; // FROM picks`) === 1);
const rawDiffs: string[] = [];
for (const [file, entries] of Object.entries(RAW_ALLOWLIST)) {
  const have = rawPickReads(readFileSync(join(repoRoot, file), "utf8"));
  if (have !== entries.length) rawDiffs.push(`${file}: ${have} raw FROM picks statement(s) in source, ${entries.length} in RAW_ALLOWLIST`);
}
check("every raw-SQL pick read in a RAW_ALLOWLIST file is listed with its bound", rawDiffs.length === 0, "\n    " + rawDiffs.join("\n    "));

// The bounds those entries name, read off the statements the code actually builds.
async function checkDueReadBounds() {
  const { Prisma } = await import("@prisma/client");
  const { dueCandidateReadSql, dueCandidateCountSql } = await import("@/server/data/grading");
  const now = new Date();
  const scope = Prisma.sql`p."sportId" = ${"s"}`;
  const capped = dueCandidateReadSql(scope, now, 501);
  const page = dueCandidateReadSql(Prisma.sql`p."userId" = ${"u"} AND p."sportId" = ${"s"}`, now);
  const count = dueCandidateCountSql(scope, now);
  const bounded = (s: { text: string }) =>
    s.text.includes(`p.status = 'PENDING'`) && /p\."gameTime" >= \$\d+/.test(s.text) && /p\."gameTime" <= \$\d+/.test(s.text);
  check("due read: PENDING + a gameTime range on every shape (cron, page, count)", [capped, page, count].every(bounded));
  check("due read (cron): ORDER BY gameTime with a LIMIT, bound to maxPicks + 1", /ORDER BY p\."gameTime" ASC LIMIT \$\d+/.test(capped.text) && capped.values.at(-1) === 501);
  check("due read (page): scoped to one user AND one sport", /WHERE p\."userId" = \$1 AND p\."sportId" = \$2 AND /.test(page.text));
  check("due count: count(*) only, no row columns", /^SELECT count\(\*\)::int AS n FROM picks p WHERE /.test(count.text));

  // The finals-first gate: the same bounds plus the game_results probe, ANDed on.
  const gated = dueCandidateReadSql(scope, now, 501, "baseball_mlb");
  const gatedCount = dueCandidateCountSql(scope, now, "baseball_mlb");
  const probe = /\) AND \(EXISTS \(SELECT 1 FROM game_results r WHERE r\."sportKey" = \$\d+\s+AND r\."gameDate" BETWEEN /;
  check("finals-first read and count keep PENDING + the gameTime range, and AND the gate on", [gated, gatedCount].every((s) => bounded(s) && probe.test(s.text)));
  check("finals-first read keeps ORDER BY gameTime with LIMIT maxPicks + 1", /ORDER BY p\."gameTime" ASC LIMIT \$\d+/.test(gated.text) && gated.values.at(-1) === 501);
  check("the ungated read and count carry no gate", [capped, page, count].every((s) => !s.text.includes("game_results")));
}

checkDueReadBounds()
  .catch((e) => {
    check("due read bounds could be checked", false, e instanceof Error ? e.message : String(e));
  })
  .finally(() => {
    console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
    process.exit(failures === 0 ? 0 : 1);
  });
