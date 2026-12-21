// The Picks Pulse rows' own cache tag (live-pulse-invalidation.ts, docs/cache-invalidation-contract.md):
//   A. grading clears it, so the Live tab chart's counts match /picks - the grade-picks cron, page-view grading
//      (gradeDuePicksAction, ingest-review's grade-if-started), a manual status change and a manual MLP leg grade
//      each bust it; the grading data modules themselves don't (their callers do), and the cached read is not tagged
//      with the dashboard tag;
//   B. every pick-SET change does - each runtime function that creates, cancels / un-cancels or deletes a user's
//      picks calls revalidateLivePulse;
//   C. the pure rules: which slate day a write clears, and which manual status changes count.
//
// A and B are a text scan of the named functions (a tripwire for the ordinary way of writing the code, like
// capper-roster-guard-acceptance-test.ts), C calls the functions. Pure: no database, no network. Run with:
//   npx tsx src/server/data/live-pulse-invalidation-acceptance-test.ts
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { livePulseDayToBust, statusChangeAltersPulse } from "@/server/data/live-pulse-invalidation";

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

// The body of `function name(` in src (brace-matched from the first `{` after the parameter list).
function functionBody(src: string, name: string): string | null {
  const m = new RegExp(`function\\s+${name}\\s*\\(`).exec(src);
  if (!m) return null;
  let i = m.index + m[0].length;
  let paren = 1;
  while (i < src.length && paren > 0) {
    if (src[i] === "(") paren++;
    else if (src[i] === ")") paren--;
    i++;
  }
  const open = src.indexOf("{", i);
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}" && --depth === 0) return src.slice(open, j + 1);
  }
  return null;
}

const BUST = /\brevalidateLivePulse(AfterGrading)?\s*\(|\blivePulseTag\s*\(/;

// ---- A. grading clears the Pulse tag (in the callers that may revalidate: route handlers and actions)
{
  const cron = read("src/app/api/cron/grade-picks/route.ts");
  check("A: the grade-picks cron busts every changed user's Pulse entry", /revalidateLivePulseAfterGrading\(\s*changedUserIds\s*\)/.test(cron));
  // (Its return type is an object literal, so the whole file is the body here: the action is all it holds.)
  const due = read("src/server/actions/grade-due-picks.ts");
  check("A: gradeDuePicksAction (page-view grading) busts the viewer's Pulse entry when it graded", /if \(graded > 0\) \{[\s\S]*revalidateLivePulse\(user\.id\)/.test(due), due);
  const started = functionBody(read("src/server/actions/ingest-review.ts"), "gradeIfStarted") ?? "";
  check("A: ingest-review's gradeIfStarted busts the Pulse entry when it graded", /if \(graded > 0\) \{[\s\S]*revalidateLivePulse\(userId\)/.test(started), started);
  const leg = functionBody(read("src/server/actions/parlays.ts"), "updateLegStatusAction") ?? "";
  check("A: updateLegStatusAction (an MLP leg re-settles its pick) busts the changed users", /revalidateLivePulseAfterGrading\(\s*changedUserIds\s*\)/.test(leg), leg);
}
// The grading data modules never bust themselves: they can run where revalidateTag is not allowed; callers do it.
for (const f of ["src/server/data/grading.ts", "src/server/data/page-grading.ts", "src/server/data/parlay-grading.ts"])
  check(`A: ${f} (grading data module) leaves the bust to its callers`, !BUST.test(read(f)));
{
  const rows = read("src/server/data/live-pulse-rows.ts");
  const body = functionBody(rows, "getLivePulseRows") ?? "";
  // Through viewer-scope.ts scopeTags: the user's own livePulseTag(userId, dayKey), plus the source's for a private client.
  check("A: getLivePulseRows is tagged livePulseTag(<viewer>, dayKey)", /scopeTags\(scope,\s*\(id\) => cacheKeys\.livePulseTag\(id,\s*dayKey\)\)/.test(body), body);
  check("A: getLivePulseRows is NOT tagged with the dashboard tag (busted by every grading pass)", !/cacheKeys\.dashboard\(/.test(body));
}
// Manual grade / cancel: updatePickStatusAction busts on any real status change, and for every copy it carried to.
{
  const body = functionBody(read("src/server/actions/picks.ts"), "updatePickStatusAction") ?? "";
  check("A: updatePickStatusAction busts the viewer on a real status change", /if \(statusChangeAltersPulse\(previousStatus, status\)\) revalidateLivePulse\(user\.id, \[gameTime\]\)/.test(body), body);
  check("A: updatePickStatusAction busts every recipient whose copy it carried to", /for \(const id of copyUserIds\) revalidateLivePulse\(id, \[gameTime\]\)/.test(body), body);
}
// Only the invalidation module and the cached read may name the tag.
{
  const named: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e) && !/-test\.ts$/.test(e) && /\blivePulseTag\s*\(/.test(stripComments(readFileSync(p, "utf8"))))
        named.push(relative(repoRoot, p).replace(/\\/g, "/"));
    }
  };
  walk(join(repoRoot, "src"));
  const allowed = new Set(["src/lib/cache-keys.ts", "src/server/data/live-pulse-invalidation.ts", "src/server/data/live-pulse-rows.ts"]);
  const extra = named.filter((f) => !allowed.has(f));
  check("A: livePulseTag is used only by cache-keys, the invalidation module and the cached read", extra.length === 0, extra.join(", "));
}

// ---- B. every pick-set change busts it
const SET_CHANGES: { file: string; fn: string; what: string }[] = [
  { file: "src/server/actions/picks.ts", fn: "createPickAction", what: "manual create" },
  { file: "src/server/actions/picks.ts", fn: "updatePickStatusAction", what: "manual cancel / un-cancel (+ carried to copies)" },
  { file: "src/server/actions/picks.ts", fn: "deletePickAction", what: "delete one pick" },
  { file: "src/server/actions/cappers.ts", fn: "deleteCapperAction", what: "delete a capper (its picks cascade)" },
  { file: "src/server/data/bulk-import-core.ts", fn: "importPicksForUser", what: "bulk / catalog / Telegram / API import" },
  { file: "src/server/data/ingest-review.ts", fn: "insertReviewPick", what: "ingest-review approval (both answer paths)" },
  { file: "src/server/data/pick-recipients.ts", fn: "fanOutImportedPicks", what: "recipient copy creation" },
  { file: "src/server/data/private-client-history.ts", fn: "copySourceHistoryToClient", what: "private-client history copy" },
];
for (const s of SET_CHANGES) {
  const body = functionBody(read(s.file), s.fn);
  check(`B: ${s.fn} (${s.what}) busts the Pulse tag`, body !== null && /\brevalidateLivePulse\s*\(/.test(body), body === null ? "function not found" : "");
}
// Every function that writes picks must be in the list above or be grading / not change the set. A new pick
// writer fails here until it is classified.
{
  const PICK_WRITE = /\.pick\.(create|createMany|createManyAndReturn|update|updateMany|delete|deleteMany|upsert)\s*\(|\b(INSERT INTO|UPDATE|DELETE FROM)\s+"?picks"?\b/;
  const KNOWN = new Set([
    // grading (its callers bust, A)
    "src/server/data/grading.ts",
    // grading an MLP pick from its legs (recomputeMlpPick; its callers bust, A)
    "src/server/data/parlay-grading.ts",
    // manual status + delete: data layer under updatePickStatusAction / deletePickAction (B)
    "src/server/data/picks.ts",
    // the one insert, under insertPicksDeduped (callers in B)
    "src/server/data/subscriptions.ts",
    // capper merge: capperId only, which the Pulse does not read
    "src/server/data/cappers.ts",
    // recipient-copy delete: admin cleanup helper, no runtime caller
    "src/server/data/pick-recipients.ts",
    // the private-client history copy (B)
    "src/server/data/private-client-history.ts",
    // uniqueKey only, which the Pulse does not read
    "src/server/data/pick-unique-key.ts",
    // +EV columns only (ev*), which the Pulse does not read
    "src/server/data/ev-check.ts",
    // backfills run from scripts (no Next context): the 15 min TTL backstop
    "src/server/data/backfill-ml-side.ts",
    "src/server/data/backfill-pick-category.ts",
    // not writers: the DB Monitor's statement fingerprints and their captured texts (SQL as data)
    "src/lib/db-monitor.ts",
    "src/lib/db-monitor-fixtures.ts",
  ]);
  const unknown: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e) && !/-test\.ts$/.test(e)) {
        const rel = relative(repoRoot, p).replace(/\\/g, "/");
        if (PICK_WRITE.test(stripComments(readFileSync(p, "utf8"))) && !KNOWN.has(rel)) unknown.push(rel);
      }
    }
  };
  walk(join(repoRoot, "src"));
  check("B: every source file that writes picks is classified for the Pulse tag", unknown.length === 0, unknown.join(", "));
}

