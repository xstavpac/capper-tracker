// Every write that changes what a per-user pick read shows clears it (docs/cache-invalidation-contract.md,
// "Per-user pick reads"). Those entries (user-pick-caches.ts) carry picks:<userId> AND dashboard:<userId>, so a write
// clears them by busting either: revalidateUserPickCaches (both tags), the older revalidateTag(cacheKeys.dashboard(..))
// (the import paths), or - the ev-check cron only - revalidatePicksTagOnly.
//
//   A. The cached reads: every one goes through cachedUserPickRead (key with the userId, both tags, 300 s).
//   B. Every write path names its bust, in its own body:
//        pick create / status edit (+ the recipients' copies) / delete; imports (catalog, Telegram, bot API,
//        screenshot drop - all importPicksForUser; MLPs; review-queue approvals); recipient copies (fan-out and the
//        cleanup delete); capper create / rename / favorite / merge / delete (+ the roster tag); grading (the
//        grade-picks cron once per run over its distinct users, page-view grading, the ingest-review grade-if-started,
//        a manual MLP leg grade); the ev-check cron (picks:<userId> only, once per run, only the users whose visible
//        badge changed).
//   C. Every source file that writes picks or cappers is classified here, so a new writer fails until it is.
//
// A text scan of the named functions (a tripwire for the ordinary way of writing the code, like
// live-pulse-invalidation-acceptance-test.ts). The tags each bust names are tested by calling the helpers in
// user-pick-caches-acceptance-test.ts. Pure: no database, no network.
//   npx tsx src/server/data/pick-cache-invalidation-guard-acceptance-test.ts
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const repoRoot = process.cwd();
let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}

function stripComments(input: string): string {
  const src = input.replace(/\r\n/g, "\n");
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:\w"'`])\/\/.*$/gm, (_m, pre) => pre);
}
const read = (rel: string) => stripComments(readFileSync(join(repoRoot, rel), "utf8"));

// The body of `function name(` (or `const name = ...(`) in src, brace-matched from the first `{` after the parameters.
function functionBody(src: string, name: string): string | null {
  const m = new RegExp(`function\\s+${name}\\s*(<[^>]*>)?\\s*\\(`).exec(src);
  if (!m) return null;
  let i = m.index + m[0].length;
  let paren = 1;
  while (i < src.length && paren > 0) {
    if (src[i] === "(") paren++;
    else if (src[i] === ")") paren--;
    i++;
  }
  // The body's brace ends its line; a return type's object literal (`Promise<{ graded: number }>`) does not.
  const open = src.slice(i).search(/\{\s*\n/) + i;
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}" && --depth === 0) return src.slice(open, j + 1);
  }
  return null;
}

