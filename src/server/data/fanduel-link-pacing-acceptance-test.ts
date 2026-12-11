// Send to FanDuel's Odds API pacing (server/data/fanduel-link.ts). The Odds API turns away requests that come too
// often (429 EXCEEDED_FREQ_LIMIT); a 30-game send on Dec 10 started ~30 calls inside about a second and drew 429s on
// its alternate-lines calls and again on their retries. Checked here, on a shrunk window so it runs fast:
//   - no more than maxStartsPerWindow calls start in any rolling rateWindowMs, the events listing included;
//   - a 429 pauses every call on the instance (not only its own retry) for at least rateLimitBackoffMs;
//   - a 429's Retry-After, when longer, is waited out;
//   - a call still rate limited after its retry leaves its legs saying the feed is busy, with no third call;
//   - a 429 whose wait would run past the send's deadline is not retried.
// Upstream is a stubbed fetch; no DB. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/fanduel-link-pacing-acceptance-test.ts
export {};
process.env.ODDS_API_KEY = "test-key";
// Never write the usage-log rows this exercises to a real database.
delete process.env.DATABASE_URL;

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : ` -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`);
  if (!pass) failures++;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const good = () => json({ bookmakers: [{ key: "fanduel", markets: [{ key: "h2h", outcomes: [] }] }] });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Call = { at: number; url: string; status?: number };
let calls: Call[] = [];
let script: (url: string) => Response | Promise<Response> = () => good();
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const call: Call = { at: Date.now(), url: String(input) };
  calls.push(call);
  const res = await script(call.url);
  call.status = res.status;
  return res;
}) as typeof fetch;
console.log = ((orig) => (...a: unknown[]) => {
  const line = a.map(String).join(" ");
  if (/^(PASS|FAIL|all checks|\d+ check)/.test(line)) orig(line);
})(console.log);
console.warn = () => {};
console.error = () => {};

const WINDOW = 200;
const MAX = 3;
const BACKOFF = 150;
// Timers can fire a hair early against Date.now on some machines; a couple of ms is not a burst.
const SLACK = 5;

