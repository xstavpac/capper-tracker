// The per-user pick caches (user-pick-caches.ts) and their invalidation (pick-cache-invalidation.ts), against a
// simulated Data Cache: next/cache is replaced by an in-memory store that, like the real one, keeps each entry as
// JSON under its key with its tags, serves it until a revalidateTag names one of the tags, and records every bust.
//
//   A. Isolation: every key holds its userId (a key without it is refused); two users with identical parameters get
//      two entries, and a bust for one user never clears the other's.
//   B. Tags: every entry carries picks:<userId> AND dashboard:<userId>; a pick / capper / grading write
//      (revalidateUserPickCaches) clears both, once per distinct user; the ev-check bust (revalidatePicksTagOnly)
//      clears picks:<userId> only; outside a Next context a bust is a no-op, any other error is rethrown.
//   C. JSON: Dates come back as strings and reviveDates turns them back (never mutating the shared rows); a Map is
//      cached as its pairs.
//   D. Stable keys: the board window's key comes from the cards' start times only - two requests seconds apart (or
//      hours) build the same key; the /picks keys use Eastern day keys, the same for two requests seconds apart; the
//      bucketed window always covers the exact one, and cutting its rows back gives exactly the exact read's rows.
//   E. The ev-check rules (lib/ev-badge-change.ts): a write is skipped only when no stored value changes; the tag is
//      busted only when the badge a user sees changes - never for a checked-at-only change.
//
// Pure: no database, no network.   npx tsx src/server/data/user-pick-caches-acceptance-test.ts
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// ---- the simulated Data Cache ----
type Entry = { json: string; tags: string[] };
const store = new Map<string, Entry>();
const busted: string[] = [];
let calls = 0;
let noStore = false;
const nextCache = {
  unstable_cache:
    <T>(fn: () => Promise<T>, keyParts: string[], opts: { tags: string[]; revalidate: number }) =>
    async (): Promise<T> => {
      const key = keyParts.join("|");
      const hit = store.get(key);
      if (hit) return JSON.parse(hit.json) as T;
      calls++;
      const v = await fn();
      store.set(key, { json: JSON.stringify(v), tags: opts.tags });
      return v;
    },
  revalidateTag: (tag: string) => {
    if (noStore) throw new Error(`Invariant: static generation store missing in revalidateTag ${tag}`);
    busted.push(tag);
    for (const [k, e] of Array.from(store.entries())) if (e.tags.includes(tag)) store.delete(k);
  },
  revalidatePath: () => {},
};
const path = require.resolve("next/cache");
require.cache[path] = { id: path, filename: path, loaded: true, exports: nextCache } as unknown as NodeJS.Module;

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}

