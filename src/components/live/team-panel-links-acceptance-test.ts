// Grid Live's panel (GameDetailPanel): each team's column header and the "Away @ Home" line open that team's
// profile through TeamLink. The record and pick count stay outside the link, a click reaches no parent, and the
// Totals group stays plain text. College names link through their own league's list (fetched only for a college
// game); a name that list doesn't have stays plain text.
//
// The real components are rendered on a jsdom document; fetch and the server actions are replaced.
// Run: npx tsx src/components/live/team-panel-links-acceptance-test.ts
// Exits non-zero if any assertion fails.

import { JSDOM } from "jsdom";
import type { ExpanderPick } from "@/components/live/game-picks-expander";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  console.log(`${a === e ? "PASS" : "FAIL"}: ${label}${a === e ? "" : `  got ${a}, expected ${e}`}`);
  if (a !== e) failures++;
}

function replaceModule(path: string, exports: Record<string, unknown>) {
  const resolved = require.resolve(path);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports } as unknown as NodeJS.Module;
}
replaceModule("../../server/actions/picks", { getLeagueRecordsAction: async () => ({ records: {}, streaks: {}, last20: {} }) });
replaceModule("../../server/actions/parlay-slip", { getSlipPickStatesAction: async () => ({}) });

const team = (slug: string, displayName: string, shortName: string, abbreviation: string, sportKey = "basketball_nba") => ({
  sportKey, slug, displayName, shortName, abbreviation, aliases: [],
});
const profileRequests: string[] = [];
const indexRequests: string[] = [];
globalThis.fetch = (async (url: string) => {
  if (url === "/api/teams/index") {
    indexRequests.push(url);
    return Response.json({ teams: [team("utah-jazz", "Utah Jazz", "Jazz", "UTA"), team("portland-trail-blazers", "Portland Trail Blazers", "Trail Blazers", "POR")] });
  }
  if (url === "/api/teams/index?league=basketball_ncaab") {
    indexRequests.push(url);
    return Response.json({ teams: [team("duke-blue-devils", "Duke Blue Devils", "Duke", "DUKE", "basketball_ncaab"), team("kansas-jayhawks", "Kansas Jayhawks", "Kansas", "KU", "basketball_ncaab")] });
  }
  profileRequests.push(url);
  return new Response("", { status: 404 });
}) as typeof fetch;

const PICK: ExpanderPick = {
  pickId: "p1", capperId: "c1", capperName: "Capper One", capperColorTag: null, capperIsFavorite: false,
  category: null, leagueName: "NBA", gameId: "g1", gameLabel: "Jazz @ Trail Blazers", betDetail: "Jazz ML",
  odds: -110, units: 1, status: "PENDING", betType: "MONEYLINE", period: "FULL_GAME", rawBetDetail: "Jazz ML", line: null,
  homeTeam: "Portland Trail Blazers", awayTeam: "Utah Jazz", gameTime: "2099-01-01T00:00:00.000Z", teamGroup: "AWAY", teamLabel: "Jazz", teamColor: null,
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
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { ParlayPoolProvider } = await import("../parlay/parlay-pool-context");
  const { GameDetailPanel } = await import("./team-picks-panel");
  const { buildGridLiveGamePanelData } = await import("./grid-live-team-panel-data");
  const h = React.createElement;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const router = { push: () => {}, replace: () => {}, prefetch: () => {}, refresh: () => {}, back: () => {}, forward: () => {} };

  let parentClicks = 0;
  async function mount(game: { homeTeam: string; awayTeam: string }, sportKey: string, sportName: string, picks: ExpanderPick[]) {
    const container = win.document.createElement("div");
    win.document.body.appendChild(container);
    const root = createRoot(container);
    const data = buildGridLiveGamePanelData(game, sportKey, sportName, picks, undefined, { away: "5-17", home: "14-7" });
    const panel = h(GameDetailPanel, { data, commenceTime: PICK.gameTime as string, pickCount: picks.length });
    await React.act(async () => {
      root.render(
        h(AppRouterContext.Provider, { value: router as never }, h(ParlayPoolProvider, { userId: "u", children: null }, h("div", { onClick: () => parentClicks++ }, panel)))
      );
      await tick();
      await tick();
    });
    return { container, root };
  }
  const links = (c: Element, scope: string) => Array.from(c.querySelectorAll(`${scope} [data-team-link]`));
  const click = (el: Element) =>
    React.act(async () => {
      (el as HTMLElement).click();
      await tick();
    });

  const nba = await mount({ homeTeam: "Portland Trail Blazers", awayTeam: "Utah Jazz" }, "basketball_nba", "NBA", [
    PICK,
    { ...PICK, pickId: "p2", teamGroup: "TOTALS", betType: "TOTAL", betDetail: "Over 220", rawBetDetail: "Over 220", line: 220 },
  ]);
  const header = links(nba.container, "h2");
  const columns = links(nba.container, ".lv-team");
  expect("matchup line links both teams", header.map((l) => l.getAttribute("data-team-link")), ["utah-jazz", "portland-trail-blazers"]);
  expect("both column headers link their team, Totals does not", columns.map((l) => l.getAttribute("data-team-link")), ["utah-jazz", "portland-trail-blazers"]);
  expect("record and pick count are outside the link", columns.map((l) => l.textContent), ["Jazz", "Trail Blazers"]);

  for (const [i, link] of [...header, ...columns].entries()) {
    await click(link);
    const modals = win.document.querySelectorAll("[data-team-profile-backdrop]");
    const slug = link.getAttribute("data-team-link") as string;
    expect(`link ${i + 1} (${slug}) opens one modal`, modals.length, 1);
    await click(modals[0]);
    expect(`link ${i + 1} closes on the backdrop`, win.document.querySelectorAll("[data-team-profile-backdrop]").length, 0);
  }
  expect("each team's profile was asked for once", profileRequests, [
    "/api/teams/profile?sport=basketball_nba&team=utah-jazz",
    "/api/teams/profile?sport=basketball_nba&team=portland-trail-blazers",
  ]);
  expect("no click reached the panel's parent", parentClicks, 0);
  await React.act(async () => nba.root.unmount());
  nba.container.remove();

  expect("an NBA-only page never loads a college list", indexRequests, ["/api/teams/index"]);
  const college = await mount({ homeTeam: "Duke Blue Devils", awayTeam: "Kansas Jayhawks" }, "basketball_ncaab", "NCAAB", []);
  expect("a college game links both teams through the NCAAB list", links(college.container, "h2").map((l) => l.getAttribute("data-team-link")), ["kansas-jayhawks", "duke-blue-devils"]);
  expect("the NCAAB list was fetched once", indexRequests, ["/api/teams/index", "/api/teams/index?league=basketball_ncaab"]);
  await click(links(college.container, "h2")[0]);
  expect("a college link asks for its NCAAB profile", profileRequests[profileRequests.length - 1], "/api/teams/profile?sport=basketball_ncaab&team=kansas-jayhawks");
  await click(win.document.querySelectorAll("[data-team-profile-backdrop]")[0]);
  await React.act(async () => college.root.unmount());
  const unknown = await mount({ homeTeam: "Grace Christian Tigers", awayTeam: "Kansas Jayhawks" }, "basketball_ncaab", "NCAAB", []);
  expect("a college name the list doesn't have stays plain text", links(unknown.container, "h2").map((l) => l.getAttribute("data-team-link")), ["kansas-jayhawks"]);
  expect("its names are still printed", (unknown.container.querySelector("h2")?.textContent ?? "").includes("Grace Christian Tigers"), true);
  await React.act(async () => unknown.root.unmount());

  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
