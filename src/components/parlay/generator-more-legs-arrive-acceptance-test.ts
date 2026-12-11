// Raising Total legs on a parlay already shown (generator-card.tsx): the legs the rebuild adds land with
// the build's arrival (animate-leg-land and the fading highlight, the same LegCard frame a Regenerate's
// changed legs get); the legs already on the card don't move. Lowering Total legs or any other settings
// rebuild lands nothing. jsdom with motion allowed, the real slip provider and the real engine; only the
// server calls are stubbed, as in generator-build-reveal-acceptance-test.ts. Pure - no DB. Run with:
//   npx tsx src/components/parlay/generator-more-legs-arrive-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { Root } from "react-dom/client";
import type { GeneratorGame, GeneratorPick } from "@/lib/parlay/auto-generate";
import type { GeneratorSnapshot } from "@/lib/parlay/generator";
import type { GenerateRequest } from "@/server/actions/parlay-generate";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}

import { LAND_MS } from "@/lib/parlay/build-reveal";

// ---- The card (jsdom) ----
const FUTURE = "2099-06-01T23:00:00.000Z";
const TEAMS: [string, string, string][] = [
  ["New York Yankees", "Boston Red Sox", "Yankees"],
  ["Toronto Blue Jays", "Tampa Bay Rays", "Blue Jays"],
  ["Houston Astros", "Baltimore Orioles", "Astros"],
  ["Cleveland Guardians", "Detroit Tigers", "Guardians"],
  ["Seattle Mariners", "Texas Rangers", "Mariners"],
  ["Minnesota Twins", "Kansas City Royals", "Twins"],
];
const ODDS = [-150, 120, -110, 135, -125, 105];
const categoryRecords: GeneratorSnapshot["categoryRecords"] = {};
function mk(g: number, wins: number): GeneratorPick {
  const [home, away, nick] = TEAMS[g];
  const id = `g${g}ml`;
  categoryRecords["cap-" + id + "|FAV_ML"] = { key: "FAV_ML", label: "FAV_ML", wins, losses: 40 - wins, pushes: 0, winPct: (wins / 40) * 100, count: 40 };
  return {
    pickId: id, capperId: "cap-" + id, capperName: "Capper " + id, capperColorTag: null, capperIsFavorite: false, category: "FAV_ML", leagueName: "MLB",
    gameId: "G" + g, gameLabel: away + " @ " + home, betDetail: nick + " ML", odds: ODDS[g], units: 1, status: "PENDING",
    betType: "MONEYLINE", period: "FULL_GAME", rawBetDetail: nick + " ML", line: null,
    homeTeam: home, awayTeam: away, gameTime: FUTURE, teamGroup: "HOME", teamLabel: "", teamColor: null, datePosted: "2099-05-31T00:00:00.000Z",
  } as GeneratorPick;
}
const PICKS = TEAMS.map((_, g) => mk(g, 30 - g));
const games: GeneratorGame[] = TEAMS.map(([home, away], g) => ({ gameId: "G" + g, gameLabel: away + " @ " + home, gameTime: FUTURE, leagueName: "MLB", picks: PICKS.filter((p) => p.gameId === "G" + g) }));

const requests: GenerateRequest[] = [];
let buildGenerated: typeof import("@/lib/parlay/generator").buildGeneratedParlay | null = null;
function stub(relativePath: string, exports: Record<string, unknown>) {
  const path = require.resolve(relativePath);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}
stub("../../server/actions/parlay-generate", {
  generateParlayAction: async (req: GenerateRequest) => {
    requests.push(req);
    const snapshot: GeneratorSnapshot = { builtAt: new Date().toISOString(), games, slipPicks: [], targets: [], leagueRecords: { records: {}, streaks: {}, last20: {} }, categoryRecords };
    return { snapshot, parlay: buildGenerated!(snapshot, req.settings, null, new Date()) };
  },
});
stub("../../server/actions/parlay-run-log", { recordGeneratorRunAction: async () => undefined });
stub("../../server/actions/parlay-hybrid", { hybridGenerateAction: async () => ({ error: "not used here" }), hybridFanDuelLinkAction: async () => ({ error: "not used here" }) });
stub("../../server/actions/picks", { getLeagueRecordsAction: async () => ({ records: {}, streaks: {}, last20: {} }) });
stub("../../server/actions/parlay-slip", { getSlipPickStatesAction: async () => ({}) });

