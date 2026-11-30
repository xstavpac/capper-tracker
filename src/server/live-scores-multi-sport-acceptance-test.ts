// GET /api/live/scores?sports=: several leagues in one request, each read from
// the same per-sport cache entry ?sport= uses ("live-scores:<sport>", no new
// key and no extra upstream fetch), bad input rejected, ?sport= unchanged, and
// the client fetcher for it. fetch is mocked; no network, no database, no
// Supabase (the session check is a stub - live-scores-response-acceptance-test
// covers it).
// Run: npx tsx src/server/live-scores-multi-sport-acceptance-test.ts
// Exits non-zero if any assertion fails.
import { getClientScoresForSport, LIVE_SPORTS } from "@/server/data/odds";
import { cacheKeys } from "@/lib/cache-keys";
import { liveScoresResponse, parseSportsParam } from "@/server/live-scores-response";
import { fetchLiveScores, fetchMultiSportLiveScores } from "@/components/live/use-live-scores";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const url = (q: string) => new Request("http://localhost/api/live/scores" + q);

const ESPN = (path: string) => ({
  events: [
    {
      id: path,
      date: new Date(Date.now() - 3600000).toISOString(),
      status: { period: 2, displayClock: "4:00", type: { state: "in", name: "STATUS_IN_PROGRESS", completed: false } },
      competitions: [
        {
          competitors: [
            { homeAway: "home", team: { displayName: "Home " + path }, score: "10", linescores: [{ value: 10 }] },
            { homeAway: "away", team: { displayName: "Away " + path }, score: "7", linescores: [{ value: 7 }] },
          ],
        },
      ],
    },
  ],
});

