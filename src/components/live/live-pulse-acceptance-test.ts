// Picks Pulse on the Live tab (live-pulse.tsx + the shared LivePortfolioProvider): the banner link, the
// empty state, and the network rule - the board's own poll covers the active sport, so the provider's
// /api/live/scores?sports= request never names it (no sport polled twice), while another sport's started pick
// is still polled. A tab with no board polls the active sport itself. A final never refreshes the page here.
// The card is permanent: no heartbeat exists any more (the banner's art is empty), and the card renders in every
// state - loading (no provider), live, finished, before the first game, no picks - with "Full chart" in each.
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
  check("the Live banner draws no art on the right (the heartbeat is gone)", LIVE_BANNER.art("t") === null);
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
      children: [h(PicksPulse, { key: "p" }), board && h("div", { key: "b" }, board)],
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
  const card = a.container.querySelector(".bnr-pcard");
  expect("games in progress: the live state", card?.getAttribute("data-state"), "live");
  check("...a pulsing dot, no Inactive pill", !!card?.querySelector(".bnr-pcard-dot.pp-live") && !card?.querySelector(".bnr-pcard-idle"));
  check("no heartbeat parts anywhere", a.container.querySelector(".bnr-lv-heart, .bnr-lv-wavehl, .bnr-lv-wball") === null);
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

  const cardOf = (c: Element) => c.querySelector(".bnr-pcard");
  const pillText = (c: Element) => Array.from(c.querySelectorAll(".bnr-pcard-counts > span")).map((e) => e.textContent);

  console.log("\n########## picks today, none started: before the first game ##########");
  calls.length = 0;
  const at = new Date(Date.now() + 3 * 3_600_000);
  const later = (id: string) => ({ ...row(id, NBA, "Los Angeles Lakers", "Boston Celtics"), gameTimeIso: at.toISOString() });
  const d = await mount([later("n1"), later("n2")], true);
  const dc = cardOf(d.container);
  expect("the before state", dc?.getAttribute("data-state"), "before");
  check("...grey dot and the Inactive pill", !!dc?.querySelector(".bnr-pcard-dot.is-grey") && dc?.querySelector(".bnr-pcard-idle")?.textContent === "Inactive");
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  expect("...First game starts <earliest game time, local>", dc?.querySelector(".bnr-pcard-note")?.textContent, "First game starts " + time);
  expect("...one chip: N picks waiting", pillText(d.container), ["2 picks waiting"]);
  check("...no line drawn, only the dashed zero line", dc?.querySelectorAll("svg path").length === 1 && !dc?.querySelector(".bnr-pcard-end"));
  check("...Full chart still there", d.container.querySelector("a")?.getAttribute("href") === "/picks?momentum=live");
  await React.act(async () => d.root.unmount());
  d.container.remove();

  console.log("\n########## games finished, none in progress: inactive ##########");
  calls.length = 0;
  const early = new Date(Date.now() - 10 * 3_600_000).toISOString();
  const graded = (id: string, status: string, net: number) => ({ ...row(id, NBA, "Los Angeles Lakers", "Boston Celtics"), gameTimeIso: early, status, netUnits: net });
  const f = await mount([graded("w1", "WIN", 0.91), graded("w2", "WIN", 0.91), graded("l1", "LOSS", -1), { ...later("p1"), homeTeam: "Chicago Bulls", awayTeam: "Detroit Pistons" }], true);
  const fc = cardOf(f.container);
  expect("the finished state", fc?.getAttribute("data-state"), "finished");
  check("...greyer frame, grey dot, Inactive", !!fc?.classList.contains("is-idle") && !!fc?.querySelector(".bnr-pcard-dot.is-grey") && !!fc?.querySelector(".bnr-pcard-idle"));
  expect("...chips: won / lost / pending", pillText(f.container), ["2 won", "1 lost", "1 pending"]);
  check("...no First game note", !fc?.querySelector(".bnr-pcard-note"));
  await React.act(async () => f.root.unmount());
  f.container.remove();

  console.log("\n########## no picks at all today ##########");
  calls.length = 0;
  const c = await mount([], true);
  const cc = cardOf(c.container);
  expect("the empty state, card still rendered", cc?.getAttribute("data-state"), "empty");
  check("...dashed zero line only: no text, no chips, no Inactive pill", cc?.querySelectorAll("svg path").length === 1 && pillText(c.container).length === 0 && !cc?.querySelector(".bnr-pcard-note, .bnr-pcard-idle"));
  check("...Full chart still there", c.container.querySelector("a")?.textContent?.includes("Full chart") === true);
  check("no provider poll", !scoreUrls().some((u) => u.includes("sports=")), JSON.stringify(scoreUrls()));
  await React.act(async () => c.root.unmount());
  c.container.remove();

  console.log("\n########## no provider yet (the /live loading skeleton): loading ##########");
  const lcont = win.document.createElement("div");
  win.document.body.appendChild(lcont);
  const lroot = createRoot(lcont);
  await React.act(async () => {
    lroot.render(h(AppRouterContext.Provider, { value: router as never }, h(PicksPulse)));
    await tick();
  });
  const lc = cardOf(lcont);
  expect("the loading state", lc?.getAttribute("data-state"), "loading");
  check("...light grey static dot, three placeholder pills, dashed line only", !!lc?.querySelector(".bnr-pcard-dot.is-loading") && lc?.querySelectorAll(".bnr-pcard-ph").length === 3 && lc?.querySelectorAll("svg path").length === 1);
  check("...Full chart still there", lcont.querySelector("a")?.getAttribute("href") === "/picks?momentum=live");
  await React.act(async () => lroot.unmount());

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
