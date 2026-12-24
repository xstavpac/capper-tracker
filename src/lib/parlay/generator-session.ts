// The browser side of the Parlay Generator: holds the last snapshot from
// generateParlayAction (server/actions/parlay-generate.ts) and answers Generate,
// Regenerate and settings changes from it whenever it can.
//
//   - Generate: one draw (generator.ts generateVariation) on the Generate seed at
//     Best's beta, with no card exposure penalty but with today's memory (`usage`:
//     how many of today's SENT parlays hold each leg - the Parlay Summary's counts,
//     read from the page's My Parlays data each build, never a request of its own). `reseed` (the Generate button)
//     takes a new seed first, so every click gives another first parlay; a settings
//     rebuild keeps the seed, so changing Total legs doesn't reshuffle the card. The
//     pool-defining inputs (league scope, slip picks, targets) unchanged and the
//     snapshot fresh -> the engine runs here on the snapshot. Otherwise one request,
//     carrying the seed, the mode and the usage map, which brings a new snapshot and its parlay built
//     on that draw. Either way the result card restarts: history, shown
//     combinations and exposure.
//   - Regenerate: the engine here with the next seed (fresh per session, so a page
//     load never replays the last one's draws), Best's beta, today's memory, the card's exposure - how many parlays shown
//     on this card held each bet and game, weighed down (selection.ts) - and every
//     combination this result card has shown (never repeated) - never a request,
//     unless the pool changed or the snapshot went stale (snapshotIsStale: older
//     than ~2 minutes, or a game in it is over or, off the targets and the slip,
//     has kicked off), in which case it reloads first and draws from the new pool.
//   - Refresh: always one request - a fresh snapshot (picks, odds, records) and its
//     parlay on the current Generate seed, whatever the pool and the snapshot's age.
//     Restarts the result card like Generate.
//   - Combined (generator.ts rule 7): the session keeps the rotation (which of your picks this
//     result card has used, and the build number) from each parlay it shows, and hands it to the
//     next Regenerate. Generate / Refresh, and any change to the slip's picks, start a new one. A
//     hand swap updates it from the swapped parlay (a pick swapped out is unused again); adopt()
//     takes it from a parlay the card puts back (Reset all).
//   - Leg count, max per game, Include Picks, Pick Mix and Fill from don't
//     change the pool, so they never cause a request - only a rebuild.
//
// Nothing is kept between page loads: the exposure is this result card's, in memory. Today's memory
// lives in My Parlays (the sent tickets), so only a parlay sent to FanDuel ever moves it.
//
// Hedge and Contrarian come with every build (GeneratedParlay.hedge /
// .contrarian), so showing them is never a request either.
//
// Swapping one leg by hand (the leg's Swap modal: swapOptions / swapLeg) runs
// on the held snapshot too - never a request, even once the snapshot is stale
// (a game that started since is offered only where a build would offer it).
// Only that leg changes; the Regenerate history is left alone.
//
// Client-safe: no React, no server imports at runtime - the action is passed
// in, so a test can count what it does.
import type { GeneratorPick } from "@/lib/parlay/auto-generate";
import {
  applyLegSwap,
  buildGeneratedParlay,
  eligiblePicks,
  emptySwapOptions,
  generateVariation,
  historyGameKeysOf,
  legSwapOptions,
  snapshotIsStale,
  type GenerateDraw,
  type GeneratedParlay,
  type GeneratorSettings,
  type GeneratorSnapshot,
  type LegSwapOptions,
  type Variation,
} from "@/lib/parlay/generator";
import type { ParlayRejection } from "@/lib/parlay/leg-cap";
import { traceModeOf, traceSettings } from "@/lib/parlay/generator-trace";
import { normalizeIncludeLive } from "@/lib/parlay/include-live";
import { isStarted } from "@/lib/parlay/game-progress";
import { standardScoringVersion, TraceCollector, type RunTrace } from "@/lib/parlay/run-trace";
import type { CombinedRotation } from "@/lib/parlay/combined-fill";
import { addExposure, DEFAULT_SELECTION_MODE, deriveSeed, freshSeed, NO_EXPOSURE, NO_USAGE, type Exposure, type SelectionMode, type TodayUsage } from "@/lib/parlay/selection";

export type PoolInputs = {
  leagues: string[];
  slipPickIds: string[];
  targets: { gameId: string; leagueName: string }[];
};

// `draw`: the Generate's seed and mode, so the server builds the same parlay this session would.
// `usage`: today's memory (exposure key -> sent parlays holding it), sent only when it has entries.
export type GenerateCall = (request: PoolInputs & { settings: GeneratorSettings; draw?: GenerateDraw; usage?: TodayUsage }) => Promise<{ snapshot: GeneratorSnapshot; parlay: GeneratedParlay } | ParlayRejection>;

// Generate / Refresh: whether to take a new Generate seed first (the Generate button; a settings
// rebuild keeps the seed).
export type GenerateOptions = { reseed?: boolean };

