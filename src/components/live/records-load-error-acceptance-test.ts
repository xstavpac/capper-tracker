// A client read that fails must end its loading state and offer Retry: the capper records in Grid
// Live's panel (GameDetailPanel) and Feed Live's expander (GamePicksExpander), and Momentum's 7D / 30D
// (MomentumCard). Both ways of failing are covered: the call throws (offline) and it comes back with no
// usable answer (an error page, or the action's own error result).
//
// The real components are rendered on a jsdom document; only the server actions they call are replaced.
// Run: npx tsx src/components/live/records-load-error-acceptance-test.ts
// Exits non-zero if any assertion fails.

import { JSDOM } from "jsdom";
import type { ExpanderPick } from "@/components/live/game-picks-expander";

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

// How the next calls answer.
type Answer = "ok" | "throw" | "empty" | "error";
let answer: Answer = "throw";
let recordCalls = 0;
let momentumCalls = 0;
replaceModule("../../server/actions/picks", {
  getLeagueRecordsAction: async () => {
    recordCalls++;
    if (answer === "throw") throw new TypeError("Failed to fetch");
    if (answer === "empty") return undefined;
    return { records: {}, streaks: {}, last20: {} };
  },
});
replaceModule("../../server/actions/momentum-daily", {
  loadMomentumDailyAction: async () => {
    momentumCalls++;
    if (answer === "throw") throw new TypeError("Failed to fetch");
    if (answer === "empty") return undefined;
    if (answer === "error") return { success: false, error: "Couldn't load the range." };
    return { success: true, rows: [] };
  },
});
replaceModule("../../server/actions/parlay-slip", { getSlipPickStatesAction: async () => ({}) });

const FUTURE = "2099-01-01T00:00:00.000Z";
const PICK: ExpanderPick = {
  pickId: "p1", capperId: "c1", capperName: "Capper One", capperColorTag: null, capperIsFavorite: false,
  category: null, leagueName: "MLB", gameId: "g1", gameLabel: "Pirates @ Cubs", betDetail: "Cubs ML",
  odds: -110, units: 1, status: "PENDING", betType: "MONEYLINE", period: "FULL_GAME", rawBetDetail: "Cubs ML", line: null,
  homeTeam: "Chicago Cubs", awayTeam: "Pittsburgh Pirates", gameTime: FUTURE, teamGroup: "HOME", teamLabel: "Cubs", teamColor: null,
};

async function main() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/live" });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.self = win;
  g.document = win.document;
  g.getComputedStyle = win.getComputedStyle.bind(win);
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const React = await import("react");
  // tsx compiles the components' JSX to React.createElement (tsconfig "jsx": "preserve"), with no import of its own.
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { ParlayPoolProvider } = await import("../parlay/parlay-pool-context");
  const { GamePicksExpander } = await import("./game-picks-expander");
  const { GameDetailPanel } = await import("./team-picks-panel");
  const { buildGridLiveGamePanelData } = await import("./grid-live-team-panel-data");
  const { MomentumCard } = await import("../picks/momentum-card");
  const h = React.createElement;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const router = { push: () => {}, replace: () => {}, prefetch: () => {}, refresh: () => {}, back: () => {}, forward: () => {} };

  async function mount(view: React.ReactElement) {
    const container = win.document.createElement("div");
    win.document.body.appendChild(container);
    const root = createRoot(container);
    await React.act(async () => {
      root.render(h(AppRouterContext.Provider, { value: router as never }, h(ParlayPoolProvider, { userId: "u", children: null }, view)));
      await tick();
    });
    return { container, root };
  }
  const click = (el: Element | null | undefined) =>
    React.act(async () => {
      (el as HTMLElement | null | undefined)?.click();
      await tick();
    });
  const button = (c: Element, text: string) => Array.from(c.querySelectorAll("button")).find((b) => (b.textContent ?? "").trim() === text);
  const alerts = (c: Element) => Array.from(c.querySelectorAll('[role="alert"]')).map((a) => a.textContent);
  const has = (c: Element, text: string) => (c.textContent ?? "").includes(text);

  for (const mode of ["throw", "empty"] as const) {
    console.log(`\n########## Grid Live panel: ${mode} ##########`);
    answer = mode;
    recordCalls = 0;
    const data = buildGridLiveGamePanelData({ homeTeam: "Chicago Cubs", awayTeam: "Pittsburgh Pirates" }, "baseball_mlb", "MLB", [PICK]);
    const { container, root } = await mount(h(GameDetailPanel, { data, commenceTime: FUTURE, pickCount: 1 }));
    expect("one error with Retry, on the section that has the pick", alerts(container), ["Couldn't load recordsRetry"]);
    check("loading ended", !has(container, "Loading record"));
    check("the pick is still listed", has(container, "Capper One"));
    check("no 'no history' line for a record that was never read", !/history/i.test(container.textContent ?? ""));
    await click(button(container, "Retry"));
    expect("still failing: asked again, error again", [recordCalls, alerts(container).length], [2, 1]);
    answer = "ok";
    await click(button(container, "Retry"));
    expect("Retry that works: asked again, error gone", [recordCalls, alerts(container).length], [3, 0]);
    await React.act(async () => root.unmount());
    container.remove();

    console.log(`\n########## Feed expander: ${mode} ##########`);
    answer = mode;
    recordCalls = 0;
    const feed = await mount(h(GamePicksExpander, { picks: [PICK] }));
    await click(feed.container.querySelector("button"));
    expect("one error with Retry", alerts(feed.container), ["Couldn't load recordsRetry"]);
    check("loading ended", !has(feed.container, "Loading record"));
    answer = "ok";
    await click(button(feed.container, "Retry"));
    expect("Retry that works: asked again, error gone, list still open", [recordCalls, alerts(feed.container).length, has(feed.container, "Capper One")], [2, 0, true]);
    await React.act(async () => feed.root.unmount());
    feed.container.remove();
  }

  for (const mode of ["throw", "empty", "error"] as const) {
    console.log(`\n########## Momentum 7D: ${mode} ##########`);
    answer = mode;
    momentumCalls = 0;
    const { container, root } = await mount(
      h(MomentumCard, { events: [], unstamped: 0, uniqueEvents: [], uniqueUnstamped: 0, tileNet: 0, isToday: true, todayKey: "2026-11-30", rangeFilters: {} })
    );
    const title = () => container.querySelector("h2")?.textContent;
    await click(button(container, "7D"));
    expect("error with Retry", alerts(container), ["Couldn't load 7DRetry"]);
    check("loading ended", !has(container, "Loading…"));
    check("the Today chart stays, under its own headline", title() === "Today's Momentum" && has(container, "No picks graded yet today"), String(title()));
    await click(button(container, "Today"));
    expect("back on Today: no error", alerts(container).length, 0);
    await click(button(container, "7D"));
    expect("asked again on return", momentumCalls, 2);
    answer = "ok";
    await click(button(container, "Retry"));
    expect("Retry that works: asked again, error gone, 7-day view", [momentumCalls, alerts(container).length, title()], [3, 0, "7-Day Momentum"]);
    answer = mode;
    await click(button(container, "30D"));
    expect("30D fails after 7D: its own error over the kept 7-day chart", [alerts(container), title()], [["Couldn't load 30DRetry"], "7-Day Momentum"]);
    await React.act(async () => root.unmount());
    container.remove();
  }

  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
