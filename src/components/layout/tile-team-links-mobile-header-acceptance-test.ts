// Three UI rules, on the real components (jsdom; fetch and the server actions are replaced):
//   - the Games list tile (GridLiveGameList) is one button with no team links inside: a tap anywhere on it,
//     team names included, selects that game;
//   - parlay legs' team names (the generator's cards, Hybrid, My Parlays) open the team profile for a pro league,
//     are plain text for NCAAF / NCAAB, reach no parent handler and don't open Swap; the profile is asked for
//     only on the tap;
//   - the header: below md, two compact buttons (Drop Catalog, Parlay Generator); from md, Drop Catalog as before
//     and no Parlay button. jsdom has no layout, so the widths are pinned as classes.
// Pure - no DB. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/components/layout/tile-team-links-mobile-header-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { GeneratorGame, GeneratorPick } from "@/lib/parlay/auto-generate";
import type { GeneratorSnapshot } from "@/lib/parlay/generator";
import type { GenerateRequest } from "@/server/actions/parlay-generate";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  console.log(`${a === e ? "PASS" : "FAIL"}: ${label}${a === e ? "" : `  got ${a}, expected ${e}`}`);
  if (a !== e) failures++;
}

const FUTURE = "2099-06-01T23:00:00.000Z";
const SLATE: { league: string; away: string; home: string; short: string }[] = [
  { league: "NBA", away: "Miami Heat", home: "Indiana Pacers", short: "Heat @ Pacers" },
  { league: "NBA", away: "Utah Jazz", home: "Chicago Bulls", short: "Jazz @ Bulls" },
  { league: "NCAAF", away: "Georgia Bulldogs", home: "Alabama Crimson Tide", short: "Georgia Bulldogs @ Alabama Crimson Tide" },
];
const categoryRecords: GeneratorSnapshot["categoryRecords"] = {};
const PICKS: GeneratorPick[] = SLATE.map((s, g) => {
  const id = "p" + g;
  const wins = 32 - g * 2;
  categoryRecords["cap-" + id + "|FAV_ML"] = { key: "FAV_ML", label: "FAV_ML", wins, losses: 40 - wins, pushes: 0, winPct: (wins / 40) * 100, count: 40 };
  return {
    pickId: id, capperId: "cap-" + id, capperName: "Capper " + id, capperColorTag: null, capperIsFavorite: false, category: "FAV_ML", leagueName: s.league,
    gameId: "G" + g, gameLabel: s.short, betDetail: s.home + " ML", odds: -120, units: 1, status: "PENDING", betType: "MONEYLINE", period: "FULL_GAME",
    rawBetDetail: s.home + " ML", line: null, homeTeam: s.home, awayTeam: s.away, gameTime: FUTURE, teamGroup: "HOME", teamLabel: "", teamColor: null,
    datePosted: "2099-05-31T00:00:00.000Z",
  } as GeneratorPick;
});
const games: GeneratorGame[] = SLATE.map((s, g) => ({ gameId: "G" + g, gameLabel: s.short, gameTime: FUTURE, leagueName: s.league, picks: [PICKS[g]] }));

let buildGenerated: typeof import("@/lib/parlay/generator").buildGeneratedParlay | null = null;
function stub(relativePath: string, exports: Record<string, unknown>) {
  const path = require.resolve(relativePath);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}
stub("../../server/actions/parlay-generate", {
  generateParlayAction: async (req: GenerateRequest) => {
    const snapshot: GeneratorSnapshot = { builtAt: new Date().toISOString(), games, slipPicks: [], targets: [], leagueRecords: { records: {}, streaks: {}, last20: {} }, categoryRecords };
    return { snapshot, parlay: buildGenerated!(snapshot, req.settings, null, new Date()) };
  },
});
stub("../../server/actions/parlay-run-log", { recordGeneratorRunAction: async () => undefined });
stub("../../server/actions/parlay-hybrid", { hybridGenerateAction: async () => ({ error: "unused" }), hybridFanDuelLinkAction: async () => ({ error: "unused" }) });
stub("../../server/actions/picks", { getLeagueRecordsAction: async () => ({ records: {}, streaks: {}, last20: {} }) });
stub("../../server/actions/parlay-slip", { getSlipPickStatesAction: async () => ({}) });
stub("../../server/actions/settings", { updateThemePreferenceAction: async () => ({ success: true }) });
stub("../../server/actions/my-parlays", { saveSentParlayAction: async () => ({ ok: false }), getEligibleUnusedAction: async () => null });

