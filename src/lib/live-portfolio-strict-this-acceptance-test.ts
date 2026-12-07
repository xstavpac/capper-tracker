// /live and /picks crashed ("Application error: a client-side exception") while games were live: on the first
// game going final, FinalRefreshGate.observe called its default timer as this.schedule(...), i.e. the native
// setTimeout with the gate as `this`, and a browser throws "TypeError: Illegal invocation" for that. Node's timers
// don't check `this`, so every earlier test passed.
//
// Here every native that browsers bind to their own receiver is replaced by a stub that DOES enforce it, the way
// Chrome does: setTimeout / clearTimeout / setInterval / clearInterval / fetch throw unless called on the global
// object (or with no receiver), and ResizeObserver / IntersectionObserver / MutationObserver methods throw unless
// called on their own instance. Then:
//   1. the stubs really catch the bug's pattern (a native stored on an object and called as its method);
//   2. FinalRefreshGate on its DEFAULT timers: a live -> final transition schedules and fires one refresh, and
//      dispose cancels a pending one - no throw;
//   3. the real components through a live -> final transition: /picks' LivePortfolioProvider with the Momentum
//      card (Recharts' ResponsiveContainer observes its box), and /live's LivePulseProvider with the Picks Pulse
//      chart card (its own ResizeObserver). Nothing throws, the page stays mounted, /picks refreshes once, /live never.
//
// Run: npx tsx src/lib/live-portfolio-strict-this-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { LivePortfolioRow } from "@/lib/live-portfolio";
import type { ScoreGame } from "@/server/data/odds";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  const pass = a === e;
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  got ${a}, expected ${e}`}`);
  if (!pass) failures++;
}

function replaceModule(path: string, exports: Record<string, unknown>) {
  const resolved = require.resolve(path);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports } as unknown as NodeJS.Module;
}
// The Momentum card's 7D / 30D read is a server action; it is never tapped here.
replaceModule("../server/actions/momentum-daily", { loadMomentumDailyAction: async () => ({ success: true, rows: [] }) });

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/picks", pretendToBeVisual: true });
const win = dom.window;
const g = globalThis as Record<string, unknown>;

// ---- strict natives ----
const illegal = () => new TypeError("Illegal invocation");
function strictGlobal<F extends (...args: never[]) => unknown>(real: F): F {
  return function (this: unknown, ...args: never[]) {
    if (this !== undefined && this !== globalThis && this !== win) throw illegal();
    return real.apply(globalThis, args);
  } as unknown as F;
}
const realSetTimeout = setTimeout;
g.setTimeout = strictGlobal(setTimeout);
g.clearTimeout = strictGlobal(clearTimeout);
g.setInterval = strictGlobal(setInterval);
g.clearInterval = strictGlobal(clearInterval);
function strictObserver(name: string) {
  const brand = new WeakSet<object>();
  class StrictObserver {
    constructor(private readonly cb: (entries: unknown[], o: unknown) => void) {
      brand.add(this);
    }
    observe(target: unknown) {
      if (!brand.has(this as object)) throw illegal();
      if (name === "ResizeObserver") this.cb([{ target, contentRect: { width: 800, height: 240 } }], this);
    }
    unobserve() {
      if (!brand.has(this as object)) throw illegal();
    }
    disconnect() {
      if (!brand.has(this as object)) throw illegal();
    }
    takeRecords() {
      if (!brand.has(this as object)) throw illegal();
      return [];
    }
  }
  return StrictObserver;
}
for (const name of ["ResizeObserver", "IntersectionObserver", "MutationObserver"]) {
  const C = strictObserver(name);
  g[name] = C;
  (win as unknown as Record<string, unknown>)[name] = C;
}

