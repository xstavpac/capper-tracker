// Picks Pulse on the Live tab: the chart card (live-pulse-chart.tsx) under the shared LivePortfolioProvider
// (live-pulse.tsx), and the banner it moved out of.
//   - placement: the card is the first thing in the Live page's body (after the sport chips row, before the
//     record by category), in the loading skeleton too; the banner has no Picks Pulse, no overlay, no link to
//     /picks?momentum=live, and its Pulse CSS and phone padding are gone;
//   - network: the board's own poll covers the active sport (the provider asks only for the others); today's
//     snapshot rows are read once on load and again (newer only) when the tab is shown; the 3-day range is read
//     ONCE, only when 3D is chosen (or, with nothing live and no line today, once for the last slate);
//     Continuous / Overlay / Today toggles never read again;
//   - layout (Dec 2026 redesign): the net profit card (green / red / grey), Win rate / Total picks / Winning /
//     Losing tiles, the Cumulative Performance panel with its Best run / Worst drawdown / Current strip, the
//     League Breakdown row (today's picks by league, linking to that league's games), a blue active toggle
//     segment, no dashed run lines;
//   - states: live (green / red pill, Live pill, today's line), inactive with today's line (grey, Inactive tag),
//     inactive with no line today (the last slate, grey, "<day> final" caption, "Today · N upcoming" panel with
//     no split bar or Of decided), inactive with no slate at all (still a card);
//   - 3D: Continuous (one line, the 3-day total as the big number, day marks between the date labels) and Overlay (earlier days as labelled thin grey lines), and the
//     "2 of 3 days logged" note with partial history;
//   - the tiles: win rate of decided picks (pending left out), live of today's picks, winning, losing (finals by
//     their provisional result).
//
// Real components on a jsdom document; global fetch is replaced and counted. No database.
// Run: npx tsx src/components/live/live-pulse-acceptance-test.ts
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { JSDOM } from "jsdom";
import type { LivePortfolioRow } from "@/lib/live-portfolio";
import { slateFinalLabel, slateWeekday } from "@/lib/live-pulse-chart";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
function expect(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, a === e ? "" : `got ${a}, expected ${e}`);
}

const repoRoot = process.cwd();
const strip = (s: string) => s.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\w"'`])\/\/.*$/gm, (_m, pre) => pre);
const source = (rel: string) => strip(readFileSync(join(repoRoot, rel), "utf8"));

