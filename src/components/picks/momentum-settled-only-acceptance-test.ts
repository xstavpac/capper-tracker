// /picks after the live chart moved to the Live tab (momentum-card.tsx + live-portfolio.tsx + picks page):
//   - the Momentum card has no Settled | Live toggle and no live view: Today / 7D / 30D, All / Unique, the trend
//     pill and Current Net Units only - no live caption, no ROI / At Risk, no Live pill;
//   - the LivePortfolioProvider stays for the ledger's Winning / Losing chips: /api/live/scores is polled while a
//     started pick is ungraded, nothing before the first start, nothing on a past day, unmount aborts the poll;
//   - /picks reads NO live_snapshots rows any more (no line to draw there);
//   - /picks?momentum=live redirects to /live (picksRedirectTarget), and nothing links there or reads it.
//
// The real components are rendered on a jsdom document; global fetch is replaced and counted.
// Run: npx tsx src/components/picks/momentum-settled-only-acceptance-test.ts
// Exits non-zero if any assertion fails.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { JSDOM } from "jsdom";
import type { LivePortfolioRow } from "@/lib/live-portfolio";
import { picksRedirectTarget } from "@/lib/picks-redirects";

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

type Call = { url: string; method: string; signal: AbortSignal | undefined };
const calls: Call[] = [];
let fetchMode: "answer" | "hang" = "answer";
const scoreCalls = () => calls.filter((c) => c.url.startsWith("/api/live/scores"));
const snapCalls = () => calls.filter((c) => c.url.startsWith("/api/live/snapshots"));

const repoRoot = process.cwd();
const strip = (s: string) => s.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\w"'`])\/\/.*$/gm, (_m, pre) => pre);
const source = (rel: string) => strip(readFileSync(join(repoRoot, rel), "utf8"));