// ---- data ----
const NBA = "basketball_nba";
const STARTED = new Date(Date.now() - 2 * 3600_000).toISOString();
function row(id: string, home: string, away: string): LivePortfolioRow {
  return {
    id,
    units: 1,
    odds: -110,
    betType: "MONEYLINE",
    line: null,
    sportKey: NBA,
    homeTeam: home,
    awayTeam: away,
    gameTimeIso: STARTED,
    gameNumber: null,
    status: "PENDING",
    netUnits: null,
    spec: { betType: "MONEYLINE", period: "FULL_GAME", line: null, side: "HOME", totalSide: null, nrfi: null },
  };
}
const ROWS = [row("a", "Los Angeles Lakers", "Boston Celtics"), row("b", "Denver Nuggets", "Utah Jazz")];
function game(id: string, home: string, away: string, status: ScoreGame["status"]): ScoreGame {
  return {
    id,
    homeTeam: home,
    awayTeam: away,
    status,
    scores: [
      { name: home, score: "101" },
      { name: away, score: "99" },
    ],
    commenceTime: STARTED,
    inningHalf: null,
    inningOrdinal: null,
    innings: null,
    segments: [{ home: 101, away: 99 }],
    period: status === "live" ? 4 : null,
    clock: status === "live" ? "1:10" : null,
    fetchedAt: new Date().toISOString(),
  } as ScoreGame;
}
const slate = (a: ScoreGame["status"], b: ScoreGame["status"]) => [game("g1", "Los Angeles Lakers", "Boston Celtics", a), game("g2", "Denver Nuggets", "Utah Jazz", b)];

let scoreStatus: [ScoreGame["status"], ScoreGame["status"]] = ["live", "live"];
const fakeFetch = strictGlobal(((url: string, init?: { method?: string }) => {
  const u = String(url);
  if (u.startsWith("/api/live/snapshots")) {
    return Promise.resolve({ ok: true, status: (init?.method ?? "GET") === "POST" ? 204 : 200, json: async () => ({ rows: [[Date.now() - 600_000, 40]] }) });
  }
  if (u.includes("sports=")) return Promise.resolve({ ok: true, status: 200, json: async () => ({ scoresBySport: { [NBA]: slate(...scoreStatus) } }) });
  return Promise.resolve({ ok: true, status: 200, json: async () => ({ scores: slate(...scoreStatus) }) });
}) as unknown as (...args: never[]) => unknown);

