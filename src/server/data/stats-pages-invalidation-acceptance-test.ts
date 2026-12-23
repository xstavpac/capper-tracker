// The slow stats pages (docs/cache-invalidation-contract.md, "Stats pages"): the dashboard summary, the dashboard
// capper panels, the /cappers bundle and the capper detail bundle are tagged cacheKeys.statsPages(userId), NOT the
// dashboard tag, so a background change (grading, Telegram and Catalog imports, recipient copies) never sends the next
// page load back to those statements: the 60 s TTL serves the last numbers and rebuilds in the background. The user's
// own edits clear them (revalidateUserStatsPages) so the person who changed something sees it on the next load.
//
//   A. Each surface tags statsPages(userId) and not dashboard(userId).
//   B. The own-edit paths bust statsPages: pick create / status / delete (actions/picks.ts revalidatePickStats),
//      capper create / rename / favorite / merge / delete (actions/cappers.ts revalidatePickStats), a hand-set MLP leg.
//   C. The background paths do not: revalidateUserPickCaches (grading, page-view grading, copies, review approvals)
//      and the import paths' revalidateTag(cacheKeys.dashboard(..)).
//   D. The helper busts exactly cacheKeys.statsPages for each distinct user.
//
// A text scan (like pick-cache-invalidation-guard-acceptance-test.ts) plus a direct call of the key helper. Pure: no
// database, no network.
//   npx tsx src/server/data/stats-pages-invalidation-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cacheKeys } from "@/lib/cache-keys";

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
  const open = src.slice(i).search(/\{\s*\n/) + i;
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}" && --depth === 0) return src.slice(open, j + 1);
  }
  return null;
}

// ---- A. the surfaces ----
const surfaces: { file: string; fn: string; uid: string }[] = [
  { file: "src/server/data/dashboard-summary.ts", fn: "getDashboardSummary", uid: "userId" },
  { file: "src/server/data/capper-panels.ts", fn: "getCapperPanels", uid: "userId" },
  { file: "src/server/data/cappers-page-aggregates.ts", fn: "loadCappersPageBundle", uid: "q.userId" },
  { file: "src/server/data/capper-detail.ts", fn: "getCapperPageData", uid: "userId" },
];
for (const s of surfaces) {
  const body = functionBody(read(s.file), s.fn) ?? "";
  const esc = s.uid.replace(".", "\\.");
  check(`A: ${s.fn} reads through cachedByTag tagged statsPages(${s.uid})`, /cachedByTag\(/.test(body) && new RegExp(`cacheKeys\\.statsPages\\(${esc}\\)`).test(body));
  check(`A: ${s.fn} is not tagged with the dashboard tag`, !/cacheKeys\.dashboard\(/.test(body));
}

// ---- B. own edits bust it ----
const STATS_BUST = /\brevalidateUserStatsPages\s*\(/;
check("B: actions/picks.ts revalidatePickStats busts the stats pages", STATS_BUST.test(functionBody(read("src/server/actions/picks.ts"), "revalidatePickStats") ?? ""));
check("B: actions/cappers.ts revalidatePickStats busts the stats pages", STATS_BUST.test(functionBody(read("src/server/actions/cappers.ts"), "revalidatePickStats") ?? ""));
check("B: a hand-set MLP leg status busts the stats pages", STATS_BUST.test(functionBody(read("src/server/actions/parlays.ts"), "updateLegStatusAction") ?? ""));

// ---- C. background paths don't ----
const helpers = read("src/server/data/pick-cache-invalidation.ts");
check("C: revalidateUserPickCaches leaves the stats pages alone", !/statsPages|revalidateUserStatsPages/.test(functionBody(helpers, "revalidateUserPickCaches") ?? "x"));
check("C: userPickCacheTags names no stats-pages tag", !/statsPages/.test(functionBody(helpers, "userPickCacheTags") ?? "x"));
for (const f of [
  "src/server/data/grading.ts",
  "src/server/actions/grade-due-picks.ts",
  "src/server/data/pick-recipients.ts",
  "src/server/data/bulk-import-core.ts",
  "src/server/actions/bulk-picks.ts",
  "src/server/data/mlp-import.ts",
  "src/server/data/ingest-review.ts",
  "src/server/data/private-client-history.ts",
]) {
  check(`C: ${f} never busts the stats pages`, !STATS_BUST.test(read(f)) && !/cacheKeys\.statsPages\(/.test(read(f)));
}

// ---- D. the helper ----
{
  const body = functionBody(helpers, "revalidateUserStatsPages") ?? "";
  check("D: revalidateUserStatsPages busts cacheKeys.statsPages per distinct user", /distinct\(userIds\)/.test(body) && /bust\(cacheKeys\.statsPages\(id\)\)/.test(body));
  check("D: the stats-pages tag holds the userId and differs from the dashboard tag", cacheKeys.statsPages("u1").includes("u1") && cacheKeys.statsPages("u1") !== cacheKeys.dashboard("u1") && cacheKeys.statsPages("u1") !== cacheKeys.statsPages("u2"));
}

// ---- E. no import path clears the /dashboard or /cappers page path ----
// revalidatePath(p) clears the implicit "_N_T_" + p tag that every unstable_cache read on page p carries, so one call
// turns every cached read on the next /dashboard or /cappers render into a blocking rebuild (Dec 23 2026).
const PAGE_PATH_BUST = /\brevalidatePath\s*\(\s*["'`]\/(dashboard|cappers)["'`]/;
for (const f of [
  "src/server/data/bulk-import-core.ts",
  "src/server/actions/bulk-picks.ts",
  "src/server/data/mlp-import.ts",
  "src/server/data/ingest-review.ts",
  "src/server/data/grading.ts",
  "src/server/actions/grade-due-picks.ts",
  "src/server/data/pick-recipients.ts",
]) {
  check(`E: ${f} never clears the /dashboard or /cappers page path`, !PAGE_PATH_BUST.test(read(f)));
}
check("E: a pick import still refreshes the /picks page path", /\brevalidatePath\s*\(\s*["']\/picks["']/.test(functionBody(read("src/server/data/bulk-import-core.ts"), "importPicksForUser") ?? ""));

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll stats-pages invalidation checks passed");