const NBA = "basketball_nba";
const MLB = "baseball_mlb";
const DAY = "2026-12-07";
const PREV1 = "2026-12-06";
const PREV2 = "2026-12-05";
const STARTED = new Date(Date.now() - 20 * 60_000).toISOString();
function row(id: string, sportKey: string, home: string, away: string, side: "HOME" | "AWAY" = "HOME"): LivePortfolioRow {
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
    spec: { betType: "MONEYLINE", period: "FULL_GAME", line: null, side, totalSide: null, nrfi: null },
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
// What the NBA feed answers; the delayed-score and final cases swap it.
let nbaGame: ReturnType<typeof game> = NBA_GAME;

// Every 5 minutes from `startMs`, values in cents.
function series(startMs: number, cents: number[]): [number, number][] {
  return cents.map((c, i) => [startMs + i * 5 * 60_000, c]);
}
const H = 3_600_000;
const NOW = Date.now();

type Call = { url: string; method: string };
const calls: Call[] = [];
let todayRows: [number, number][] = [];
let rangeSlates: { day: string; finalAt: number | null; rows: [number, number][] }[] = [];
const scoreUrls = () => calls.filter((c) => c.url.startsWith("/api/live/scores")).map((c) => c.url);
const snapUrls = () => calls.filter((c) => c.url.startsWith("/api/live/snapshots")).map((c) => c.url);
const rangeUrls = () => snapUrls().filter((u) => u.includes("from="));

async function main() {
  console.log("\n########## placement: the page, the banner, the skeleton ##########");
  const page = source("src/app/(app)/live/(board)/page.tsx");
  const body = page.slice(page.indexOf("<ThemedPage frost>"));
  const iCard = body.indexOf("<LivePulseCard />");
  check("the Live page renders the card inside the themed body", iCard > 0);
  check("...before the status-filter row and the record by category (both board and no-board branches)", iCard < body.indexOf("{statusFilter &&") && iCard < body.indexOf("{categoryPanel}"));
  check("...once, outside the Feed / Grid branches (shown on both views)", body.split("<LivePulseCard />").length === 2 && iCard < body.indexOf("showGrid || showFeed ?"));
  const banner = source("src/components/live/live-banner.tsx");
  check("the banner has no Picks Pulse and no overlay", !/PicksPulse|overlay=/.test(banner));
  check("...the banner keeps its title and motto", banner.includes('title="Live" motto="EVERY GAME · EVERY SCORE"'));
  const css = readFileSync(join(repoRoot, "src/components/banners/banner-shared.css"), "utf8") + readFileSync(join(repoRoot, "src/components/banners/live.css"), "utf8");
  check("the Pulse CSS is gone (.pp-*, .bnr-pcard*, .bnr-pm*)", !/\.pp-|\.bnr-pcard|\.bnr-pm|pp-dot|pp-shimmer/.test(css));
  check("...and the phone banner padding that only existed for it", !/data-banner="live"\]\s*\.bnr-body\{padding-bottom:33px\}/.test(css));
  const skel = source("src/components/skeletons/page-skeletons.tsx");
  const live = skel.slice(skel.indexOf("export function LiveSkeleton"));
  check("the loading skeleton draws no Pulse in the banner", !/PicksPulse|overlay=/.test(live));
  check("...and holds the card's slot first in the body, before the record-by-category tiles", live.indexOf("data-pulse-skeleton") > live.indexOf("<ThemedPage frost>") && live.indexOf("data-pulse-skeleton") < live.indexOf("CATEGORY_GRID"));
  {
    const users: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e) && !/-test\.ts$/.test(e) && /\bPicksPulse(Wide|Narrow)?\b|lib\/picks-pulse/.test(strip(readFileSync(p, "utf8")))) users.push(relative(repoRoot, p).replace(/\\/g, "/"));
      }
    };
    walk(join(repoRoot, "src"));
    expect("nothing uses PicksPulse / lib/picks-pulse any more", users, []);
  }
  {
    // The old name may not come back in any string or markup of the app (comments aside).
    const old = new RegExp(["picks", "pulse"].join(" "), "i");
    const named: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx|css)$/.test(e) && !/-test\.ts$/.test(e) && old.test(strip(readFileSync(p, "utf8")))) named.push(relative(repoRoot, p).replace(/\\/g, "/"));
      }
    };
    walk(join(repoRoot, "src"));
    expect("no user-facing mention of the old name remains", named, []);
  }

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
    if (u.startsWith("/api/live/snapshots?from=")) return Promise.resolve({ ok: true, status: 200, json: async () => ({ slates: rangeSlates }) });
    if (u.startsWith("/api/live/snapshots")) return Promise.resolve({ ok: true, status: 200, json: async () => ({ rows: u.includes("since=") ? [] : todayRows }) });
    if (u.includes("sports=")) return Promise.resolve({ ok: true, status: 200, json: async () => ({ scoresBySport: { [MLB]: [MLB_GAME], [NBA]: [nbaGame] } }) });
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ scores: [nbaGame] }) });
  };
  g.fetch = fakeFetch;
  (win as unknown as Record<string, unknown>).fetch = fakeFetch;

  const React = await import("react");
  g.React = React;
  const h = React.createElement;
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { LivePulseProvider, PulseScoresFeed } = await import("./live-pulse");
  const { LivePulseCard } = await import("./live-pulse-chart");
  const { LiveScoresProvider } = await import("./use-live-scores");
  const tick = () => new Promise((r) => setTimeout(r, 0));
  let refreshes = 0;
  const router = { push() {}, replace() {}, prefetch() {}, refresh: () => void refreshes++, back() {}, forward() {} };
  const settle = () =>
    React.act(async () => {
      for (let i = 0; i < 8; i++) await tick();
    });

  async function mount(rows: LivePortfolioRow[], boardMounted: boolean) {
    const container = win.document.createElement("div");
    win.document.body.appendChild(container);
    const root = createRoot(container);
    const board = boardMounted ? h(LiveScoresProvider, { activeSport: NBA, initialScores: [nbaGame as never], children: h(PulseScoresFeed, { sportKey: NBA }) }) : null;
    const tree = h(LivePulseProvider, {
      rows,
      dayKey: DAY,
      serverNowMs: NOW,
      activeSport: NBA,
      boardMounted,
      initialScores: [nbaGame as never],
      children: [h(LivePulseCard, { key: "p" }), board && h("div", { key: "b" }, board)],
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
    await settle();
    return { container, root };
  }
  const card = (c: Element) => c.querySelector("[data-pulse-card]");
  const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  const button = (c: Element, t: string) => Array.from(c.querySelectorAll("button")).find((b) => text(b) === t);
  const click = async (el: Element | undefined) => {
    await React.act(async () => {
      (el as HTMLElement | undefined)?.click();
      await tick();
    });
    await settle();
  };
  const showTab = async () => {
    Object.defineProperty(win.document, "visibilityState", { value: "visible", configurable: true });
    await React.act(async () => {
      win.document.dispatchEvent(new win.Event("visibilitychange"));
      await tick();
    });
    await settle();
  };

  console.log("\n########## live: NBA (board mounted) + MLB picks in progress ##########");
  calls.length = 0;
  todayRows = series(NOW - H / 3, [0, 40, 91, 120]);
  rangeSlates = [
    { day: PREV1, finalAt: null, rows: series(NOW - 26 * H, [0, 150, 300]) },
    { day: DAY, finalAt: null, rows: todayRows },
  ];
  const a = await mount([row("n", NBA, "Los Angeles Lakers", "Boston Celtics"), row("m", MLB, "New York Yankees", "Boston Red Sox")], true);
  const urls = scoreUrls();
  check("the board polls the active sport once (?sport=)", urls.filter((u) => u.includes("?sport=")).length === 1, JSON.stringify(urls));
  expect("the provider requests only the other sport (?sports=MLB)", urls.filter((u) => u.includes("sports=")), ["/api/live/scores?sports=" + MLB]);
  expect("load: one snapshot read, today's whole slate", snapUrls(), ["/api/live/snapshots?day=" + DAY]);
  const ac = card(a.container);
  expect("the live state, net up", [ac?.getAttribute("data-state"), ac?.getAttribute("data-tone")], ["live", "up"]);
  check("...the stat column, the chart panel and the League Breakdown row", !!ac?.querySelector("[data-status]") && !!ac?.querySelector("[data-chart-panel]") && !!ac?.querySelector("[data-leagues]"));
  expect("...the net profit card is green", ac?.querySelector("[data-net-pill]")?.getAttribute("data-net-pill"), "up");
  check("...the chart panel: Cumulative Performance title, no Area item", text(ac?.querySelector("[data-chart-panel]")).startsWith("Cumulative Performance") && !/\bArea\b/.test(text(ac)));
  check("...no dashed caption and no dashed run lines", !/Dashed line|missed snapshots/.test(text(ac)) && !ac?.querySelector("[data-gap]") && !ac?.querySelector('[data-line] [stroke-dasharray]'));
  check("...the toggle's active segment is the blue pill", button(a.container, "Today")?.className.includes("bg-[#1654E4]") === true && button(a.container, "3D")?.className.includes("bg-[#1654E4]") === false);
  check("...tile icons", ["Win rate", "Total picks", "Winning", "Losing"].every((t) => !!ac?.querySelector('[data-tile="' + t + '"] svg')));
  expect("...the headline counts the games live", text(ac?.querySelector("[data-headline]")), "Live performance · 2 games live");
  check("...titled Market Pulse, with the live subtitle", text(ac).includes("Market Pulse") && text(ac).includes("If every game ended at the current score · All sports"));
  check("...the chart is announced as the Market Pulse chart", (ac?.querySelector('svg[role="img"]')?.getAttribute("aria-label") ?? "").startsWith("Market Pulse chart"));
  check("...a Live pill, no Inactive tag", !!ac?.querySelector("[data-live-pill]") && !ac?.querySelector("[data-inactive]"));
  expect("...the big number is the live net (two home MLs up at -110)", text(ac?.querySelector("[data-net]")), "+1.82u");
  expect("...the chip under it is today's ROI (1.82u won on 2u risked: 90.9%), not the old caption", [ac?.querySelector("[data-net-chip]")?.getAttribute("data-net-chip"), text(ac?.querySelector("[data-net-chip]"))], ["up", "▲Up 90.9% ROI"]);
  check("...no 'If every game ended now' caption", !text(ac?.querySelector("[data-net-pill]")).includes("If every game ended now"));
  check("...the dot wave behind the number, glowing while live", (ac?.querySelectorAll("[data-net-pill] circle").length ?? 0) > 100 && !!ac?.querySelector("[data-net-pill].np-breathe"));
  check("...today's line in green / red, ending in a dot at the current value", ac?.querySelectorAll('[data-line="main"]').length === 1 && !!ac?.querySelector("[data-dot]"));
  check("...no 3-day controls yet: Today | 3D only", !!button(a.container, "Today") && !!button(a.container, "3D") && !button(a.container, "Continuous"));
  check("...no link to /picks", a.container.querySelectorAll('a[href^="/picks"]').length === 0);
  expect("...tiles", ["Win rate", "Total picks", "Winning", "Losing"].map((t) => text(ac?.querySelector('[data-tile="' + t + '"] [data-tile-value]'))), ["100%", "2 / 2", "2", "0"]);
  expect("...the strip ends where the line ends", text(ac?.querySelector('[data-run-stat="current"]')), "Current+1.82u");
  expect("...League Breakdown: NBA then MLB, each one live pick up", ["[data-league]"].flatMap((q) => Array.from(ac?.querySelectorAll(q) ?? []).map((el) => el.getAttribute("data-league") + " " + text(el.querySelector("[data-league-net]")) + " " + text(el.querySelector("[data-league-record]")))), [NBA + " +0.91u 1–0 · 100% win rate", MLB + " +0.91u 1–0 · 100% win rate"]);
  check("...each league card opens that league's games", Array.from(ac?.querySelectorAll("[data-league] a") ?? []).map((el) => el.getAttribute("href")).join(",") === "/live?sport=" + NBA + ",/live?sport=" + MLB);
  check("...ROI only in the net card's chip, no At Risk", !/At Risk/.test(text(ac)) && (text(ac).match(/ROI/g) ?? []).length === 1);
  expect("...the quiet cap note under the chart", text(ac?.querySelector("[data-cap-note]")), "Units capped at 5 per pick");
  {
    // Pointing at the chart: a readout of the units and the time at that point, from the points already drawn.
    const surface = ac?.querySelector("[data-hover-surface]");
    check("...a pointer surface over the plot that leaves vertical scrolling to the page", !!surface && (surface as SVGElement).style.touchAction === "pan-y");
    const PE = (win as unknown as { PointerEvent?: typeof win.MouseEvent }).PointerEvent ?? win.MouseEvent;
    await React.act(async () => {
      surface?.dispatchEvent(new PE("pointermove", { bubbles: true, clientX: 10_000 }) as Event);
      await tick();
    });
    const readout = ac?.querySelector("[data-readout]");
    check("...pointing at the right end reads the current net with a time", text(readout).startsWith("+1.82u") && /\d{1,2}:\d{2}\s?(AM|PM)/.test(text(readout)), text(readout));
    await React.act(async () => {
      surface?.dispatchEvent(new PE("pointermove", { bubbles: true, clientX: -10_000 }) as Event);
      await tick();
    });
    check("...pointing at the left end reads the line's start", text(ac?.querySelector("[data-readout]")).startsWith("0.00u"), text(ac?.querySelector("[data-readout]")));
    expect("...hovering reads nothing from the network", calls.filter((c) => c.url.includes("snapshots")).length, 1);
    await React.act(async () => {
      surface?.dispatchEvent(new PE("pointerleave", { bubbles: false, pointerType: "mouse" } as never) as Event);
      await tick();
    });
  }
  expect("live, Today: no range read", rangeUrls().length, 0);
  await showTab();
  expect("tab shown again: one more read, only newer rows", snapUrls(), ["/api/live/snapshots?day=" + DAY, "/api/live/snapshots?day=" + DAY + "&since=" + todayRows[todayRows.length - 1][0]]);

  console.log("\n########## 3D: one range read; Continuous / Overlay ##########");
  calls.length = 0;
  await click(button(a.container, "3D"));
  expect("choosing 3D reads the range once (today and the 2 slates before it)", rangeUrls(), ["/api/live/snapshots?from=" + PREV2 + "&to=" + DAY]);
  const c3 = card(a.container);
  expect("...Continuous by default", c3?.getAttribute("data-mode"), "continuous");
  check("...a short day mark between the two days, a date label per day", c3?.querySelectorAll("[data-divider]").length === 1 && text(c3).includes(slateWeekday(PREV1)));
  check("...one unbroken line across both days, the night cut with no mark (no tick, no idle text)", c3?.querySelectorAll("[data-line]").length === 1 && c3?.querySelectorAll("[data-break]").length === 0 && !/idle/.test(text(c3)));
  check("...straight segments, no curves", !/[CQS]/.test(c3?.querySelector("[data-run]")?.getAttribute("d") ?? "C"));
  expect("...partial history: the note", text(c3?.querySelector("[data-days-note]")), "2 of 3 days logged");
  check("...running-total subtitle", text(c3).includes("Running total, last 2 days · All sports"), text(c3));
  expect("...the big number is that running total (yesterday's +3.00 + today's live +1.82), not today's", [text(c3?.querySelector("[data-net]")), c3?.getAttribute("data-tone")], ["+4.82u", "up"]);
  expect("...the chip compares today with yesterday in units (+1.82 against +3.00)", [c3?.querySelector("[data-net-chip]")?.getAttribute("data-net-chip"), text(c3?.querySelector("[data-net-chip]"))], ["down", "▼Down 1.18u vs yesterday"]);
  await click(button(a.container, "Overlay"));
  const co = card(a.container);
  expect("Overlay", co?.getAttribute("data-mode"), "overlay");
  check("...yesterday as a thin grey line labelled at its end", co?.querySelectorAll('[data-line="ghost"]').length === 1 && text(co).includes(slateWeekday(PREV1) + " +3.0u"), text(co));
  check("...today in the green / red style", co?.querySelectorAll('[data-line="main"]').length === 1);
  expect("...the big number is today's net, the colored line's end", text(co?.querySelector("[data-net]")), "+1.82u");
  expect("...with today's ROI under it", text(co?.querySelector("[data-net-chip]")), "▲Up 90.9% ROI");
  check("...its own subtitle", text(co).includes("Each day by time of day · All sports"));
  await click(button(a.container, "Continuous"));
  await click(button(a.container, "Today"));
  await click(button(a.container, "3D"));
  expect("toggling Continuous / Overlay / Today / 3D again reads nothing more", rangeUrls().length, 1);
  expect("no page refresh on this tab", refreshes, 0);
  await React.act(async () => a.root.unmount());
  a.container.remove();

  console.log("\n########## no board: the provider polls the active sport itself ##########");
  calls.length = 0;
  const b = await mount([row("n", NBA, "Los Angeles Lakers", "Boston Celtics")], false);
  expect("one request, naming the active sport", scoreUrls(), ["/api/live/scores?sports=" + NBA]);
  await React.act(async () => b.root.unmount());
  b.container.remove();

  console.log("\n########## status percentages leave pending out ##########");
  calls.length = 0;
  const later = new Date(NOW + 3 * H).toISOString();
  const pend = (id: string) => ({ ...row(id, NBA, "Chicago Bulls", "Detroit Pistons"), gameTimeIso: later });
  const s = await mount([row("w", NBA, "Los Angeles Lakers", "Boston Celtics"), row("l", NBA, "Los Angeles Lakers", "Boston Celtics", "AWAY"), pend("p1"), pend("p2")], true);
  const sc = card(s.container);
  expect("Total picks counts winning + losing + pending of today's", text(sc?.querySelector('[data-tile="Total picks"] [data-tile-value]')), "4 / 4");
  expect("Win rate: 50% of decided (the 2 pending are not in it)", text(sc?.querySelector('[data-tile="Win rate"]')), "Win rate50%1 / 2");
  await React.act(async () => s.root.unmount());
  s.container.remove();

  console.log("\n########## a delayed score: held, in color, no label ##########");
  calls.length = 0;
  todayRows = series(NOW - H / 3, [0, 91, 91, 91]);
  const oneRow = [row("d", NBA, "Los Angeles Lakers", "Boston Celtics")];
  for (const [what, feedGame] of [
    ["a score 10 minutes old", { ...NBA_GAME, fetchedAt: new Date(Date.now() - 10 * 60_000).toISOString() }],
    ["no score at all", { ...NBA_GAME, scores: null }],
  ] as const) {
    nbaGame = feedGame as never;
    const d = await mount(oneRow, true);
    const dc = card(d.container);
    expect(what + ": still live", dc?.getAttribute("data-state"), "live");
    expect(what + ": the number holds its last value", text(dc?.querySelector("[data-net]")), "+0.91u");
    check(what + ": in color (no grey line, no grayscale), no 'Scores delayed'", dc?.querySelectorAll('[data-line="main"]').length === 1 && !dc?.querySelector('[data-line="grey"]') && !d.container.innerHTML.includes("grayscale") && !/Scores delayed/i.test(text(dc)));
    await React.act(async () => d.root.unmount());
    d.container.remove();
  }

  console.log("\n########## final, not graded yet: the tiles agree with the number ##########");
  calls.length = 0;
  nbaGame = { ...NBA_GAME, status: "final" };
  const u = await mount([row("w", NBA, "Los Angeles Lakers", "Boston Celtics"), row("w2", NBA, "Los Angeles Lakers", "Boston Celtics"), row("l", NBA, "Los Angeles Lakers", "Boston Celtics", "AWAY")], true);
  const uc = card(u.container);
  expect("the number counts the finals", text(uc?.querySelector("[data-net]")), "+0.82u");
  expect("...and so do the tiles", ["Winning", "Losing", "Win rate"].map((t) => text(uc?.querySelector('[data-tile="' + t + '"] [data-tile-value]'))), ["2", "1", "67%"]);
  expect("...and the league card", text(uc?.querySelector('[data-league="' + NBA + '"] [data-league-net]')), "+0.82u");
  expect("...with nothing in play it is inactive", uc?.getAttribute("data-state"), "inactive");
  await React.act(async () => u.root.unmount());
  u.container.remove();
  nbaGame = NBA_GAME;

  console.log("\n########## inactive, today's line: games done for the day ##########");
  calls.length = 0;
  const early = new Date(NOW - 10 * H).toISOString();
  const graded = (id: string, status: string, net: number) => ({ ...row(id, NBA, "Los Angeles Lakers", "Boston Celtics"), gameTimeIso: early, status, netUnits: net });
  todayRows = series(NOW - 9 * H, [0, 91, 182, 82]);
  const f = await mount([graded("w1", "WIN", 0.91), graded("w2", "WIN", 0.91), graded("l1", "LOSS", -1)], true);
  const fc = card(f.container);
  expect("inactive, neutral tone", [fc?.getAttribute("data-state"), fc?.getAttribute("data-tone")], ["inactive", "neutral"]);
  expect("...a neutral grey net card", fc?.querySelector("[data-net-pill]")?.getAttribute("data-net-pill"), "neutral");
  check("...today's games have run: no games live, no last-slate caption", text(fc?.querySelector("[data-headline]")) === "No games live" && !fc?.querySelector("[data-net-caption]"));
  check("...the Inactive tag and the last-slate subtitle", text(fc?.querySelector("[data-inactive]")) === "Inactive" && text(fc).includes("No games live · showing the last slate"));
  check("...today's curve, greyed", fc?.querySelectorAll('[data-line="grey"]').length === 1 && fc?.querySelectorAll('[data-line="main"]').length === 0);
  check("...no Live pill", !fc?.querySelector("[data-live-pill]"));
  expect("...the league card holds the graded results", text(fc?.querySelector('[data-league="' + NBA + '"] [data-league-record]')), "2–1 · 67% win rate");
  expect("...today has a line: no range read", rangeUrls().length, 0);
  await React.act(async () => f.root.unmount());
  f.container.remove();

  console.log("\n########## inactive, no line today: the last slate logged ##########");
  calls.length = 0;
  todayRows = [];
  rangeSlates = [
    { day: PREV2, finalAt: null, rows: series(NOW - 50 * H, [0, -100]) },
    { day: PREV1, finalAt: NOW - 24 * H, rows: [...series(NOW - 30 * H, [0, 200, 350]), [NOW - 24 * H, 610]] },
  ];
  const before = (id: string) => ({ ...row(id, NBA, "Los Angeles Lakers", "Boston Celtics"), gameTimeIso: later });
  const e = await mount([before("b1")], true);
  const ec = card(e.container);
  expect("one range read for the fallback (today's read came back empty)", rangeUrls(), ["/api/live/snapshots?from=" + PREV2 + "&to=" + DAY]);
  expect("inactive", ec?.getAttribute("data-state"), "inactive");
  check("...the last slate's curve, greyed (never an empty card)", (ec?.querySelectorAll('[data-line="grey"]').length ?? 0) > 0 && !ec?.querySelector('[data-line="main"]'));
  check("...its 6 idle hours before the final row cut out: one unbroken line, no tick, no idle text", ec?.querySelectorAll('[data-line="grey"]').length === 1 && ec?.querySelectorAll("[data-break]").length === 0 && !/idle/.test(text(ec)));
  expect("...the number is that slate's settled result (its final row)", text(ec?.querySelector("[data-net]")), "+6.10u");
  expect("...captioned with that slate's date", text(ec?.querySelector("[data-net-caption]")), slateFinalLabel(PREV1));
  expect("...in the neutral grey pill", ec?.querySelector("[data-net-pill]")?.getAttribute("data-net-pill"), "neutral");
  check("...no chip and no glow on the last slate's result", !ec?.querySelector("[data-net-chip]") && !ec?.querySelector("[data-net-pill].np-breathe"));
  check("...subtitle", text(ec).includes("No games live · showing the last slate"));
  expect("...the headline: Today · 1 upcoming", text(ec?.querySelector("[data-headline]")), "Today · 1 upcoming");
  expect("...no win rate and no live picks until something starts", ["Win rate", "Total picks"].map((t) => text(ec?.querySelector('[data-tile="' + t + '"]'))), ["Win rate—None decided yet", "Total picks0 / 1None started yet"]);
  check("...the grey line has its fill and no stray slivers (one fill shape at most)", (ec?.querySelectorAll("[data-area]").length ?? 0) <= 1);
  calls.length = 0;
  await click(button(e.container, "3D"));
  expect("3D after the fallback: the range is already held, no second read", rangeUrls().length, 0);
  expect("...Continuous starts day 2 from day 1's settled result (−1.00 + 6.10): the big number is the running total", text(card(e.container)?.querySelector("[data-net]")), "+5.10u");
  check("...with no single-day final caption under it", !card(e.container)?.querySelector("[data-net-caption]"));
  await React.act(async () => e.root.unmount());
  e.container.remove();

  console.log("\n########## inactive, nothing logged at all ##########");
  calls.length = 0;
  rangeSlates = [];
  const n = await mount([], true);
  const nc = card(n.container);
  check("the card is still there, with a flat line and a note", !!nc && text(nc).includes("No slates logged yet"));
  check("...and its stat column, and an empty League Breakdown", !!nc?.querySelector("[data-status]") && text(nc?.querySelector("[data-leagues]")).includes("No picks today yet."));
  check("no provider poll", !scoreUrls().some((u) => u.includes("sports=")), JSON.stringify(scoreUrls()));
  await React.act(async () => n.root.unmount());
  n.container.remove();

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
