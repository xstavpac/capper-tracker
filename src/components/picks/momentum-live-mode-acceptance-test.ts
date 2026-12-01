// The Momentum card's Live mode on /picks (momentum-card.tsx + live-portfolio.tsx): the Settled | Live
// toggle, what each mode shows, and the network rule - Settled makes no live-score requests at all; Live
// polls /api/live/scores only while selected and the poll is aborted on switching back or unmounting.
//
// The real components are rendered on a jsdom document; global fetch is replaced and counted.
// Run: npx tsx src/components/picks/momentum-live-mode-acceptance-test.ts
// Exits non-zero if any assertion fails.

import { JSDOM } from "jsdom";
import type { LivePortfolioRow } from "@/lib/live-portfolio";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
function expect(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, a === e ? "" : `got ${a}, expected ${e}`);
}

function replaceModule(path: string, exports: Record<string, unknown>) {
  const resolved = require.resolve(path);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports } as unknown as NodeJS.Module;
}
// The 7D / 30D read is a server action; it is never tapped here.
replaceModule("../../server/actions/momentum-daily", { loadMomentumDailyAction: async () => ({ success: true, rows: [] }) });

const NBA = "basketball_nba";
const STARTED = new Date(Date.now() - 20 * 60_000).toISOString();
const LATER = new Date(Date.now() + 3 * 3600_000).toISOString();
function row(id: string, gameTimeIso: string): LivePortfolioRow {
  return {
    id,
    units: 1,
    odds: -110,
    betType: "MONEYLINE",
    line: null,
    sportKey: NBA,
    homeTeam: "Los Angeles Lakers",
    awayTeam: "Boston Celtics",
    gameTimeIso,
    gameNumber: null,
    status: "PENDING",
    netUnits: null,
    spec: { betType: "MONEYLINE", period: "FULL_GAME", line: null, side: "HOME", totalSide: null, nrfi: null },
  };
}
const SCORES = {
  scoresBySport: {
    [NBA]: [
      {
        id: "g1",
        homeTeam: "Los Angeles Lakers",
        awayTeam: "Boston Celtics",
        status: "live",
        scores: [{ name: "Los Angeles Lakers", score: "50" }, { name: "Boston Celtics", score: "40" }],
        commenceTime: STARTED,
        inningHalf: null,
        inningOrdinal: null,
        innings: null,
        fetchedAt: new Date().toISOString(),
      },
    ],
  },
};

// fetch: every call is recorded with its signal. "answer" resolves with SCORES; "hang" never settles.
type Call = { url: string; signal: AbortSignal | undefined };
const calls: Call[] = [];
let fetchMode: "answer" | "hang" = "answer";

