// The Momentum card's Live mode on /picks (momentum-card.tsx + live-portfolio.tsx): the Settled | Live
// toggle, what each mode shows, and the network rule - on today's page /api/live/scores is polled while a
// started pick is ungraded, in BOTH modes (the toggle only changes the display and never starts or stops
// the poll); nothing before the first start, nothing on a past day, and leaving the page aborts the poll.
// The ledger's live chips and the live chart's points come from that poll in either mode.
// The Live line's server snapshots (/api/live/snapshots): read once on load and again when the tab is
// shown (only newer rows), written on the first score tick (timed, source 2) - and only on today's
// unfiltered page. Nothing is kept in localStorage.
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

// One server snapshot an hour ago: +0.50u.
const SNAP_T = Date.now() - 3600_000;
const SNAP_ROWS = { rows: [[SNAP_T, 50]] };

// fetch: every call is recorded. Scores: "answer" resolves with SCORES, "hang" never settles.
// Snapshots: GET answers SNAP_ROWS, POST answers 204.
type Call = { url: string; method: string; body: string | undefined; signal: AbortSignal | undefined };
const calls: Call[] = [];
let fetchMode: "answer" | "hang" = "answer";
const scoreCalls = () => calls.filter((c) => c.url.startsWith("/api/live/scores"));
const snapGets = () => calls.filter((c) => c.url.startsWith("/api/live/snapshots") && c.method === "GET");
const snapPosts = () => calls.filter((c) => c.url.startsWith("/api/live/snapshots") && c.method === "POST");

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
  const fakeFetch = (url: string, init?: { signal?: AbortSignal; method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ url: String(url), method, body: init?.body, signal: init?.signal });
    if (String(url).startsWith("/api/live/snapshots")) {
      if (method === "POST") return Promise.resolve({ ok: true, status: 204, json: async () => ({}) });
      return Promise.resolve({ ok: true, status: 200, json: async () => SNAP_ROWS });
    }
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
  const { LivePortfolioProvider, useLivePickView, useLivePortfolio } = await import("./live-portfolio");
  // The Live line's points (server snapshots + this tab's own), as the card gets them.
  function PointsProbe() {
    const pts = useLivePortfolio()?.points ?? [];
    return h("p", { "data-points": "1" }, pts.map((p) => p.t + ":" + p.v).join(","));
  }
  // A stand-in ledger row: what useLivePickView gives the real row's chip (pick-ledger.tsx).
  function ChipProbe({ id }: { id: string }) {
    const view = useLivePickView(id);
    return h("p", { "data-chip": id }, view ? "chip:" + view.state : "chip:none");
  }
  const h = React.createElement;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const router = { push: () => {}, replace: () => {}, prefetch: () => {}, refresh: () => {}, back: () => {}, forward: () => {} };

  async function mount(opts: { rows: LivePortfolioRow[]; available: boolean; isToday: boolean; unfiltered?: boolean }) {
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
      dayKey: "2026-11-30",
      unfiltered: opts.unfiltered ?? true,
      serverNowMs: Date.now(),
      available: opts.available,
      children: [card, h(PointsProbe, { key: "pts" }), ...opts.rows.map((r) => h(ChipProbe, { key: r.id, id: r.id }))],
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

  const chipText = (c: Element, id: string) => c.querySelector('[data-chip="' + id + '"]')?.textContent;
  const points = (c: Element) => {
    const t = c.querySelector("[data-points]")?.textContent ?? "";
    return t ? t.split(",").map((x) => Number(x.split(":")[1])) : [];
  };
  const showTab = async () => {
    Object.defineProperty(win.document, "visibilityState", { value: "visible", configurable: true });
    await React.act(async () => {
      win.document.dispatchEvent(new win.Event("visibilitychange"));
      await tick();
    });
    await settle();
  };

  console.log("\n########## today, a game in progress ##########");
  calls.length = 0;
  fetchMode = "answer";
  win.localStorage.clear();
  const a = await mount({ rows: [row("p1", STARTED)], available: true, isToday: true });
  await settle();
  expect("load: one snapshot read, the whole slate (no since)", snapGets().map((c) => c.url), ["/api/live/snapshots?day=2026-11-30"]);
  expect("...the server's row is on the line before any score lands", points(a.container), [0.5]);
  expect("loads on Settled, with Settled first in the pill row", [pressed(a.container, "Settled"), pressed(a.container, "Live")], ["true", "false"]);
  const firstGroup = a.container.querySelector('[role="group"]');
  expect("the Settled | Live toggle is the first pill group", firstGroup?.getAttribute("aria-label"), "Momentum source");
  check("Settled: the existing view (range, All / Unique, trend pill, Current Net Units)", ["7D", "30D", "All Picks", "Unique Picks"].every((t) => button(a.container, t)) && has(a.container, "Holding Flat") && has(a.container, "Current Net Units"));
  check("Settled: no live caption or stats", !has(a.container, "If every game ended") && !has(a.container, "At Risk"));
  await firstPoll();
  expect("Settled: polls while a game is in progress - one request, for the started pick's sport only", scoreCalls().map((c) => c.url), ["/api/live/scores?sports=" + NBA]);
  expect("Settled: the ledger row shows its live chip (Winning)", chipText(a.container, "p1"), "chip:WINNING");
  expect("Settled: this tab's point joins the server's, in time order", points(a.container), [0.5, 0.91]);
  const post = snapPosts()[0];
  expect(
    "first score tick: one timed snapshot written (source 2, cents and counts from the portfolio)",
    [snapPosts().length, post ? JSON.parse(post.body ?? "{}") : null],
    [1, { day: "2026-11-30", source: 2, netCents: 91, counts: { winning: 1, losing: 0, tied: 0, pending: 0, awaitingGrade: 0, graded: 0 } }]
  );
  check("nothing kept in localStorage", win.localStorage.length === 0);


  const beforeLive = calls.length;
  await click(button(a.container, "Live"));
  expect("switching to Live starts no extra request", calls.length, beforeLive);
  check("Live: Live Net Units, caption, Live pill", has(a.container, "Live Net Units") && has(a.container, "If every game ended at the current score") && !has(a.container, "Holding Flat"));
  check("Live: range and All / Unique pills hidden", ["Today", "7D", "30D", "All Picks", "Unique Picks"].every((t) => !button(a.container, t)));
  check("Live: ROI, At Risk and the counts in the left column", ["ROI", "At Risk", "1 winning", "0 losing", "0 tied", "0 pending", "0 awaiting grade", "0 graded"].every((t) => has(a.container, t)), a.container.textContent ?? "");
  check("Live: the big number is the live net (home ML up 10 at -110)", has(a.container, "+0.91u"));
  check("Live: green tint while up", (a.container.querySelector("section")?.className ?? "").includes("bg-[#F4FBF7]"));
  check("Live: the line recorded on Settled is drawn at once (no gap, no wait)", !!a.container.querySelector(".recharts-responsive-container") && !has(a.container, "Waiting for the first score"));
  expect("Live: the ledger chip is still there", chipText(a.container, "p1"), "chip:WINNING");

  await click(button(a.container, "Settled"));
  expect("switching back to Settled starts no extra request", calls.length, beforeLive);
  check("back on Settled: the Settled view returns", has(a.container, "Current Net Units") && !!button(a.container, "7D"));
  expect("back on Settled: the ledger chip stays", chipText(a.container, "p1"), "chip:WINNING");

  await showTab();
  expect("tab shown again: one more read, only rows newer than the newest held", snapGets().map((c) => c.url), ["/api/live/snapshots?day=2026-11-30", "/api/live/snapshots?day=2026-11-30&since=" + SNAP_T]);
  await React.act(async () => a.root.unmount());
  a.container.remove();

  console.log("\n########## the toggle never stops a poll; leaving the page does ##########");
  calls.length = 0;
  fetchMode = "hang";
  const d = await mount({ rows: [row("p3", STARTED)], available: true, isToday: true });
  await firstPoll();
  expect("Settled: a score request goes out", scoreCalls().length, 1);
  const pending = scoreCalls()[0];
  expect("...still in flight", pending.signal?.aborted, false);
  await click(button(d.container, "Live"));
  expect("switching to Live leaves it in flight", pending.signal?.aborted, false);
  await click(button(d.container, "Settled"));
  expect("switching back to Settled leaves it in flight", pending.signal?.aborted, false);
  expect("...and the toggle made no new request", scoreCalls().length + snapGets().length, 2);
  await React.act(async () => d.root.unmount());
  expect("leaving the page (unmount) aborts the poll", pending.signal?.aborted, true);
  d.container.remove();

  console.log("\n########## today, nothing started ##########");
  calls.length = 0;
  fetchMode = "answer";
  const b = await mount({ rows: [row("p2", LATER)], available: true, isToday: true });
  await firstPoll();
  expect("Settled before the first start: no score request, no snapshot written", [scoreCalls().length, snapPosts().length], [0, 0]);
  expect("...the row's chip says Pending (from the rows alone, no scores)", chipText(b.container, "p2"), "chip:PENDING");
  await click(button(b.container, "Live"));
  await firstPoll();
  check("Live with no started pick: the empty state, not a line", has(b.container, "No games in progress yet") && !b.container.querySelector(".recharts-wrapper"));
  expect("...and no score request (nothing to score yet)", scoreCalls().length, 0);
  await React.act(async () => b.root.unmount());
  b.container.remove();

  console.log("\n########## today, a filtered view ##########");
  calls.length = 0;
  fetchMode = "answer";
  const f = await mount({ rows: [row("p4", STARTED)], available: true, isToday: true, unfiltered: false });
  await firstPoll();
  expect("filtered: scores are polled as usual", scoreCalls().length, 1);
  expect("...but no snapshot is read or written (its net isn't the slate's)", [snapGets().length, snapPosts().length], [0, 0]);
  expect("...its line is this tab's own points only", points(f.container), [0.91]);
  await React.act(async () => f.root.unmount());
  f.container.remove();

  console.log("\n########## a past day ##########");
  calls.length = 0;
  const c = await mount({ rows: [], available: false, isToday: false });
  await firstPoll();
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
