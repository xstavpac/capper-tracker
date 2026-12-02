// Picks Pulse on the Live tab (live-pulse.tsx + the shared LivePortfolioProvider): the banner link, the
// empty state, and the network rule - the board's own poll covers the active sport, so the provider's
// /api/live/scores?sports= request never names it (no sport polled twice), while another sport's started pick
// is still polled. A tab with no board polls the active sport itself. A final never refreshes the page here.
// The switch with the banner's heartbeat (banners/live.tsx art): with a line up the heartbeat is NOT in the DOM
// (LiveHeartbeat, a conditional render - not CSS); with nothing started it is, and the Pulse is not.
//
// Real components on a jsdom document; global fetch is replaced and counted. No database.
// Run: npx tsx src/components/live/live-pulse-acceptance-test.ts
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

const NBA = "basketball_nba";
const MLB = "baseball_mlb";
const STARTED = new Date(Date.now() - 20 * 60_000).toISOString();
function row(id: string, sportKey: string, home: string, away: string): LivePortfolioRow {
  return {
    id,
    units: 1,
    odds: -110,
    betType: "MONEYLINE",
    line: null,
    sportKey,
    homeTeam: home,
    awayTeam: away,
    gameTimeIso: STARTED,
    gameNumber: null,
    status: "PENDING",
    netUnits: null,
    spec: { betType: "MONEYLINE", period: "FULL_GAME", line: null, side: "HOME", totalSide: null, nrfi: null },
  };
}
function game(id: string, home: string, away: string) {
  return {
    id,
    homeTeam: home,
    awayTeam: away,
    status: "live",
    scores: [
      { name: home, score: "5" },
      { name: away, score: "2" },
    ],
    commenceTime: STARTED,
    inningHalf: null,
    inningOrdinal: null,
    innings: null,
    fetchedAt: new Date().toISOString(),
  };
}
const NBA_GAME = game("n1", "Los Angeles Lakers", "Boston Celtics");
const MLB_GAME = game("m1", "New York Yankees", "Boston Red Sox");

type Call = { url: string; method: string };
const calls: Call[] = [];
const scoreUrls = () => calls.filter((c) => c.url.startsWith("/api/live/scores")).map((c) => c.url);