// Clears picks:<u> and dashboard:<u> (either is enough to clear the entries; the helper names both).
const PICK_WRITE_BUST = /\brevalidateUserPickCaches\s*\(|\brevalidateTag\(\s*cacheKeys\.dashboard\(/;

// ---- A. the cached reads ----
{
  // readBoardWindowRows is a `const = perRequest(async (...) => {...})`: checked on the file.
  check(
    "A: readBoardWindowRows reads through cachedUserPickRead(userId, cacheKeys.boardWindow(userId, ...)) inside perRequest",
    /const readBoardWindowRows = perRequest\(async[\s\S]{0,300}cachedUserPickRead\(userId, cacheKeys\.boardWindow\(userId,/.test(read("src/server/data/picks.ts"))
  );
  const reads: { file: string; fn: string }[] = [
    { file: "src/server/data/picks.ts", fn: "getFilteredPicksForUser" },
    { file: "src/server/data/picks-summary.ts", fn: "getPicksSummary" },
    { file: "src/server/data/picks-summary.ts", fn: "getCapperAllTimeRecords" },
    { file: "src/server/data/picks-glance.ts", fn: "getDayWinnersAndLosers" },
    { file: "src/server/data/picks-glance.ts", fn: "getDayConsensus" },
  ];
  for (const r of reads) {
    const body = functionBody(read(r.file), r.fn);
    check(`A: ${r.fn} reads through cachedUserPickRead(userId, cacheKeys.*(userId, ...))`, body !== null && /cachedUserPickRead\(\s*userId,\s*cacheKeys\.\w+\(\s*userId\b/.test(body), body ?? "function not found");
  }
  const helper = read("src/server/data/user-pick-caches.ts");
  check("A: the entries carry picks:<userId> and dashboard:<userId>", /\[cacheKeys\.picksTag\(userId\),\s*cacheKeys\.dashboard\(userId\)\]/.test(functionBody(helper, "userPickReadTags") ?? ""));
  check("A: a key without its userId is refused", /key\.includes\(`:\$\{userId\}`\)/.test(functionBody(helper, "cachedUserPickRead") ?? ""));
  const board = functionBody(read("src/server/data/picks.ts"), "boardPicksInWindow") ?? "";
  check("A: the board window reads the bucketed key and cuts back to the exact window", /boardWindowBounds\(/.test(board) && /t >= fromMs && t <= toMs/.test(board), board);
  check("A: the roster TTL is 24 h", /CAPPER_ROSTER_REVALIDATE_SECONDS = 86_400/.test(read("src/server/data/capper-roster.ts")));
  // The two big reads stay out of the Data Cache unless DATA_CACHE_BIG_PICK_READS=1 (cost, user-pick-caches.ts).
  check(
    "A: the big-read switch is on only for DATA_CACHE_BIG_PICK_READS === \"1\"",
    /export function dataCacheBigPickReads\(\): boolean \{\s*return process\.env\.DATA_CACHE_BIG_PICK_READS === "1";\s*\}/.test(read("src/server/data/user-pick-caches.ts"))
  );
  const picksSrc = read("src/server/data/picks.ts");
  check(
    "A: the /picks list reads directly while the switch is off",
    /getFilteredPicksForUser\(userId: string, filters: PickFilters\)[^{]*\{\s*if \(!dataCacheBigPickReads\(\)\) return loadFilteredPicksForUser\(userId, filters\);/.test(picksSrc)
  );
  check(
    "A: the board window reads directly (exact window) while the switch is off",
    /const readBoardWindowRows = perRequest\(async[^{]*\{\s*if \(!dataCacheBigPickReads\(\)\) return loadBoardWindowRows\(/.test(picksSrc) &&
      /dataCacheBigPickReads\(\) \? \[bucketFromMs, bucketToMs\] : \[fromMs, toMs\]/.test(picksSrc)
  );
}

// ---- B. every write path busts ----
{
  const picksActions = read("src/server/actions/picks.ts");
  check("B: actions/picks.ts revalidatePickStats busts both tags", /revalidateUserPickCaches\(userId\)/.test(functionBody(picksActions, "revalidatePickStats") ?? ""));
  for (const fn of ["createPickAction", "updatePickStatusAction", "deletePickAction"])
    check(`B: ${fn} calls revalidatePickStats`, /revalidatePickStats\(user\.id\)/.test(functionBody(picksActions, fn) ?? ""));
  check("B: updatePickStatusAction busts every recipient whose copy it carried to", /for \(const id of copyUserIds\) revalidatePickStats\(id\)/.test(functionBody(picksActions, "updatePickStatusAction") ?? ""));

  const capperActions = read("src/server/actions/cappers.ts");
  const capperBust = functionBody(capperActions, "revalidatePickStats") ?? "";
  check("B: actions/cappers.ts revalidatePickStats busts both tags AND the roster", /revalidateUserPickCaches\(userId\)/.test(capperBust) && /revalidateCapperRoster\(userId\)/.test(capperBust), capperBust);
  for (const fn of ["createCapperAction", "mergeCappersAction", "renameCapperAction", "deleteCapperAction", "toggleFavoriteCapperAction"])
    check(`B: ${fn} calls revalidatePickStats`, /revalidatePickStats\(user\.id\)/.test(functionBody(capperActions, fn) ?? ""));

  const writers: { file: string; fn: string; what: string }[] = [
    { file: "src/server/data/bulk-import-core.ts", fn: "importPicksForUser", what: "bulk / catalog / Telegram / bot API / screenshot-drop import" },
    { file: "src/server/data/mlp-import.ts", fn: "importMlpsForUser", what: "MLP import" },
    { file: "src/server/data/ingest-review.ts", fn: "insertReviewPick", what: "review-queue approval" },
    { file: "src/server/actions/bulk-picks.ts", fn: "bulkImportParlaysAction", what: "parlay import (creates cappers)" },
    { file: "src/server/data/pick-recipients.ts", fn: "fanOutImportedPicks", what: "recipient copies" },
    { file: "src/server/data/pick-recipients.ts", fn: "deleteRecipientCopiesById", what: "recipient-copy cleanup delete" },
    { file: "src/server/data/private-client-history.ts", fn: "copySourceHistoryToClient", what: "private-client history copy" },
    { file: "src/server/actions/grade-due-picks.ts", fn: "gradeDuePicksAction", what: "page-view grading" },
    { file: "src/server/actions/ingest-review.ts", fn: "gradeIfStarted", what: "ingest-review grade-if-started" },
    { file: "src/server/actions/parlays.ts", fn: "updateLegStatusAction", what: "manual MLP leg grade" },
    { file: "src/server/actions/bot-setup.ts", fn: "removeBotTestPick", what: "bot setup's Remove test pick" },
  ];
  for (const w of writers) {
    const body = functionBody(read(w.file), w.fn);
    check(`B: ${w.fn} (${w.what}) busts the user's pick caches`, body !== null && PICK_WRITE_BUST.test(body), body === null ? "function not found" : "");
  }

  // The grading hook lives in grading.ts (invalidateGradedUserCaches); the cron hands it every sport's sets once.
  const gradingSrc = read("src/server/data/grading.ts");
  const hook = functionBody(gradingSrc, "invalidateGradedUserCaches") ?? "";
  check("B: grading.ts invalidateGradedUserCaches unions every pass's users into one Set", /const users = new Set<string>\(\);/.test(hook) && /users\.add\(u\)/.test(hook), hook);
  check("B: ...and busts them in ONE revalidateUserPickCaches call (both tags), after the loop", /\}\s*\n?\s*revalidateUserPickCaches\(users\);\s*\n\s*return users;/.test(hook) || /users\.add\(u\);\s*\n\s*revalidateUserPickCaches\(users\);/.test(hook), hook);
  const cron = read("src/app/api/cron/grade-picks/route.ts");
  check("B: the grade-picks cron calls the grading hook once with every sport's changed users", /const changedUserIds = invalidateGradedUserCaches\(results\.map\(\(r\) => r\.changedUserIds\)\);/.test(cron));
  check("B: ...its per-sport set holds the pick AND leg passes' users", /changedUserIds: new Set\(\[\s*\.\.\.grading\.changedUserIds,\s*\.\.\.regrading\.changedUserIds,\s*\.\.\.legGrading\.changedUserIds,\s*\.\.\.legRegrading\.changedUserIds,?\s*\]\)/.test(cron));
  check("B: ...never per user in a loop", !/for \(const \w+ of changedUserIds\)[^;]*revalidate/.test(cron) && !/revalidateUserPickCaches/.test(cron));
  check("B: the grading hook runs before the Pulse bust, which uses the same set", /invalidateGradedUserCaches\([\s\S]*revalidateLivePulseAfterGrading\(changedUserIds\)/.test(cron));

  const ev = read("src/server/data/ev-check.ts");
  const run = functionBody(ev, "runEvChecks") ?? "";
  check("B: ev-check busts picks:<userId> only, once per run, for the users whose badge changed", /revalidatePicksTagOnly\(badgeChanged\)/.test(run));
  check("B: ev-check never busts the dashboard tag", !PICK_WRITE_BUST.test(ev));
  const writeBack = functionBody(ev, "writeBack") ?? "";
  check("B: ev-check skips a write that changes no stored value", /if \(!evUpdateChangesStoredValue\(p\.prior, update\)\) return 0;/.test(writeBack), writeBack);
  check("B: ev-check notes a user only when the visible badge changed", /evBadgeVisiblyChanged\(p\.prior, update, p\)\) badgeChanged\.add\(p\.userId\)/.test(writeBack), writeBack);
  check("B: every ev-check write goes through writeBack", !/writeEvUpdate\(/.test(run));
}

// ---- C. every pick / capper writer is classified ----
{
  const PICK_WRITE = /\.pick\.(create|createMany|createManyAndReturn|update|updateMany|delete|deleteMany|upsert)\s*\(|\b(INSERT INTO|UPDATE|DELETE FROM)\s+"?picks"?\b/;
  const CAPPER_WRITE = /\.capper\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\s*\(|\b(INSERT INTO|UPDATE|DELETE FROM)\s+"?cappers"?\b/;
  const KNOWN = new Map<string, string>([
    ["src/server/data/grading.ts", "grading: busts through its own hook invalidateGradedUserCaches (the cron, once per run) or its callers (gradeDuePicksAction, gradeIfStarted)"],
    ["src/server/data/parlay-grading.ts", "MLP pick from its legs: its callers bust (cron, updateLegStatusAction)"],
    ["src/server/data/picks.ts", "manual status / delete / carry-to-copies: under the actions in B"],
    ["src/server/data/subscriptions.ts", "the one pick insert, under insertPicksDeduped: its callers in B"],
    ["src/server/data/cappers.ts", "capper create / rename / favorite / merge / delete: under the capper actions in B"],
    ["src/server/data/capper-find-or-create.ts", "capper insert: under the capper actions and the imports in B"],
    ["src/server/data/pick-recipients.ts", "fan-out and the cleanup delete: B"],
    ["src/server/data/private-client-history.ts", "the private-client history copy: busts the client's caches itself (B)"],
    ["src/server/data/pick-unique-key.ts", "uniqueKey only (the duplicate check's column): in no cached read"],
    ["src/server/data/ev-check.ts", "+EV columns: busts picks:<userId> itself (B)"],
    ["src/server/data/backfill-ml-side.ts", "script backfill, no Next context: the 300 s TTL"],
    ["src/server/data/backfill-pick-category.ts", "script backfill, no Next context: the 300 s TTL"],
    ["src/lib/db-monitor.ts", "not a writer: statement fingerprints (SQL as data)"],
    ["src/lib/db-monitor-fixtures.ts", "not a writer: captured statement texts"],
  ]);
  const unknown: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e) && !/-test\.ts$/.test(e)) {
        const rel = relative(repoRoot, p).replace(/\\/g, "/");
        const src = stripComments(readFileSync(p, "utf8"));
        if ((PICK_WRITE.test(src) || CAPPER_WRITE.test(src)) && !KNOWN.has(rel)) unknown.push(rel);
      }
    }
  };
  walk(join(repoRoot, "src"));
  check("C: every source file that writes picks or cappers is classified", unknown.length === 0, unknown.join(", "));
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll per-user pick cache invalidation checks passed.");