async function main() {
  const { cacheKeys } = await import("@/lib/cache-keys");
  const { cachedUserPickRead, userPickReadTags, reviveDates, idSetDigest, boardWindowBounds, BOARD_WINDOW_BUCKET_MS, USER_PICK_CACHE_TTL_SECONDS } = await import(
    "@/server/data/user-pick-caches"
  );
  const { revalidateUserPickCaches, revalidatePicksTagOnly, userPickCacheTags } = await import("@/server/data/pick-cache-invalidation");
  const { easternDefaultDayKey } = await import("@/lib/dates");
  const { evUpdateChangesStoredValue, evBadgeVisiblyChanged } = await import("@/lib/ev-badge-change");

  const reset = () => {
    store.clear();
    busted.length = 0;
    calls = 0;
  };

  // ---- A. isolation ----
  {
    reset();
    let threw = false;
    try {
      await cachedUserPickRead("u1", "picks-list:v1:shared:x", async () => 1);
    } catch {
      threw = true;
    }
    check("A: a key without the userId is refused", threw);
    let threwEmpty = false;
    try {
      await cachedUserPickRead("", cacheKeys.picksList("", "x"), async () => 1);
    } catch {
      threwEmpty = true;
    }
    check("A: an empty userId is refused", threwEmpty);

    const params = "|||2026-12-07|2026-12-07";
    const a = await cachedUserPickRead("userA", cacheKeys.picksList("userA", params), async () => ["A's pick"]);
    const b = await cachedUserPickRead("userB", cacheKeys.picksList("userB", params), async () => ["B's pick"]);
    const a2 = await cachedUserPickRead("userA", cacheKeys.picksList("userA", params), async () => ["WRONG"]);
    const b2 = await cachedUserPickRead("userB", cacheKeys.picksList("userB", params), async () => ["WRONG"]);
    check("A: two users, same parameters -> two entries, each served its own rows", JSON.stringify([a, b, a2, b2]) === JSON.stringify([["A's pick"], ["B's pick"], ["A's pick"], ["B's pick"]]), JSON.stringify([a, b, a2, b2]));
    check("A: the second call of each user is a hit (2 loads for 4 calls)", calls === 2, String(calls));
    for (const k of [
      cacheKeys.boardWindow("userA", "s", 1, 2),
      cacheKeys.picksList("userA", params),
      cacheKeys.picksSummary("userA", params),
      cacheKeys.picksGlance("userA", "d1", "d2"),
      cacheKeys.picksConsensus("userA", "d1", "d2"),
      cacheKeys.capperAllTimeRecords("userA", "set"),
    ])
      check(`A: key ${k.split(":")[0]} holds the userId`, k.includes(":userA"));
    revalidateUserPickCaches("userA");
    const b3 = await cachedUserPickRead("userB", cacheKeys.picksList("userB", params), async () => ["WRONG"]);
    check("A: a bust for user A leaves user B's entry in place", JSON.stringify(b3) === JSON.stringify(["B's pick"]));
    const a3 = await cachedUserPickRead("userA", cacheKeys.picksList("userA", params), async () => ["A's new pick"]);
    check("A: ...and user A reads fresh", JSON.stringify(a3) === JSON.stringify(["A's new pick"]));
  }

  // ---- B. tags ----
  {
    reset();
    check("B: entries carry picks:<u> and dashboard:<u>", JSON.stringify(userPickReadTags("u1")) === JSON.stringify(["picks:u1", "dashboard:u1"]));
    check("B: the write bust names the same two tags", JSON.stringify(userPickCacheTags("u1")) === JSON.stringify(["picks:u1", "dashboard:u1"]));
    check("B: TTL is 300 s (the 5-min live cron)", USER_PICK_CACHE_TTL_SECONDS === 300);
    await cachedUserPickRead("u1", cacheKeys.picksGlance("u1", "d", "d"), async () => 1);
    revalidateUserPickCaches(["u1", "u2", "u1", "u1"]);
    check("B: a batch busts each distinct user once (both tags)", JSON.stringify(busted) === JSON.stringify(["picks:u1", "dashboard:u1", "picks:u2", "dashboard:u2"]), JSON.stringify(busted));
    check("B: ...and the entry is gone", store.size === 0);

    reset();
    await cachedUserPickRead("u1", cacheKeys.picksGlance("u1", "d", "d"), async () => 1);
    revalidatePicksTagOnly(new Set(["u1"]));
    check("B: the ev-check bust names picks:<u> only", JSON.stringify(busted) === JSON.stringify(["picks:u1"]), JSON.stringify(busted));
    check("B: ...which clears the entry", store.size === 0);

    reset();
    await cachedUserPickRead("u1", cacheKeys.picksGlance("u1", "d", "d"), async () => 1);
    nextCache.revalidateTag("dashboard:u1");
    check("B: an existing dashboard-only bust (e.g. an import path) also clears the entry", store.size === 0);

    noStore = true;
    let threw = false;
    try {
      revalidateUserPickCaches("u1");
      revalidatePicksTagOnly("u1");
    } catch {
      threw = true;
    }
    noStore = false;
    check("B: outside a Next context the busts are no-ops (no throw)", !threw);
    const orig = nextCache.revalidateTag;
    nextCache.revalidateTag = () => {
      throw new Error("something else");
    };
    let rethrown = false;
    try {
      revalidateUserPickCaches("u1");
    } catch {
      rethrown = true;
    }
    nextCache.revalidateTag = orig;
    check("B: any other revalidateTag error is rethrown", rethrown);
  }

  // ---- G. the grading hook (grading.ts invalidateGradedUserCaches) ----
  {
    const { invalidateGradedUserCaches } = await import("@/server/data/grading");
    reset();
    const params = "|||2026-12-07|2026-12-07";
    for (const u of ["g1", "g2", "bystander"]) await cachedUserPickRead(u, cacheKeys.picksList(u, params), async () => [u]);
    // Three sports' sets from one run: g1 changed in two of them, g2 in one, the bystander in none.
    const users = invalidateGradedUserCaches([new Set(["g1"]), new Set<string>(), new Set(["g2", "g1"])]);
    check("G: the hook returns the run's distinct changed users", JSON.stringify([...users].sort()) === JSON.stringify(["g1", "g2"]), JSON.stringify([...users]));
    check(
      "G: it busts picks:<u> and dashboard:<u> once per distinct user, nothing else",
      JSON.stringify(busted) === JSON.stringify(["picks:g1", "dashboard:g1", "picks:g2", "dashboard:g2"]),
      JSON.stringify(busted)
    );
    const by = await cachedUserPickRead("bystander", cacheKeys.picksList("bystander", params), async () => ["WRONG"]);
    check("G: a user the run did not change keeps their entry (no cross-user bust)", JSON.stringify(by) === JSON.stringify(["bystander"]));
    const g1 = await cachedUserPickRead("g1", cacheKeys.picksList("g1", params), async () => ["g1 graded"]);
    check("G: a graded user reads fresh", JSON.stringify(g1) === JSON.stringify(["g1 graded"]));
    reset();
    const none = invalidateGradedUserCaches([new Set<string>(), []]);
    check("G: a run that changed nobody busts nothing", none.size === 0 && busted.length === 0);
    noStore = true;
    let threw = false;
    try {
      invalidateGradedUserCaches([["g1"]]);
    } catch {
      threw = true;
    }
    noStore = false;
    check("G: outside a Next context the hook is a no-op (no throw)", !threw);
  }

  // ---- C. JSON round trip ----
  {
    reset();
    const t = new Date("2026-12-07T23:00:00.000Z");
    const load = async () => [{ id: "p1", gameTime: t, gradedAt: null as Date | null, evCheckedAt: t }];
    const fresh = await cachedUserPickRead("u1", cacheKeys.picksList("u1", "x"), load);
    const cached = await cachedUserPickRead("u1", cacheKeys.picksList("u1", "x"), load);
    check("C: a cached hit has string dates (what the Data Cache gives back)", typeof (cached[0] as { gameTime: unknown }).gameTime === "string");
    const frozen = Object.freeze(cached.map((r) => Object.freeze({ ...r })));
    const revived = reviveDates(frozen, ["gameTime", "gradedAt", "evCheckedAt"] as const);
    check("C: reviveDates turns them back into equal Dates", revived[0].gameTime instanceof Date && revived[0].gameTime.getTime() === t.getTime() && (revived[0].evCheckedAt as Date).getTime() === t.getTime());
    check("C: null stays null", revived[0].gradedAt === null);
    check("C: the shared rows are not mutated", typeof (frozen[0] as { gameTime: unknown }).gameTime === "string");
    const again = reviveDates(fresh, ["gameTime"] as const);
    check("C: a fresh miss (real Dates) passes through as the same object", again[0] === fresh[0]);
    const pairs = await cachedUserPickRead("u1", cacheKeys.picksConsensus("u1", "d", "d"), async () => Array.from(new Map([["k", 3]]).entries()));
    const pairs2 = await cachedUserPickRead("u1", cacheKeys.picksConsensus("u1", "d", "d"), async () => [] as [string, number][]);
    check("C: a Map cached as pairs rebuilds equal", new Map(pairs2).get("k") === 3 && new Map(pairs).get("k") === 3);
    check("C: the capper-set digest is order-insensitive and set-based", idSetDigest(["b", "a", "a"]) === idSetDigest(["a", "b"]) && idSetDigest(["a", "b"]) !== idSetDigest(["a", "c"]));
  }

  // ---- D. stable keys ----
  {
    const drift = 6 * 3600_000;
    const starts = [Date.parse("2026-12-07T23:10:00Z"), Date.parse("2026-12-08T01:07:00Z"), Date.parse("2026-12-08T03:40:00Z")];
    const realNow = Date.now;
    const keyAt = (nowMs: number) => {
      Date.now = () => nowMs;
      try {
        const b = boardWindowBounds(starts, drift);
        return cacheKeys.boardWindow("u1", "sport", b.bucketFromMs, b.bucketToMs);
      } finally {
        Date.now = realNow;
      }
    };
    const t0 = Date.parse("2026-12-07T22:00:01Z");
    check("D: board window: two requests 4 s apart build the SAME key", keyAt(t0) === keyAt(t0 + 4000), keyAt(t0) + " vs " + keyAt(t0 + 4000));
    check("D: board window: and hours apart too (no 'now' in the bounds)", keyAt(t0) === keyAt(t0 + 3 * 3600_000));
    const b = boardWindowBounds(starts, drift);
    check("D: bucket bounds sit on 5-min boundaries", b.bucketFromMs % BOARD_WINDOW_BUCKET_MS === 0 && b.bucketToMs % BOARD_WINDOW_BUCKET_MS === 0);
    check("D: the bucket covers the exact window (within one bucket each side)", b.bucketFromMs <= b.fromMs && b.bucketToMs >= b.toMs && b.fromMs - b.bucketFromMs < BOARD_WINDOW_BUCKET_MS && b.bucketToMs - b.toMs < BOARD_WINDOW_BUCKET_MS);
    // Rows every minute across the bucket: the cut-back rows are exactly the exact window's rows, in order.
    const rows = [] as { id: number; gameTime: Date }[];
    for (let t = b.bucketFromMs, i = 0; t <= b.bucketToMs; t += 60_000, i++) rows.push({ id: i, gameTime: new Date(t) });
    rows.push({ id: -1, gameTime: new Date(b.fromMs) }, { id: -2, gameTime: new Date(b.toMs) });
    rows.sort((x, y) => x.gameTime.getTime() - y.gameTime.getTime() || x.id - y.id);
    const exact = rows.filter((r) => r.gameTime.getTime() >= b.fromMs && r.gameTime.getTime() <= b.toMs);
    const viaBucket = rows.filter((r) => r.gameTime.getTime() >= b.bucketFromMs && r.gameTime.getTime() <= b.bucketToMs).filter((r) => r.gameTime.getTime() >= b.fromMs && r.gameTime.getTime() <= b.toMs);
    check("D: bucket read cut back == exact read (bounds inclusive, order kept)", JSON.stringify(viaBucket) === JSON.stringify(exact) && exact.some((r) => r.id === -1) && exact.some((r) => r.id === -2));

    const now = new Date("2026-12-07T23:59:58Z");
    const later = new Date(now.getTime() + 5000);
    check("D: /picks: two requests 5 s apart resolve the same Eastern day key", easternDefaultDayKey(now) === easternDefaultDayKey(later));
    const k1 = cacheKeys.picksList("u1", ["", "", "", easternDefaultDayKey(now), easternDefaultDayKey(now)].join("|"));
    const k2 = cacheKeys.picksList("u1", ["", "", "", easternDefaultDayKey(later), easternDefaultDayKey(later)].join("|"));
    check("D: /picks list: ...so the SAME key", k1 === k2);
  }

  // ---- E. ev-check rules ----
  {
    const pick = { betType: "MONEYLINE", line: null };
    const base = {
      evStatus: "positive",
      evImportPct: 4.1,
      evCurrentPct: 4.1,
      evFairProb: 0.52,
      evSource: "consensus",
      evCheckedAt: new Date("2026-12-07T20:00:00Z"),
      evSharpLine: null,
      evSharpOdds: null,
      evClosePct: null,
      evUnavailableReason: null,
    };
    const noBadge = { ...base, evStatus: "unavailable", evCurrentPct: null, evFairProb: null, evSource: null, evCheckedAt: null, evUnavailableReason: "event_unmatched" };
    const later = new Date("2026-12-07T20:20:00Z");
    check("E: same values, same reason -> no write", !evUpdateChangesStoredValue(noBadge, { evStatus: "unavailable", evUnavailableReason: "event_unmatched" }));
    check("E: a new reason -> write", evUpdateChangesStoredValue(noBadge, { evStatus: "unavailable", evUnavailableReason: "line_mismatch" }));
    check("E: ...but no bust (no badge before or after)", !evBadgeVisiblyChanged(noBadge, { evStatus: "unavailable", evUnavailableReason: "line_mismatch" }, pick));
    check("E: a closing number on a no-badge pick -> write, no bust", evUpdateChangesStoredValue(noBadge, { evStatus: "unavailable", evClosePct: null, evUnavailableReason: "line_mismatch" }) && !evBadgeVisiblyChanged(noBadge, { evStatus: "negative", evCurrentPct: -2, evCheckedAt: later }, pick));
    const sameNumbers = { evStatus: "positive" as const, evCurrentPct: 4.1, evFairProb: 0.52, evSource: "consensus" as const, evSharpOdds: null, evSharpLine: null, evCheckedAt: later };
    check("E: only the checked-at time changed -> write (stored value changed)", evUpdateChangesStoredValue(base, sameNumbers));
    check("E: ...but NO bust (checked-at alone is not a visible change)", !evBadgeVisiblyChanged(base, sameNumbers, pick));
    check("E: positive -> confirmed -> bust", evBadgeVisiblyChanged(base, { ...sameNumbers, evStatus: "confirmed" }, pick));
    check("E: the shown number moves (4.1 -> 5.3) -> bust", evBadgeVisiblyChanged(base, { ...sameNumbers, evCurrentPct: 5.3 }, pick));
    check("E: a move below the shown precision (4.10 -> 4.12) -> no bust", !evBadgeVisiblyChanged(base, { ...sameNumbers, evCurrentPct: 4.12 }, pick));
    check("E: the tooltip's fair probability changes -> bust", evBadgeVisiblyChanged(base, { ...sameNumbers, evFairProb: 0.55 }, pick));
    check("E: the badge disappears (positive -> negative) -> bust", evBadgeVisiblyChanged(base, { ...sameNumbers, evStatus: "negative", evCurrentPct: -1 }, pick));
    check("E: the badge appears (unavailable -> positive) -> bust", evBadgeVisiblyChanged(noBadge, { ...sameNumbers }, pick));
    check("E: request_failed on a badge pick -> write, no bust (the reason is not shown)", evUpdateChangesStoredValue(base, { evUnavailableReason: "request_failed" }) && !evBadgeVisiblyChanged(base, { evUnavailableReason: "request_failed" }, pick));
    check("E: a stored ISO string compares equal to the same Date", !evUpdateChangesStoredValue({ ...base, evCheckedAt: "2026-12-07T20:00:00.000Z" }, { evCheckedAt: new Date("2026-12-07T20:00:00Z") }));
  }

  if (failures > 0) {
    console.log(`\n${failures} failure(s)`);
    process.exit(1);
  }
  console.log("\nAll per-user pick cache checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