async function main() {
  // 1. the stubs catch the bug's pattern
  {
    const holder = { schedule: g.setTimeout as (fn: () => void, ms: number) => unknown };
    let threw = "";
    try {
      holder.schedule(() => {}, 1);
    } catch (e) {
      threw = (e as Error).message;
    }
    check("strict stub: a native setTimeout called as an object's method throws Illegal invocation", threw, "Illegal invocation");
    const ro = new (g.ResizeObserver as new (cb: () => void) => { observe: (t: unknown) => void })(() => {});
    const { observe } = ro;
    let threw2 = "";
    try {
      observe(win.document.body);
    } catch (e) {
      threw2 = (e as Error).message;
    }
    check("strict stub: an unbound ResizeObserver.observe throws Illegal invocation", threw2, "Illegal invocation");
  }

  // 2. FinalRefreshGate on its default timers
  const { FinalRefreshGate, gameStatusesForRows } = await import("@/lib/live-portfolio");
  {
    let refreshes = 0;
    const gate = new FinalRefreshGate(() => refreshes++, 20);
    const statuses = (a: ScoreGame["status"], b: ScoreGame["status"]) => gameStatusesForRows(ROWS, { [NBA]: slate(a, b) });
    let threw = "";
    try {
      gate.observe(statuses("live", "live"));
      check("default timers: a game going final is reported", gate.observe(statuses("final", "live")), [NBA + ":g1"]);
      gate.observe(statuses("final", "final")); // a second final inside the debounce: cancel + reschedule
    } catch (e) {
      threw = (e as Error).message;
    }
    check("default timers: observe on a final transition does not throw", threw, "");
    await new Promise((r) => realSetTimeout(r, 80));
    check("...one debounced refresh fires", refreshes, 1);
    const gate2 = new FinalRefreshGate(() => refreshes++, 20);
    let threw2 = "";
    try {
      gate2.observe(statuses("live", "live"));
      gate2.observe(statuses("final", "live"));
      gate2.dispose();
    } catch (e) {
      threw2 = (e as Error).message;
    }
    check("default timers: dispose with a refresh pending does not throw", threw2, "");
    await new Promise((r) => realSetTimeout(r, 80));
    check("...and the disposed refresh never fires", refreshes, 1);
  }

  // 3. the real components through live -> final
  g.window = win;
  g.self = win;
  g.document = win.document;
  g.localStorage = win.localStorage;
  g.getComputedStyle = win.getComputedStyle.bind(win);
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  g.fetch = fakeFetch;
  (win as unknown as Record<string, unknown>).fetch = fakeFetch;
  const errors: string[] = [];
  const origError = console.error;
  console.error = (...a: unknown[]) => {
    const s = a.map((x) => (x instanceof Error ? x.message : String(x))).join(" ");
    if (/not wrapped in act/.test(s)) return;
    errors.push(s.slice(0, 300));
  };

  const React = await import("react");
  g.React = React;
  const h = React.createElement;
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { LivePortfolioProvider } = await import("@/components/picks/live-portfolio");
  const { MomentumCard } = await import("@/components/picks/momentum-card");
  const { LivePulseProvider } = await import("@/components/live/live-pulse");
  const { LivePulseCard } = await import("@/components/live/live-pulse-chart");
  const flush = () => new Promise<void>((r) => setImmediate(r));
  const settle = () =>
    React.act(async () => {
      for (let i = 0; i < 6; i++) await flush();
    });

  // /picks: the provider polls the sport itself (the ledger chips); the settled Momentum card.
  {
    let refreshes = 0;
    const router = { push() {}, replace() {}, prefetch() {}, refresh: () => void refreshes++, back() {}, forward() {} };
    const container = win.document.createElement("div");
    win.document.body.appendChild(container);
    const root = createRoot(container);
    scoreStatus = ["live", "live"];
    const card = h(MomentumCard, { key: "m", events: [], unstamped: 0, uniqueEvents: [], uniqueUnstamped: 0, tileNet: 0, isToday: true, todayKey: "2026-12-02", rangeFilters: {} });
    await React.act(async () => {
      root.render(
        h(AppRouterContext.Provider, { value: router as never }, h(LivePortfolioProvider, { rows: ROWS, dayKey: "2026-12-02", serverNowMs: Date.now(), available: true, children: [card] }))
      );
    });
    await settle();
    // First poll a second after mount (live), then flip the feed to final and take the next poll now (tab shown again).
    await React.act(async () => {
      await new Promise((r) => realSetTimeout(r, 1_200));
    });
    await settle();
    scoreStatus = ["final", "live"];
    Object.defineProperty(win.document, "visibilityState", { value: "visible", configurable: true });
    await React.act(async () => {
      win.document.dispatchEvent(new win.Event("visibilitychange"));
      await new Promise((r) => realSetTimeout(r, 300));
    });
    await settle();
    await React.act(async () => {
      await new Promise((r) => realSetTimeout(r, 3_300)); // the gate's 3 s debounce
    });
    await settle();
    check("/picks: no exception through a game going final", errors, []);
    check("/picks: the page is still mounted (Momentum card rendered)", (container.textContent ?? "").includes("Momentum"), true);
    check("/picks: one router.refresh for the final", refreshes, 1);
    await React.act(async () => root.unmount());
    container.remove();
  }

  // /live: the board's poll feeds the provider (feed prop); the Picks Pulse chart card draws.
  {
    let refreshes = 0;
    const router = { push() {}, replace() {}, prefetch() {}, refresh: () => void refreshes++, back() {}, forward() {} };
    const container = win.document.createElement("div");
    win.document.body.appendChild(container);
    const root = createRoot(container);
    const render = (a: ScoreGame["status"], b: ScoreGame["status"]) =>
      React.act(async () => {
        root.render(
          h(
            AppRouterContext.Provider,
            { value: router as never },
            h(LivePulseProvider, { rows: ROWS, dayKey: "2026-12-02", serverNowMs: Date.now(), activeSport: NBA, boardMounted: true, initialScores: slate(a, b), children: h(LivePulseCard) })
          )
        );
      });
    await render("live", "live");
    await settle();
    await render("final", "live");
    await settle();
    await render("final", "final");
    await settle();
    await React.act(async () => {
      await new Promise((r) => realSetTimeout(r, 3_300));
    });
    await settle();
    check("/live: no exception through games going final", errors, []);
    check("/live: the Picks Pulse card still mounted", container.querySelector("[data-pulse-card]") !== null, true);
    check("/live: a final never refreshes the page here", refreshes, 0);
    await React.act(async () => root.unmount());
    container.remove();
  }
  console.error = origError;

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.log("FAIL: harness error", e);
  process.exit(1);
});
