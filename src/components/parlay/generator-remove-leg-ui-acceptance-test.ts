// Removing a leg by hand before sending (the X beside Swap): ParlayWorkspace on jsdom with the real slip
// provider, the real engine and the real session; only the server calls are stubbed (as in
// generator-leg-swap-ui-acceptance-test.ts, whose fixture this reuses). Pinned:
//   - every leg card has an X next to its Swap button;
//   - X takes the leg off the card at once: the legs left renumbered 1..n, the banner's legs · games ·
//     leagues and status, the combined price on the legs left, the "Removed from this parlay" list;
//   - Send to FanDuel sends only the legs left; no generate request for a removal;
//   - Undo puts the leg back in its place; the last leg left has no X;
//   - Reset all turns on with a removed leg and brings every leg back.
// Pure - no DB. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/components/parlay/generator-remove-leg-ui-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { Root } from "react-dom/client";
import type { GeneratorGame, GeneratorPick } from "@/lib/parlay/auto-generate";
import type { GeneratorSnapshot } from "@/lib/parlay/generator";
import type { GenerateRequest } from "@/server/actions/parlay-generate";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}

const FUTURE = "2099-06-01T23:00:00.000Z";
const TEAMS: [string, string, string][] = [
  ["New York Yankees", "Boston Red Sox", "Yankees"],
  ["Toronto Blue Jays", "Tampa Bay Rays", "Blue Jays"],
  ["Houston Astros", "Baltimore Orioles", "Astros"],
  ["Cleveland Guardians", "Detroit Tigers", "Guardians"],
  ["Seattle Mariners", "Texas Rangers", "Mariners"],
];
const categoryRecords: GeneratorSnapshot["categoryRecords"] = {};
function mk(id: string, g: number, kind: "ML" | "OVER" | "UNDER", wins: number, odds: number): GeneratorPick {
  const [home, away, nick] = TEAMS[g];
  const category = kind === "ML" ? "FAV_ML" : kind;
  categoryRecords["cap-" + id + "|" + category] = { key: category, label: category, wins, losses: 40 - wins, pushes: 0, winPct: (wins / 40) * 100, count: 40 };
  const detail = kind === "ML" ? nick + " ML" : kind === "OVER" ? "Over 8.5" : "Under 8.5";
  return {
    pickId: id, capperId: "cap-" + id, capperName: "Capper " + id, capperColorTag: null, capperIsFavorite: false, category, leagueName: "MLB",
    gameId: "G" + g, gameLabel: away + " @ " + home, betDetail: detail, odds, units: 1, status: "PENDING",
    betType: kind === "ML" ? "MONEYLINE" : "TOTAL", period: "FULL_GAME", rawBetDetail: detail, line: kind === "ML" ? null : 8.5,
    homeTeam: home, awayTeam: away, gameTime: FUTURE, teamGroup: "HOME", teamLabel: "", teamColor: null, datePosted: "2099-05-31T00:00:00.000Z",
  } as GeneratorPick;
}
// Every game: ML, Over, Under (opposes the Over). G0-G2 are the strongest, so a 3-leg parlay is on them
// and G3 / G4 are the Other games. Odds differ, so a swap moves the price. G3 also has a second
// capper's ML, weaker than any parlay leg: Other games lists several picks on one game.
const PICKS = [
  ...TEAMS.flatMap((_, g) => [mk(`g${g}ml`, g, "ML", 32 - g * 2, -150 + g * 5), mk(`g${g}o`, g, "OVER", 29 - g * 2, -105 - g * 5), mk(`g${g}u`, g, "UNDER", 27 - g * 2, 100 + g * 10)]),
  mk("g3ml2", 3, "ML", 25, -120),
  // A second Under on every game from a 12-28 capper: under the 55% gate. Same-game tabs list it
  // under "Below your gate" (collapsed); Other games never does.
  ...TEAMS.map((_, g) => mk(`g${g}low`, g, "UNDER", 12, 115)),
];
const games: GeneratorGame[] = TEAMS.map(([home, away], g) => ({ gameId: "G" + g, gameLabel: away + " @ " + home, gameTime: FUTURE, leagueName: "MLB", picks: PICKS.filter((p) => p.gameId === "G" + g) }));

const requests: GenerateRequest[] = [];
let buildGenerated: typeof import("@/lib/parlay/generator").buildGeneratedParlay | null = null;
function stub(relativePath: string, exports: Record<string, unknown>) {
  const path = require.resolve(relativePath);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}
