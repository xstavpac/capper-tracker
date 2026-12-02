// Picks Pulse, phone version (live-pulse.tsx PicksPulse switch + PicksPulseNarrow): below 900px the phone Pulse
// renders and the wide one does not (one version in the DOM, decided by matchMedia("(min-width: 900px)")); the
// count text is spelled out; the empty state is a faint baseline with no counts and no link. Real components on a
// jsdom document with a stubbed matchMedia; global fetch is replaced. No database.
// Run: npx tsx src/components/live/live-pulse-narrow-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { LivePortfolioRow } from "@/lib/live-portfolio";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}

const NBA = "basketball_nba";
const STARTED = new Date(Date.now() - 20 * 60_000).toISOString();
function row(id: string, home: string, away: string, startIso = STARTED): LivePortfolioRow {
  return {
    id,
    units: 1,
    odds: -110,
    betType: "MONEYLINE",
    line: null,
    sportKey: NBA,
    homeTeam: home,
    awayTeam: away,
    gameTimeIso: startIso,
    gameNumber: null,
    status: "PENDING",
    netUnits: null,
    spec: { betType: "MONEYLINE", period: "FULL_GAME", line: null, side: "HOME", totalSide: null, nrfi: null },
  };
}
const NBA_GAME = {
  id: "n1",
  homeTeam: "Los Angeles Lakers",
  awayTeam: "Boston Celtics",
  status: "live",
  scores: [
    { name: "Los Angeles Lakers", score: "5" },
    { name: "Boston Celtics", score: "2" },
  ],
  commenceTime: STARTED,
  inningHalf: null,
  inningOrdinal: null,
  innings: null,
  fetchedAt: new Date().toISOString(),
};

async function main() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/live", pretendToBeVisual: true });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.self = win;
  g.document = win.document;
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const fakeFetch = (url: string) => {
    const u = String(url);
    if (u.startsWith("/api/live/snapshots")) return Promise.resolve({ ok: true, status: 200, json: async () => ({ rows: [] }) });
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ scoresBySport: { [NBA]: [NBA_GAME] }, scores: [NBA_GAME] }) });
  };
  g.fetch = fakeFetch;
  (win as unknown as Record<string, unknown>).fetch = fakeFetch;
  // matchMedia: "(min-width: 900px)" matches only at wide widths.
  let wide = false;
  (win as unknown as Record<string, unknown>).matchMedia = () => ({
    get matches() {
      return wide;
    },
    addEventListener() {},
    removeEventListener() {},
  });

  const React = await import("react");
  g.React = React;
  const h = React.createElement;
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { LivePulseProvider, PicksPulse } = await import("./live-pulse");
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const router = { push() {}, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} };

  async function mount(rows: LivePortfolioRow[], isWide: boolean) {
    wide = isWide;
    const container = win.document.createElement("div");
    win.document.body.appendChild(container);
    const root = createRoot(container);
    const tree = h(LivePulseProvider, {
      rows,
      dayKey: "2026-12-01",
      serverNowMs: Date.now(),
      activeSport: NBA,
      boardMounted: false,
      initialScores: [NBA_GAME as never],
      children: h(PicksPulse),
    });
    await React.act(async () => {
      root.render(h(AppRouterContext.Provider, { value: router as never }, tree));
      await tick();
    });
    await React.act(async () => {
      await new Promise((r) => setTimeout(r, 1_300));
      for (let i = 0; i < 6; i++) await tick();
    });
    return { container, root };
  }
  const started = [row("a", "Los Angeles Lakers", "Boston Celtics"), row("b", "Los Angeles Lakers", "Boston Celtics")];

  console.log("\n########## below 900px, picks started ##########");
  const a = await mount(started, false);
  const links = a.container.querySelectorAll("a");
  check("one link, to /picks on the Live view", links.length === 1 && links[0].getAttribute("href") === "/picks?momentum=live");
  check("aria-label", links[0]?.getAttribute("aria-label") === "Picks Pulse: open live chart");
  check("only the phone Pulse is in the DOM (the wide one is not)", a.container.querySelector(".bnr-pm") !== null && a.container.querySelector(".bnr-pulse") === null);
  const text = (a.container.querySelector(".bnr-pm-counts")?.textContent ?? "").trim();
  check("counts spelled out", /^\d+ winning/.test(text) && text.includes("winning"), text);
  check("one colored dot per count, no pills", a.container.querySelectorAll(".bnr-pm-cdot").length === a.container.querySelectorAll(".bnr-pm-count").length && a.container.querySelector(".rounded-full.px-\\[\\.9cqw\\]") === null);
  check("a thin line and an end dot", a.container.querySelector(".bnr-pm-svg path") !== null && a.container.querySelector(".bnr-pm-end") !== null);
  check("no faint baseline while the real line is up", a.container.querySelector(".bnr-pm-base") === null);
  await React.act(async () => a.root.unmount());
  a.container.remove();

  console.log("\n########## 900px and up, picks started ##########");
  const b = await mount(started, true);
  check("only the wide Pulse is in the DOM (the phone one is not)", b.container.querySelector(".bnr-pulse") !== null && b.container.querySelector(".bnr-pm, .bnr-pm-base") === null);
  check("one link", b.container.querySelectorAll("a").length === 1);
  await React.act(async () => b.root.unmount());
  b.container.remove();

  console.log("\n########## below 900px, nothing started today (empty state) ##########");
  const later = row("c", "Los Angeles Lakers", "Boston Celtics", new Date(Date.now() + 3 * 3_600_000).toISOString());
  const c = await mount([later], false);
  check("a faint baseline", c.container.querySelector(".bnr-pm-base") !== null);
  check("no link", c.container.querySelector("a") === null);
  check("no counts, no line, no end dot", c.container.querySelector(".bnr-pm-counts, .bnr-pm-svg, .bnr-pm-end") === null && (c.container.textContent ?? "").trim() === "");
  await React.act(async () => c.root.unmount());
  c.container.remove();

  console.log("\n########## 900px and up, nothing started ##########");
  const d = await mount([later], true);
  check("desktop: the permanent card (before the first game), and no phone strip", d.container.querySelector(".bnr-pcard")?.getAttribute("data-state") === "before" && d.container.querySelector(".bnr-pm, .bnr-pm-base") === null);
  await React.act(async () => d.root.unmount());
  d.container.remove();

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
