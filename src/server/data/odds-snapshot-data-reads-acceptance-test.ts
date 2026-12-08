// Static guard: odds_snapshots.data (a sport-day's whole odds board, 0.1-1 MB as text) never reaches the app
// whole by accident. Fails when:
//   1. a prisma.oddsSnapshot.find* call (outside tests) has no `select` - Prisma's default is every column,
//      `data` included (the DB Monitor's "Odds snapshot full row", queryid -2241903066622091536);
//   2. a `select` takes `data` anywhere but odds-projections.ts, the one module that reads the blob, on
//      purpose and in shapes it owns (readSnapshotData for the seeded day, readOddsEvents for matched games);
//   3. raw SQL on odds_snapshots that touches `data` appears in a file not in RAW_SQL below. Each of those
//      projects or aggregates in Postgres and returns a few KB; a new one must be registered with its reason.
//      The list is a ratchet: an entry whose file no longer does it fails too, so it can only shrink.
// Pure (no database). Run with:
//   npx tsx src/server/data/odds-snapshot-data-reads-acceptance-test.ts
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const repoRoot = process.cwd();
let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}

const PROJECTIONS = "src/server/data/odds-projections.ts";

const RAW_SQL: Record<string, string> = {
  "src/server/data/odds.ts":
    "ticker / board stubs project top-level fields per game in SQL; backfillOddsForSport appends with `data = data || $json` (a write, nothing returned)",
  "src/server/data/recent-swings.ts": "stored lines: one ~150 B row per game (event id, teams, two lines), projected in SQL",
  "src/server/data/league-savant.ts": "per-league aggregates over the latest in-season row, computed in SQL",
  "src/server/data/feed-health.ts": "per-row game counts / freshness, aggregated in SQL",
  "src/server/data/swap-prop-hedge.ts":
    "the Swap modal's prop hedge: one event + market + player's seeded outcomes (<= 60 rows of ~80 B), extracted in SQL; only on a Hedge-tab open of a prop leg, behind a 5-30 min shared cache",
};

function stripComments(input: string): string {
  const src = input.replace(/\r\n/g, "\n");
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:\w"'`])\/\/.*$/gm, (_m, pre) => pre);
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "node_modules" && name !== "__fixtures__") sourceFiles(full, out);
    } else if (/\.tsx?$/.test(name) && !/-test\.ts$/.test(name)) out.push(full);
  }
  return out;
}

// The argument text of the call whose "(" is at `open`, by bracket balance (strings rarely hold brackets here).
function callArgs(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
}

// A template literal that names odds_snapshots and touches its data column.
const TOUCHES_DATA = /\b\w+\.data\b|\bdata\s*\|\||\bSELECT\s+data\b|"data"/;

const files = sourceFiles(join(repoRoot, "src")).map((f) => ({ rel: relative(repoRoot, f).replace(/\\/g, "/"), src: stripComments(readFileSync(f, "utf8")) }));

const noSelect: string[] = [];
const dataSelect: string[] = [];
const rawSeen = new Set<string>();
const rawUnregistered: string[] = [];
let findCalls = 0;

for (const { rel, src } of files) {
  const re = /\.oddsSnapshot\.(find\w*)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    findCalls++;
    const args = callArgs(src, m.index + m[0].length - 1);
    const line = src.slice(0, m.index).split("\n").length;
    const where = `${rel}:${line} ${m[1]}`;
    const select = /\bselect\s*:\s*\{([^}]*)\}/.exec(args);
    if (!select) noSelect.push(where);
    else if (/\bdata\s*:/.test(select[1]!) && rel !== PROJECTIONS) dataSelect.push(where);
  }
  if (rel === PROJECTIONS) continue;
  for (const t of src.match(/`[^`]*`/g) ?? []) {
    if (!/\bodds_snapshots\b/.test(t) || !TOUCHES_DATA.test(t)) continue;
    if (RAW_SQL[rel]) rawSeen.add(rel);
    else rawUnregistered.push(`${rel}: ${t.slice(0, 80).replace(/\s+/g, " ")}...`);
  }
}

check("the scan found the oddsSnapshot reads (sanity: the regex still matches the code)", findCalls >= 3, `found ${findCalls}`);
check("every prisma.oddsSnapshot.find* has a select (no default full-row read)", noSelect.length === 0, noSelect.join("; "));
check(`only ${PROJECTIONS} selects odds_snapshots.data`, dataSelect.length === 0, dataSelect.join("; "));
check("raw SQL touching odds_snapshots.data only in registered files (odds-projections.ts or RAW_SQL)", rawUnregistered.length === 0, rawUnregistered.join("; "));
check(
  "RAW_SQL is a ratchet: every registered file still does it (drop stale entries)",
  Object.keys(RAW_SQL).every((f) => rawSeen.has(f)),
  Object.keys(RAW_SQL).filter((f) => !rawSeen.has(f)).join(", ")
);

// The prop seeds read nothing back in refresh-odds: the run hands each the games its bulk seed just wrote.
{
  const route = stripComments(readFileSync(join(repoRoot, "src/app/api/cron/refresh-odds/route.ts"), "utf8"));
  check("refresh-odds hands the NFL games it wrote to the NFL prop seed", /seedNflPropOddsForToday\(\s*written\(\s*"americanfootball_nfl"\s*\)\s*\)/.test(route));
  check("refresh-odds hands the NHL games it wrote to the NHL goal-scorer seed", /seedNhlGoalScorerOddsForToday\(\s*written\(\s*"icehockey_nhl"\s*\)\s*\)/.test(route));
  check("... taken from the bulk seed's results", /results\.find\(\s*\(r\)\s*=>\s*r\.sportKey === sportKey\s*\)\?\.written/.test(route));
}

// The detectors themselves, on synthetic input (so a regex slip can't turn the guard into a no-op).
{
  const synthetic = stripComments("const r = await prisma.oddsSnapshot.findUnique({ where: { id }, select: { data: true } });");
  const at = synthetic.indexOf("findUnique(") + "findUnique".length;
  check("detector: select parsed from a call's arguments", /\bselect\s*:\s*\{([^}]*)\}/.exec(callArgs(synthetic, at))?.[1]?.includes("data") === true);
  check("detector: a full-row raw read is caught", TOUCHES_DATA.test("SELECT s.data FROM odds_snapshots s"));
  check("detector: a commented-out call is not counted", !/oddsSnapshot\.find/.test(stripComments("// prisma.oddsSnapshot.findUnique({ where })")));
}

if (failures) {
  console.log(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll odds_snapshots.data read guards passed.");