stub("../../server/actions/parlay-generate", {
  generateParlayAction: async (req: GenerateRequest) => {
    requests.push(JSON.parse(JSON.stringify(req)));
    if (!buildGenerated) throw new Error("generator not preloaded");
    const snapshot: GeneratorSnapshot = {
      builtAt: new Date().toISOString(),
      games,
      slipPicks: req.slipPickIds.map((id) => PICKS.find((p) => p.pickId === id)!),
      targets: [],
      leagueRecords: { records: {}, streaks: {}, last20: {} },
      categoryRecords,
    };
    return { snapshot, parlay: buildGenerated(snapshot, req.settings, null, new Date()) };
  },
});
stub("../../server/actions/parlay-run-log", { recordGeneratorRunAction: async () => undefined });
stub("../../server/actions/parlay-hybrid", {
  hybridGenerateAction: async () => ({ error: "not used here" }),
  hybridFanDuelLinkAction: async () => ({ error: "not used here" }),
});
stub("../../server/actions/picks", { getLeagueRecordsAction: async () => ({ records: {}, streaks: {}, last20: {} }) });
stub("../../server/actions/parlay-slip", {
  getSlipPickStatesAction: async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, { status: "PENDING", odds: -110, kickoff: FUTURE, over: false, gameStatus: null }])),
});