// ---- C. pure rules
{
  // 2026-11-30 20:00 ET (01:00Z on 12-01): slate day 2026-11-30.
  const evening = new Date("2026-12-01T01:00:00Z");
  check("C: no game times (a delete) busts the current slate day", livePulseDayToBust(null, evening) === "2026-11-30");
  check("C: a pick on today's slate busts it", livePulseDayToBust([new Date("2026-12-01T03:30:00Z")], evening) === "2026-11-30");
  check("C: only tomorrow's picks bust nothing", livePulseDayToBust([new Date("2026-12-01T18:00:00Z")], evening) === null);
  check("C: an empty list busts nothing", livePulseDayToBust([], evening) === null);
  check("C: a mixed import busts today", livePulseDayToBust([new Date("2026-12-02T00:00:00Z"), new Date("2026-11-30T23:00:00Z")], evening) === "2026-11-30");
  // 02:00 ET on 12-01 is still the 11-30 slate (rollover 4 AM).
  const lateNight = new Date("2026-12-01T07:00:00Z");
  check("C: before the 4 AM rollover the slate is still yesterday's", livePulseDayToBust(null, lateNight) === "2026-11-30");
  check("C: before the rollover, a pick on the new calendar day busts nothing", livePulseDayToBust([new Date("2026-12-01T18:00:00Z")], lateNight) === null);

  for (const [a, b] of [["PENDING", "CANCELLED"], ["WIN", "CANCELLED"], ["CANCELLED", "PENDING"], ["PENDING", "WIN"], ["PENDING", "LOSS"], ["PENDING", "PUSH"], ["WIN", "LOSS"], ["LOSS", "PENDING"]] as const)
    check(`C: ${a} -> ${b} busts (set or grade changed)`, statusChangeAltersPulse(a, b));
  for (const s of ["PENDING", "WIN", "CANCELLED"] as const) check(`C: ${s} -> ${s} (no change) does not bust`, !statusChangeAltersPulse(s, s));
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll Picks Pulse invalidation checks passed.");
