// The /live board's score poll (use-live-scores.ts) runs only while something is live or about to start: the
// plan rules (boardPollPlan), then the real hook on a virtual clock through an evening - games live, then final,
// a quiet night, a focus refresh (throttled), the wake 30 minutes before the next start, and a delayed start.
// Before this change the board asked every 25 s all night. Run: npx tsx src/components/live/board-poll-idle-acceptance-test.ts
import { JSDOM } from "jsdom";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  const pass = a === e;
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  got ${a}, expected ${e}`}`);
  if (!pass) failures++;
}

// ---- virtual clock (timer ids far from jsdom's own numeric ids) ----
const RealDate = Date;
const T0 = RealDate.parse("2026-12-02T01:00:00Z"); // 7 PM CT
let vnow = T0;
type Timer = { id: number; at: number; fn: () => void; every: number | null };
let timers: Timer[] = [];
let seq = 1_000_000;
class VDate extends RealDate {
  constructor(...a: unknown[]) {
    if (a.length === 0) super(vnow);
    else super(...(a as [number]));
  }
  static now() {
    return vnow;
  }
}
const g = globalThis as Record<string, unknown>;
g.Date = VDate;
g.setTimeout = (fn: () => void, ms = 0) => {
  timers.push({ id: seq, at: vnow + Math.max(0, ms), fn, every: null });
  return seq++;
};
g.setInterval = (fn: () => void, ms = 0) => {
  timers.push({ id: seq, at: vnow + Math.max(1, ms), fn, every: Math.max(1, ms) });
  return seq++;
};
g.clearTimeout = g.clearInterval = (id: unknown) => {
  timers = timers.filter((t) => t.id !== id);
};
const flush = () => new Promise<void>((r) => setImmediate(r));

const H = 3600_000;
const MIN = 60_000;
type Status = "preview" | "live" | "final" | "postponed" | "cancelled";
const game = (id: string, status: Status, startOffsetMs: number) => ({
  id,
  homeTeam: "Home " + id,
  awayTeam: "Away " + id,
  status,
  scores: null,
  commenceTime: new RealDate(T0 + startOffsetMs).toISOString(),
  inningHalf: null,
  inningOrdinal: null,
  innings: null,
});

