// GET / POST /api/live/snapshots without a database: the auth gate, today-only
// reads and writes, body validation, `since` parsing, and source checks that the
// SQL (server/data/live-snapshots.ts) returns nothing from the insert, rate-limits
// it in the statement itself, and reads only two columns.
// Run: npx tsx src/server/live-snapshots-response-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { liveSnapshotsGet, liveSnapshotsPost, parseSince, parseSnapshotWrite, type LiveSnapshotsDeps, type SnapshotWrite } from "@/server/live-snapshots-response";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

const TODAY = "2026-12-01";
const counts = { winning: 3, losing: 2, tied: 0, pending: 10, awaitingGrade: 1, graded: 40 };
const good = { day: TODAY, source: 2, netCents: -1234, counts };

function harness(signedIn = true) {
  const reads: [string, string, number | null][] = [];
  const writes: [string, SnapshotWrite][] = [];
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
    insert: async (id, w) => {
      writes.push([id, w]);
      return 1;
    },
  };
  return { deps, reads, writes };
}
const get = (q: string) => new Request("http://x/api/live/snapshots?" + q);
const post = (body: unknown) => new Request("http://x/api/live/snapshots", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

async function main() {
  // --- validation
  check("a good body parses", parseSnapshotWrite(good), { dayKey: TODAY, source: 2, netCents: -1234, counts });
  check("source 3 accepted", parseSnapshotWrite({ ...good, source: 3 })?.source, 3);
  check("source 1 (the cron's) refused from a client", parseSnapshotWrite({ ...good, source: 1 }), null);
  check("non-integer cents refused", parseSnapshotWrite({ ...good, netCents: 1.5 }), null);
  check("absurd cents refused", parseSnapshotWrite({ ...good, netCents: 1e9 }), null);
  check("negative count refused", parseSnapshotWrite({ ...good, counts: { ...counts, losing: -1 } }), null);
  check("missing count refused", parseSnapshotWrite({ ...good, counts: { ...counts, graded: undefined } }), null);
  check("bad day refused", parseSnapshotWrite({ ...good, day: "12/01/2026" }), null);
  check("since: absent -> null, ms -> number, junk -> undefined", [parseSince(null), parseSince("1700000000000"), parseSince("abc"), parseSince("-5")], [null, 1700000000000, undefined, undefined]);

  // --- GET
  {
    const h = harness(false);
    check("GET signed out -> 401, no read", [(await liveSnapshotsGet(get("day=" + TODAY), h.deps)).status, h.reads.length], [401, 0]);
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
  }

  // --- POST
  {
    const h = harness(false);
    check("POST signed out -> 401, no write", [(await liveSnapshotsPost(post(good), h.deps)).status, h.writes.length], [401, 0]);
  }
  {
    const h = harness();
    const r = await liveSnapshotsPost(post(good), h.deps);
    check("POST today -> 204 with no body, one write as the session user", [r.status, await r.text(), h.writes.length, h.writes[0]?.[0]], [204, "", 1, "sb-1"]);
    check("POST another day -> 204, nothing written", [(await liveSnapshotsPost(post({ ...good, day: "2026-11-30" }), h.deps)).status, h.writes.length], [204, 1]);
    check("POST bad JSON -> 400", (await liveSnapshotsPost(post("{nope"), h.deps)).status, 400);
    check("POST bad body -> 400, nothing written", [(await liveSnapshotsPost(post({ ...good, source: 9 }), h.deps)).status, h.writes.length], [400, 1]);
  }

  // --- the SQL
  {
    const sql = readFileSync(join(__dirname, "data", "live-snapshots.ts"), "utf8");
    const code = sql
      .split(/\r?\n/)
      .filter((l) => !/^\s*\/\//.test(l))
      .join("\n");
    check("no RETURNING in any statement", /RETURNING/i.test(code), false);
    check("the insert is $executeRaw (row count only)", /\$executeRaw`\s*INSERT INTO live_snapshots/.test(sql), true);
    check("the insert carries its own rate limit (WHERE NOT EXISTS)", /AND NOT EXISTS \(/.test(sql), true);
    check("timed gap 300 s (any row), final gap 30 s (final rows)", [/TIMED_GAP_SECONDS = 300/.test(sql), /FINAL_GAP_SECONDS = 30/.test(sql), /s\.source = 3/.test(sql)], [true, true, true]);
    check("the read selects two columns", /SELECT floor\(extract\(epoch FROM s\.ts\) \* 1000\)::float8 AS t, s\."netCents" AS c\n\s*FROM live_snapshots s/.test(sql.replace(/\r\n/g, "\n")), true);
    check("no users read: the session's Supabase id is joined in SQL", (sql.match(/u\."supabaseId" = \$\{supabaseId\}/g) ?? []).length, 2);
    check("ts is stamped by the server, never the client", /\(now\(\) AT TIME ZONE 'UTC'\)::timestamp\(3\)/.test(sql), true);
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
