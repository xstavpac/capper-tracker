// GET / POST /api/live/snapshots without a database: the auth gate, the today-only default read,
// the from/to range read (at most 3 slates, none after today), `since` parsing, POST gone (410), and
// source checks that the SQL (server/data/live-snapshots.ts) writes nothing, resolves the user in SQL,
// and selects only the chart's columns.
// Run: npx tsx src/server/live-snapshots-response-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { liveSnapshotsGet, liveSnapshotsPost, MAX_RANGE_SLATES, parseRange, parseSince, type LiveSnapshotsDeps, type SlateRows } from "@/server/live-snapshots-response";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

const TODAY = "2026-12-01";
const SLATES: SlateRows[] = [
  { day: "2026-11-30", finalAt: 2000, rows: [[1000, 250], [2000, 300]] },
  { day: TODAY, finalAt: null, rows: [[3000, -50]] },
];

function harness(signedIn = true) {
  const reads: [string, string, number | null][] = [];
  const ranges: [string, string, string][] = [];
  const deps: LiveSnapshotsDeps = {
    requireSession: async () => {
      if (!signedIn) throw new Error("Not authenticated");
      return { id: "sb-1" };
    },
    currentDayKey: () => TODAY,
    read: async (id, day, since) => {
      reads.push([id, day, since]);
      return [[1000, 250]];
    },
    readRange: async (id, from, to) => {
      ranges.push([id, from, to]);
      return SLATES;
    },
  };
  return { deps, reads, ranges };
}
const get = (q: string) => new Request("http://x/api/live/snapshots?" + q);

async function main() {
  // --- parsing
  check("since: absent -> null, ms -> number, junk -> undefined", [parseSince(null), parseSince("1700000000000"), parseSince("abc"), parseSince("-5")], [null, 1700000000000, undefined, undefined]);
  check("range: 3 slates ending today", parseRange("2026-11-29", TODAY, TODAY), { from: "2026-11-29", to: TODAY });
  check("range: one slate", parseRange(TODAY, TODAY, TODAY), { from: TODAY, to: TODAY });
  check("range: 3 slates in the past", parseRange("2026-11-01", "2026-11-03", TODAY), { from: "2026-11-01", to: "2026-11-03" });
  check("range: 4 slates refused (max " + MAX_RANGE_SLATES + ")", parseRange("2026-11-28", TODAY, TODAY), null);
  check("range: from after to refused", parseRange(TODAY, "2026-11-30", TODAY), null);
  check("range: a slate after today refused", parseRange(TODAY, "2026-12-02", TODAY), null);
  check("range: a date that doesn't exist refused", parseRange("2026-02-28", "2026-02-30", TODAY), null);
  check("range: junk / missing refused", [parseRange("12/01/2026", TODAY, TODAY), parseRange(null, TODAY, TODAY), parseRange(TODAY, null, TODAY)], [null, null, null]);

  // --- GET, today (the default, unchanged)
  {
    const h = harness(false);
    check("GET signed out -> 401, no read", [(await liveSnapshotsGet(get("day=" + TODAY), h.deps)).status, h.reads.length], [401, 0]);
    check("GET range signed out -> 401, no read", [(await liveSnapshotsGet(get("from=" + TODAY + "&to=" + TODAY), h.deps)).status, h.ranges.length], [401, 0]);
  }
  {
    const h = harness();
    const r = await liveSnapshotsGet(get("day=" + TODAY), h.deps);
    check("GET today -> rows, whole slate", [r.status, await r.json(), h.reads], [200, { rows: [[1000, 250]] }, [["sb-1", TODAY, null]]]);
    await liveSnapshotsGet(get("day=" + TODAY + "&since=1500"), h.deps);
    check("GET since -> passed through", h.reads[1], ["sb-1", TODAY, 1500]);
    const past = await liveSnapshotsGet(get("day=2026-11-30"), h.deps);
    check("GET another day -> empty, no read", [await past.json(), h.reads.length], [{ rows: [] }, 2]);
    check("GET without day -> 400", (await liveSnapshotsGet(get(""), h.deps)).status, 400);
    check("GET bad since -> 400", (await liveSnapshotsGet(get("day=" + TODAY + "&since=x"), h.deps)).status, 400);
    check("...the default never reads a range", h.ranges.length, 0);
  }

  // --- GET, a range
  {
    const h = harness();
    const r = await liveSnapshotsGet(get("from=2026-11-29&to=" + TODAY), h.deps);
    check("GET range -> slates, one read as the session user", [r.status, await r.json(), h.ranges], [200, { slates: SLATES }, [["sb-1", "2026-11-29", TODAY]]]);
    check("GET range of 4 slates -> 400, no read", [(await liveSnapshotsGet(get("from=2026-11-28&to=" + TODAY), h.deps)).status, h.ranges.length], [400, 1]);
    check("GET range with only from -> 400", (await liveSnapshotsGet(get("from=" + TODAY), h.deps)).status, 400);
    check("...a range never reads today's rows path", h.reads.length, 0);
  }

  // --- POST is gone
  {
    const r = liveSnapshotsPost();
    check("POST -> 410 Gone", r.status, 410);
    const route = readFileSync(join(__dirname, "..", "app", "api", "live", "snapshots", "route.ts"), "utf8");
    check("the route's POST takes no request and touches no session or database", /export async function POST\(\) \{\s*return liveSnapshotsPost\(\);\s*\}/.test(route), true);
  }

  // --- the SQL
  {
    const sql = readFileSync(join(__dirname, "data", "live-snapshots.ts"), "utf8").replace(/\r\n/g, "\n");
    const code = sql
      .split("\n")
      .filter((l) => !/^\s*\/\//.test(l))
      .join("\n");
    check("no write of any kind", /INSERT|UPDATE|DELETE|\$executeRaw/i.test(code), false);
    check("the today read selects ts, netCents, a live flag and the graded count", /SELECT floor\(extract\(epoch FROM s\.ts\) \* 1000\)::float8 AS t, s\."netCents" AS c,\n\s*\(s\.winning \+ s\.losing \+ s\.tied > 0\)::int AS o, s\.graded AS g\n\s*FROM live_snapshots s/.test(sql), true);
    check("the range read selects day, ts, netCents, a final flag and the live flag only (no bySport)", /AS d, floor\(extract\(epoch FROM s\.ts\) \* 1000\)::float8 AS t, s\."netCents" AS c,\n\s*\(s\.winning \+ s\.losing \+ s\.tied > 0\)::int AS o, \(s\.source = \$\{SNAPSHOT_SOURCE\.final\}\) AS f\n\s*FROM live_snapshots s/.test(sql) && !/bySport|pending/.test(code), true);
    check("the range read is bounded by slateDate on both ends (the (userId, slateDate, ts) index)", /s\."slateDate" >= \$\{fromKey\}::date AND s\."slateDate" <= \$\{toKey\}::date/.test(sql), true);
    check("no users read: the session's Supabase id is joined in SQL", (sql.match(/u\."supabaseId" = \$\{supabaseId\}/g) ?? []).length, 2);
  }

  if (failures > 0) {
    console.log(`\n${failures} failure(s)`);
    process.exit(1);
  }
  console.log("\nALL CHECKS PASSED");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