async function main() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/picks", pretendToBeVisual: true });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.self = win;
  g.document = win.document;
  g.localStorage = win.localStorage;
  g.getComputedStyle = win.getComputedStyle.bind(win);
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const fakeFetch = (url: string, init?: { signal?: AbortSignal }) => {
    calls.push({ url: String(url), signal: init?.signal });
    if (fetchMode === "hang") return new Promise(() => {});
    return Promise.resolve({ ok: true, status: 200, json: async () => SCORES });
  };
  g.fetch = fakeFetch;
  (win as unknown as Record<string, unknown>).fetch = fakeFetch;

  const React = await import("react");
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { MomentumCard } = await import("./momentum-card");
  const { LivePortfolioProvider } = await import("./live-portfolio");
  const h = React.createElement;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const router = { push: () => {}, replace: () => {}, prefetch: () => {}, refresh: () => {}, back: () => {}, forward: () => {} };

  async function mount(opts: { rows: LivePortfolioRow[]; available: boolean; isToday: boolean }) {
    const container = win.document.createElement("div");
    win.document.body.appendChild(container);
    const root = createRoot(container);
    const card = h(MomentumCard, {
      events: [],
      unstamped: 0,
      uniqueEvents: [],
      uniqueUnstamped: 0,
      tileNet: 0,
      isToday: opts.isToday,
      todayKey: "2026-11-30",
      rangeFilters: {},
    });
    const provider = h(LivePortfolioProvider, {
      rows: opts.rows,
      userId: "u",
      dayKey: "2026-11-30",
      filterKey: "",
      serverNowMs: Date.now(),
      available: opts.available,
      children: card,
    });
    await React.act(async () => {
      root.render(h(AppRouterContext.Provider, { value: router as never }, provider));
      await tick();
    });
    return { container, root };
  }
  const settle = () =>
    React.act(async () => {
      for (let i = 0; i < 5; i++) await tick();
    });
  const click = async (el: Element | null | undefined) => {
    await React.act(async () => {
      (el as HTMLElement | null | undefined)?.click();
      await tick();
    });
    await settle();
  };
  // useSafePoll takes its first poll a second after mounting.
  const firstPoll = () =>
    React.act(async () => {
      await new Promise((r) => setTimeout(r, 1_200));
      for (let i = 0; i < 5; i++) await tick();
    });
  const button = (c: Element, text: string) => Array.from(c.querySelectorAll("button")).find((b) => (b.textContent ?? "").trim() === text);
  const has = (c: Element, text: string) => (c.textContent ?? "").includes(text);
  const pressed = (c: Element, text: string) => button(c, text)?.getAttribute("aria-pressed");

  console.log("\n########## today, a game in progress ##########");
  calls.length = 0;
  fetchMode = "answer";
  const a = await mount({ rows: [row("p1", STARTED)], available: true, isToday: true });
  await settle();
  expect("loads on Settled, with Settled first in the pill row", [pressed(a.container, "Settled"), pressed(a.container, "Live")], ["true", "false"]);
  const firstGroup = a.container.querySelector('[role="group"]');
  expect("the Settled | Live toggle is the first pill group", firstGroup?.getAttribute("aria-label"), "Momentum source");
  expect("Settled: no live-score request at all", calls.length, 0);
  check("Settled: the existing view (range, All / Unique, trend pill, Current Net Units)", ["7D", "30D", "All Picks", "Unique Picks"].every((t) => button(a.container, t)) && has(a.container, "Holding Flat") && has(a.container, "Current Net Units"));
  check("Settled: no live caption or stats", !has(a.container, "If every game ended") && !has(a.container, "At Risk"));

  await click(button(a.container, "Live"));
  await firstPoll();
  expect("Live: one request, for the started pick's sport only", calls.map((c) => c.url), ["/api/live/scores?sports=" + NBA]);
  check("Live: Live Net Units, caption, Live pill", has(a.container, "Live Net Units") && has(a.container, "If every game ended at the current score") && !has(a.container, "Holding Flat"));
  check("Live: range and All / Unique pills hidden", ["Today", "7D", "30D", "All Picks", "Unique Picks"].every((t) => !button(a.container, t)));
  check("Live: ROI, At Risk and the counts in the left column", ["ROI", "At Risk", "1 winning", "0 losing", "0 tied", "0 pending", "0 awaiting grade", "0 graded"].every((t) => has(a.container, t)), a.container.textContent ?? "");
  check("Live: the big number is the live net (home ML up 10 at -110)", has(a.container, "+0.91u"));
  check("Live: green tint while up", (a.container.querySelector("section")?.className ?? "").includes("bg-[#F4FBF7]"));
  check("Live: the live line is drawn", !!a.container.querySelector(".recharts-responsive-container") && !has(a.container, "Waiting for the first score"));

  // Hang the next poll so the abort on leaving Live is observable.
  await click(button(a.container, "Settled"));
  const afterSettled = calls.length;
  check("back on Settled: the Settled view returns", has(a.container, "Current Net Units") && !!button(a.container, "7D"));
  fetchMode = "hang";
  await click(button(a.container, "Live"));
  await firstPoll();
  expect("Live again: a new request", calls.length, afterSettled + 1);
  const pending = calls[calls.length - 1];
  expect("...still in flight", pending.signal?.aborted, false);
  await click(button(a.container, "Settled"));
  expect("switching to Settled aborts the in-flight poll", pending.signal?.aborted, true);
  await firstPoll();
  expect("...and starts nothing new", calls.length, afterSettled + 1);
  await click(button(a.container, "Live"));
  await firstPoll();
  const onLeave = calls[calls.length - 1];
  await React.act(async () => a.root.unmount());
  expect("leaving the page (unmount) aborts the poll", onLeave.signal?.aborted, true);
  a.container.remove();

  console.log("\n########## today, nothing started ##########");
  calls.length = 0;
  fetchMode = "answer";
  const b = await mount({ rows: [row("p2", LATER)], available: true, isToday: true });
  await click(button(b.container, "Live"));
  await firstPoll();
  check("Live with no started pick: the empty state, not a line", has(b.container, "No games in progress yet") && !b.container.querySelector(".recharts-wrapper"));
  expect("...and no request (nothing to score yet)", calls.length, 0);
  await React.act(async () => b.root.unmount());
  b.container.remove();

  console.log("\n########## a past day ##########");
  calls.length = 0;
  const c = await mount({ rows: [], available: false, isToday: false });
  await settle();
  check("no Settled | Live toggle on a past day", !button(c.container, "Live") && !button(c.container, "Settled"));
  check("...the plain Settled card", has(c.container, "Day's Momentum") && !!button(c.container, "All Picks"));
  expect("...and no request", calls.length, 0);
  await React.act(async () => c.root.unmount());
  c.container.remove();

  if (failures > 0) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log("\nALL PASS");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