const nbaTeam = (slug: string, displayName: string, shortName: string, abbreviation: string) => ({ sportKey: "basketball_nba", slug, displayName, shortName, abbreviation, aliases: [] });
const requests: string[] = [];
const profileRequests = () => requests.filter((u) => u.startsWith("/api/teams/profile"));
globalThis.fetch = (async (url: string) => {
  requests.push(url);
  if (url === "/api/teams/index") {
    return Response.json({
      teams: [nbaTeam("miami-heat", "Miami Heat", "Heat", "MIA"), nbaTeam("indiana-pacers", "Indiana Pacers", "Pacers", "IND"), nbaTeam("utah-jazz", "Utah Jazz", "Jazz", "UTA"), nbaTeam("chicago-bulls", "Chicago Bulls", "Bulls", "CHI")],
    });
  }
  return new Response("", { status: 404 });
}) as typeof fetch;

async function main() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/parlay" });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.self = win;
  g.document = win.document;
  g.HTMLElement = win.HTMLElement;
  g.getComputedStyle = win.getComputedStyle.bind(win);
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16) as unknown as number;
  g.cancelAnimationFrame = (id: number) => clearTimeout(id);
  // Reduced motion: the build shows every leg at once.
  (win as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  buildGenerated = (await import("@/lib/parlay/generator")).buildGeneratedParlay;

  const React = await import("react");
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { PathnameContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
  const { ParlayPoolProvider } = await import("../parlay/parlay-pool-context");
  const { ParlayWorkspace } = await import("../parlay/parlay-workspace");
  const { HybridResults } = await import("../parlay/hybrid-mode");
  const { TicketCard } = await import("../parlay/my-parlays-panel");
  const { GridLiveGameList } = await import("../live/grid-live-game-list");
  const { SiteHeader } = await import("./site-header");
  const h = React.createElement;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const settle = async () => {
    for (let i = 0; i < 6; i++) await React.act(async () => void (await tick()));
  };
  const router = { push: () => {}, replace: () => {}, prefetch: () => {}, refresh: () => {}, back: () => {}, forward: () => {} };
  const click = async (el: Element | null | undefined) => {
    if (!el) throw new Error("no such element");
    await React.act(async () => void (el as HTMLElement).click());
    await settle();
  };

  let parentClicks = 0;
  async function mount(node: unknown, pathname = "/parlay") {
    const el = win.document.createElement("div");
    win.document.body.appendChild(el);
    const root = createRoot(el);
    await React.act(async () => {
      root.render(
        h(AppRouterContext.Provider, { value: router as never },
          h(PathnameContext.Provider, { value: pathname },
            h(ParlayPoolProvider, { userId: "u1", children: null }, h("div", { onClick: () => parentClicks++ }, node as never))))
      );
    });
    await settle();
    const done = async () => {
      await React.act(async () => root.unmount());
      el.remove();
    };
    return { el, done };
  }
  const linkSlugs = (el: Element) => Array.from(el.querySelectorAll("[data-team-link]")).map((l) => l.getAttribute("data-team-link"));
  const backdrops = () => win.document.querySelectorAll("[data-team-profile-backdrop]");

  // ---- 1. The Games list tile ----
  const selected: string[] = [];
  const list = await mount(
    h(GridLiveGameList, {
      sortedGames: [{ game: { id: "g1", homeTeam: "Indiana Pacers", awayTeam: "Miami Heat", commenceTime: FUTURE, bookmakers: [] } as never, gameIndex: 0, score: undefined }],
      hiddenCount: 0,
      matchedPicksByGame: [PICKS.slice(0, 1)],
      activeSport: "basketball_nba",
      sportLabel: "NBA",
      selectedGameId: null,
      onSelectGame: (id: string) => selected.push(id),
      onOpenGame: () => {},
    }),
    "/live"
  );
  const tile = list.el.querySelector("[data-game-tile]") as HTMLElement;
  expect("tile is one native button (Enter / Space)", [tile.tagName, tile.getAttribute("type")], ["BUTTON", "button"]);
  expect("nothing interactive inside it", tile.querySelectorAll('a, button, input, [role="button"], [tabindex], [data-team-link]').length, 0);
  expect("it has a focus ring", tile.className.includes("focus-visible:ring-2"), true);
  for (const name of ["Miami Heat", "Indiana Pacers"]) {
    await click(Array.from(tile.querySelectorAll("span")).find((s) => s.textContent === name));
  }
  await click(tile);
  expect("a tap on either name or the tile selects the game", selected, ["g1", "g1", "g1"]);
  expect("no team profile from the tile", backdrops().length, 0);
  await list.done();

  // ---- 2a. The generator's leg cards ----
  win.localStorage.setItem("parlay-pool:u1", JSON.stringify({ version: 2, picks: [], targets: [], excludedLeagues: [], legacy: { addMode: false, legCount: 3, checkedPicks: [] } }));
  const gen = await mount(h(ParlayWorkspace, { leagues: ["NBA", "NCAAF"], hasFavorites: false }));
  await click(Array.from(gen.el.querySelectorAll("button")).find((b) => /^Generate parlay$/i.test((b.textContent ?? "").trim())));
  const legs = Array.from(gen.el.querySelectorAll("[data-leg]"));
  expect("three legs", legs.length, 3);
  const legOf = (name: string) => legs.find((l) => (l.textContent ?? "").includes(name))!;
  expect("NBA leg links both teams", linkSlugs(legOf("Heat @ Pacers")), ["miami-heat", "indiana-pacers"]);
  expect("NCAAF leg is plain text", [linkSlugs(legOf("Georgia Bulldogs")), (legOf("Georgia Bulldogs").textContent ?? "").includes("Georgia Bulldogs @ Alabama Crimson Tide")], [[], true]);
  expect("no profile asked for before a tap", profileRequests(), []);
  parentClicks = 0;
  await click(legOf("Heat @ Pacers").querySelector('[data-team-link="miami-heat"]'));
  expect("tapping a name opens that profile", [backdrops().length, profileRequests()], [1, ["/api/teams/profile?sport=basketball_nba&team=miami-heat"]]);
  expect("no parent handler fired, no Swap modal", [parentClicks, gen.el.querySelectorAll("[data-swap-modal]").length], [0, 0]);
  await click(backdrops()[0]);
  await click(legOf("Heat @ Pacers").querySelector("[data-swap-button]"));
  expect("Swap still opens, with plain names in it", [gen.el.querySelectorAll("[data-swap-modal]").length, linkSlugs(gen.el.querySelector("[data-swap-modal]")!)], [1, []]);
  await gen.done();

  // ---- 2b. My Parlays ----
  const ticketLeg = (id: string, leagueName: string, away: string, home: string) => ({
    id, pickId: null, eventId: "e" + id, leagueName, awayTeam: away, homeTeam: home, gameTime: FUTURE, betType: "MONEYLINE", period: "FULL_GAME", betDetail: home + " ML", line: null, odds: -110,
  });
  const ticket = await mount(
    h(TicketCard, {
      ticket: { id: "t1", number: 1, mode: "STANDARD", sentAt: FUTURE, legs: [ticketLeg("1", "NBA", "Utah Jazz", "Chicago Bulls"), ticketLeg("2", "NCAAB", "Kansas Jayhawks", "Duke Blue Devils")] } as never,
    })
  );
  const ticketLegs = Array.from(ticket.el.querySelectorAll("[data-ticket-leg]"));
  expect("My Parlays: NBA names link, NCAAB are plain", ticketLegs.map(linkSlugs), [["utah-jazz", "chicago-bulls"], []]);
  await ticket.done();

  // ---- 2c. Hybrid ----
  const hybridLeg = (key: string, eventId: string, sport: string, away: string, home: string) => ({
    positionKey: key, eventId, sport, awayTeam: away, homeTeam: home, commenceTime: FUTURE, marketKey: "alternate_spreads", outcomeName: home, point: 4.5, price: -130,
    label: home + " +4.5", reason: "", edgeSource: "stored", opposite: false, consensus: { supporters: 2, topSupporters: [] },
  });
  const hybridLegs = [hybridLeg("a", "E1", "NBA", "Miami Heat", "Indiana Pacers"), hybridLeg("b", "E2", "NCAAF", "Georgia Bulldogs", "Alabama Crimson Tide")];
  const hybrid = { structure: "cross-game", legs: hybridLegs, combinedAmerican: -118, isEstimate: false, inTarget: true, boxDescription: "", oddsAsOf: null, anyStale: false };
  const hy = await mount(
    h(HybridResults, {
      gen: {
        state: { kind: "result", flags: { skippedGames: [], unavailableGames: [], budgetLimited: false, pricingGames: [] } },
        response: { result: { primary: hybrid, alternates: [], delivery: { requestedLegs: 2, deliveredLegs: 2 } }, eventSportKeys: {}, linkable: true, generatedAt: FUTURE },
        builtSettings: { targetMin: -140, targetMax: -110 },
        phase: "done", card: "primary", settingsChanged: false, setCard: () => {}, generate: async () => {},
      } as never,
    })
  );
  // Each game is named twice: the games line, then its leg row.
  expect("Hybrid: NBA names link, NCAAF are plain", linkSlugs(hy.el), ["miami-heat", "indiana-pacers", "miami-heat", "indiana-pacers"]);
  expect("Hybrid: the college game is still printed", (hy.el.textContent ?? "").includes("Georgia Bulldogs @ Alabama Crimson Tide"), true);
  await hy.done();

  // ---- 3. The header ----
  for (const path of ["/dashboard", "/parlay"]) {
    const head = await mount(h(SiteHeader, { user: { name: "Sam", email: "sam@example.com" } as never, reviewCount: 3 }), path);
    const catalog = head.el.querySelector('a[href="/picks/import"]') as HTMLElement;
    const parlay = head.el.querySelector('a[aria-label="Parlay Generator"]') as HTMLElement;
    const cls = (el: Element) => el.className.split(" ");
    if (path === "/dashboard") {
      expect("both buttons' accessible names", [catalog.getAttribute("aria-label"), parlay.getAttribute("aria-label")], ["Drop Catalog, 3 to review", "Parlay Generator"]);
      expect("Parlay links to the page, right after Drop Catalog", [parlay.getAttribute("href"), catalog.nextElementSibling === parlay], ["/parlay", true]);
      for (const [name, el] of [["Catalog", catalog], ["Parlay", parlay]] as const) {
        expect(`${name}: compact stacked square below md`, ["max-md:w-14", "max-md:h-[46px]", "max-md:flex-col", "max-md:gap-[3px]"].every((c) => cls(el).includes(c)), true);
        expect(`${name}: purple, 16px icon`, [cls(el).includes("bg-[#7C3AED]"), el.querySelector("svg")?.getAttribute("class")?.includes("h-4 w-4")], [true, true]);
      }
      expect("Parlay button is mobile only", cls(parlay).includes("md:hidden"), true);
      expect("Drop Catalog from md: same size, full label", [cls(catalog).includes("md:h-10"), cls(catalog).includes("md:px-4"), (catalog.textContent ?? "").includes("Drop Catalog")], [true, true, true]);
      expect("'Drop ' is hidden below md", cls(catalog.querySelector("span span")!).includes("max-md:hidden"), true);
      expect("not active off its page", [parlay.getAttribute("aria-current"), cls(parlay).includes("outline-white")], [null, false]);
    } else {
      expect("active on the Parlay Generator page", [parlay.getAttribute("aria-current"), cls(parlay).includes("outline-white")], ["page", true]);
    }
    await head.done();
  }

  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