async function main() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/parlay", pretendToBeVisual: true });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.self = win;
  g.document = win.document;
  g.HTMLElement = win.HTMLElement;
  g.getComputedStyle = win.getComputedStyle.bind(win);
  g.requestAnimationFrame = win.requestAnimationFrame.bind(win);
  g.cancelAnimationFrame = win.cancelAnimationFrame.bind(win);
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  // Motion allowed unless a check turns reduced motion on.
  let reduceMotion = false;
  (win as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({ matches: q.includes("reduce") && reduceMotion, media: q, addEventListener() {}, removeEventListener() {} });
  const scrolled: string[] = [];
  win.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, opts?: ScrollIntoViewOptions | boolean) {
    scrolled.push((typeof opts === "object" ? opts.block : "") + ":" + (this.hasAttribute("data-parlay-complete") ? "banner" : this.className.includes("scroll-mt-4") ? "card" : "odds"));
  };
  const errors: unknown[] = [];
  const origError = console.error;
  console.error = (...a: unknown[]) => {
    errors.push(a[0]);
    origError(...a);
  };

  buildGenerated = (await import("@/lib/parlay/generator")).buildGeneratedParlay;
  const React = await import("react");
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { ParlayPoolProvider } = await import("./parlay-pool-context");
  const { ParlayWorkspace } = await import("./parlay-workspace");
  const h = React.createElement;
  const act = (fn: () => void | Promise<void>) => React.act(async () => fn());
  const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
  const router = { push: () => {}, replace: () => {}, prefetch: () => {}, refresh: () => {}, back: () => {}, forward: () => {} };

  const el = win.document.createElement("div");
  win.document.body.appendChild(el);
  const text = () => el.textContent ?? "";
  const button = (label: string) => Array.from(el.querySelectorAll("button")).find((b) => (b.textContent ?? "").trim() === label || (b.getAttribute("aria-label") ?? "").startsWith(label));
  const click = async (label: string) => {
    const b = button(label);
    if (!b) throw new Error("no such control: " + label);
    await act(() => void b.click());
  };
  // The result card: the panel holding the progress bar or the leg list after the generator's own panel.
  const card = () => Array.from(el.querySelectorAll("section")).find((s) => /Building your parlay|Your parlay is ready/.test(s.querySelector("h2")?.textContent ?? "")) ?? null;
  const title = () => card()?.querySelector("h2")?.textContent ?? "";
  const counter = () => {
    const chips = Array.from(card()?.querySelectorAll("span") ?? []).map((s) => s.textContent ?? "");
    return chips.find((t) => /^\d+ \/ \d+$/.test(t) || /^\d+ legs$/.test(t)) ?? "";
  };
  const status = () => card()?.querySelector('[role="status"][aria-live="polite"]')?.textContent ?? "";
  const progress = () => Number(card()?.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow") ?? -1);
  const rows = () => Array.from(card()?.querySelectorAll("ol > li:not([data-placeholder-leg])") ?? []);
  const placeholders = () => card()?.querySelectorAll("[data-placeholder-leg]").length ?? 0;
  const odds = () => /Combined odds(?: \(estimate\))?([+-][\d,]+)/.exec(card()?.textContent ?? "")?.[1] ?? null;
  const waitFor = async (cond: () => boolean, what: string, timeoutMs = 8000) => {
    const start = Date.now();
    while (!cond()) {
      if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for " + what + " · " + title() + " · " + counter() + " · " + status());
      await wait(20);
    }
  };

  const root: Root = createRoot(el);
  await act(() => root.render(h(AppRouterContext.Provider, { value: router as never }, h(ParlayPoolProvider, { userId: "u1", children: null }, h(ParlayWorkspace, { leagues: ["MLB"] })))));
  await wait(20);

  const ids = () => rows().map((r) => r.querySelector("p.text-\\[15px\\]")?.textContent ?? "");
  const arriving = () => rows().filter((r) => r.hasAttribute("data-arrive")).map((r) => r.querySelector("p.text-\\[15px\\]")?.textContent ?? "");
  const animated = () => rows().filter((r) => r.className.includes("animate-leg-land")).length;

  // A built parlay (the pick-by-pick build, as ever).
  await click("Generate parlay");
  await waitFor(() => title() === "Your parlay is ready", "the build to complete");
  const before = ids();
  check("Generate: the default parlay is built, every leg landed with the build", before.length === 2 && arriving().length === 2, JSON.stringify(before));

  // Total legs up by one: the legs new to the card land, the ones already on it don't. (The rebuild keeps
  // the draw's seed, but it may still pick a different leg here and there: whatever is new lands.)
  const sorted = (a: string[]) => JSON.stringify([...a].sort());
  await click("More legs");
  await waitFor(() => rows().length === 3, "the third leg");
  const after = ids();
  const added = after.filter((d) => !before.includes(d));
  check("More legs: three legs, at least one new to the card", after.length === 3 && added.length >= 1, JSON.stringify(after));
  check("More legs: exactly the legs new to the card land (data-arrive + animate-leg-land)", sorted(arriving()) === sorted(added) && animated() === added.length, `arriving=${JSON.stringify(arriving())} new=${JSON.stringify(added)} animated=${animated()}`);
  check("More legs: a leg that was already on the card doesn't land", rows().filter((r) => before.includes(r.querySelector("p.text-\\[15px\\]")?.textContent ?? "")).every((r) => !r.hasAttribute("data-arrive")));
  check("More legs: shown at once - no analyzing step, no progress bar", title() === "Your parlay is ready" && progress() === -1);
  const lit = rows().find((r) => r.hasAttribute("data-arrive"));
  check("More legs: the added leg starts lit (the build's highlight)", Boolean(lit?.className.includes("ring-brand-600")), lit?.className ?? "");
  await wait(LAND_MS + 60);
  check("...and the highlight fades once the slide-in is done", Boolean(lit && lit.isConnected && !lit.className.includes("ring-brand-600")), lit?.className ?? "");

  // One more again: the legs that rebuild brings land; the legs already on the card don't.
  for (const n of [4, 5]) {
    const prev = ids();
    await click("More legs");
    await waitFor(() => rows().length === n, `${n} legs`);
    const addedNow = ids().filter((d) => !prev.includes(d));
    check(`More legs to ${n}: exactly the legs new to the card land`, addedNow.length >= 1 && sorted(arriving()) === sorted(addedNow), `arriving=${JSON.stringify(arriving())} new=${JSON.stringify(addedNow)}`);
  }

  // Total legs down: nothing lands.
  await click("Fewer legs");
  await waitFor(() => rows().length === 4, "four legs");
  check("Fewer legs: no leg lands", arriving().length === 0 && animated() === 0, JSON.stringify(arriving()));

  // Another setting (Max legs per game) rebuilds at once with nothing landing, as before.
  await click("More: Max legs per game");
  await wait(60);
  check("another settings rebuild: no leg lands", arriving().length === 0 && animated() === 0, JSON.stringify(arriving()));

  // Up after a Regenerate: the legs not on the card before land (a rebuild after a Regenerate can draw
  // another leg too), never the Regenerate's changed legs again.
  await click("Regenerate");
  await waitFor(() => title() === "Your parlay is ready", "Regenerate to complete");
  const regen = ids();
  await click("More legs");
  await waitFor(() => rows().length === regen.length + 1, "a leg after Regenerate");
  const newAfterRegen = ids().filter((d) => !regen.includes(d));
  check("More legs after a Regenerate: exactly the legs new to the card land", newAfterRegen.length >= 1 && sorted(arriving()) === sorted(newAfterRegen), `arriving=${JSON.stringify(arriving())} new=${JSON.stringify(newAfterRegen)}`);

  // Clear, then Generate again at the higher count: the build lands every leg, as ever.
  await click("Clear result");
  await click("Generate parlay");
  await waitFor(() => title() === "Your parlay is ready", "the build to complete again");
  check("Generate after Clear: every leg lands with the build", arriving().length === rows().length && rows().length > 0, `${arriving().length}/${rows().length}`);

  // Reduced motion: the added leg carries the same classes, which motion-reduce turns off (as for a Regenerate).
  reduceMotion = true;
  const beforeReduced = ids();
  await click("More legs");
  await waitFor(() => rows().length === beforeReduced.length + 1, "a leg under reduced motion");
  const reducedRow = rows().find((r) => r.hasAttribute("data-arrive"));
  check("reduced motion: the added leg's motion is the motion-reduce:animate-none kind", Boolean(reducedRow?.className.includes("motion-reduce:animate-none")), reducedRow?.className ?? "");
  reduceMotion = false;

  await act(() => root.unmount());
  check("no React errors", errors.length === 0, errors.map(String).join(" | ").slice(0, 300));

  console.error = origError;
  console.log(failures ? `\n${failures} check(s) FAILED.` : "\nAll checks passed.");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
