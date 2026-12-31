// Repo test runner - discovers every standalone acceptance/assertion test
// under src/ and runs each in its own `tsx` process, since that's how they're
// written (each file `console.log`s PASS/FAIL lines and calls process.exit(1)
// on failure - there is no shared test framework).
//
// DB-backed tests: five model-engine suites (four under
// src/server/data/model-engine/ plus src/lib/model-engine/weighted-accumulation)
// import `@/lib/prisma` (directly or transitively) and query rows by hardcoded
// id / team / date. They run whenever DATABASE_URL is set - locally against a
// seeded dev DB, and in CI against a postgres:16 service seeded by
// prisma/seed-ci.ts (see ci.yml). Without a DB they report SKIP.
//
// decay-delta-predictions-acceptance-test.ts is in MANUAL_ONLY: its PART C
// asserts a point-in-time snapshot of the real production decay_delta_predictions
// table (see that file's own header - "these numbers WILL go stale again"),
// so it can't pass against a fixture without an assertion rewrite. Run it by
// hand against a real DB when needed.
//
// No outside network: every test process runs under scripts/network-guard.cjs,
// which fails a test that talks to anything but this machine.
//
// Usage: `npm test`  (or `node scripts/run-tests.mjs`)
// Exits non-zero if any test that actually ran reported a failure.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const srcDir = join(repoRoot, "src");

// A file is a test if its name ends with one of these.
const TEST_SUFFIXES = ["-acceptance-test.ts", "-test.ts"];
// ...except these, which aren't pass/fail suites: decay-delta-backtest is a
// manual backtest harness; pregame-acceptance-test has no assertions and no
// failure exit at all (it only prints what tonight's real slate evaluates to),
// so running it "green" in CI is meaningless.
const NOT_A_TEST = new Set([
  "src/server/data/model-engine/decay-delta-backtest.ts",
  "src/server/data/model-engine/pregame-acceptance-test.ts",
]);

// Real pass/fail suites that the auto-runner must NOT run: their assertions
// are tied to live production data that drifts. Reported as SKIP (so they stay
// visible), run by hand against a real DB. Map of file -> one-line reason.
const MANUAL_ONLY = new Map([
  [
    "src/server/data/model-engine/decay-delta-predictions-acceptance-test.ts",
    "PART C asserts a point-in-time snapshot of the real decay_delta_predictions table - see that file's own header",
  ],
]);

// Suites that need a seeded database. Most are caught automatically (they
// import `@/lib/prisma` directly - see needsDb below); these reach the DB
// transitively (e.g. through resolveGameObservations) so they're listed
// explicitly. When DATABASE_URL is unavailable they report SKIP.
const NEEDS_DB = new Set([
  "src/lib/model-engine/weighted-accumulation-acceptance-test.ts",
  // Installs its own query-logging PrismaClient (no `@/lib/prisma` import to detect).
  "src/server/actions/parlay-generate-zero-reads-acceptance-test.ts",
  "src/server/actions/parlay-generate-prop-records-statements-acceptance-test.ts",
  // The same: query-logging clients for /picks page 1 and "Load older picks".
  "src/server/data/picks-page-one-statements-acceptance-test.ts",
  "src/server/actions/older-picks-acceptance-test.ts",
  // The same: its own query-logging client, installed before a dynamic import of the app's.
  "src/server/data/heavy-consensus-per-user-acceptance-test.ts",
  // Imports the app's client dynamically (after loading .env), inside a rolled-back transaction.
  "src/server/data/momentum-daily-unique-parity-acceptance-test.ts",
  // The same: the admin Momentum stretch readout's hourly Unique query, rolled-back fixtures.
  "src/server/data/momentum-stretches-acceptance-test.ts",
  // Its own query-logging client: the grade-picks cron live snapshot statement counts.
  "src/server/data/live-snapshot-cron-statements-acceptance-test.ts",
  // The same: its own query-logging client, odds_snapshots reads per sport across one catalog import.
  "src/server/data/ingest-shared-odds-loader-statements-acceptance-test.ts",
  // The same: odds_snapshots statement counts for persistFinalScores' ledger read.
  "src/server/data/persist-final-scores-ledger-guard-statements-acceptance-test.ts",
]);