// The generator session's seed for this test (see the crypto pin in main), so the build is the same on every run.
const SESSION_SEED = 1;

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
  // The odds tween (motion on) steps on animation frames.
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16) as unknown as number;
  g.cancelAnimationFrame = (id: number) => clearTimeout(id);
  const sent: string[][] = [];
  g.fetch = async (_url: string, init: { body: string }) => {
    const { pickIds } = JSON.parse(init.body) as { pickIds: string[] };
    sent.push(pickIds);
    return { ok: true, json: async () => ({ legs: pickIds.map((pickId) => ({ pickId, status: "matched", fanDuelOdds: -110, pickOdds: -110, sentLine: null })), url: "https://fanduel.example/betslip" }) };
  };
  buildGenerated = (await import("@/lib/parlay/generator")).buildGeneratedParlay;
  const { combineOdds, formatAmericanOdds } = await import("@/lib/parlay/combine-odds");
  const { REMOVED_HEADING, removedStatus } = await import("./generator-result");
  const React = await import("react");
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { ParlayPoolProvider } = await import("./parlay-pool-context");
  const { ParlayWorkspace } = await import("./parlay-workspace");
  const h = React.createElement;
  const act = (fn: () => void | Promise<void>) => React.act(async () => fn());
  const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
  const settle = async () => {
    for (let i = 0; i < 4; i++) await act(async () => void (await tick()));
  };
  const waitUntil = async (cond: () => boolean, what: string, timeoutMs = 10_000) => {
    const start = Date.now();
    while (!cond()) {
      if (Date.now() - start > timeoutMs) throw new Error("timed out after " + timeoutMs + "ms waiting for " + what);
      await act(async () => void (await tick(10)));
    }
  };
  const router = { push: () => {}, replace: () => {}, prefetch: () => {}, refresh: () => {}, back: () => {}, forward: () => {} };
  win.localStorage.setItem("parlay-pool:u1", JSON.stringify({ version: 2, picks: [], targets: [], excludedLeagues: [], legacy: { addMode: false, legCount: 3, checkedPicks: [] } }));

  // Determinism: the card's generator session takes its seed from crypto (freshSeed, selection.ts). Pinned to
  // SESSION_SEED; only a one-value Uint32Array request (freshSeed's) is pinned, anything else is real.
  const realGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  globalThis.crypto.getRandomValues = (<T extends ArrayBufferView | null>(a: T): T => {
    if (a instanceof Uint32Array && a.length === 1) {
      a[0] = SESSION_SEED;
      return a;
    }
    return realGetRandomValues(a as never) as T;
  }) as typeof globalThis.crypto.getRandomValues;

  const el = win.document.createElement("div");
  win.document.body.appendChild(el);
  const root: Root = createRoot(el);
  await act(() => root.render(h(AppRouterContext.Provider, { value: router as never }, h(ParlayPoolProvider, { userId: "u1", children: null }, h(ParlayWorkspace, { leagues: ["MLB"], hasFavorites: false })))));
  await settle();

  const text = () => el.textContent ?? "";
  const buttons = () => Array.from(el.querySelectorAll("button"));
  const button = (label: string) => buttons().find((b) => (b.textContent ?? "").trim() === label || b.getAttribute("aria-label") === label);
  const click = async (b: Element | undefined | null) => {
    if (!b) throw new Error("no such control");
    await act(() => void (b as HTMLElement).click());
    await settle();
  };
  const legRows = () => Array.from(el.querySelectorAll("ol > li")) as HTMLElement[];
  const removeButtons = () => Array.from(el.querySelectorAll("[data-remove-leg-button]")) as HTMLButtonElement[];
  const legText = (i: number) => legRows()[i]?.textContent ?? "";
  const pickOf = (i: number) => PICKS.find((p) => new RegExp("Capper " + p.pickId + "(?![a-z0-9])").test(legText(i)))!;
  const shownPicks = () => legRows().map((_, i) => pickOf(i));
  const numbers = () => legRows().map((r) => (r.querySelector("span")?.textContent ?? "").trim()).join(",");
  const oddsShown = () => {
    const dt = Array.from(el.querySelectorAll("dt")).find((d) => (d.textContent ?? "").startsWith("Combined odds"));
    return dt?.nextElementSibling?.textContent ?? "";
  };
  const removedList = () => el.querySelector("[data-removed-legs]") as HTMLElement | null;

  await click(button("Generate parlay"));
  await waitUntil(() => text().includes("Your parlay is ready"), "the parlay");
  const before = shownPicks();
  check("fixture: 3 legs on 3 games", before.length === 3 && new Set(before.map((p) => p.gameId)).size === 3, before.map((p) => p?.pickId).join(","));
  const requestsAfterBuild = requests.length;
  const builtIds = before.map((p) => p.pickId).join();

  // ---- The X beside Swap ----
  check(
    "every leg card has an X beside its Swap button",
    removeButtons().length === 3 && legRows().every((r) => r.querySelectorAll("[data-remove-leg-button]").length === 1 && r.querySelectorAll("[data-swap-button]").length === 1)
  );
  check("the X names its leg", removeButtons()[1].getAttribute("aria-label") === "Remove leg 2: " + before[1].betDetail);
  check("Reset all off before anything changes", (button("Reset all") as HTMLButtonElement).disabled);
  check("nothing removed: no Removed list", removedList() === null);

  // ---- Remove leg 2 ----
  await click(removeButtons()[1]);
  check("leg 2 is off the card, the others stay in order", shownPicks().map((p) => p.pickId).join() === [before[0], before[2]].map((p) => p.pickId).join(), shownPicks().map((p) => p.pickId).join());
  check("the legs left are numbered 1, 2", numbers() === "1,2", numbers());
  check("banner: '2 legs · 2 games · 1 league'", text().includes("2 legs · 2 games · 1 league"));
  check("banner status: 'Leg 2 removed · Combined odds updated'", (el.querySelector("[data-swap-status]")?.textContent ?? "").includes(removedStatus(2)));
  const c1 = combineOdds(shownPicks());
  check("combined price: combineOdds on the legs left", c1.status === "AVAILABLE" && oddsShown() === formatAmericanOdds(c1.american), `${oddsShown()} vs ${c1.status === "AVAILABLE" ? formatAmericanOdds(c1.american) : c1.status}`);
  check(
    "the Removed list names the leg, struck through, with Undo",
    Boolean(removedList()) && (removedList()!.textContent ?? "").includes(REMOVED_HEADING + " · 1") && (removedList()!.textContent ?? "").includes(before[1].betDetail) && Boolean(button("Undo removing " + before[1].betDetail))
  );
  check("Reset all turns on with a removed leg", !(button("Reset all") as HTMLButtonElement).disabled);
  check("no request for a removal", requests.length === requestsAfterBuild);

  // ---- Send to FanDuel: only the legs left ----
  await click(button("Send to FanDuel"));
  check("Send to FanDuel sends only the legs left", sent.length === 1 && [...sent[0]].sort().join() === [before[0].pickId, before[2].pickId].sort().join(), JSON.stringify(sent));

  // ---- Undo ----
  await click(button("Undo removing " + before[1].betDetail));
  check("Undo: the leg is back in its place", shownPicks().map((p) => p.pickId).join() === builtIds && numbers() === "1,2,3", shownPicks().map((p) => p.pickId).join());
  check("Undo: no Removed list, '3 legs' again", removedList() === null && text().includes("3 legs · 3 games · 1 league"));

  // ---- The last leg can't be removed ----
  await click(removeButtons()[0]);
  await click(removeButtons()[0]);
  check("two removed: one leg left, numbered 1, '1 leg · 1 game'", legRows().length === 1 && numbers() === "1" && shownPicks()[0].pickId === before[2].pickId && text().includes("1 leg · 1 game · 1 league"));
  check("the last leg has no X (Swap stays)", removeButtons().length === 0 && legRows()[0].querySelectorAll("[data-swap-button]").length === 1);
  check("the Removed list holds both, in the order removed", (removedList()?.textContent ?? "").includes(REMOVED_HEADING + " · 2") && el.querySelectorAll("[data-removed-leg]").length === 2);

  // ---- Reset all brings every leg back ----
  await click(button("Reset all"));
  check("Reset all: every leg back as built, no Removed list", shownPicks().map((p) => p.pickId).join() === builtIds && removedList() === null && removeButtons().length === 3);
  check("Reset all: off again; no request", (button("Reset all") as HTMLButtonElement).disabled && requests.length === requestsAfterBuild);

  await act(() => root.unmount());
  el.remove();
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