async function main() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/live", pretendToBeVisual: true });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.self = win;
  g.document = win.document;
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const fakeFetch = (url: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    const u = String(url);
    calls.push({ url: u, method });
    if (u.startsWith("/api/live/snapshots")) return Promise.resolve({ ok: true, status: method === "POST" ? 204 : 200, json: async () => ({ rows: [] }) });
    if (u.includes("sports=")) return Promise.resolve({ ok: true, status: 200, json: async () => ({ scoresBySport: { [MLB]: [MLB_GAME], [NBA]: [NBA_GAME] } }) });
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ scores: [NBA_GAME] }) });
  };
  g.fetch = fakeFetch;
  (win as unknown as Record<string, unknown>).fetch = fakeFetch;

  const React = await import("react");
  g.React = React;
  const h = React.createElement;
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { LivePulseProvider, PulseScoresFeed, PicksPulse } = await import("./live-pulse");
  const { LiveScoresProvider } = await import("./use-live-scores");
  const { LIVE_BANNER } = await import("@/components/banners/live");
  const tick = () => new Promise((r) => setTimeout(r, 0));
  let refreshes = 0;
  const router = { push() {}, replace() {}, prefetch() {}, refresh: () => void refreshes++, back() {}, forward() {} };

  async function mount(rows: LivePortfolioRow[], boardMounted: boolean) {
    const container = win.document.createElement("div");
    win.document.body.appendChild(container);
    const root = createRoot(container);
    const board = boardMounted ? h(LiveScoresProvider, { activeSport: NBA, initialScores: [NBA_GAME as never], children: h(PulseScoresFeed, { sportKey: NBA }) }) : null;
    const tree = h(LivePulseProvider, {
      rows,
      dayKey: "2026-12-01",
      serverNowMs: Date.now(),
      activeSport: NBA,
      boardMounted,
      initialScores: [NBA_GAME as never],
      // The banner's art (the heartbeat) beside the Pulse overlay, both under the provider as on /live.
      children: [h("svg", { key: "art" }, LIVE_BANNER.art("t")), h(PicksPulse, { key: "p" }), board && h("div", { key: "b" }, board)],
    });
    await React.act(async () => {
      root.render(h(AppRouterContext.Provider, { value: router as never }, tree));
      await tick();
    });
    // useSafePoll takes its first poll a second after mounting.
    await React.act(async () => {
      await new Promise((r) => setTimeout(r, 1_300));
      for (let i = 0; i < 6; i++) await tick();
    });
    return { container, root };
  }

  console.log("\n########## NBA (active, board mounted) + MLB picks started ##########");
  calls.length = 0;
  const a = await mount([row("n", NBA, "Los Angeles Lakers", "Boston Celtics"), row("m", MLB, "New York Yankees", "Boston Red Sox")], true);
  const urls = scoreUrls();
  check("the board polls the active sport once (?sport=)", urls.filter((u) => u.includes("?sport=")).length === 1, JSON.stringify(urls));
  expect("the provider requests only the other sport (?sports=MLB)", urls.filter((u) => u.includes("sports=")), ["/api/live/scores?sports=" + MLB]);
  const link = a.container.querySelector("a");
  expect("one link, \"Full chart\", to /picks on the Live view", link?.getAttribute("href"), "/picks?momentum=live");
  expect("...with its aria-label", link?.getAttribute("aria-label"), "Picks Pulse: open live chart");
  check("Pulse up: the heartbeat is not rendered (replaced, not overlaid)", a.container.querySelector(".bnr-lv-heart") === null && a.container.querySelector(".bnr-pulse") !== null);
  check("...nor any of its parts (waveform highlight, travelling ball)", a.container.querySelector(".bnr-lv-wavehl, .bnr-lv-wball") === null);
  const card = a.container.querySelector(".bnr-pcard");
  check("...a card: one link, labelled Full chart", a.container.querySelectorAll("a").length === 1 && (link?.textContent ?? "").includes("Full chart"), link?.textContent ?? "");
  check("...a line and a count row (2 winning)", !!card?.querySelector("svg path") && (card?.textContent ?? "").includes("2 winning"), card?.textContent ?? "");
  check("...titled Picks Pulse, no units or ROI", (card?.textContent ?? "").includes("Picks Pulse") && !/u|units|ROI|%/.test(card?.textContent ?? ""), card?.textContent ?? "");
  expect("no page refresh on this tab", refreshes, 0);
  const posts = calls.filter((c) => c.method === "POST");
  check("at most one timed snapshot write from this tab (the server enforces the gap)", posts.length <= 1, String(posts.length));
  await React.act(async () => a.root.unmount());
  a.container.remove();

  console.log("\n########## no board: the provider polls the active sport itself ##########");
  calls.length = 0;
  const b = await mount([row("n", NBA, "Los Angeles Lakers", "Boston Celtics")], false);
  expect("one request, naming the active sport", scoreUrls(), ["/api/live/scores?sports=" + NBA]);
  await React.act(async () => b.root.unmount());
  b.container.remove();

  console.log("\n########## nothing started today: the empty state ##########");
  calls.length = 0;
  const later = { ...row("n", NBA, "Los Angeles Lakers", "Boston Celtics"), gameTimeIso: new Date(Date.now() + 3 * 3_600_000).toISOString() };
  const d = await mount([later], true);
  check("picks today, none started: the heartbeat is rendered and there is no Pulse", d.container.querySelector(".bnr-lv-heart") !== null && d.container.querySelector(".bnr-pulse") === null);
  await React.act(async () => d.root.unmount());
  d.container.remove();

  calls.length = 0;
  const c = await mount([], true);
  check("no link, so the banner keeps its heartbeat", !c.container.querySelector("a"));
  check("empty state: the heartbeat IS rendered, and the Pulse is not", c.container.querySelector(".bnr-lv-heart") !== null && c.container.querySelector(".bnr-pulse") === null);
  check("no provider poll", !scoreUrls().some((u) => u.includes("sports=")), JSON.stringify(scoreUrls()));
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