// Suites that import `@/lib/prisma` but never actually query - they swap a
// prisma method for a spy before calling. The auto-detect would wrongly skip
// these without a DB; force them to always run.
const PURE_DESPITE_PRISMA_IMPORT = new Set([
  "src/server/data/duplicate-db-match-acceptance-test.ts",
  "src/server/data/nba-prop-odds-import-acceptance-test.ts",
  "src/server/data/alt-line-odds-on-demand-acceptance-test.ts",
  "src/server/data/league-line-fit-import-acceptance-test.ts",
  "src/server/data/namesake-school-import-acceptance-test.ts",
  "src/server/data/vs-opponent-side-import-acceptance-test.ts",
  "src/server/data/leading-matchup-side-acceptance-test.ts",
  "src/server/data/nickname-overlap-side-acceptance-test.ts",
  "src/server/data/shared-caches-acceptance-test.ts",
  "src/server/data/delete-scoping-acceptance-test.ts",
  "src/server/data/parlays-bounded-acceptance-test.ts",
  "src/server/data/pick-aggregates-cappers-adapter-acceptance-test.ts",
  "src/server/data/grading-idempotency-acceptance-test.ts",
  "src/server/data/grading-shared-pool-acceptance-test.ts",
  "src/server/data/grading-fuzzy-gate-acceptance-test.ts",
  "src/server/data/manual-grade-carries-to-copies-acceptance-test.ts",
  "src/server/data/page-grading-acceptance-test.ts",
  "src/server/data/pending-prop-triage-acceptance-test.ts",
  "src/server/data/team-tendencies-acceptance-test.ts",
  "src/server/data/stripe-webhook-acceptance-test.ts",
  "src/server/data/feature-flags-acceptance-test.ts",
  "src/server/data/mlb-game-starters-acceptance-test.ts",
  "src/server/data/nfl-passer-rows-acceptance-test.ts",
  "src/server/data/nfl-rushing-receiving-rows-acceptance-test.ts",
  "src/server/data/odds-api-usage-acceptance-test.ts",
  "src/server/data/nfl-prop-odds-fetch-acceptance-test.ts",
  "src/server/data/odds-usage-log-failure-acceptance-test.ts",
  "src/server/data/team-record-acceptance-test.ts",
  "src/server/data/situational-snapshot-acceptance-test.ts",
  "src/server/data/fcs-import-acceptance-test.ts",
  "src/server/data/cached-single-flight-acceptance-test.ts",
  "src/server/data/preseason-flag-acceptance-test.ts",
  "src/server/data/import-odds-single-read-acceptance-test.ts",
  "src/server/data/market-price-exact-line-acceptance-test.ts",
  "src/server/data/nhl-anytime-goal-import-acceptance-test.ts",
  "src/server/data/nhl-goal-scorer-odds-fetch-acceptance-test.ts",
  "src/server/data/nhl-three-way-moneyline-acceptance-test.ts",
  "src/server/data/alt-line-odds-on-demand-acceptance-test.ts",
  "src/server/data/alt-ladders-acceptance-test.ts",
  "src/server/data/sport-ids-insensitive-acceptance-test.ts",
  "src/server/data/mlp-pick-acceptance-test.ts",
  "src/server/data/import-odds-event-reads-parity-acceptance-test.ts",
]);

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (TEST_SUFFIXES.some((s) => entry.endsWith(s))) out.push(full);
  }
  return out;
}

// A DB is "available" if DATABASE_URL is exported, or a local .env defines it
// (Prisma's own dotenv loading picks that up when tsx runs each test). CI
// commits no .env and sets no env var, so the DB-backed suites SKIP there.
function dbIsAvailable() {
  if (process.env.DATABASE_URL) return true;
  try {
    return /^\s*DATABASE_URL\s*=/m.test(readFileSync(join(repoRoot, ".env"), "utf8"));
  } catch {
    return false;
  }
}
const hasDbUrl = dbIsAvailable();

// NODE_OPTIONS rather than an argument, so processes a test starts are guarded too.
const guardPath = join(repoRoot, "scripts", "network-guard.cjs").split("\\").join("/");
const testEnv = { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require "${guardPath}"`].filter(Boolean).join(" ") };

const files = walk(srcDir)
  .map((f) => relative(repoRoot, f).split("\\").join("/"))
  .filter((f) => !NOT_A_TEST.has(f))
  .sort();

let failed = 0;
let passed = 0;
let skipped = 0;

for (const rel of files) {
  const manualReason = MANUAL_ONLY.get(rel);
  if (manualReason) {
    console.log(`SKIP (manual only: ${manualReason})  ${rel}`);
    skipped++;
    continue;
  }

  const needsDb =
    !PURE_DESPITE_PRISMA_IMPORT.has(rel) &&
    (NEEDS_DB.has(rel) || readFileSync(join(repoRoot, rel), "utf8").includes('from "@/lib/prisma"'));
  if (needsDb && !hasDbUrl) {
    console.log(`SKIP (needs DB, DATABASE_URL unset)  ${rel}`);
    skipped++;
    continue;
  }

  // server-only-stub: the guarded server data modules import "server-only", which throws outside a
  // React Server build (see that file).
  // Output is piped (and echoed) so a suite that printed a failing check can't pass by exiting 0 anyway: a promise
  // that never settles drains Node's event loop and exits 0 with the rest of the suite unrun
  // (alt-line-odds-on-demand-acceptance-test.ts did this from 2026-12 until it was fixed).
  const res = spawnSync(process.execPath, ["--require", "./scripts/server-only-stub.cjs", "--import", "tsx", rel], {
    cwd: repoRoot,
    stdio: ["inherit", "pipe", "pipe"],
    env: testEnv,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  if (res.error) {
    console.log(`FAIL (could not launch: ${res.error.message})  ${rel}\n`);
    failed++;
    continue;
  }
  const printedFail = res.status === 0 && /^\s*(?:\u274c\s*)?FAIL\b/m.test(String(res.stdout ?? ""));
  if (printedFail) {
    console.log(`FAIL (printed a FAIL line but exited 0)  ${rel}\n`);
    failed++;
    continue;
  }
  if (res.status === 0) {
    console.log(`PASS  ${rel}\n`);
    passed++;
  } else {
    console.log(`FAIL (exit ${res.status})  ${rel}\n`);
    failed++;
  }
}

console.log(`\n${"=".repeat(60)}`);
console.log(`ran ${passed + failed} suite(s): ${passed} passed, ${failed} failed, ${skipped} skipped`);
process.exit(failed > 0 ? 1 : 0);