async function main() {
  const realFetch = globalThis.fetch;
  const upstream: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const target = String(input);
    upstream.push(target);
    const body = target.includes("statsapi.mlb.com") ? { dates: [] } : ESPN(target.split("/sports/")[1].split("/scoreboard")[0]);
    return { ok: true, json: async () => body } as Response;
  }) as typeof fetch;

  try {
    const asked: string[] = [];
    const deps = {
      requireSession: async () => ({ id: "u" }),
      getScores: async (key: string) => {
        asked.push(key);
        return getClientScoresForSport(key);
      },
      sports: LIVE_SPORTS,
    };

    check("the cache key per sport is unchanged", cacheKeys.liveScores("basketball_nba"), "live-scores:basketball_nba");

    // ---- one fetch per sport, shared with ?sport= ----
    const single = await liveScoresResponse(url("?sport=basketball_nba"), deps);
    const singleBody = await single.json();
    check("?sport= keeps the { scores } body", [single.status, Object.keys(singleBody), singleBody.scores.length], [200, ["scores"], 1]);
    const afterSingle = upstream.length;
    check("?sport= read ESPN's three dates", afterSingle, 3);

    const multi = await liveScoresResponse(url("?sports=basketball_nba,baseball_mlb"), deps);
    const multiBody = await multi.json();
    check("?sports= returns scores keyed by sport", [multi.status, Object.keys(multiBody), Object.keys(multiBody.scoresBySport).sort()], [200, ["scoresBySport"], ["baseball_mlb", "basketball_nba"]]);
    check("a sport already read comes from the same cache entry (rows identical, same fetchedAt)", multiBody.scoresBySport.basketball_nba, singleBody.scores);
    check("only the sport not cached yet went upstream", upstream.slice(afterSingle).map((u) => u.includes("statsapi.mlb.com")), [true]);

    const settled = upstream.length;
    await liveScoresResponse(url("?sports=basketball_nba,baseball_mlb"), deps);
    await liveScoresResponse(url("?sport=baseball_mlb"), deps);
    check("repeat reads of either form inside the TTL add no upstream fetch", upstream.length, settled);
    check("each form asks the one per-sport reader", asked, ["basketball_nba", "basketball_nba", "baseball_mlb", "basketball_nba", "baseball_mlb", "baseball_mlb"]);
    check("client rows carry segments and fetchedAt", [multiBody.scoresBySport.basketball_nba[0].segments, typeof multiBody.scoresBySport.basketball_nba[0].fetchedAt], [[{ home: 10, away: 7 }], "string"]);

    // ---- input ----
    const keys = LIVE_SPORTS.map((s) => s.key);
    check("league labels are accepted", parseSportsParam("NBA,NHL", LIVE_SPORTS), ["basketball_nba", "icehockey_nhl"]);
    check("labels, keys and repeats resolve to distinct keys", parseSportsParam("NBA,basketball_nba, MLB", LIVE_SPORTS), ["basketball_nba", "baseball_mlb"]);
    check("every known league at once is allowed", parseSportsParam(keys.join(","), LIVE_SPORTS), keys);
    check("one more entry than there are leagues is not", parseSportsParam([...keys, keys[0]].join(","), LIVE_SPORTS), null);

    const before = upstream.length;
    const askedBefore = asked.length;
    const rejected: [string, string][] = [
      ["empty", "?sports="],
      ["unknown sport", "?sports=basketball_nba,soccer_epl"],
      ["unmodelled key", "?sports=americanfootball_cfl"],
      ["blank entry", "?sports=basketball_nba,"],
      ["wrong case", "?sports=nba"],
      ["prototype name", "?sports=__proto__"],
      ["too many", "?sports=" + [...keys, "baseball_mlb"].join(",")],
      ["both forms", "?sport=baseball_mlb&sports=basketball_nba"],
    ];
    for (const [label, q] of rejected) {
      const res = await liveScoresResponse(url(q), deps);
      check("400 for " + label, [res.status, typeof (await res.json()).error], [400, "string"]);
    }
    check("rejected input reads no scores", [upstream.length, asked.length], [before, askedBefore]);

    const denied = await liveScoresResponse(url("?sports=basketball_nba"), {
      ...deps,
      requireSession: async () => {
        throw new Error("no");
      },
    });
    check("?sports= needs a session too", [denied.status, asked.length], [401, askedBefore]);

    // ---- a failing sport ----
    const origError = console.error;
    console.error = () => {};
    const partial = await liveScoresResponse(url("?sports=NBA,NHL"), {
      ...deps,
      getScores: async (key: string) => {
        if (key === "icehockey_nhl") throw new Error("feed down");
        return [];
      },
    });
    check("one failed sport is left out, the rest answer", [partial.status, await partial.json()], [200, { scoresBySport: { basketball_nba: [] } }]);
    const allFailed = await liveScoresResponse(url("?sports=NBA,NHL"), {
      ...deps,
      getScores: async () => {
        throw new Error("feed down");
      },
    }).then(
      () => "answered",
      (e: Error) => e.message
    );
    check("every sport failing fails the request (a poll then backs off)", allFailed, "feed down");
    console.error = origError;

    // ---- client fetchers ----
    const seen: { url: string; cache: unknown }[] = [];
    let reply: { ok: boolean; body: unknown } = { ok: true, body: { scoresBySport: { basketball_nba: [] } } };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), cache: init?.cache });
      return { ok: reply.ok, status: reply.ok ? 200 : 500, json: async () => reply.body } as Response;
    }) as typeof fetch;
    const signal = new AbortController().signal;
    check("multi fetcher returns the map", await fetchMultiSportLiveScores(["basketball_nba", "icehockey_nhl"], signal), { basketball_nba: [] });
    check("...from one no-store request", seen, [{ url: "/api/live/scores?sports=basketball_nba,icehockey_nhl", cache: "no-store" }]);
    const throws = (p: Promise<unknown>) => p.then(() => false, () => true);
    for (const [label, bad] of [
      ["a non-2xx", { ok: false, body: {} }],
      ["a missing map", { ok: true, body: { scores: [] } }],
      ["an array", { ok: true, body: { scoresBySport: [] } }],
      ["a non-array sport", { ok: true, body: { scoresBySport: { basketball_nba: null } } }],
    ] as const) {
      reply = bad;
      check("multi fetcher throws on " + label, await throws(fetchMultiSportLiveScores(["basketball_nba"], signal)), true);
    }
    reply = { ok: true, body: { scores: [] } };
    seen.length = 0;
    await fetchLiveScores("baseball_mlb", signal);
    check("the Live tab's fetcher is unchanged", seen, [{ url: "/api/live/scores?sport=baseball_mlb", cache: "no-store" }]);
  } finally {
    globalThis.fetch = realFetch;
  }

  if (failures > 0) {
    console.log(`\n${failures} assertion(s) failed`);
    process.exit(1);
  }
  console.log("\nAll multi-sport score checks passed");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