// Order-free: the same leagues, picks and targets in another order are the same pool.
export function poolKey(inputs: PoolInputs): string {
  const sorted = (xs: string[]) => [...xs].sort().join(",");
  return [sorted(inputs.leagues), sorted(inputs.slipPickIds), sorted(inputs.targets.map((t) => t.leagueName + ":" + t.gameId))].join("|");
}

// How many shown parlays Regenerate remembers (`history`: the newest is what a Regenerate's
// "legs changed" is counted against). Every parlay shown on the card counts toward the
// exposure and the shown combinations, however many.
const HISTORY_KEPT = 20;

export type SessionResult = { parlay: GeneratedParlay; fetched: boolean } | ParlayRejection;

// `onTrace` (diagnostics only, run-trace.ts) receives the trace of every build the engine runs here, in the
// browser; a build that came back from the server was traced there. It never affects a build: the trace is
// written to, never read from, and a throwing handler is ignored.
// `firstSeed` (tests): the session's seed; absent, a fresh one (crypto). Every Generate and Regenerate seed derives from it.
// `usage` (the card's): today's memory as it stands at each build - read fresh every time, so a parlay
// sent since the last build counts on the next one. Absent: none.
// `mode` (tests and backtests only): the beta to draw at; the product always draws at Best.
export function createGeneratorSession(deps: { generate: GenerateCall; now?: () => Date; firstSeed?: number; mode?: SelectionMode; usage?: () => TodayUsage; onTrace?: (trace: RunTrace) => void }) {
  const now = deps.now ?? (() => new Date());
  let snapshot: GeneratorSnapshot | null = null;
  let key: string | null = null;
  let history: string[][] = [];
  // Fresh per session (crypto): two page loads draw different parlays. Tests pass firstSeed.
  const baseSeed = (deps.firstSeed ?? freshSeed()) >>> 0;
  // Regenerate's seed (the next one each time), and the Generate seed (a new one per reseed).
  let seed = baseSeed;
  let generates = 0;
  let generateSeed = deriveSeed(baseSeed, "generate:0");
  const mode = deps.mode ?? DEFAULT_SELECTION_MODE;
  // Never lets a broken getter break a build: no memory instead.
  const usageNow = (): TodayUsage => {
    try {
      const u = deps.usage?.() ?? NO_USAGE;
      return Object.keys(u).length > 0 ? u : NO_USAGE;
    } catch {
      return NO_USAGE;
    }
  };
  // This result card: every combination shown (never repeated), and how many parlays shown on it held
  // each bet and game (the exposure). In memory only; reset by Generate / Refresh.
  let shown = new Set<string>();
  let exposure: Exposure = NO_EXPOSURE;
  // Combined's rotation on this result card, and the slip it was built on (a different slip starts a new one).
  let rotation: CombinedRotation | null = null;
  let rotationSlip: string | null = null;
  let requests = 0;
  const slipKeyOf = (inputs: PoolInputs) => [...inputs.slipPickIds].sort().join(",");
  const takeRotation = (p: GeneratedParlay, inputs: PoolInputs | null) => {
    rotation = p.combined ? { build: p.combined.rotation.build, used: p.combined.rotation.used } : null;
    if (inputs) rotationSlip = slipKeyOf(inputs);
  };

  // The legs a Regenerate varies: the generated ones, or the slip picks drawn
  // under Your picks only with more picks than legs (historyIds, generator.ts).
  const remember = (p: GeneratedParlay) => {
    history = [p.historyIds, ...history].slice(0, HISTORY_KEPT);
    shown.add(p.generatedKey);
    exposure = addExposure(exposure, p.historyBetKeys ?? [], historyGameKeysOf(p));
  };
  const resetCard = () => {
    history = [];
    shown = new Set();
    exposure = NO_EXPOSURE;
    rotation = null;
    rotationSlip = null;
  };
  // The Generate draw for these options: a new seed first when asked.
  const generateDraw = (opts: GenerateOptions): GenerateDraw => {
    if (opts.reseed) generateSeed = deriveSeed(baseSeed, "generate:" + ++generates);
    return { seed: generateSeed, mode };
  };

  async function load(inputs: PoolInputs, settings: GeneratorSettings, draw?: GenerateDraw, usage: TodayUsage = NO_USAGE): Promise<{ snapshot: GeneratorSnapshot; parlay: GeneratedParlay } | ParlayRejection> {
    requests++;
    const res = await deps.generate({ ...inputs, settings, ...(draw ? { draw } : {}), ...(draw && Object.keys(usage).length > 0 ? { usage } : {}) });
    if ("error" in res) return res;
    snapshot = res.snapshot;
    key = poolKey(inputs);
    return res;
  }

  // The engine on the held snapshot, traced when someone is listening. Regenerate keeps counts only.
  function build(inputs: PoolInputs, settings: GeneratorSettings, variation: Variation | null): GeneratedParlay {
    if (!deps.onTrace) return buildGeneratedParlay(snapshot!, settings, variation, now());
    const trace = new TraceCollector(
      {
        mode: traceModeOf(inputs, settings),
        trigger: variation && !variation.generate ? "REGENERATE" : "GENERATE",
        origin: "CLIENT",
        scoringVersion: standardScoringVersion(),
        settings: traceSettings(inputs, settings),
      },
      !variation || variation.generate === true
    );
    const emit = () => {
      try {
        deps.onTrace!(trace.finish());
      } catch {
        // Diagnostics only.
      }
    };
    try {
      const parlay = buildGeneratedParlay(snapshot!, settings, variation, now(), trace);
      trace.extras({ snapshotBuiltAt: snapshot!.builtAt });
      emit();
      return parlay;
    } catch (err) {
      trace.error("ENGINE_ERROR", err);
      emit();
      throw err;
    }
  }

  // "Include live games" turned on after a snapshot loaded with it off: that snapshot has no live prices, so reload.
  const livePricesMissing = (settings: GeneratorSettings) => normalizeIncludeLive(settings.includeLive) && snapshot !== null && snapshot.livePricing?.asked === false && snapshot.games.some((g) => isStarted(g, now()));
  const usable = (inputs: PoolInputs, settings: GeneratorSettings) =>
    snapshot !== null && key === poolKey(inputs) && !snapshotIsStale(snapshot, now()) && !livePricesMissing(settings);

  return {
    // A first parlay for these inputs and settings: one draw on the Generate seed (`reseed`: a new one first).
    async generate(inputs: PoolInputs, settings: GeneratorSettings, opts: GenerateOptions = {}): Promise<SessionResult> {
      resetCard();
      const draw = generateDraw(opts);
      const usage = usageNow();
      if (usable(inputs, settings)) {
        const parlay = build(inputs, settings, generateVariation(draw, usage));
        remember(parlay);
        takeRotation(parlay, inputs);
        return { parlay, fetched: false };
      }
      const res = await load(inputs, settings, draw, usage);
      if ("error" in res) return res;
      remember(res.parlay);
      takeRotation(res.parlay, inputs);
      return { parlay: res.parlay, fetched: true };
    },

    // A fresh snapshot, whether or not the held one is still usable.
    async refresh(inputs: PoolInputs, settings: GeneratorSettings, opts: GenerateOptions = {}): Promise<SessionResult> {
      resetCard();
      const res = await load(inputs, settings, generateDraw(opts), usageNow());
      if ("error" in res) return res;
      remember(res.parlay);
      takeRotation(res.parlay, inputs);
      return { parlay: res.parlay, fetched: true };
    },

    // Another parlay of comparable strength: the card's exposure and shown combinations on top of today's memory.
    async regenerate(inputs: PoolInputs, settings: GeneratorSettings): Promise<SessionResult> {
      let fetched = false;
      if (!usable(inputs, settings)) {
        const res = await load(inputs, settings);
        if ("error" in res) return res;
        fetched = true;
      }
      seed = (seed + 1) >>> 0;
      // A different slip: the rotation starts again from your best picks.
      const carried = rotation && rotationSlip === slipKeyOf(inputs) ? rotation : null;
      const usage = usageNow();
      const parlay = build(inputs, settings, {
        seed,
        history,
        mode,
        exposure,
        ...(Object.keys(usage).length > 0 ? { usage } : {}),
        shown: Array.from(shown),
        ...(carried ? { rotation: carried } : {}),
      });
      if (parlay.variety !== "NO_ALTERNATIVE") {
        remember(parlay);
        takeRotation(parlay, inputs);
      }
      return { parlay, fetched };
    },

    // The Parlay Summary's eligible picks under these settings (generator.ts eligiblePicks), on the held snapshot:
    // no request. null with no snapshot.
    eligiblePicks(settings: GeneratorSettings): GeneratorPick[] | null {
      return snapshot ? eligiblePicks(snapshot, settings, now()) : null;
    },

    // Leg `legIndex`'s Swap modal: Primary / Hedge / Partial coverage / Other games. Empty with no snapshot.
    swapOptions(parlay: GeneratedParlay, legIndex: number, settings: GeneratorSettings): LegSwapOptions {
      if (!snapshot) return emptySwapOptions();
      return legSwapOptions(snapshot, settings, parlay.legs, legIndex, now());
    },

    // The parlay with that leg replaced by `pickId` (one of its swap options), or null.
    swapLeg(parlay: GeneratedParlay, legIndex: number, pickId: string, settings: GeneratorSettings): GeneratedParlay | null {
      if (!snapshot) return null;
      const next = applyLegSwap(snapshot, settings, parlay, legIndex, pickId, now());
      if (next) takeRotation(next, null);
      return next;
    },

    // The card put a parlay back (Reset all): Combined's rotation follows it.
    adopt(parlay: GeneratedParlay): void {
      takeRotation(parlay, null);
    },

    // Combined's rotation on this card (build number, picks used), for the UI and tests.
    rotation: (): CombinedRotation | null => rotation,

    // For the UI and tests: how many requests this session has made.
    requestCount: () => requests,
    snapshot: () => snapshot,
  };
}