async function main() {
  console.log("\n########## /picks?momentum=live redirects to /live ##########");
  expect("momentum=live -> /live", picksRedirectTarget({ momentum: "live" }), "/live");
  expect("momentum=live repeated -> /live", picksRedirectTarget({ momentum: ["live", "x"] }), "/live");
  expect("no momentum param -> stay", picksRedirectTarget({}), null);
  expect("another momentum value -> stay", picksRedirectTarget({ momentum: "settled" }), null);
  const page = source("src/app/(app)/picks/(ledger)/page.tsx");
  check("the picks page redirects before any read (redirect precedes requireUser)", /picksRedirectTarget\(searchParams\)[\s\S]*redirect\(moved\)[\s\S]*requireUser\(\)/.test(page));
  check("the picks page passes no initialLive and no chart flag to the provider", !/initialLive/.test(page) && !/<LivePortfolioProvider[^>]*\bchart\b/.test(page));
  {
    const linked: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e) && !/-test\.ts$/.test(e) && /momentum=live/.test(strip(readFileSync(p, "utf8")))) linked.push(relative(repoRoot, p).replace(/\\/g, "/"));
      }
    };
    walk(join(repoRoot, "src"));
    expect("no source file links to /picks?momentum=live any more", linked, []);
  }
  const card = source("src/components/picks/momentum-card.tsx");
  check("momentum-card.tsx has no live mode left (no liveMode, useLivePortfolio, LiveStats, buildLiveMomentum)", !/liveMode|useLivePortfolio|LiveStats|buildLiveMomentum|setLive/.test(card));
  const provider = source("src/components/picks/live-portfolio.tsx");
  check("live-portfolio.tsx has no live / setLive / initialLive", !/\binitialLive\b|\bsetLive\b|\bliveOn\b/.test(provider));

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
  const fakeFetch = (url: string, init?: { signal?: AbortSignal; method?: string }) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", signal: init?.signal });
    if (String(url).startsWith("/api/live/snapshots")) return Promise.resolve({ ok: true, status: 200, json: async () => ({ rows: [] }) });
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
  const { LivePortfolioProvider, useLivePickView } = await import("./live-portfolio");
  // A stand-in ledger row: what useLivePickView gives the real row's chip (pick-ledger.tsx).
  function ChipProbe({ id }: { id: string }) {
    const view = useLivePickView(id);
    return h("p", { "data-chip": id }, view ? "chip:" + view.state : "chip:none");
  }
  const h = React.createElement;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const router = { push: () => {}, replace: () => {}, prefetch: () => {}, refresh: () => {}, back: () => {}, forward: () => {} };

  async function mount(opts: { rows: LivePortfolioRow[]; available: boolean; isToday: boolean }) {
    const container = win.document.createElement("div");
    win.document.body.appendChild(container);
    const root = createRoot(container);
    const cardEl = h(MomentumCard, { key: "card", events: [], unstamped: 0, uniqueEvents: [], uniqueUnstamped: 0, tileNet: 0, isToday: opts.isToday, todayKey: "2026-11-30", rangeFilters: {} });
    // Exactly the props the picks page passes (no chart flag).
    const provider = h(LivePortfolioProvider, {
      rows: opts.rows,
      dayKey: "2026-11-30",
      serverNowMs: Date.now(),
      available: opts.available,
      children: [cardEl, ...opts.rows.map((r) => h(ChipProbe, { key: r.id, id: r.id }))],
    });
    await React.act(async () => {
      root.render(h(AppRouterContext.Provider, { value: router as never }, provider));
      await tick();
    });
    return { container, root };
  }
  // useSafePoll takes its first poll a second after mounting.
  const firstPoll = () =>
    React.act(async () => {
      await new Promise((r) => setTimeout(r, 1_200));
      for (let i = 0; i < 5; i++) await tick();
    });
  const button = (c: Element, text: string) => Array.from(c.querySelectorAll("button")).find((b) => (b.textContent ?? "").trim() === text);
  const has = (c: Element, text: string) => (c.textContent ?? "").includes(text);
  const chipText = (c: Element, id: string) => c.querySelector('[data-chip="' + id + '"]')?.textContent;
  const showTab = async () => {
    Object.defineProperty(win.document, "visibilityState", { value: "visible", configurable: true });
    await React.act(async () => {
      win.document.dispatchEvent(new win.Event("visibilitychange"));
      await tick();
    });
  };

  console.log("\n########## today, a game in progress ##########");
  calls.length = 0;
  fetchMode = "answer";
  const a = await mount({ rows: [row("p1", STARTED)], available: true, isToday: true });
  await firstPoll();
  check("no Settled | Live toggle", !button(a.container, "Live") && !button(a.container, "Settled") && !a.container.querySelector('[aria-label="Momentum source"]'));
  check("the settled view is all there: Today / 7D / 30D, All / Unique, trend pill, Current Net Units", ["Today", "7D", "30D", "All Picks", "Unique Picks"].every((t) => button(a.container, t)) && has(a.container, "Holding Flat") && has(a.container, "Current Net Units"));
  check("no live caption, ROI, At Risk or Live Net Units", !has(a.container, "If every game ended") && !has(a.container, "At Risk") && !has(a.container, "ROI") && !has(a.container, "Live Net Units"));
  expect("the ledger chips still poll: one request, for the started pick's sport only", scoreCalls().map((c) => c.url), ["/api/live/scores?sports=" + NBA]);
  expect("the ledger row shows its live chip (Winning)", chipText(a.container, "p1"), "chip:WINNING");
  await showTab();
  expect("no live_snapshots read on /picks, on load or when the tab is shown", snapCalls().length, 0);
  await React.act(async () => a.root.unmount());
  a.container.remove();

  console.log("\n########## leaving the page aborts the poll ##########");
  calls.length = 0;
  fetchMode = "hang";
  const d = await mount({ rows: [row("p3", STARTED)], available: true, isToday: true });
  await firstPoll();
  expect("a score request goes out", scoreCalls().length, 1);
  const pending = scoreCalls()[0];
  expect("...still in flight", pending.signal?.aborted, false);
  await React.act(async () => d.root.unmount());
  expect("leaving the page (unmount) aborts it", pending.signal?.aborted, true);
  d.container.remove();

  console.log("\n########## today, nothing started ##########");
  calls.length = 0;
  fetchMode = "answer";
  const b = await mount({ rows: [row("p2", LATER)], available: true, isToday: true });
  await firstPoll();
  expect("before the first start: no request at all", calls.length, 0);
  expect("...the row's chip says Pending (from the rows alone, no scores)", chipText(b.container, "p2"), "chip:PENDING");
  await React.act(async () => b.root.unmount());
  b.container.remove();

  console.log("\n########## a past day ##########");
  calls.length = 0;
  const c = await mount({ rows: [], available: false, isToday: false });
  await firstPoll();
  check("the plain settled card", has(c.container, "Day's Momentum") && !!button(c.container, "All Picks") && !button(c.container, "Live"));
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