async function main() {
  const { oddsApiDeps, fanDuelFetchTuning } = await import("@/server/data/fanduel-link");
  const { buildFanDuelLink } = await import("@/lib/parlay/fanduel-link");
  const original = { ...fanDuelFetchTuning };
  try {
    fanDuelFetchTuning.rateWindowMs = WINDOW;
    fanDuelFetchTuning.maxStartsPerWindow = MAX;
    fanDuelFetchTuning.rateLimitBackoffMs = BACKOFF;
    fanDuelFetchTuning.retryDelayMs = 0;
    const now = new Date("2026-12-10T23:00:00Z");
    let id = 0;
    // Lets any pause and every reserved start from the last case run out, so cases don't share a window.
    const settle = () => sleep(WINDOW * 2 + 300);

    // ---- a 12-event send: paced ----
    calls = [];
    script = async () => {
      await sleep(2);
      return good();
    };
    const deps = oddsApiDeps(now);
    const all = await Promise.all(Array.from({ length: 12 }, () => deps.getEventMarkets("basketball_nba", "p" + ++id, ["h2h"])));
    check("12 events: every one answered, 12 calls", [all.every((m) => m?.length === 1), calls.length], [true, 12]);
    const starts = calls.map((c) => c.at).sort((a, b) => a - b);
    const tightest = Math.min(...starts.slice(MAX).map((t, i) => t - starts[i]));
    check(`...never more than ${MAX} started in any ${WINDOW} ms`, tightest >= WINDOW - SLACK, true);
    check("...and the send is not held longer than the pacing needs", starts[starts.length - 1] - starts[0] < WINDOW * 4 + 100, true);

    // ---- the events listing counts toward the same window ----
    await settle();
    calls = [];
    script = (url) => (url.includes("/events?") ? json([{ id: "x", home_team: "A", away_team: "B", commence_time: now.toISOString() }]) : good());
    const d2 = oddsApiDeps(now);
    await Promise.all([
      d2.getEvents("icehockey_nhl"),
      ...Array.from({ length: MAX }, () => d2.getEventMarkets("icehockey_nhl", "q" + ++id, ["h2h"])),
    ]);
    const s2 = calls.map((c) => c.at).sort((a, b) => a - b);
    check(`listing + ${MAX} event calls: the ${MAX + 1}th start waits for the window`, s2[MAX] - s2[0] >= WINDOW - SLACK, true);

    // ---- a 429 pauses every call on the instance ----
    await settle();
    calls = [];
    const hot = "r" + ++id;
    let saw429At = 0;
    script = (url) => {
      if (url.includes("/" + hot + "/") && saw429At === 0) {
        saw429At = Date.now();
        return json({ message: "Requests are too frequent", error_code: "EXCEEDED_FREQ_LIMIT" }, 429);
      }
      return good();
    };
    const d3 = oddsApiDeps(now);
    const first = d3.getEventMarkets("basketball_nba", hot, ["h2h"]);
    await sleep(20);
    const others = Array.from({ length: 2 }, () => d3.getEventMarkets("basketball_nba", "r" + ++id, ["h2h"]));
    const [hotAnswer, ...otherAnswers] = await Promise.all([first, ...others]);
    const after429 = calls.filter((c) => c.at > saw429At);
    check("429 then retry: the call recovers, every other call answered", [hotAnswer?.length, otherAnswers.every((m) => m?.length === 1)], [1, true]);
    check(`...no call at all started inside the ${BACKOFF} ms after the 429`, after429.every((c) => c.at - saw429At >= BACKOFF - SLACK), true);
    check("...the rate-limited call was asked exactly twice", calls.filter((c) => c.url.includes("/" + hot + "/")).length, 2);

    // ---- Retry-After, when longer than the floor, is waited out ----
    await settle();
    calls = [];
    const slow = "s" + ++id;
    let asked = false;
    script = () => {
      if (!asked) {
        asked = true;
        return json({}, 429, { "retry-after": "1" });
      }
      return good();
    };
    const retried = await oddsApiDeps(now).getEventMarkets("basketball_nba", slow, ["h2h"]);
    check("Retry-After: 1 -> recovers, with the retry at least a second later", [retried?.length, calls.length === 2 && calls[1].at - calls[0].at >= 1000 - SLACK], [1, true]);

    // ---- still rate limited after the retry: the leg says busy ----
    await settle();
    calls = [];
    const HOME = "Boston Celtics";
    const AWAY = "New York Knicks";
    // A fresh "now" far from the cases above, so the 5-minute listing cache holds nothing for this league yet.
    const sendNow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const start = new Date(sendNow.getTime() + 60 * 60 * 1000).toISOString();
    const busyEvent = "b" + ++id;
    script = (url) => (url.includes("/events?") ? json([{ id: busyEvent, home_team: HOME, away_team: AWAY, commence_time: start }]) : json({}, 429));
    const leg = {
      pickId: "p1",
      sportKey: "basketball_nba",
      leagueName: "NBA",
      betType: "MONEYLINE",
      period: "FULL_GAME",
      betDetail: HOME + " ML",
      pickedSide: "HOME",
      line: null,
      homeTeam: HOME,
      awayTeam: AWAY,
      gameTime: start,
      odds: -150,
      oddsSource: "STATED",
      onBoard: true,
    } as unknown as import("@/lib/parlay/fanduel-link").FanDuelLegInput;
    const r = await buildFanDuelLink([leg], oddsApiDeps(sendNow));
    const oddsCalls = calls.filter((c) => c.url.includes("/odds?")).length;
    check("429 twice: the leg is an error that says the feed is busy, no link", [r.legs[0].status, /busy/.test(r.legs[0].reason ?? ""), r.url], ["error", true, null]);
    check("...after the call and its one retry, not a third", oddsCalls, 2);

    // ---- a 429 with no time left before the deadline is not retried ----
    await settle();
    calls = [];
    fanDuelFetchTuning.deadlineMs = BACKOFF - 50;
    script = () => json({}, 429);
    const d6 = oddsApiDeps(now);
    const late = "l" + ++id;
    const answer = await d6.getEventMarkets("basketball_nba", late, ["h2h"]);
    check("429 with the deadline nearer than the back-off: null, one call, marked rate limited", [answer, calls.length, d6.rateLimited?.("basketball_nba", late)], [null, 1, true]);
    fanDuelFetchTuning.deadlineMs = original.deadlineMs;
  } finally {
    Object.assign(fanDuelFetchTuning, original);
  }

  if (failures > 0) {
    console.log(failures + " check(s) failed");
    process.exit(1);
  }
  console.log("all checks passed");
  process.exit(0);
}
main();