async function main() {
  const { boardPollPlan, BOARD_PREGAME_MS, DELAYED_START_GRACE_MS, LIVE_POLL_INTERVAL_MS } = await import("./use-live-scores");

  // ---- the rules ----
  check("a live game: poll", boardPollPlan([game("a", "live", -H)], T0), { active: true, wakeAt: null });
  check("only finals: no poll, no wake", boardPollPlan([game("a", "final", -3 * H), game("b", "final", -2 * H)], T0), { active: false, wakeAt: null });
  check("postponed / cancelled never keep it on", boardPollPlan([game("a", "postponed", -H), game("b", "cancelled", 10 * MIN)], T0), { active: false, wakeAt: null });
  check("a game starting in 20 min: poll", boardPollPlan([game("a", "preview", 20 * MIN)], T0).active, true);
  check("next start in 3 h: idle, wake 30 min before it", boardPollPlan([game("a", "final", -3 * H), game("b", "preview", 3 * H)], T0), { active: false, wakeAt: T0 + 3 * H - BOARD_PREGAME_MS });
  check("the earliest upcoming start sets the wake", boardPollPlan([game("b", "preview", 5 * H), game("c", "preview", 2 * H)], T0).wakeAt, T0 + 2 * H - BOARD_PREGAME_MS);
  check("a delayed start (preview 1 h past its time): poll", boardPollPlan([game("a", "preview", -H)], T0).active, true);
  check("a preview long past its time (stale feed row): idle", boardPollPlan([game("a", "preview", -DELAYED_START_GRACE_MS - MIN)], T0).active, false);
  check("no games at all: idle, no wake", boardPollPlan([], T0), { active: false, wakeAt: null });

  // ---- the hook ----
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost/live", pretendToBeVisual: true });
  const win = dom.window;
  g.window = win;
  g.self = win;
  g.document = win.document;
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  let visibility: "visible" | "hidden" = "visible";
  Object.defineProperty(win.document, "visibilityState", { get: () => visibility, configurable: true });

  // The feed: two games live until 9 PM CT (+2 h), final after; tomorrow's game at +20 h.
  const feed = () => {
    const over = vnow >= T0 + 2 * H;
    const tomorrow = vnow >= T0 + 20 * H - 5 * MIN ? "live" : "preview";
    return [game("a", over ? "final" : "live", -H), game("b", over ? "final" : "live", -30 * MIN), game("c", tomorrow, 20 * H)];
  };
  const calls: number[] = [];
  g.fetch = async () => {
    calls.push(vnow);
    return { ok: true, status: 200, json: async () => ({ scores: feed() }) };
  };

  const React = await import("react");
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { useLiveScores } = await import("./use-live-scores");
  let latest: { status: string }[] = [];
  // The page's server snapshot: one stable array, as the real prop is.
  const initial = feed();
  function Probe() {
    latest = useLiveScores("basketball_nba", initial as never) as never;
    return null;
  }
  const root = createRoot(win.document.getElementById("root")!);
  await React.act(async () => {
    root.render(React.createElement(Probe));
    for (let i = 0; i < 4; i++) await flush();
  });
  async function advance(ms: number) {
    const end = vnow + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const t = timers[0];
      if (!t || t.at > end) break;
      vnow = Math.max(vnow, t.at);
      if (t.every !== null) t.at = vnow + t.every;
      else timers.shift();
      await React.act(async () => {
        t.fn();
        for (let i = 0; i < 4; i++) await flush();
      });
    }
    vnow = end;
  }
  const between = (a: number, b: number) => calls.filter((t) => t >= T0 + a && t < T0 + b).length;

  await advance(2 * H + 5 * MIN);
  const liveCalls = between(0, 2 * H);
  check("while games are live: about every 25 s", liveCalls >= 280 && liveCalls <= 290, true);
  check("...and the board shows the finals", latest.slice(0, 2).map((x) => x.status), ["final", "final"]);
  const afterFinal = calls.length;
  await advance(8 * H);
  check("every game final, next start 18 h away: no requests for 8 h", calls.length, afterFinal);

  // A focus while idle: one fresh read; a second focus within the minute: none.
  await React.act(async () => {
    win.dispatchEvent(new win.Event("focus"));
    for (let i = 0; i < 4; i++) await flush();
  });
  await React.act(async () => {
    win.dispatchEvent(new win.Event("focus"));
    win.document.dispatchEvent(new win.Event("visibilitychange"));
    for (let i = 0; i < 4; i++) await flush();
  });
  check("idle: focusing the tab takes one fresh read (throttled to one a minute)", calls.length, afterFinal + 1);
  // Hidden while idle: nothing.
  visibility = "hidden";
  await React.act(async () => {
    win.document.dispatchEvent(new win.Event("visibilitychange"));
    await flush();
  });
  check("idle: hiding the tab reads nothing", calls.length, afterFinal + 1);
  visibility = "visible";

  // Wake 30 minutes before tomorrow's 20 h start.
  const beforeWake = calls.length;
  await advance(T0 + 20 * H - BOARD_PREGAME_MS - vnow - MIN);
  check("still idle a minute before the wake time", calls.length, beforeWake);
  const atWake = calls.length;
  await advance(10 * MIN);
  const woke = calls.length - atWake;
  check("30 min before the next start: polling again (~every 25 s)", woke >= 20 && woke <= 26, true);

  const totalNight = calls.filter((t) => t >= T0 + 2 * H + 5 * MIN && t < T0 + 20 * H - BOARD_PREGAME_MS).length;
  const oldNight = Math.round((20 * H - BOARD_PREGAME_MS - (2 * H + 5 * MIN)) / LIVE_POLL_INTERVAL_MS);
  console.log(`\nrequests from the last final to 30 min before the next start: ${totalNight} (was ~${oldNight} at one every 25 s)`);
  check("the quiet stretch costs at most a couple of focus reads", totalNight <= 3, true);

  await React.act(async () => root.unmount());
  check("unmount leaves no timers behind", timers.filter((t) => t.every !== null || t.at > vnow).length, 0);
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => {
  console.log("FAIL: harness error", e);
  process.exit(1);
});
