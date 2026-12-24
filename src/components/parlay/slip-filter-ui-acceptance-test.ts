// Bet Types in every Fill from, in the UI (generator-card.tsx on pick-filters.ts and generator.ts rule 0b):
// the real /parlay workspace on jsdom (real slip provider, real engine; only the server calls are replaced).
//   - Your picks only: the Bet types chips are usable; Minimum capper win rate and Favorite Cappers Only are
//     disabled with a title saying why; props off leaves the slip's props out of the parlay;
//   - the muted note by Generate: "N of your picks skipped by your bet-type filter (Props)", none at N = 0,
//     none under Best available;
//   - Combined: the same filter and note, the capper filters usable;
//   - the Bet types choice is kept across Fill from switches.
// Pure - no DB. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/components/parlay/slip-filter-ui-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { Root } from "react-dom/client";
import type { ExpanderPick } from "@/components/live/game-picks-expander";
import type { GeneratorGame, GeneratorPick } from "@/lib/parlay/auto-generate";
import { buildGeneratedParlay, type GeneratedParlay, type GeneratorSnapshot } from "@/lib/parlay/generator";
import { FAVORITES_MY_PICKS_TITLE, MIN_WIN_RATE_MY_PICKS_TITLE } from "@/lib/parlay/pick-filters";
import type { CapperLeagueRecords } from "@/server/data/picks";
import type { GenerateRequest } from "@/server/actions/parlay-generate";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const eq = (label: string, actual: unknown, expected: unknown) => check(label, JSON.stringify(actual) === JSON.stringify(expected), `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);

// ---- Fixture: 12 MLB games. Slip: 4 home MLs (G0..G3) and 2 player props (G4, G5). An Over at 80% on every game.
const FUTURE = "2099-06-01T23:00:00.000Z";
const categoryRecords: GeneratorSnapshot["categoryRecords"] = {};
const leagueRecords: CapperLeagueRecords = { records: {}, streaks: {}, last20: {} };
function pick(id: string, game: number, kind: "ML" | "OVER" | "PROP", winPct: number): GeneratorPick {
  const category = kind === "OVER" ? "OVER" : kind === "PROP" ? "HITS_PROP" : "FAV_ML";
  const rec = { wins: winPct, losses: 100 - winPct, pushes: 0, winPct, count: 100 };
  categoryRecords[`cap-${id}|${category}`] = { key: category, label: category, ...rec } as never;
  leagueRecords.records[`cap-${id}|MLB|${category}`] = { category, label: category, overall: rec, league: rec } as never;
  const home = `Home${game}`;
  const away = `Away${game}`;
  const detail = kind === "OVER" ? "Over 8.5" : kind === "PROP" ? `Slugger${game} Over 1.5 Hits` : `${home} ML`;
  return {
    pickId: id, capperId: "cap-" + id, capperName: "Capper " + id, capperColorTag: null, capperIsFavorite: false, category, leagueName: "MLB",
    gameId: "G" + game, gameLabel: `${away} @ ${home}`, betDetail: detail, odds: -110, units: 1, status: "PENDING",
    betType: kind === "OVER" ? "TOTAL" : kind === "PROP" ? "PLAYER_PROP" : "MONEYLINE", period: "FULL_GAME",
    rawBetDetail: detail, propMarket: null, line: kind === "ML" ? null : kind === "PROP" ? 1.5 : 8.5, homeTeam: home, awayTeam: away, gameTime: FUTURE, teamGroup: "HOME", teamLabel: "", teamColor: null,
    datePosted: "2099-05-31T00:00:00.000Z",
  } as GeneratorPick;
}
const SLIP = [...Array.from({ length: 4 }, (_, i) => pick(`s${i}`, i, "ML", 60 + i)), pick("p4", 4, "PROP", 90), pick("p5", 5, "PROP", 88)];
const OVERS = Array.from({ length: 12 }, (_, g) => pick(`o${g}`, g, "OVER", 80));
const games: GeneratorGame[] = Array.from({ length: 12 }, (_, g) => ({
  gameId: "G" + g,
  gameLabel: `Away${g} @ Home${g}`,
  gameTime: FUTURE,
  leagueName: "MLB",
  picks: [...SLIP, ...OVERS].filter((p) => p.gameId === "G" + g),
}));
// The last parlay the stubbed action returned.
let lastParlay: GeneratedParlay | null = null;

// ---- 2 · The workspace --------------------------------------------------------------------------
const requests: GenerateRequest[] = [];
let buildGenerated: typeof buildGeneratedParlay | null = null;
function stub(relativePath: string, exports: Record<string, unknown>) {
  const path = require.resolve(relativePath);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}
stub("../../server/actions/parlay-generate", {
  generateParlayAction: async (req: GenerateRequest) => {
    requests.push(req);
    if (!buildGenerated) throw new Error("generator not preloaded");
    const slip = req.slipPickIds.map((id) => SLIP.find((p) => p.pickId === id)!);
    const snapshot: GeneratorSnapshot = { builtAt: new Date().toISOString(), games, slipPicks: slip, targets: [], leagueRecords, categoryRecords };
    lastParlay = buildGenerated(snapshot, req.settings, null, new Date());
    return { snapshot, parlay: lastParlay };
  },
});
stub("../../server/actions/parlay-run-log", { recordGeneratorRunAction: async () => undefined });
stub("../../server/actions/parlay-hybrid", { hybridGenerateAction: async () => ({}), hybridFanDuelLinkAction: async () => ({ error: "not used here" }) });
stub("../../server/actions/picks", { getLeagueRecordsAction: async () => ({ records: {}, streaks: {}, last20: {} }) });
stub("../../server/actions/parlay-slip", {
  getSlipPickStatesAction: async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, { status: "PENDING", odds: -110, kickoff: FUTURE, over: false, gameStatus: null }])),
});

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
  buildGenerated = buildGeneratedParlay;
  const React = await import("react");
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { ParlayPoolProvider, useParlayPool } = await import("./parlay-pool-context");
  const { ParlayWorkspace } = await import("./parlay-workspace");
  const h = React.createElement;
  const act = (fn: () => void | Promise<void>) => React.act(async () => fn());
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const settle = async () => {
    for (let i = 0; i < 4; i++) await act(async () => void (await tick()));
  };
  const router = { push: () => {}, replace: () => {}, prefetch: () => {}, refresh: () => {}, back: () => {}, forward: () => {} };

  let ctx!: ReturnType<typeof useParlayPool>;
  function Probe() {
    ctx = useParlayPool();
    return null;
  }
  const el = win.document.createElement("div");
  win.document.body.appendChild(el);
  const text = () => el.textContent ?? "";
  const buttons = () => Array.from(el.querySelectorAll("button"));
  const button = (label: string) => buttons().find((b) => (b.textContent ?? "").trim() === label || b.getAttribute("aria-label") === label) as HTMLButtonElement | undefined;
  const click = async (b: Element | undefined | null) => {
    if (!b) throw new Error("no such control");
    await act(() => void (b as HTMLElement).click());
    await settle();
  };
  const waitUntil = async (cond: () => boolean, what: string, timeoutMs = 10_000) => {
    const start = Date.now();
    while (!cond()) {
      if (Date.now() - start > timeoutMs) throw new Error("timed out after " + timeoutMs + "ms waiting for " + what);
      await act(async () => void (await tick()));
    }
  };
  const generate = async () => {
    // A fresh Generate: with a parlay shown the primary button reads Regenerate, so clear the result first.
    if (!button("Generate parlay")) await click(button("Clear result"));
    await click(button("Generate parlay"));
    await waitUntil(() => !text().includes("Generating…"), "Generating… to clear");
  };
  const fillFrom = (label: string) =>
    Array.from(el.querySelectorAll('[role="radiogroup"][aria-label="Fill from"] [role="radio"]')).find((b) => (b.textContent ?? "").trim() === label) as HTMLButtonElement | undefined;

  win.localStorage.setItem("parlay-pool:u1", JSON.stringify({ version: 2, picks: SLIP as unknown as ExpanderPick[], targets: [], excludedLeagues: [], legacy: { addMode: false, legCount: 4, checkedPicks: [] } }));
  const root: Root = createRoot(el);
  await act(() => root.render(h(AppRouterContext.Provider, { value: router as never }, h(ParlayPoolProvider, { userId: "u1", children: null }, h(Probe), h(ParlayWorkspace, { leagues: ["MLB"] })))));
  await settle();

  const chip = (label: string) => Array.from(el.querySelectorAll('[role="group"][aria-label="Bet types"] button')).find((b) => (b.textContent ?? "").trim() === label) as HTMLButtonElement | undefined;
  const note = () => el.querySelector('[data-testid="slip-filter-note"]')?.textContent ?? null;
  const winRate = () => [button("Fewer: Minimum capper win rate"), button("More: Minimum capper win rate")];
  const favorites = () => el.querySelector('button[aria-pressed][aria-label="Only use picks from my favorite cappers"]') as HTMLButtonElement | null;
  // The legs the result card shows (data-leg), as text.
  const legTexts = () => Array.from(el.querySelectorAll("[data-leg]")).map((li) => (li.textContent ?? "").replace(/s+/g, " "));

  // ---- Your picks only ----
  await click(fillFrom("Your picks only"));
  check("Your picks only · chosen", fillFrom("Your picks only")?.getAttribute("aria-checked") === "true");
  const group = el.querySelector('[role="group"][aria-label="Bet types"]');
  check("Your picks only · Bet types chips usable (not inert, not aria-disabled)", group !== null && group.closest("[inert]") === null && group.closest('[aria-disabled="true"]') === null);
  check("Your picks only · no 'Applies to Best available' caption", !text().includes("Applies to Best available"));
  check("Your picks only · All Picks: no skipped note", note() === null);
  await click(chip("Moneyline"));
  await click(chip("Spread"));
  await click(chip("Totals"));
  eq("props off · the selection", ctx.generatorFilters.include, ["MONEYLINE", "SPREAD", "TOTALS"]);
  eq("props off · the note by Generate", note(), "2 of your picks skipped by your bet-type filter (Props)");
  check("capper filters · Minimum capper win rate disabled, titled why", winRate().every((b) => b?.disabled === true) && el.querySelector(`[title="${MIN_WIN_RATE_MY_PICKS_TITLE}"]`) !== null);
  check("capper filters · Favorite Cappers Only disabled, titled why", favorites()?.disabled === true && favorites()?.title === FAVORITES_MY_PICKS_TITLE);
  await generate();
  const sentMine = requests[requests.length - 1];
  eq("Your picks only · the request carries props off", [sentMine.settings.fillFrom, sentMine.settings.include], ["YOUR_PICKS_ONLY", ["MONEYLINE", "SPREAD", "TOTALS"]]);
  eq("Your picks only · the engine built the 4 moneylines, no prop", lastParlay?.legs.map((l) => l.pick.pickId).sort(), ["s0", "s1", "s2", "s3"]);
  check("Your picks only · the card shows legs, none a prop", legTexts().length > 0 && !legTexts().some((t) => t.includes("Slugger")), JSON.stringify(legTexts()));
  check("Your picks only · the result names the skipped picks", text().includes("skipped by your bet-type filter (Props) — not used"));

  // ---- Combined: the same filter and note, the capper filters usable ----
  await click(fillFrom("Combined"));
  eq("Combined · the selection is kept", ctx.generatorFilters.include, ["MONEYLINE", "SPREAD", "TOTALS"]);
  eq("Combined · the note", note(), "2 of your picks skipped by your bet-type filter (Props)");
  check("Combined · win rate and favorites usable", winRate().some((b) => b?.disabled === false) && favorites()?.disabled === false);
  // Generate rebuilds on the held snapshot (no new request): read the card.
  await generate();
  check("Combined · the card shows a Combined parlay", el.querySelector("[data-combined-split]") !== null);
  check("Combined · its legs, none a prop", legTexts().length > 0 && !legTexts().some((t) => t.includes("Slugger")), JSON.stringify(legTexts()));

  // ---- Best available: the slip isn't used, so no note; the selection is kept ----
  await click(fillFrom("Best available"));
  check("Best available · no note", note() === null);
  eq("Best available · the selection is kept", ctx.generatorFilters.include, ["MONEYLINE", "SPREAD", "TOTALS"]);
  check("Best available · win rate and favorites usable", winRate().some((b) => b?.disabled === false) && favorites()?.disabled === false);

  // ---- All Picks again: no note ----
  await click(fillFrom("Your picks only"));
  await click(chip("All Picks"));
  check("All Picks again · no note", note() === null);

  await act(() => root.unmount());
}

main().then(
  () => {
    if (failures > 0) {
      console.log(`\n${failures} FAILED`);
      process.exit(1);
    }
    console.log("\nAll slip filter UI checks passed.");
    process.exit(0);
  },
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
