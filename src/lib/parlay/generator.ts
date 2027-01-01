// The Parlay Generator's one engine: your slip picks, plus the best legs from
// the games you targeted (or the full slate), as one parlay with its Hedge and
// Contrarian. Replaces Auto-Generate's Parlay A + alternates and the slip's
// "Build from slip"; nothing here reads the database.
//
// It runs over a SNAPSHOT - the pool of games and picks plus both record maps,
// loaded once by the server action. Generate, Regenerate, Hedge and Contrarian
// all run on the same snapshot: Regenerate is this function again with a new
// seed and history, never a new fetch (snapshotIsStale says when a refetch is
// due instead).
//
// Rules, in order:
//   0. Fill from = Best available is 100% auto: it never reads the slip
//      (snapshotForFill) - not for building, not for the Swap modal. The slip
//      is a pool for Your picks only (rule 6) and Combined (rule 7) alone.
//   0b. Your picks go through the Bet Types filter (pick-filters.ts) in every mode: a slip pick
//      outside the selected categories is skipped (reason "filtered") - never a leg, never a
//      Swap row - and counted in slipFiltered. The capper filters (win-rate gate, the star) and
//      the price floor still never touch your picks.
//   1. Your picks only with no more live slip picks than the leg count: every
//      slip pick is in (after Bet Types, 0b). Two slip picks that can't both be legs (opposing, or the same bet,
//      at any line - blocks(), build-my-picks.ts) compete: the better record
//      stays, then the better line. The other is listed in `dropped`. A slip
//      pick whose game is over is dropped too (a live game's picks stay). When "max legs per game" is
//      lower than the picks you chose on one game, the best of them (the same
//      ranking) stay and the rest are listed in `dropped` as left out, with
//      why - they stay in your slip, they are only not used in this parlay.
//   2. Targets: with any, generated legs come only from the targeted games
//      plus the games of your picks. Without, from every game in the snapshot.
//   3. SCORING: a generated leg and a Hedge alternate are gated and ranked by
//      lib/parlay/record-score.ts's combined win % (category record, its league
//      slice, the capper's Last 20; odds never gate or rank), and slip picks are
//      ranked by it. Which gated legs are taken is lib/parlay/selection.ts, reading
//      the combined win % (rankScore, in points) directly. The record a leg shows is shownRecord's (pick-record.ts):
//      the capper's real record in its market across every league, with the
//      in-league slice beside it, so the sample size shows and the label never
//      names one slice the gate didn't use alone. Contrarian (PR 7) is
//      the other side of the same bet (contrarian-match.ts), gated by scoring.ts
//      at its own price and chosen by selection.ts like Hedge. A leg must also
//      pass the Include Picks filter (include-picks.ts: All Picks, or any of
//      Moneyline / Spread / Totals / Props - betCategory, period ignored). Slip
//      picks are never gated (Bet Types only, 0b). Last 20 feeds the combined win % (weight F).
//   4. One generated leg per game first, best games first. Only when games run
//      out are same-game legs added, up to "max legs per game" counted with any
//      slip picks on that game - across every category and every period (a
//      1H / F5 / quarter pick is on its game's board card, so it counts toward
//      that game). A generated leg never breaks a same-game rule
//      (same-game-rules.ts) against any leg on its game - not opposing, not a
//      duplicate at any line, not a second side or game total.
//   5. A Pick Mix (two or more categories selected) splits the whole parlay
//      between them by share, scaled to the leg count by largest remainder.
//      The slip's own legs count toward their category's share, the generated
//      legs fill what is left of each, then any shortfall from the other
//      selected categories by normal ranking - a mix never shortens a parlay
//      and never beats max legs per game or a same-game rule. A category set
//      to a 0 share is off: it never fills a shortfall (if every other
//      category is spent the parlay is shorter instead). A category that
//      came up short is said (mixNotes), and what filled it. An unclassified pick (All Picks only)
//      counts toward no share.
//   6. Fill from = Your picks only with more usable slip picks than the leg
//      count (more than rule 1 would put in): the parlay is the leg count of
//      them, not all of them. Every slip pick whose game isn't over is a
//      candidate - two that can't both be legs (blocks(), as in rule 1) are
//      either/or, so both sides of an opposing pair can appear across builds -
//      and max legs per game holds. Generate takes the strongest; Regenerate
//      draws (selection.ts) and never repeats a combination already shown on
//      the result card - "No other parlays" only when every valid combination
//      has been shown. The picks not used are listed in `dropped` as
//      not_selected. Pick Mix never shapes this mode; Include Picks
//      does, through 0b. With no more usable picks than the leg count,
//      rule 1 holds unchanged: every one is in.
//   7. Fill from = Combined: two pools in a user-set split (combined-fill.ts).
//      manualSlots legs (settings.manualSlots, 0..min(leg count, live slip
//      picks), half by default) come from the slip, ranked among themselves by
//      the same combined win % (rankSlip) and exempt from every filter but Bet
//      Types (0b), like any slip pick; the rest are Best available's generated legs, ranked among
//      themselves, never a bet identical to a slip pick (same pick or betKey).
//      Manual legs are chosen first (blocks() and max legs per game among
//      them: a pick that can't fit is skipped for the next-best slip pick),
//      then generated legs against them (step 4's rules). A pool that can't
//      fill its share is backfilled from the other's next-best (backfillNote);
//      the parlay is short only when both run out. Rotation: Generate takes
//      the top manualSlots; each Regenerate takes the slip picks this rotation
//      hasn't used yet, best first, until every one has been used, then the
//      cycle restarts - never the same manual set twice in a row. The
//      generated half draws as Best available's does (exposure, never a
//      combination shown). The slip itself is never changed.
//
// With no `variation` a build is deterministic - the rank order: the same
// snapshot and settings always give the same parlay (the frozen fixtures, the
// backtests). Generate passes a generate variation (generateVariation): one
// weighted draw on the click's seed, weight exp(beta x (score - top)), beta from
// the selection mode, no exposure penalty - so two clicks differ, Best barely.
// Regenerate (`variation`) gives another parlay: the same draw times an exposure
// penalty for every bet and game this result card has shown (selection.ts), never
// a combination already shown. Today's memory (`variation.usage`, selection.ts
// TODAY_USE_PENALTY_POINTS) lowers every generated candidate's draw score by its
// count of today's sent parlays, in the rank-order Primary, Generate's draw and
// every Regenerate draw alike; slip picks, Hedge and Contrarian never carry it, and
// the gate and filters read the real score before it. The product always draws at
// Best's beta (DEFAULT_SELECTION_MODE). The same constraints hold in every draw. Nothing
// outside the gate is ever drawn. Slip picks and targets are the same in every
// build; under Your picks only (rule 6) Generate stays the strongest subset.
import type { CapperLeagueRecords, PropMarketRecord } from "@/server/data/picks";
import type { PropMarketKey } from "@/lib/prop-market-key";
import type { CategoryBreakdownItem } from "@/server/data/stats";
import type { GeneratorGame, GeneratorPick, SwapMode } from "@/lib/parlay/auto-generate";
import { bestAvailableRecord, rankPoolPicks, shownRecord, type RankRecordSource } from "@/lib/parlay/pick-record";
import { compareScores, EMPTY_PLATFORM_RATES, passesGate, scorePick, type PickScore, type PlatformRates, type ScoredPick } from "@/lib/parlay/scoring";
import { scorePickByRecord } from "@/lib/parlay/record-score";
import { betKeyOfBet, boardBet, exposureKeyOf } from "@/lib/parlay/exposure";
import { belowPriceFloor } from "@/lib/parlay/price-floor";
import {
  betKeyOf,
  DEFAULT_SELECTION_MODE,
  deriveSeed,
  enumerateCombos,
  fillLegs,
  gameExposureKey,
  legTrace,
  NO_EXPOSURE,
  NO_USAGE,
  orderCandidates,
  SELECTION_BETA,
  SELECTION_MODES,
  seededRng as selectionRng,
  selectLegs,
  STANDARD_DRAW_TRIES,
  SUBSET_DRAW_TRIES,
  type DrawOptions,
  type Exposure,
  type FillRules,
  type Ranked,
  type SelectionCandidate,
  type SelectionLegTrace,
  type SelectionMode,
  type SelectionTrace,
  type TodayUsage,
} from "@/lib/parlay/selection";
import { rankCandidatesByScore, toParlayCandidate, toParlayLeg, wilsonLowerBound } from "@/lib/parlay/qualification-core";
import { GATE_DEFAULT, normalizeMinWinPct } from "@/lib/parlay/gate";
import { GENERATOR_Z } from "@/lib/parlay/generator-z";
import { inSwapScope, SWAP_SCOPES, type SwapScope } from "@/lib/parlay/swap-scope";
import { sameGameConflict } from "@/lib/parlay/same-game-rules";
import { contrarianMatch, type ContrarianMarket, type ContrarianMiss } from "@/lib/parlay/contrarian-match";
import { blocks, selectConflictFreeLegs } from "@/lib/parlay/build-my-picks";
import { toBuildCandidate } from "@/lib/parlay/pool-swap";
import { betCategory, type BetCategoryResult } from "@/lib/parlay/bet-category";
import {
  keepsPick,
  mixCounts,
  mixShortNote,
  selectedCategories,
  toIncludeSelection,
  toPickMix,
  type IncludeSelection,
  type PickMix,
} from "@/lib/parlay/include-picks";
import { MAX_LEGS_PER_GAME, MAX_PARLAY_LEGS } from "@/lib/parlay/leg-cap";
import { legSetKey } from "@/lib/parlay/parlay-set";
import { isGameOver, type GameClock } from "@/lib/parlay/game-over";
import { isStarted, poolEligible } from "@/lib/parlay/game-progress";
import { easternDateKey } from "@/lib/dates";
import { keepsLiveGame, LIVE_TARGET_NOTE, normalizeIncludeLive } from "@/lib/parlay/include-live";
import { filterSlipPicks, skippedByFilterNote, skippedPickNote } from "@/lib/parlay/pick-filters";
import type { LivePricing } from "@/lib/parlay/live-price";
import type { Rule } from "@/lib/parlay/relationship-classifier";
import { partialOrder, swapRelation, type MarketTier } from "@/lib/parlay/swap-relation";
import { hedgeMarketEligible, hedgeMarketRow, liveTooLong, marketSwapPick, shortNames, type HedgeMarketRow } from "@/lib/parlay/market-lines";
import { clampManualSlots, defaultManualSlots, nextRotationUsed, rotationOrder, type CombinedRotation } from "@/lib/parlay/combined-fill";
import type { SwapLegTrace, TraceCollector } from "@/lib/parlay/run-trace";
import { conflictSub, noRecordReason, pickRef, traceScoring, traceSelection, traceSlip, traceSwapLeg } from "@/lib/parlay/generator-trace";

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------
export type FillFrom = "BEST_AVAILABLE" | "COMBINED" | "YOUR_PICKS_ONLY";

export type GeneratorSnapshot = {
  // When the pool was read, for snapshotIsStale.
  builtAt: string;
  // Every game generated legs may come from: the in-scope leagues' unstarted
  // games, the targeted games, and the games of the slip's picks (a targeted
  // or slip game may be live). Pending picks only.
  games: GeneratorGame[];
  // The slip's picks, read server-side.
  slipPicks: GeneratorPick[];
  // Targeted game ids. A target missing from `games` (over, or off the
  // board) is reported in `unavailableTargets`.
  targets: string[];
  // Every slip pick's and candidate's card (in-league and all-time market
  // records): what every leg shows (shownRecord; a slip pick with none falls
  // back to its last 20, bestAvailableRecord) and what scoring.ts gates and ranks on.
  leagueRecords: CapperLeagueRecords;
  // Every candidate's all-leagues market record: the all-time column
  // record when a pick has no card.
  categoryRecords: Record<string, CategoryBreakdownItem | null>;
  // Every candidate player prop's per-market record (propMarketRecordKey):
  // what a prop with a market key is shown, gated and ranked on, in place
  // of its category's. Optional: a snapshot built before it existed has none,
  // and its props then have no record.
  propMarketRecords?: Record<string, PropMarketRecord | null>;
  // The platform totals scoring falls back on, trimmed to this snapshot's picks,
  // and how many rows the whole table had (0: empty, every pick scored on the
  // defaults). Absent from a snapshot built without scoring.
  platformRates?: PlatformRates;
  platformRateRows?: number;
  // Live prices (live-price.ts): whether the loader was asked for them ("Include live games" on) and how each
  // league with a started game fared. Absent from a snapshot built before it existed: read as not asked.
  livePricing?: LivePricing;
};

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------
// The generator's Wilson z (generator-z.ts): 1.5, softer than the shared 1.96. It
// only scores the Wilson number shown with a leg's record; scoring.ts gates and ranks.
export { GENERATOR_Z };

export type GeneratorSettings = {
  legCount: number;
  maxLegsPerGame: number;
  include: IncludeSelection;
  // A Pick Mix's share per selected category, or null. Read only with two or
  // more categories selected.
  mix: PickMix | null;
  fillFrom: FillFrom;
  // The win-rate gate (lib/parlay/gate.ts), 55 by default. Absent or invalid
  // is 55.
  minWinPct?: number;
  // The "Favorites only" star: generated legs, and Hedge / Contrarian
  // alternates, come only from picks whose capper the user has favorited
  // (pick.capperIsFavorite, from the capper roster the pool is read with). Slip
  // picks are never filtered. Absent is off.
  favoritesOnly?: boolean;
  // The "Include live games" switch (include-live.ts): only a literal false turns it off. Off, generated legs,
  // Hedge / Contrarian alternates and Swap rows never come from a started game (scheduled start passed, not
  // over), and a targeted started game is skipped (liveTargets). Slip picks are never filtered. Absent is on.
  includeLive?: boolean;
  // What gates and ranks: RECORD (record-score.ts's combined win %, the default) or EDGE
  // (scoring.ts's price-aware edge, kept for comparison). The card never sets it; the
  // edge model's frozen diffs and the backtest do.
  scoreModel?: ScoreModelSetting;
  // Fill from = Combined (rule 7): how many legs come from your picks. Clamped to
  // 0..min(legCount, live slip picks); absent is half the legs (defaultManualSlots).
  manualSlots?: number;
};

export type ScoreModelSetting = "RECORD" | "EDGE";

// The star's filter on one candidate. Off keeps every pick.
export const keepsFavorite = (favoritesOnly: boolean, pick: Pick<GeneratorPick, "capperIsFavorite">): boolean => !favoritesOnly || pick.capperIsFavorite === true;

// A draw: the seed to draw with, and the varied legs (pick ids) of the parlays
// already shown on this result card, newest first. Also:
//   mode     - Best / Diversified / Explore (selection.ts), Best when absent (the product only
//              ever draws at Best; the others are for tests and backtests);
//   usage    - today's memory: how many of today's sent parlays hold each leg (exposure key),
//              lowering a generated candidate's draw score (selection.ts); none when absent;
//   generate - a Generate's draw (generateVariation): one draw, no exposure penalty,
//              nothing rejected as shown, Hedge / Contrarian as with no draw, and
//              Your picks only's subset the strongest, as with no draw;
//   exposure - Regenerate: how often this card has shown each bet and game, weighed
//              down (selection.ts); none when absent;
//   shown    - every combination (legSetKey) shown on this result card, which
//              Regenerate never repeats; `history`'s when absent.
//   enumerationBudget - tests only: a smaller node / time budget for Your picks only's enumeration.
export type Variation = {
  seed: number;
  history: string[][];
  mode?: SelectionMode;
  generate?: true;
  exposure?: Exposure;
  usage?: TodayUsage;
  shown?: string[];
  enumerationBudget?: { nodes?: number; ms?: number };
  // Combined (rule 7), Regenerate only: the rotation so far (the session's). Absent: a new one.
  rotation?: CombinedRotation;
};

// What a Generate request carries (the server action and the session): the click's seed and the mode
// (always Best from the product).
export type GenerateDraw = { seed: number; mode: SelectionMode };

// A Generate's draw as a Variation, with today's memory when there is one (an empty map adds nothing).
export const generateVariation = (draw: GenerateDraw, usage?: TodayUsage): Variation => ({
  seed: draw.seed >>> 0,
  mode: draw.mode,
  generate: true,
  history: [],
  ...(usage && Object.keys(usage).length > 0 ? { usage } : {}),
});

// A Generate draw from an untrusted request, or null (the build is then the rank order). The mode is
// fixed at Best: the Best / Diversified / Explore control is gone, so a mode an older page still sends
// is ignored, never an error. A mode that isn't one at all still reads as no draw, as before.
export function parseGenerateDraw(raw: unknown): GenerateDraw | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { seed, mode } = raw as Record<string, unknown>;
  if (typeof seed !== "number" || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) return null;
  if (mode !== undefined && !SELECTION_MODES.some((x) => x === mode)) return null;
  return { seed, mode: DEFAULT_SELECTION_MODE };
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------
export type LegRecord = { wins: number; losses: number; n: number; winPct: number };
// The in-league part of a shown record (shownRecord, pick-record.ts): "NFL 1–0".
export type LeagueSlice = { wins: number; losses: number };

export type EngineLeg = {
  pick: GeneratorPick;
  gameId: string;
  gameLabel: string;
  gameTime: string;
  // MARKET: a sportsbook line swapped in by hand from the Hedge tab's "Unendorsed Hedge Options" (market-lines.ts
  // marketSwapPick): no capper, no record, never gated. Never set by a build.
  source: "SLIP" | "GENERATED" | "MARKET";
  // A MARKET leg's quote: the book, when its price was read, and whether it is the live listing.
  market?: { book: string; asOf: string; live: boolean };
  // The record the card shows (shownRecord, pick-record.ts): the capper's real record
  // in the category across every league (OVERALL; LEAGUE only when there is no
  // all-leagues column), with `leagueSlice` its in-league part. Display only:
  // scoring.ts gates and ranks. A slip pick with no category record falls back to
  // its card's last 20 (bestAvailableRecord, basis LAST20, no slice).
  record: LegRecord | null;
  basis: RankRecordSource | null;
  leagueSlice?: LeagueSlice;
  // Generated legs only.
  wilsonLowerBound: number | null;
  // A generated leg under SCORING: its edge in percentage points (rankScore x 100),
  // what selection orders and weighs it by.
  score?: number;
  // True when its game has another leg in this parlay (an SGP).
  sameGame: boolean;
  // A player prop shown with its per-market record (shownRecord):
  // which market, so the record is labelled with it. Absent otherwise.
  propMarket?: PropMarketKey;
  // Chosen by hand from the leg's swap tray (applyLegSwap). Hedge / Contrarian
  // count it as one of your picks (Swap: Suggested leaves it alone). Never set
  // by a build: Generate / Regenerate clear it.
  handSwapped?: true;
  // Swapped in by hand from the Swap modal's "Below your gate" group: its combined win %
  // and the gate it missed, both in points. Never set by a build.
  belowGate?: BelowGate;
};

export type BelowGate = { combinedWinPct: number; gate: number };

export type DroppedSlipPick = {
  pickId: string;
  label: string;
  // not_selected: Your picks only with more picks than legs (rule 6) - not
  // drawn into this parlay; another build may use it.
  // live: "Include live games" is off and the pick's game has started (keepsLiveGame) - not used, like "over".
  // filtered: outside the Bet Types filter (pick-filters.ts) - not used, like "over".
  reason: "duplicate" | "opposes" | "over" | "live" | "filtered" | "left_out" | "not_selected";
  // The slip pick that stayed (duplicate / opposes / left out).
  against: { pickId: string; label: string } | null;
  // "duplicates Capper — Over 53.5 — not used"
  note: string;
};

export type EngineSwapLeg = {
  original: EngineLeg;
  swap: {
    pick: GeneratorPick;
    // The classifier's rule, or SAME_BET: Contrarian under SCORING (the other side
    // of the same bet, contrarian-match.ts).
    rule: Rule | "SAME_BET";
    record: LegRecord;
    wilsonLowerBound: number;
    // As EngineLeg.basis / leagueSlice (shownRecord).
    basis?: "LEAGUE" | "OVERALL";
    leagueSlice?: LeagueSlice;
    // As EngineLeg.propMarket.
    propMarket?: PropMarketKey;
    // SAME_BET only: the market, and how far its line is from the exact other side
    // of the leg (null for a market with no line).
    contrarian?: { market: ContrarianMarket; lineGap: number | null };
  } | null;
  // OUT_OF_SCOPE: the Swap setting leaves this leg alone (a slip pick under
  // Suggested, a generated leg under Your picks). NO_QUALIFYING_CONTRARIAN:
  // Contrarian found no pick on the other side of this bet that passes the gate.
  // NO_ALTERNATE is Hedge's.
  unchangedReason: "OUT_OF_SCOPE" | "NO_ALTERNATE" | "NO_QUALIFYING_CONTRARIAN" | null;
};

export type EngineSwap = { mode: SwapMode; legs: EngineSwapLeg[]; swapCount: number };

export type GeneratedParlay = {
  // Grouped by game (earliest first), slip picks first within a game.
  legs: EngineLeg[];
  // The leg count asked for - or the slip's size, when the slip alone is more
  // (never under Your picks only, rule 6: it is the leg count).
  requested: number;
  fromSlip: number;
  // Slip picks whose game isn't over, and how many of them are in this parlay
  // (fromSlip) - "7 of your 20 picks used". The most legs they can make is
  // `capacity` under Your picks only.
  slipTotal: number;
  slipUsed: number;
  generated: number;
  gamesUsed: number;
  // Games with two or more legs.
  sameGameGames: number;
  // The most legs this snapshot can supply with these settings (an upper
  // bound: same-game rules can still leave it short), and why.
  capacity: number;
  capacityText: string;
  // Why the parlay is short of `requested` - empty when it isn't - and, with
  // targets, every targeted game that had nothing to give.
  shortfall: string[];
  // Best available came up short of Total legs because too few legs clear the bar (gate, Bet Types, Max legs per game); null otherwise.
  // Display only: the gate is never lowered to fill the parlay.
  limited: { have: number; need: number } | null;
  // Each Pick Mix category that couldn't fill its share (the other selected
  // categories made up the rest).
  mixNotes: string[];
  // Targeted game ids that are not in the snapshot (over or off the board).
  unavailableTargets: string[];
  // Targeted game ids skipped because they have started and "Include live games" is off. Absent when none
  // (so a build with the switch on is byte-identical to one from before it).
  liveTargets?: string[];
  dropped: DroppedSlipPick[];
  // Your picks the Bet Types filter skipped (pick-filters.ts), with their categories and the card's
  // note. Absent when none were (so an unfiltered build is byte-identical to one from before it).
  slipFiltered?: { count: number; categories: BetCategoryResult[]; note: string };
  // Hedge and Contrarian for each Swap setting (swap-scope.ts), all built with
  // the parlay so switching the setting is never a rebuild: the Primary - and
  // a Regenerate's draw - stays exactly as shown.
  hedge: Record<SwapScope, EngineSwap>;
  contrarian: Record<SwapScope, EngineSwap>;
  // BEST: Generate's parlay. VARIED: a Regenerate that differs from the parlays
  // in its history. NO_ALTERNATIVE: a Regenerate that found nothing else of
  // comparable strength (its legs are Generate's; the UI keeps what it shows
  // and says so).
  variety: "BEST" | "VARIED" | "NO_ALTERNATIVE";
  // Why a NO_ALTERNATIVE: ALL_PICKS_USED - nothing could vary, every usable
  // slip pick is already in and no leg is generated; NO_COMPARABLE - the
  // draws found nothing new of comparable strength. Null otherwise.
  noAlternativeReason: "ALL_PICKS_USED" | "NO_COMPARABLE" | null;
  // The legs a Regenerate varies - the generated legs, or the slip picks drawn
  // under rule 6 - which the client adds to its history, and their legSetKey.
  historyIds: string[];
  generatedKey: string;
  // The same legs' betKeys (selection.ts): what the session counts into the card's
  // exposure, with historyGameKeysOf's games.
  historyBetKeys?: string[];
  // Fill from = Combined only (rule 7): the split and the rotation.
  combined?: CombinedResult;
};

export type CombinedResult = {
  // The split asked for (clamped): manualSlots + autoSlots = the leg count.
  manualSlots: number;
  autoSlots: number;
  // What the parlay holds: legs from your picks (backfill included) and generated.
  manual: number;
  auto: number;
  // One line when a pool came up short and the other filled in; null otherwise.
  backfillNote: string | null;
  rotation: {
    // 1 on Generate, +1 per Regenerate.
    build: number;
    // The slip picks this rotation has used after this build - what the next Regenerate carries.
    used: string[];
    // Live slip picks, those not yet used this rotation, and how many of them the next Regenerate takes.
    slipSize: number;
    unusedLeft: number;
    nextUses: number;
  };
};

// The games (gameExposureKey) a parlay's generated legs are on, for the card's exposure: a game
// holding one of your picks is never counted, so it is never weighed down. Your picks only's subset
// has none (every leg is a slip pick).
export function historyGameKeysOf(parlay: Pick<GeneratedParlay, "legs">): string[] {
  const slipGames = new Set(parlay.legs.filter((l) => l.source === "SLIP").map((l) => l.gameId));
  return Array.from(new Set(parlay.legs.filter((l) => l.source === "GENERATED" && !slipGames.has(l.gameId)).map((l) => gameExposureKey(l.pick))));
}

// A snapshot older than this is reloaded before the next build.
export const SNAPSHOT_MAX_AGE_MS = 2 * 60 * 1000;

// Reload when the pool is old, a game in it is over, or a game the full slate
// drew from is no longer eligible (game-progress.ts poolEligible: kicked off with
// no known progress, or past its sport's cutoff, by the state it was read with).
// A started game within its cutoff stays; a target or a slip pick's game stays
// whatever its progress. The reload re-reads every game's progress, so an
// eligible started game survives it and one past its cutoff drops then.
export function snapshotIsStale(snapshot: Pick<GeneratorSnapshot, "builtAt" | "games" | "slipPicks" | "targets">, now: Date): boolean {
  if (now.getTime() - new Date(snapshot.builtAt).getTime() > SNAPSHOT_MAX_AGE_MS) return true;
  const kept = new Set([...snapshot.targets, ...snapshot.slipPicks.map((p) => p.gameId)]);
  return (
    snapshot.games.some((g) => isGameOver(g, now) || (!kept.has(g.gameId) && !poolEligible(g, now))) ||
    snapshot.slipPicks.some((p) => isGameOver(p, now))
  );
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------
type Candidate = {
  pick: GeneratorPick;
  game: GeneratorGame;
  record: LegRecord;
  basis: "LEAGUE" | "OVERALL";
  leagueSlice: LeagueSlice;
  propMarket?: PropMarketKey;
  wilsonLowerBound: number;
  // What selection reads: the edge in points (rankScore x 100).
  score: number;
  pickScore: ScoredPick;
  category: BetCategoryResult;
};

const byRank = (a: Candidate, b: Candidate) => compareScores(a.pickScore, b.pickScore);

// One score per pick per build: record-score.ts's combined win % (the capper's category
// record, its league slice and their Last 20). Odds never gate or rank; they set the
// payout. scoring.ts's edge model is kept for comparison and is not read here.
function scorerFor(snapshot: GeneratorSnapshot, gate: number, model: ScoreModelSetting = "RECORD"): (pick: GeneratorPick) => PickScore {
  const score = model === "EDGE" ? scorePick : scorePickByRecord;
  const ctx = {
    leagueRecords: snapshot.leagueRecords,
    categoryRecords: snapshot.categoryRecords,
    propMarketRecords: snapshot.propMarketRecords,
    platformRates: snapshot.platformRates ?? EMPTY_PLATFORM_RATES,
    minWinPct: gate,
  };
  const scores = new Map<string, PickScore>();
  return (pick) => {
    let s = scores.get(pick.pickId);
    if (!s) scores.set(pick.pickId, (s = score(pick, ctx)));
    return s;
  };
}

// The slip's picks, best first: by score, then picks with no record in their old
// order (bestAvailableRecord can still read them a last-20 record).
function rankSlip(picks: GeneratorPick[], records: CapperLeagueRecords, scoreOf: (p: GeneratorPick) => PickScore): GeneratorPick[] {
  const ranked = rankPoolPicks(picks, records);
  const scored = ranked.filter((p) => scoreOf(p).status === "SCORED").sort((a, b) => compareScores(scoreOf(a), scoreOf(b)));
  return [...scored, ...ranked.filter((p) => scoreOf(p).status !== "SCORED")];
}

// A slip pick for the conflict walk: two picks count as equal for "the better
// line takes over" when their scores are.
function slipBuildCandidate(p: GeneratorPick, records: CapperLeagueRecords, scoreOf: (p: GeneratorPick) => PickScore) {
  const c = toBuildCandidate(p, records);
  const s = scoreOf(p);
  return s.status === "SCORED" ? { ...c, standing: { winPct: s.rankScore * 100, n: s.decided } } : c;
}

const asCandidate = (p: GeneratorPick) => toParlayCandidate(toParlayLeg(p));
const pickLabel = (p: GeneratorPick) => `${p.capperName} — ${p.betDetail}`;
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// A doubleheader's board can't tell which game a pick with no game number is
// on, so two legs are only paired on such a game when both say (sureOfGame in
// auto-generate.ts).
const sureOfGame = (game: GeneratorGame | undefined, pick: GeneratorPick) => !game?.doubleheader || pick.gameNumber != null;

// The record a candidate shows (shownRecord): its real record in the category across
// every league, with the in-league slice. Null: no record, never qualifies.
function gateRecord(
  pick: GeneratorPick,
  snapshot: GeneratorSnapshot
): { record: { wins: number; losses: number; winPct: number }; basis: Candidate["basis"]; leagueSlice: LeagueSlice; propMarket?: PropMarketKey } | null {
  const record = shownRecord(pick, snapshot.leagueRecords, snapshot.categoryRecords, snapshot.propMarketRecords);
  return record ? { record, basis: record.source, leagueSlice: record.league, ...(record.propMarket ? { propMarket: record.propMarket } : {}) } : null;
}

// What a leg or swap row shows for a record (shownRecord), as the fields EngineLeg carries.
function shownFields(pick: GeneratorPick, snapshot: GeneratorSnapshot) {
  const r = gateRecord(pick, snapshot);
  return r
    ? { record: toLegRecord(r.record), wilsonLowerBound: wilsonLowerBound(r.record.wins, r.record.losses, GENERATOR_Z), basis: r.basis, leagueSlice: r.leagueSlice, ...(r.propMarket ? { propMarket: r.propMarket } : {}) }
    : null;
}

// The gate a build applies: the setting, or 55.
function effectiveGate(settings: GeneratorSettings): number {
  return normalizeMinWinPct(settings.minWinPct ?? GATE_DEFAULT);
}

const toLegRecord = (r: { wins: number; losses: number; winPct: number }): LegRecord => ({ wins: r.wins, losses: r.losses, n: r.wins + r.losses, winPct: r.winPct });

// Step 3's checks on one pick that don't depend on the other legs: Include
// Picks, the star, a record, the gate. The build and legAlternatives (a leg's
// swap tray) both qualify through this, so the tray holds exactly the picks a
// build could have taken. A failure says at which step, and how to trace it.
type QualifyContext = {
  include: IncludeSelection;
  favoritesOnly: boolean;
  snapshot: GeneratorSnapshot;
  gate: number;
  scoreOf: (pick: GeneratorPick) => PickScore;
  // The leg price floor (price-floor.ts): on under the record model. Slip picks never reach qualifyPick.
  priceFloor: boolean;
  // "Include live games" (include-live.ts) and the build's clock: off, a started game's picks are out.
  includeLive: boolean;
  now: Date;
};
// A gate failure still carries its candidate: the Swap modal lists same-game picks below
// the gate (legAlternatives), marked belowGate. Nothing else reads it.
type Qualified =
  | { ok: true; candidate: Candidate }
  | { ok: false; at: "INCLUDED" | "HAS_RECORD"; drop: (t: TraceCollector) => void }
  | { ok: false; at: "PASSES_GATE"; drop: (t: TraceCollector) => void; candidate?: Candidate };

// "win 53.2% < 55%": a record-model gate failure, as the run log and the modal say it.
const winVsGate = (combined: number, gate: number) => `win ${(combined * 100).toFixed(1)}% < ${gate}%`;

function qualifyPick(pick: GeneratorPick, game: GeneratorGame, ctx: QualifyContext): Qualified {
  const { include, favoritesOnly, snapshot, gate, scoreOf } = ctx;
  if (!keepsPick(include, pick)) return { ok: false, at: "INCLUDED", drop: (t) => t.drop("INCLUDED", "FILTER_BET_TYPE", pickRef(pick), betCategory(pick)) };
  if (!keepsFavorite(favoritesOnly, pick)) return { ok: false, at: "INCLUDED", drop: (t) => t.drop("INCLUDED", "FILTER_FAVORITES", pickRef(pick)) };
  if (!keepsLiveGame(ctx.includeLive, game, ctx.now)) return { ok: false, at: "INCLUDED", drop: (t) => t.drop("INCLUDED", "FILTER_LIVE", pickRef(pick)) };
  // Shorter than the price floor: out entirely - INCLUDED, so never a below-gate row either.
  if (ctx.priceFloor && belowPriceFloor(pick)) return { ok: false, at: "INCLUDED", drop: (t) => t.drop("INCLUDED", "PRICE_FLOOR", pickRef(pick), pick.liveOdds != null ? pick.liveOdds + " live" : String(pick.odds)) };
  const gated = gateRecord(pick, snapshot);
  if (!gated) return { ok: false, at: "HAS_RECORD", drop: (t) => t.drop("HAS_RECORD", noRecordReason(pick), pickRef(pick), pick.propMarket ?? pick.category ?? undefined) };
  const pickScore = scoreOf(pick);
  const { record, basis, leagueSlice, propMarket } = gated;
  const candidateOf = (s: ScoredPick): Candidate => ({
    pick,
    game,
    record: toLegRecord(record),
    basis,
    leagueSlice,
    ...(propMarket ? { propMarket } : {}),
    wilsonLowerBound: wilsonLowerBound(record.wins, record.losses, GENERATOR_Z),
    score: s.rankScore * 100,
    pickScore: s,
    category: betCategory(pick),
  });
  if (pickScore.status !== "SCORED" || !passesGate(pickScore, gate)) {
    return {
      ok: false,
      at: "PASSES_GATE",
      ...(pickScore.status === "SCORED" ? { candidate: candidateOf(pickScore) } : {}),
      drop: (t) =>
        t.drop(
          "PASSES_GATE",
          "BELOW_GATE",
          pickRef(pick),
          pickScore.status === "SCORED"
            ? pickScore.model === "record model"
              ? winVsGate(pickScore.rankScore, gate)
              : pickScore.gate.raw && !pickScore.gate.raw.clears && pickScore.rankScore >= (pickScore.gate.requiredEdge ?? 0)
              ? // The long-shot rule (scoring.ts ls1): the edge clears, the raw record doesn't clear the price.
                `raw ${pickScore.gate.raw.wins}-${pickScore.gate.raw.decided - pickScore.gate.raw.wins} ${((pickScore.gate.raw.wins / pickScore.gate.raw.decided) * 100).toFixed(1)}% < bar ${(pickScore.gate.raw.bar * 100).toFixed(1)}% (${gate}%)`
              : `edge ${(pickScore.rankScore * 100).toFixed(1)} < ${((pickScore.gate.requiredEdge ?? 0) * 100).toFixed(1)} (${gate}%)`
            : `${Math.round(gated.record.winPct)}% (${gated.record.wins}-${gated.record.losses}) < ${gate}%`
        ),
    };
  }
  return { ok: true, candidate: candidateOf(pickScore) };
}

// My Parlays' "Eligible picks unused" (server/data/my-parlays-eligible.ts): every pick in the snapshot's games that
// clears the gate a build applies - qualifyPick with a build's own context: every bet type, no favorites filter,
// live games off, the record model and its price floor - best first (a build's rank order). Nothing that builds,
// ranks, swaps or hedges reads this; it only lists picks.
export type QualifiedPick = {
  pick: GeneratorPick;
  game: Pick<GeneratorGame, "gameId" | "gameLabel" | "gameTime" | "leagueName">;
  record: LegRecord;
  basis: Candidate["basis"];
  leagueSlice: LeagueSlice;
  propMarket?: PropMarketKey;
  combinedWinPct: number;
};

export function qualifiedPicks(snapshot: GeneratorSnapshot, minWinPct: number, now: Date): QualifiedPick[] {
  const gate = normalizeMinWinPct(minWinPct);
  const scoreOf = scorerFor(snapshot, gate, "RECORD");
  const ctx: QualifyContext = { include: toIncludeSelection(undefined), favoritesOnly: false, snapshot, gate, scoreOf, priceFloor: true, includeLive: false, now };
  const found: Candidate[] = [];
  for (const game of snapshot.games) {
    if (isGameOver(game, now)) continue;
    for (const pick of game.picks) {
      const q = qualifyPick(pick, game, ctx);
      if (q.ok) found.push(q.candidate);
    }
  }
  found.sort(byRank);
  return found.map((c) => ({
    pick: c.pick,
    game: { gameId: c.game.gameId, gameLabel: c.game.gameLabel, gameTime: c.game.gameTime, leagueName: c.game.leagueName },
    record: c.record,
    basis: c.basis,
    leagueSlice: c.leagueSlice,
    ...(c.propMarket ? { propMarket: c.propMarket } : {}),
    combinedWinPct: c.score,
  }));
}

// The Parlay Summary's "Eligible picks" (exposure-ui.ts eligibleUse): every pick on today's games (ET day; a started
// game counts whatever its date) in the snapshot the card holds, that clears the card's current settings - Minimum
// capper win rate, Bet Types, and the leagues the snapshot was loaded for - through qualifyPick with the build's own
// gate, score model and price floor. Two differences from a build: a started game still in the pool counts with
// "Include live games" off, and the Favorites star is not applied. A game past its sport's progress cutoff, or over,
// is not in the snapshot, so its picks are not counted. Nothing that builds, ranks or swaps reads this.
export function eligiblePicks(snapshot: GeneratorSnapshot, settings: GeneratorSettings, now: Date): GeneratorPick[] {
  const gate = effectiveGate(settings);
  const scoreOf = scorerFor(snapshot, gate, settings.scoreModel);
  const ctx: QualifyContext = { include: toIncludeSelection(settings.include), favoritesOnly: false, snapshot, gate, scoreOf, priceFloor: settings.scoreModel !== "EDGE", includeLive: true, now };
  const today = easternDateKey(now);
  const out: GeneratorPick[] = [];
  for (const game of snapshot.games) {
    if (isGameOver(game, now)) continue;
    if (!isStarted(game, now) && easternDateKey(new Date(game.gameTime)) !== today) continue;
    for (const pick of game.picks) if (qualifyPick(pick, game, ctx).ok) out.push(pick);
  }
  return out;
}

// Picks in the snapshot carrying a live price (slip picks included), for the run trace.
// Fill from = Best available is 100% auto: the slip doesn't exist for it - no slip pick is put in,
// ranked, or offered in the Swap modal, and the slip's games carry no special standing. The slip
// itself is untouched (Combined and Your picks only still read it).
export function snapshotForFill(snapshot: GeneratorSnapshot, fillFrom: FillFrom): GeneratorSnapshot {
  return fillFrom === "BEST_AVAILABLE" && snapshot.slipPicks.length > 0 ? { ...snapshot, slipPicks: [] } : snapshot;
}

const countLivePriced = (s: GeneratorSnapshot) => [...s.slipPicks, ...s.games.flatMap((g) => g.picks)].filter((p) => p.liveOdds != null).length;

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------
// A slip pick's notes that are about the pick itself (its game is over, or live with live games off), not about
// fitting it beside the others: these stay when a mode replaces the fit notes.
const isGone = (d: DroppedSlipPick) => d.reason === "over" || d.reason === "live" || d.reason === "filtered";

// A slip pick that can be a leg at all: its game isn't over, and it hasn't started while live games are off.
export function slipPickUsable(p: GeneratorPick, settings: Pick<GeneratorSettings, "includeLive">, now: Date): boolean {
  return !isGameOver(p, now) && keepsLiveGame(normalizeIncludeLive(settings.includeLive), p, now);
}

export function buildGeneratedParlay(
  snapshot: GeneratorSnapshot,
  settings: GeneratorSettings,
  variation: Variation | null,
  now: Date,
  // Diagnostics only (run-trace.ts): written to, never read from - the parlay is the same with or without one.
  trace?: TraceCollector
): GeneratedParlay {
  snapshot = snapshotForFill(snapshot, settings.fillFrom);
  const gate = effectiveGate(settings);
  const scoreOf = scorerFor(snapshot, gate, settings.scoreModel);
  // A trace step that throws (even while building its arguments) is reported on the trace, never into the build.
  const traced = (fn: (t: TraceCollector) => void): void => {
    if (!trace) return;
    try {
      fn(trace);
    } catch (err) {
      trace.error("TRACE_ERROR", err, "engine");
    }
  };
  const over = (g: GameClock) => isGameOver(g, now);
  const include = toIncludeSelection(settings.include);
  const favoritesOnly = settings.favoritesOnly === true;
  const includeLive = normalizeIncludeLive(settings.includeLive);
  const categories = selectedCategories(include);
  const mix = toPickMix(settings.mix, categories);
  const maxPerGame = Math.min(MAX_LEGS_PER_GAME, Math.max(1, Math.floor(settings.maxLegsPerGame) || 1));
  const legCount = Math.min(MAX_PARLAY_LEGS, Math.max(1, Math.floor(settings.legCount) || 1));

  // ---- 1. Slip picks ------------------------------------------------------
  const dropped: DroppedSlipPick[] = [];
  const liveSlip: GeneratorPick[] = [];
  // Bet Types holds for your own picks in every mode (0b, pick-filters.ts): the same keepsPick the generated legs get.
  const slipFilter = filterSlipPicks(snapshot.slipPicks, include);
  const filteredIds = new Set(slipFilter.skipped.map((p) => p.pickId));
  const slipFiltered = slipFilter.skipped.length > 0
    ? { count: slipFilter.skipped.length, categories: slipFilter.categories, note: skippedByFilterNote(slipFilter.skipped.length, slipFilter.categories)! }
    : null;
  // "Include live games" holds for your own picks too: off, a slip pick whose game has started is not used, the
  // same test (keepsLiveGame) the generated legs get. On (the default) keeps every slip pick, as it always did.
  for (const p of snapshot.slipPicks) {
    if (filteredIds.has(p.pickId)) dropped.push({ pickId: p.pickId, label: pickLabel(p), reason: "filtered", against: null, note: skippedPickNote(p) });
    else if (over(p)) dropped.push({ pickId: p.pickId, label: pickLabel(p), reason: "over", against: null, note: "game over — not used" });
    else if (!keepsLiveGame(includeLive, p, now)) dropped.push({ pickId: p.pickId, label: pickLabel(p), reason: "live", against: null, note: LIVE_TARGET_NOTE });
    else liveSlip.push(p);
  }
  const slipById = new Map(liveSlip.map((p) => [p.pickId, p]));
  const settled = selectConflictFreeLegs(
    rankSlip(liveSlip, snapshot.leagueRecords, scoreOf).map((p) => slipBuildCandidate(p, snapshot.leagueRecords, scoreOf)),
    Number.POSITIVE_INFINITY
  );
  for (const s of settled.skipped) {
    const reason = s.reason === "duplicate" ? "duplicate" : "opposes";
    dropped.push({
      pickId: s.pickId,
      label: s.label,
      reason,
      against: s.conflictsWith,
      note: `${reason === "duplicate" ? "duplicates" : "opposes"} ${s.conflictsWith.label} — not used`,
    });
  }
  // Max legs per game applies to the slip's own picks too: of the picks chosen
  // on one game, the best (settled.legs is already best first) stay and the
  // rest are named as left out. Nothing leaves the slip itself.
  const allInLegs: GeneratorPick[] = [];
  const keptOnGame = new Map<string, GeneratorPick[]>();
  for (const c of settled.legs) {
    const p = slipById.get(c.pickId)!;
    const kept = keptOnGame.get(p.gameId) ?? [];
    if (kept.length >= maxPerGame) {
      dropped.push({
        pickId: p.pickId,
        label: pickLabel(p),
        reason: "left_out",
        against: { pickId: kept[0].pickId, label: pickLabel(kept[0]) },
        note: `left out — max legs per game is ${maxPerGame}; ${kept.map(pickLabel).join(", ")} rank${kept.length === 1 ? "s" : ""} higher on this game — not used`,
      });
      continue;
    }
    keptOnGame.set(p.gameId, [...kept, p]);
    allInLegs.push(p);
  }

  // ---- 1b. Your picks only, more picks than legs (rule 6) -------------------
  // allInLegs is every slip pick that fits one parlay; when that is more than
  // the leg count, the leg count of them are drawn instead, and every live
  // slip pick not drawn is not_selected (the conflicts and per-game cap above
  // are only either/or here, not a loss).
  // More live picks than legs is a subset even when conflicts or the per-game cap leave fewer that fit
  // one parlay: those are either/or here, so Regenerate rotates through them.
  const subset = settings.fillFrom === "YOUR_PICKS_ONLY" && (allInLegs.length > legCount || liveSlip.length > legCount);
  let slipLegs = allInLegs;
  let subsetVariety: GeneratedParlay["variety"] = "BEST";
  // What selection did, for the run log (filled in below).
  let selectionTrace: SelectionTrace | null = null;
  const mode: SelectionMode = variation?.mode ?? DEFAULT_SELECTION_MODE;
  const beta = SELECTION_BETA[mode];
  // A Regenerate (not a Generate's draw): the exposure penalty, the shown combinations and Hedge's draw are its alone.
  const regenerate = variation && !variation.generate ? variation : null;
  const exposure = regenerate?.exposure ?? NO_EXPOSURE;
  // Today's memory: Generate's and Regenerate's alike (and the rank-order Primary each starts from).
  const usage: TodayUsage = variation?.usage ?? NO_USAGE;
  const usageEntries = Object.keys(usage).length;
  const shownKeys = new Set(regenerate ? (regenerate.shown ?? regenerate.history.map((ids) => legSetKey(ids))) : []);
  const onScreen = regenerate && regenerate.history.length > 0 ? legSetKey(regenerate.history[0]) : null;
  // Draw i of this build. Generated legs carry the card's exposure on a Regenerate; slip picks (Your picks only's subset) never do.
  const drawAt = (i: number, penalize = true): DrawOptions => ({ rng: selectionRng(deriveSeed(variation!.seed, i)), beta, ...(regenerate && penalize ? { exposure } : {}) });
  // Whether this build draws at all: a Regenerate, or a Generate outside Your picks only's subset (that one stays the strongest).
  const draws = regenerate !== null || (variation?.generate === true && !subset);
  const baseTrace = (): SelectionTrace => ({
    trigger: regenerate ? "REGENERATE" : "GENERATE",
    mode: draws ? mode : null,
    beta: draws ? beta : null,
    seed: draws ? variation!.seed : null,
    legs: [],
    reuseHits: 0,
  });
  const finishTrace = (tr: SelectionTrace, picked: Ranked<unknown>[]) => {
    tr.legs = picked.map(legTrace);
    tr.reuseHits = picked.filter((r) => r.legReuse < 1).length;
    const gameHits = picked.filter((r) => r.gameReuse < 1).length;
    if (gameHits > 0) tr.gameReuseHits = gameHits;
    if (usageEntries > 0) tr.usage = { entries: usageEntries, penalized: picked.filter((r) => r.usedToday > 0).length };
    return tr;
  };
  // ---- 1c. Combined (rule 7): the manual half -------------------------------
  // The slip ranked by the combined win % (rankSlip), walked in rotation order: picks this
  // rotation hasn't used first. A pick that can't sit beside the ones already taken (blocks(),
  // max legs per game) is skipped for the next. Generate (or a rebuild) starts a new rotation.
  const combined = settings.fillFrom === "COMBINED" && liveSlip.length > 0;
  const manualSlots = combined ? clampManualSlots(settings.manualSlots ?? defaultManualSlots(legCount, liveSlip.length), legCount, liveSlip.length) : 0;
  const rotationIn = combined && regenerate?.rotation ? regenerate.rotation : null;
  const slipIdList = liveSlip.map((p) => p.pickId);
  const usedBefore = new Set((rotationIn?.used ?? []).filter((id) => slipById.has(id)));
  let manualOrder: GeneratorPick[] = [];
  const slipBlocks = (a: GeneratorPick, b: GeneratorPick) =>
    a.gameId === b.gameId && blocks(toBuildCandidate(a, snapshot.leagueRecords), toBuildCandidate(b, snapshot.leagueRecords)).blocked;
  if (combined) {
    const ranked = rankSlip(liveSlip, snapshot.leagueRecords, scoreOf);
    const walk = (order: GeneratorPick[]) => {
      const out: GeneratorPick[] = [];
      for (const p of order) {
        if (out.length >= manualSlots) break;
        const onGame = out.filter((q) => q.gameId === p.gameId);
        if (onGame.length >= maxPerGame || onGame.some((q) => slipBlocks(p, q))) continue;
        out.push(p);
      }
      return out;
    };
    manualOrder = rotationOrder(ranked, usedBefore);
    let manual = walk(manualOrder);
    // Never the same manual set twice in a row: the last build's picks go to the back, when others can fill.
    const previous = regenerate && regenerate.history.length > 0 ? regenerate.history[0].filter((id) => slipById.has(id)) : null;
    if (previous && manual.length > 0 && legSetKey(manual.map((p) => p.pickId)) === legSetKey(previous)) {
      const prev = new Set(previous);
      const retry = walk([...manualOrder.filter((p) => !prev.has(p.pickId)), ...manualOrder.filter((p) => prev.has(p.pickId))]);
      if (retry.length >= manual.length && legSetKey(retry.map((p) => p.pickId)) !== legSetKey(previous)) {
        manual = retry;
        manualOrder = [...manualOrder.filter((p) => !prev.has(p.pickId)), ...manualOrder.filter((p) => prev.has(p.pickId))];
      }
    }
    slipLegs = manual;
    // The slip's other live picks are not in this parlay - another build may use them. Step 1's notes
    // (duplicates, conflicts, per-game cap) are about putting every pick in, which Combined never does.
    dropped.splice(0, dropped.length, ...dropped.filter(isGone));
  }

  if (subset) {
    // Two slip picks that can't both be legs, worked out once (only picks on
    // one game ever block each other).
    const buildOf = new Map(liveSlip.map((p) => [p.pickId, toBuildCandidate(p, snapshot.leagueRecords)]));
    const blocked = new Set<string>();
    for (const a of liveSlip)
      for (const b of liveSlip)
        if (a !== b && a.gameId === b.gameId && blocks(buildOf.get(a.pickId)!, buildOf.get(b.pickId)!).blocked) blocked.add(a.pickId + "|" + b.pickId);
    const v = subsetSelection(liveSlip, scoreOf, blocked, legCount, maxPerGame, regenerate, shownKeys, onScreen, (i) => drawAt(i, false));
    slipLegs = v.chosen.map((r) => r.item);
    subsetVariety = v.variety;
    selectionTrace = finishTrace({ ...baseTrace(), ...v.trace }, v.chosen);
    const used = new Set(slipLegs.map((p) => p.pickId));
    dropped.splice(0, dropped.length, ...dropped.filter(isGone));
    for (const p of liveSlip) {
      if (used.has(p.pickId)) continue;
      dropped.push({ pickId: p.pickId, label: pickLabel(p), reason: "not_selected", against: null, note: `not in this parlay — Total legs is ${legCount}` });
    }
  }
  const target = combined ? legCount : Math.max(legCount, slipLegs.length);
  // Your picks only whose picks the Bet Types filter took out stays Your picks only: it never quietly fills from your cappers.
  const fillFrom: FillFrom = combined ? "COMBINED" : slipLegs.length === 0 && !(settings.fillFrom === "YOUR_PICKS_ONLY" && slipFiltered) ? "BEST_AVAILABLE" : settings.fillFrom;
  // The not-enough-picks messages below say when the filter took some of your picks.
  const filteredTail = slipFiltered ? ` Your bet-type filter skipped ${plural(slipFiltered.count, "of your picks", "of your picks")}.` : "";
  // Combined: a generated leg is never a bet identical to one of your picks, chosen this time or not.
  const slipBetKeys = combined ? new Set(liveSlip.map(betKeyOf)) : null;

  // ---- 2. Games -----------------------------------------------------------
  const allSlipIds = new Set(snapshot.slipPicks.map((p) => p.pickId));
  const gameById = new Map(snapshot.games.filter((g) => !over(g)).map((g) => [g.gameId, g]));
  const slipGameIds = new Set(slipLegs.map((p) => p.gameId));
  const targeted = snapshot.targets.length > 0;
  const unavailableTargets = targeted ? snapshot.targets.filter((id) => !gameById.has(id)) : [];
  // Include live games off: a targeted game under way is skipped and named (a slip pick's game stays, for the slip pick).
  const liveTargets = targeted ? snapshot.targets.filter((id) => gameById.has(id) && !slipGameIds.has(id) && !keepsLiveGame(includeLive, gameById.get(id)!, now)) : [];
  const liveTargetIds = new Set(liveTargets);
  const eligible: GeneratorGame[] = targeted
    ? Array.from(new Set([...snapshot.targets.filter((id) => !liveTargetIds.has(id)), ...slipGameIds]))
        .map((id) => gameById.get(id))
        .filter((g): g is GeneratorGame => g !== undefined)
    : Array.from(gameById.values());

  // ---- 3. Candidates: gated, filtered, ranked ------------------------------
  const slipOnGame = new Map<string, GeneratorPick[]>();
  for (const p of slipLegs) slipOnGame.set(p.gameId, [...(slipOnGame.get(p.gameId) ?? []), p]);
  const candidatesOf = new Map<string, Candidate[]>();
  const priceFloor = settings.scoreModel !== "EDGE";
  const qualifyCtx: QualifyContext = { include, favoritesOnly, snapshot, gate, scoreOf, priceFloor, includeLive, now };
  // How many picks passed each step, for the run trace.
  const passed = { scope: 0, notSlip: 0, included: 0, record: 0, gate: 0, noConflict: 0 };
  for (const game of eligible) {
    const onGame = slipOnGame.get(game.gameId) ?? [];
    const list: Candidate[] = [];
    for (const pick of game.picks) {
      passed.scope++;
      if (allSlipIds.has(pick.pickId) || slipBetKeys?.has(betKeyOf(pick))) {
        traced((t) => t.drop("NOT_SLIP", "IS_SLIP_PICK", pickRef(pick)));
        continue;
      }
      passed.notSlip++;
      const q = qualifyPick(pick, game, qualifyCtx);
      if (!q.ok) {
        if (q.at !== "INCLUDED") passed.included++;
        if (q.at === "PASSES_GATE") passed.record++;
        traced(q.drop);
        continue;
      }
      passed.included++;
      passed.record++;
      passed.gate++;
      // Never against a slip pick on its game.
      if (onGame.some((s) => !(sureOfGame(game, s) && sureOfGame(game, pick)) || sameGameConflict(asCandidate(pick), asCandidate(s)) !== null)) {
        traced((t) => t.drop("NO_SLIP_CONFLICT", "SLIP_CONFLICT", pickRef(pick), conflictSub(game, pick, onGame) ?? undefined));
        continue;
      }
      passed.noConflict++;
      list.push(q.candidate);
    }
    list.sort(byRank);
    candidatesOf.set(game.gameId, list);
  }

  // ---- 4. Capacity ----------------------------------------------------------
  const roomOn = (gameId: string) => Math.max(0, maxPerGame - (slipOnGame.get(gameId)?.length ?? 0));
  const gamesWithCandidates = eligible.filter((g) => (candidatesOf.get(g.gameId)?.length ?? 0) > 0);
  const generatable = fillFrom === "YOUR_PICKS_ONLY" ? 0 : eligible.reduce((s, g) => s + Math.min(roomOn(g.gameId), candidatesOf.get(g.gameId)!.length), 0);
  // Under rule 6 the slip can make more legs than this parlay has: allInLegs.
  // Combined: every pick the slip can make plus every generated leg (an upper bound, as ever).
  const capacity = combined
    ? Math.min(MAX_PARLAY_LEGS, allInLegs.length + generatable)
    : Math.max(allInLegs.length, Math.min(MAX_PARLAY_LEGS, slipLegs.length + generatable));
  const capacityText =
    fillFrom === "YOUR_PICKS_ONLY"
      ? `${capacity} max from your picks only`
      : combined
        ? `${capacity} max from your picks and ${plural(gamesWithCandidates.length, "game")} with qualified picks`
        : targeted
        ? `${capacity} max with ${plural(snapshot.targets.length, "game")} targeted`
        : `${capacity} max from ${plural(gamesWithCandidates.length, "game")} with qualified picks`;

  // ---- 5. Selection -----------------------------------------------------------
  const need = fillFrom === "YOUR_PICKS_ONLY" ? 0 : target - slipLegs.length;
  const slipCounts = new Map<BetCategoryResult, number>();
  for (const p of slipLegs) slipCounts.set(betCategory(p), (slipCounts.get(betCategory(p)) ?? 0) + 1);
  const mixTarget = mix && mixCounts(target, mix, categories);
  const quota: Partial<Record<BetCategoryResult, number>> | null = mixTarget
    ? Object.fromEntries(categories.map((c) => [c, Math.max(0, mixTarget[c] - (slipCounts.get(c) ?? 0))]))
    : null;
  // A category with a 0 share is off: it never fills a shortfall (selection.ts).
  const offCategories: BetCategoryResult[] = mix ? categories.filter((c) => (mix[c] ?? 0) === 0) : [];

  let chosen: Candidate[] = [];
  let variety: GeneratedParlay["variety"] = "BEST";
  if (subset) {
    // The slip picks were drawn above (1b); nothing is generated.
    variety = subsetVariety;
  } else {
    // selection.ts, on the score, under the same constraints as above. A game holding a
    // slip pick carries no gameKey, so it is never weighed down.
    const cands: SelectionCandidate<Candidate>[] = eligible
      .flatMap((g) => candidatesOf.get(g.gameId)!)
      .map((c) => ({
        item: c,
        id: c.pick.pickId,
        betKey: betKeyOf(c.pick),
        gameId: c.game.gameId,
        score: c.score,
        category: c.category,
        ...(slipOnGame.has(c.game.gameId) ? {} : { gameKey: gameExposureKey(c.pick) }),
        // Today's memory, keyed as the Parlay Summary counts (exposure-ui.ts eligibleUse). Worked out only
        // when there is a usage map: with none, the candidates are exactly what they were.
        ...(usageEntries > 0 ? { usageKey: exposureKeyOf(betKeyOfBet(boardBet(c.pick))) } : {}),
      }));
    const fill: FillRules<Candidate, GeneratorPick> = {
      need,
      maxPerGame,
      preLegs: slipLegs.map((p) => ({ gameId: p.gameId, leg: p, betKey: betKeyOf(p) })),
      legOf: (c) => c.pick,
      conflict: (a, b, gameId) => {
        const game = gameById.get(gameId);
        return !(sureOfGame(game, a) && sureOfGame(game, b)) || sameGameConflict(asCandidate(a), asCandidate(b)) !== null;
      },
      quota,
      excludeCategories: offCategories,
      oneLegPerGameFirst: true,
    };
    const tr = baseTrace();
    const primary = selectLegs(orderCandidates(cands, null, usage), fill);
    let picked = primary.chosen;
    tr.repaired = primary.repaired;
    if (variation?.generate) {
      // Generate: one draw on the click's seed, no exposure. Never shorter than the rank order's parlay.
      const d = selectLegs(orderCandidates(cands, drawAt(0), usage), fill).chosen;
      if (d.length >= picked.length) picked = d;
    } else if (regenerate) {
      let found: Ranked<Candidate>[] | null = null;
      let fallback: Ranked<Candidate>[] | null = null;
      let rejected = 0;
      // Combined: a combination is the whole parlay (your picks with the generated legs), and the
      // generated half never comes back exactly as the last build had it while another draw fits.
      const slipPart = combined ? slipLegs.map((p) => p.pickId) : [];
      const previousAuto = combined && regenerate.history.length > 0 ? legSetKey(regenerate.history[0].filter((id) => !allSlipIds.has(id))) : null;
      for (let i = 0; i < STANDARD_DRAW_TRIES && !found; i++) {
        const d = selectLegs(orderCandidates(cands, drawAt(i), usage), fill).chosen;
        const key = legSetKey([...slipPart, ...d.map((r) => r.id)]);
        const sameAuto = previousAuto !== null && d.length > 0 && legSetKey(d.map((r) => r.id)) === previousAuto;
        if (!shownKeys.has(key) && !sameAuto) found = d;
        else {
          rejected++;
          if (!fallback && key !== onScreen && !sameAuto) fallback = d;
        }
      }
      tr.rejectedCombos = rejected;
      const v = found ?? fallback;
      if (v) {
        picked = v;
        variety = "VARIED";
      } else if (combined && onScreen !== null && legSetKey([...slipPart, ...picked.map((r) => r.id)]) !== onScreen) {
        // The generated half has nothing new, but the rotation moved your picks on: still another parlay.
        variety = "VARIED";
      } else variety = "NO_ALTERNATIVE";
    }
    chosen = picked.map((r) => r.item);
    selectionTrace = finishTrace(tr, picked);
  }

  // ---- 5b. Combined: backfill (rule 7) ---------------------------------------
  // The generated half came up short: your next-best picks (rotation order) fill it, under the
  // same rules against every leg. Your picks short of their share were already made up by the
  // generated half (need counts it). A slider at 0 leaves your picks out entirely.
  let backfillNote: string | null = null;
  const manualTaken = slipLegs.length;
  if (combined) {
    const autoAsked = legCount - manualTaken;
    if (manualSlots > 0 && chosen.length < autoAsked) {
      const inParlay = new Set(slipLegs.map((p) => p.pickId));
      const extra: GeneratorPick[] = [];
      for (const p of manualOrder) {
        if (manualTaken + extra.length + chosen.length >= legCount) break;
        if (inParlay.has(p.pickId)) continue;
        const slipOn = [...slipLegs, ...extra].filter((q) => q.gameId === p.gameId);
        const genOn = chosen.filter((c) => c.game.gameId === p.gameId).map((c) => c.pick);
        if (slipOn.length + genOn.length >= maxPerGame || slipOn.some((q) => slipBlocks(p, q))) continue;
        const game = gameById.get(p.gameId);
        if (genOn.some((g) => !(sureOfGame(game, g) && sureOfGame(game, p)) || sameGameConflict(asCandidate(p), asCandidate(g)) !== null)) continue;
        extra.push(p);
      }
      if (extra.length > 0) {
        slipLegs = [...slipLegs, ...extra];
        backfillNote = `Generator found ${chosen.length} of ${autoAsked} — filled ${extra.length} from your picks`;
      }
    } else if (manualTaken < manualSlots && chosen.length > legCount - manualSlots) {
      backfillNote = `Your picks filled ${manualTaken} of ${manualSlots} — added ${chosen.length - (legCount - manualSlots)} generated`;
    }
    if (dropped.some((d) => !isGone(d))) dropped.splice(0, dropped.length, ...dropped.filter(isGone));
    const used = new Set(slipLegs.map((p) => p.pickId));
    for (const p of liveSlip) {
      if (used.has(p.pickId)) continue;
      dropped.push({ pickId: p.pickId, label: pickLabel(p), reason: "not_selected", against: null, note: "not in this parlay — Regenerate rotates your picks" });
    }
  }
  // Nothing to draw (every usable slip pick is in and no leg is generated) is
  // not the same as nothing new of comparable strength.
  const noAlternativeReason: GeneratedParlay["noAlternativeReason"] = variety !== "NO_ALTERNATIVE" ? null : !subset && need <= 0 ? "ALL_PICKS_USED" : "NO_COMPARABLE";
  // Combined: the whole parlay - your picks rotate too.
  const historyIds = subset ? slipLegs.map((p) => p.pickId) : combined ? [...slipLegs.map((p) => p.pickId), ...chosen.map((c) => c.pick.pickId)] : chosen.map((c) => c.pick.pickId);
  // The run log's view of how this build varied (selection.ts VarietyTrace).
  if (selectionTrace) {
    const previous = variation && variation.history.length > 0 ? new Set(variation.history[0]) : null;
    selectionTrace.outcome = {
      variety,
      noAlternativeReason,
      changed: previous ? historyIds.filter((id) => !previous.has(id)).length : null,
      previous: previous ? previous.size : null,
      eligibleGames: subset ? new Set(liveSlip.map((p) => p.gameId)).size : gamesWithCandidates.length,
      legsNeeded: subset ? legCount : need,
    };
  }

  // The funnel, for the run trace: counted from what the steps above actually did.
  traced((t) => {
    const eligibleIds = new Set(eligible.map((g) => g.gameId));
    for (const g of snapshot.games) {
      if (eligibleIds.has(g.gameId)) continue;
      t.tally("IN_SCOPE_GAMES", over(g) ? "GAME_OVER" : "NOT_TARGETED", g.picks.length);
    }
    t.stage("POOL", snapshot.games.reduce((n, g) => n + g.picks.length, 0));
    t.stage("IN_SCOPE_GAMES", passed.scope);
    t.stage("NOT_SLIP", passed.notSlip);
    t.stage("INCLUDED", passed.included);
    t.stage("HAS_RECORD", passed.record);
    t.stage("PASSES_GATE", passed.gate);
    t.stage("NO_SLIP_CONFLICT", passed.noConflict);
    t.stage("SELECTED", chosen.length);
    traceSelection(t, { candidates: Array.from(candidatesOf.values()).flat(), chosen, slipOnGame, maxPerGame, need, quota });
    traceSlip(t, snapshot.slipPicks.length, dropped, slipLegs.length);
    t.extras({
      ...(unavailableTargets.length > 0 ? { unavailableTargets: unavailableTargets.length } : {}),
      notes: [
        ...(liveTargets.length > 0 ? [`liveTargets:${liveTargets.length}`] : []),
        // Live prices (live-price.ts): per league with a started game, FETCHED or FAILED (posted-price fallback).
        ...Object.entries(snapshot.livePricing?.leagues ?? {}).map(([league, s]) => `livePrices:${league}=${s}`),
        ...(snapshot.livePricing?.asked === true ? [`livePriced:${countLivePriced(snapshot)}`] : []),
        `variety:${variety}`,
        ...(noAlternativeReason ? [`noAlternative:${noAlternativeReason}`] : []),
        `need:${need}`,
        `slipLegs:${slipLegs.length}`,
        ...(selectionTrace?.budgetExhausted ? ["selection:BUDGET_EXHAUSTED"] : []),
        ...(selectionTrace?.exhausted ? [`selection:EXHAUSTED combos=${selectionTrace.combos ?? 0}`] : []),
      ],
    });
  });

  // ---- 6. Assemble ------------------------------------------------------------
  const legs: EngineLeg[] = [
    ...slipLegs.map((p): EngineLeg => {
      return slipLegOf(p, snapshot);
    }),
    ...chosen.map(
      (c): EngineLeg => ({
        pick: c.pick,
        gameId: c.game.gameId,
        gameLabel: c.game.gameLabel,
        gameTime: c.game.gameTime,
        source: "GENERATED",
        record: c.record,
        basis: c.basis,
        leagueSlice: c.leagueSlice,
        wilsonLowerBound: c.wilsonLowerBound,
        score: c.score,
        sameGame: false,
        ...(c.propMarket ? { propMarket: c.propMarket } : {}),
      })
    ),
  ];
  const perGame = new Map<string, number>();
  for (const l of legs) perGame.set(l.gameId, (perGame.get(l.gameId) ?? 0) + 1);
  for (const l of legs) l.sameGame = (perGame.get(l.gameId) ?? 0) > 1;
  const firstStart = new Map<string, number>();
  for (const l of legs) firstStart.set(l.gameId, Math.min(firstStart.get(l.gameId) ?? Infinity, new Date(l.gameTime).getTime()));
  legs.sort(
    (a, b) =>
      firstStart.get(a.gameId)! - firstStart.get(b.gameId)! ||
      (a.gameId < b.gameId ? -1 : a.gameId > b.gameId ? 1 : 0) ||
      (a.source === b.source ? 0 : a.source === "SLIP" ? -1 : 1) ||
      (b.score ?? b.wilsonLowerBound ?? 0) - (a.score ?? a.wilsonLowerBound ?? 0)
  );

  // ---- 7. What it couldn't do -------------------------------------------------
  const shortfall: string[] = [];
  const gamesUsed = perGame.size;
  if (legs.length < target) {
    if (subset) {
      shortfall.push(`${legs.length} of ${target} legs: no ${target}-leg mix of your picks fits Max legs per game and the same-game rules.` + filteredTail);
    } else if (combined) {
      shortfall.push(`Built ${legs.length} of ${target} — no other eligible picks` + (filteredTail ? "." + filteredTail : ""));
    } else if (fillFrom === "YOUR_PICKS_ONLY") {
      shortfall.push(`Your picks only: ${plural(slipLegs.length, "pick")} in your slip. Switch Fill from to Best available to add legs.` + filteredTail);
    } else if (targeted) {
      shortfall.push(`${legs.length} of ${target} legs: the targeted games have no more picks that clear your bar and fit.`);
    } else {
      shortfall.push(
        `${legs.length} of ${target} legs: only ${plural(gamesWithCandidates.length, "game")} ${gamesWithCandidates.length === 1 ? "has" : "have"} picks that clear your bar` +
          (maxPerGame === 1 && gamesWithCandidates.length < need ? ". Raise Max legs per game to add same-game legs." : ".")
      );
    }
  }
  const limited = legs.length < target && !subset && fillFrom === "BEST_AVAILABLE" ? { have: legs.length, need: target } : null;
  if (limited) traced((t) => t.extras({ limited }));
  const mixNotes: string[] = [];
  if (mixTarget && fillFrom !== "YOUR_PICKS_ONLY") {
    for (const c of categories) {
      const got = legs.filter((l) => betCategory(l.pick) === c).length;
      if (got < mixTarget[c]) {
        // The slots it left went to other on categories, never to a 0% one.
        const filledWith = categories.filter((d) => d !== c && (mix![d] ?? 0) > 0 && legs.filter((l) => betCategory(l.pick) === d).length > mixTarget[d]);
        mixNotes.push(mixShortNote(c, got, mixTarget[c], filledWith));
      }
    }
  }
  if (targeted && fillFrom !== "YOUR_PICKS_ONLY") {
    for (const id of snapshot.targets) {
      const game = gameById.get(id);
      // A live target skipped by "Include live games" off is said once, in liveTargets.
      if (!game || liveTargetIds.has(id) || (candidatesOf.get(id)?.length ?? 0) > 0 || slipOnGame.has(id)) continue;
      shortfall.push(`${game.gameLabel}: no qualified picks — ${gamesUsed} of ${eligible.length} games used`);
    }
  }

  // Hedge's alternates go through selection.ts: the top one on Generate, a
  // mode-weighted draw (one seed per leg) on Regenerate.
  const hedgeSelect: HedgeSelect = { draw: regenerate ? { seed: deriveSeed(regenerate.seed, "hedge"), beta } : null, picked: [] };
  const hedge = bySwapScope((scope) => buildSwap(legs, gameById, include, favoritesOnly, snapshot, "AUTO_HEDGE", scope, gate, scoreOf, trace, hedgeSelect, priceFloor, includeLive, now));
  // Contrarian's the same way, on its own sub-seed.
  const contrarianSelect: HedgeSelect = { draw: regenerate ? { seed: deriveSeed(regenerate.seed, "contrarian"), beta } : null, picked: [] };
  const contrarian = bySwapScope((scope) => buildSwap(legs, gameById, include, favoritesOnly, snapshot, "CONTRARIAN", scope, gate, scoreOf, trace, contrarianSelect, priceFloor, includeLive, now));
  traced((t) => t.extras({ scoring: traceScoring({ platformRows: snapshot.platformRateRows ?? 0, legs, hedge: hedge.ALL, scoreOf }) }));
  if (selectionTrace) {
    const tr: SelectionTrace = {
      ...selectionTrace,
      ...(hedgeSelect && hedgeSelect.picked.length > 0 ? { hedge: hedgeSelect.picked } : {}),
      ...(contrarianSelect && contrarianSelect.picked.length > 0 ? { contrarian: contrarianSelect.picked } : {}),
    };
    traced((t) => t.extras({ selection: tr }));
  }

  return {
    legs,
    requested: target,
    fromSlip: slipLegs.length,
    slipTotal: liveSlip.length,
    slipUsed: slipLegs.length,
    generated: chosen.length,
    gamesUsed,
    sameGameGames: Array.from(perGame.values()).filter((n) => n > 1).length,
    capacity,
    capacityText,
    shortfall,
    limited,
    mixNotes,
    unavailableTargets,
    ...(liveTargets.length > 0 ? { liveTargets } : {}),
    dropped,
    ...(slipFiltered ? { slipFiltered } : {}),
    hedge,
    contrarian,
    variety,
    noAlternativeReason,
    historyIds,
    generatedKey: legSetKey(historyIds),
    historyBetKeys: subset ? slipLegs.map(betKeyOf) : chosen.map((c) => betKeyOf(c.pick)),
    ...(combined
      ? {
          combined: {
            manualSlots,
            autoSlots: legCount - manualSlots,
            manual: slipLegs.length,
            auto: chosen.length,
            backfillNote,
            rotation: rotationAfter((rotationIn?.build ?? 0) + 1, slipIdList, nextRotationUsed(slipIdList, usedBefore, slipLegs.map((p) => p.pickId)), manualSlots),
          },
        }
      : {}),
  };
}

// The rotation after a Combined build: the used set (nextRotationUsed) and what the next Regenerate has left.
function rotationAfter(build: number, slipIds: readonly string[], used: ReadonlySet<string>, manualSlots: number): CombinedResult["rotation"] {
  const unusedLeft = slipIds.filter((id) => !used.has(id)).length;
  return { build, used: slipIds.filter((id) => used.has(id)), slipSize: slipIds.length, unusedLeft, nextUses: Math.min(manualSlots, unusedLeft) };
}

// ---------------------------------------------------------------------------
// Swap one leg by hand (the leg's Swap modal)
// ---------------------------------------------------------------------------
// Every other leg stays exactly as it is. legAlternatives finds every pick the
// leg could become, in two groups:
//   thisGame   - other picks on the swapped leg's game. Max legs per game and
//                the same-game rules hold against the game's other legs (the
//                swapped leg itself doesn't count).
//   otherGames - every eligible pick on a game with no leg in the parlay, in
//                ranking order (several per game). Choosing one takes the
//                swapped leg's game out (unless another leg is on it).
// Best available: the build's own candidates (qualifyPick - Include Picks, the
// star, a record, the win-rate gate), never a pick already in the parlay or in
// the slip, ordered by the build's ranking (byRank). Best available is pure auto: it
// never offers a slip pick as one (snapshotForFill). Combined adds the slip picks not
// in the parlay, ungated as in Your picks only. Your picks only: the slip
// picks not in the parlay (game not over), ungated like every slip pick, in the
// slip's order (rankSlip), either/or by blocks() as rule 6 has it. Pick Mix
// doesn't shape a hand swap. Live games follow the build's rule with no
// refetch: a game that has kicked off since the snapshot is only offered when
// it's targeted or holds a slip pick. Runs on the held snapshot: no request.
// legSwapOptions sorts them into the modal's four tabs (swap-relation.ts). A live price past
// SWAP_LIVE_MAX_PRICE (+1000) is never offered (market-lines.ts); pre-game prices are not judged by it.
//
// Below the gate: the swapped leg's own game also lists every pick that passes Include
// Picks, the star, a record and the same-game rules but not the gate, marked belowGate,
// after every pick that clears (they rank below it by construction). Other games never
// does: it is the gate only.
// Game started: when the swapped leg's own game is past its progress cutoff (or kicked off
// with no progress known) and isn't a target or a slip pick's game, thisGame is empty and
// gameStarted is set, so the modal says so.
// Outside your Bet Types: the swapped leg's own game also lists, in `outsideBetTypes`, every pick the Bet Types filter
// alone keeps out that would otherwise clear (the gate included; a slip pick ungated as always). legSwapOptions keeps
// only the ones that are Hedge or Partial coverage, in their own collapsed group: Primary and Other games still follow
// Bet Types (rule 0b).
export type LegAlternatives = { thisGame: SwapOption[]; otherGames: SwapOption[]; outsideBetTypes: SwapOption[]; gameStarted?: true };

export function legAlternatives(
  snapshot: GeneratorSnapshot,
  settings: GeneratorSettings,
  legs: readonly EngineLeg[],
  legIndex: number,
  now: Date
): LegAlternatives {
  snapshot = snapshotForFill(snapshot, settings.fillFrom);
  const out: LegAlternatives = { thisGame: [], otherGames: [], outsideBetTypes: [] };
  const swapped = legs[legIndex];
  if (!swapped) return out;
  const maxPerGame = Math.min(MAX_LEGS_PER_GAME, Math.max(1, Math.floor(settings.maxLegsPerGame) || 1));
  const others = legs.filter((_, i) => i !== legIndex);
  const inParlay = new Set(legs.map((l) => l.pick.pickId));
  const parlayGames = new Set(legs.map((l) => l.gameId));
  const legsOn = (gameId: string) => others.filter((l) => l.gameId === gameId).map((l) => l.pick);
  type Group = "THIS_GAME" | "OTHER_GAMES";
  const tabOf = (gameId: string): Group | null => (gameId === swapped.gameId ? "THIS_GAME" : parlayGames.has(gameId) ? null : "OTHER_GAMES");
  // Picks arrive best first; every one is kept (the modal lists them all).
  const add = (tab: Group, leg: SwapOption) => void (tab === "THIS_GAME" ? out.thisGame : out.otherGames).push(leg);
  const gate = effectiveGate(settings);
  const scoreOf = scorerFor(snapshot, gate, settings.scoreModel);
  const combinedOf = (p: GeneratorPick) => {
    const s = scoreOf(p);
    return s.status === "SCORED" ? { combinedWinPct: s.rankScore * 100 } : {};
  };

  // The slip picks not in the parlay (game not over), ungated, in the slip's order.
  const addUnusedSlipPicks = () => {
    // Bet Types first (0b): a pick the filter skipped is never offered back by hand - except on the swapped leg's
    // own game, where it is kept aside in outsideBetTypes (Hedge / Partial coverage only, legSwapOptions).
    // A live price past SWAP_LIVE_MAX_PRICE (a blowout's dead side) is never offered, slip pick or not.
    const usable = (p: GeneratorPick) => !inParlay.has(p.pickId) && slipPickUsable(p, settings, now) && !liveTooLong(p);
    const filtered = filterSlipPicks(snapshot.slipPicks, toIncludeSelection(settings.include));
    const fits = (p: GeneratorPick) => {
      const onGame = legsOn(p.gameId);
      if (onGame.length >= maxPerGame) return false;
      return !onGame.some((l) => blocks(toBuildCandidate(p, snapshot.leagueRecords), toBuildCandidate(l, snapshot.leagueRecords)).blocked);
    };
    for (const p of rankSlip(filtered.kept.filter(usable), snapshot.leagueRecords, scoreOf)) {
      const tab = tabOf(p.gameId);
      if (!tab || !fits(p)) continue;
      add(tab, { ...slipLegOf(p, snapshot), ...combinedOf(p) });
    }
    for (const p of rankSlip(filtered.skipped.filter((p) => usable(p) && p.gameId === swapped.gameId), snapshot.leagueRecords, scoreOf)) {
      if (fits(p)) out.outsideBetTypes.push({ ...slipLegOf(p, snapshot), ...combinedOf(p), outsideBetTypes: true });
    }
  };

  if (settings.fillFrom === "YOUR_PICKS_ONLY") {
    addUnusedSlipPicks();
    return out;
  }
  // Combined (rule 7): one of your picks swaps first to your other picks, then the generator's.
  const combined = settings.fillFrom === "COMBINED" && snapshot.slipPicks.length > 0;
  const slipFirst = combined && swapped.source === "SLIP";
  if (slipFirst) addUnusedSlipPicks();
  const slipBetKeys = combined ? new Set(snapshot.slipPicks.map(betKeyOf)) : null;

  const ctx: QualifyContext = {
    include: toIncludeSelection(settings.include),
    favoritesOnly: settings.favoritesOnly === true,
    snapshot,
    gate,
    scoreOf,
    priceFloor: settings.scoreModel !== "EDGE",
    includeLive: normalizeIncludeLive(settings.includeLive),
    now,
  };
  const slipIds = new Set(snapshot.slipPicks.map((p) => p.pickId));
  const targeted = snapshot.targets.length > 0;
  // A started game is in play within its sport's progress cutoff, or as a target or a slip pick's game
  // (snapshotIsStale's rule).
  const kept = new Set([...snapshot.targets, ...snapshot.slipPicks.map((p) => p.gameId)]);
  const inPlay = (g: GeneratorGame) => poolEligible(g, now) || kept.has(g.gameId);
  // With targets, generated legs come only from the targeted games and your picks' games (rule 2).
  const allowed = (g: GeneratorGame) => !targeted || kept.has(g.gameId) || g.gameId === swapped.gameId;
  const swappedGame = snapshot.games.find((g) => g.gameId === swapped.gameId);
  if (swappedGame && !isGameOver(swappedGame, now) && !inPlay(swappedGame)) out.gameStarted = true;
  const found: { tab: Group; c: Candidate }[] = [];
  const below: Candidate[] = [];
  const outside: Candidate[] = [];
  // The same checks with every bet type let in: what the Bet Types filter alone keeps out.
  const ctxAllTypes: QualifyContext = { ...ctx, include: "ALL" };
  for (const game of snapshot.games) {
    if (isGameOver(game, now)) continue;
    const tab = tabOf(game.gameId);
    if (!tab || !inPlay(game) || !allowed(game)) continue;
    const onGame = legsOn(game.gameId);
    if (onGame.length >= maxPerGame) continue;
    for (const pick of game.picks) {
      if (inParlay.has(pick.pickId) || slipIds.has(pick.pickId) || slipBetKeys?.has(betKeyOf(pick))) continue;
      if (liveTooLong(pick)) continue;
      const q = qualifyPick(pick, game, ctx);
      // Outside your Bet Types (the swapped leg's own game only): clears every other check, the gate included.
      const outsideTypes = !q.ok && q.at === "INCLUDED" && tab === "THIS_GAME" && !keepsPick(ctx.include, pick) ? qualifyPick(pick, game, ctxAllTypes) : null;
      // Below the gate: kept for the swapped leg's own game only.
      const c = q.ok ? q.candidate : q.at === "PASSES_GATE" && tab === "THIS_GAME" ? q.candidate : outsideTypes?.ok ? outsideTypes.candidate : undefined;
      if (!c) continue;
      if (onGame.some((l) => !(sureOfGame(game, l) && sureOfGame(game, pick)) || sameGameConflict(asCandidate(pick), asCandidate(l)) !== null)) continue;
      if (q.ok) found.push({ tab, c });
      else if (outsideTypes) outside.push(c);
      else below.push(c);
    }
  }
  found.sort((a, b) => byRank(a.c, b.c));
  for (const { tab, c } of found) add(tab, { ...generatedLegOf(c), combinedWinPct: c.score });
  // Then your own unused slip picks, ungated, after every gate-qualifying candidate.
  if (!slipFirst) addUnusedSlipPicks();
  // Then the swapped leg's game's picks below the gate, best first.
  below.sort(byRank);
  for (const c of below) add("THIS_GAME", { ...generatedLegOf(c), combinedWinPct: c.score, belowGate: { combinedWinPct: c.score, gate } });
  // Outside your Bet Types: the generator's, best first, after any of your own (slip picks above).
  outside.sort(byRank);
  for (const c of outside) out.outsideBetTypes.push({ ...generatedLegOf(c), combinedWinPct: c.score, outsideBetTypes: true });
  return out;
}

// The Swap modal's four tabs for one leg, by each alternative's relation to the leg (swapRelation, swap-relation.ts).
// Every alternative above lands in exactly one tab:
//   PRIMARY      the same bet (other lines / cappers; a side's same team in another market or period). The leg itself
//                leads it, marked `current`.
//   HEDGE        picks that win every way the leg loses. hedgeMarket is the book's line on the other side, in its own
//                "Unendorsed Hedge Options" section below them: swappable as a MARKET leg while it has a price, never
//                one of the tab's rows.
//   PARTIAL      same-game picks that win in some of the outcomes the leg loses, and every other pick on the leg's
//                game (swap-relation.ts sameGameOnly), by market tier (ML, spreads, game totals, team totals,
//                props / exotics), full game first, then combined win %.
//   OTHER_GAMES  every pick on a game outside the parlay - never the leg's own game.
// Rows keep the build's ranking order within a tab (Partial: as above). A row may carry an outcome note.
export type SwapTabKey = "PRIMARY" | "HEDGE" | "PARTIAL" | "OTHER_GAMES";
export const SWAP_TAB_KEYS: readonly SwapTabKey[] = ["PRIMARY", "HEDGE", "PARTIAL", "OTHER_GAMES"];
export const emptySwapOptions = (): LegSwapOptions => ({ PRIMARY: [], HEDGE: [], PARTIAL: [], OTHER_GAMES: [] });
// combinedWinPct: the row's combined win % in points (record-score.ts), on every row with a
// record. belowGate: a same-game row under the user's gate (swappable; the modal lists it
// in a collapsed "Below your gate" group after the rows that clear).
// outsideBetTypes: a Hedge or Partial coverage row the Bet Types filter alone keeps out (swappable; the modal lists it in a
// collapsed "Outside your Bet Types" group after the other rows). Never travels onto the leg.
// middle: a Hedge row that middles the leg, where both win ("Ole Miss by 1–6") - shown as the row's Middle tag.
export type SwapOption = EngineLeg & { current?: true; note?: string; middle?: string; combinedWinPct?: number; outsideBetTypes?: true };
// The Hedge tab's market row, with `leg` - the MARKET leg it swaps in - when it can be swapped in (a price, not stale).
export type HedgeMarketOption = HedgeMarketRow & { leg?: SwapOption };
// gameStarted: the leg's game has kicked off since the snapshot and isn't a target or a
// slip pick's game, so its same-game tabs hold nothing but the leg (the build's live rule).
// hedgeMarket: the book's line on the leg's exact opposite (full-game ML / spread / game total; market-lines.ts), shown
// in the Hedge tab's own "Unendorsed Hedge Options" section. It is never in a tab's rows: it never counts toward the
// gate and never appears in Primary, Partial coverage or Other games. Never on a player prop, team total, NRFI or any
// other market: those legs' Hedge tab is capper hedges only (hedgeMarketEligible).
export type LegSwapOptions = Record<SwapTabKey, SwapOption[]> & { gameStarted?: true; hedgeMarket?: HedgeMarketOption };

export function legSwapOptions(snapshot: GeneratorSnapshot, settings: GeneratorSettings, legs: readonly EngineLeg[], legIndex: number, now: Date): LegSwapOptions {
  const out = emptySwapOptions();
  const leg = legs[legIndex];
  if (!leg) return out;
  const own = scorerFor(snapshot, effectiveGate(settings), settings.scoreModel)(leg.pick);
  out.PRIMARY.push({ ...leg, current: true, ...(own.status === "SCORED" ? { combinedWinPct: own.rankScore * 100 } : {}) });
  const alts = legAlternatives(snapshot, settings, legs, legIndex, now);
  if (alts.gameStarted) out.gameStarted = true;
  const legC = asCandidate(leg.pick);
  const names = shortNames(leg.gameLabel);
  const teamName = (side: "HOME" | "AWAY") => (names ? (side === "HOME" ? names.home : names.away) : side === "HOME" ? leg.pick.homeTeam : leg.pick.awayTeam);
  const partial: { row: SwapOption; tier: MarketTier; period: string; combinedWinPct?: number }[] = [];
  for (const a of alts.thisGame) {
    const r = swapRelation(legC, asCandidate(a.pick), (side) => teamName(side));
    const row: SwapOption = r.note || r.middle ? { ...a, ...(r.note ? { note: r.note } : {}), ...(r.middle ? { middle: r.middle } : {}) } : a;
    if (r.rel === "PRIMARY") out.PRIMARY.push(row);
    else if (r.rel === "HEDGE") out.HEDGE.push(row);
    else if (r.rel === "PARTIAL") partial.push({ row, tier: r.tier, period: a.pick.period, combinedWinPct: a.combinedWinPct });
    // OTHER_GAME never happens here (thisGame is the leg's game); nothing on the leg's game goes to Other games.
  }
  // Outside your Bet Types: only Hedge and Partial coverage (coverage reaches past the filter); the rest stay out. A
  // pick that is Partial only for being on the leg's game (sameGameOnly) is no coverage, so it stays out too.
  const outside: typeof partial = [];
  for (const a of alts.outsideBetTypes) {
    const r = swapRelation(legC, asCandidate(a.pick), (side) => teamName(side));
    const row: SwapOption = r.note || r.middle ? { ...a, ...(r.note ? { note: r.note } : {}), ...(r.middle ? { middle: r.middle } : {}) } : a;
    if (r.rel === "HEDGE") out.HEDGE.push(row);
    else if (r.rel === "PARTIAL" && !r.sameGameOnly) outside.push({ row, tier: r.tier, period: a.pick.period, combinedWinPct: a.combinedWinPct });
  }
  // Tier order among the rows that clear the gate, then the below-gate rows in tier order (the modal folds those away),
  // then the rows outside your Bet Types in tier order (folded away too).
  out.PARTIAL = [...partialOrder(partial.filter((p) => !p.row.belowGate)), ...partialOrder(partial.filter((p) => p.row.belowGate)), ...partialOrder(outside)].map((p) => p.row);
  out.OTHER_GAMES = alts.otherGames;
  // The book's line on the exact opposite (no request: the snapshot's lines). None when the game is past its cutoff.
  if (!alts.gameStarted && hedgeMarketEligible(leg.pick)) {
    const game = snapshot.games.find((g) => g.gameId === leg.gameId);
    const market = hedgeMarketRow(leg.pick, game?.marketLines, isStarted(leg.pick, now), now);
    if (market) {
      const pick = marketSwapPick(leg.pick, market);
      out.hedgeMarket = pick ? { ...market, leg: marketLegOf(pick, market) } : market;
    }
  }
  return out;
}

// A slip pick's leg: the record the generator shows for any leg (shownRecord), or with
// no category record its card's last 20 (bestAvailableRecord). Never gated.
function slipLegOf(p: GeneratorPick, snapshot: GeneratorSnapshot): EngineLeg {
  const base = { pick: p, gameId: p.gameId, gameLabel: p.gameLabel, gameTime: p.gameTime, source: "SLIP" as const, wilsonLowerBound: null, sameGame: false };
  const shown = gateRecord(p, snapshot);
  if (shown) return { ...base, record: toLegRecord(shown.record), basis: shown.basis, leagueSlice: shown.leagueSlice, ...(shown.propMarket ? { propMarket: shown.propMarket } : {}) };
  const r = bestAvailableRecord(p, snapshot.leagueRecords);
  return { ...base, record: r ? { wins: r.wins, losses: r.losses, n: r.n, winPct: r.winPct } : null, basis: r?.source ?? null };
}

// A MARKET leg: the book's line, no capper and no record.
function marketLegOf(pick: GeneratorPick, row: HedgeMarketRow): EngineLeg {
  return {
    pick,
    gameId: pick.gameId,
    gameLabel: pick.gameLabel,
    gameTime: pick.gameTime,
    source: "MARKET",
    record: null,
    basis: null,
    wilsonLowerBound: null,
    sameGame: false,
    market: { book: row.book, asOf: row.asOf, live: row.live },
  };
}

function generatedLegOf(c: Candidate): EngineLeg {
  return {
    pick: c.pick,
    gameId: c.game.gameId,
    gameLabel: c.game.gameLabel,
    gameTime: c.game.gameTime,
    source: "GENERATED",
    record: c.record,
    basis: c.basis,
    leagueSlice: c.leagueSlice,
    wilsonLowerBound: c.wilsonLowerBound,
    score: c.score,
    sameGame: false,
    ...(c.propMarket ? { propMarket: c.propMarket } : {}),
  };
}

// The parlay with leg `legIndex` replaced, in place, by `pickId` - which must be
// in one of the leg's Swap tabs right now, other than the leg itself (null when
// it isn't). The new leg is handSwapped. Everything that follows from the leg set
// is worked out again: SGP flags, games used, same-game games, the slip counts and
// the picks left unused. The leg count, the build's notes, the Regenerate history
// (historyIds, generatedKey) and the whole-parlay Hedge / Contrarian (`hedge` /
// `contrarian`, which the run log reads and no screen shows any more) stay the
// build's: a hand-swapped combination is not one Regenerate counts as shown.
export function applyLegSwap(
  snapshot: GeneratorSnapshot,
  settings: GeneratorSettings,
  parlay: GeneratedParlay,
  legIndex: number,
  pickId: string,
  now: Date
): GeneratedParlay | null {
  snapshot = snapshotForFill(snapshot, settings.fillFrom);
  const options = legSwapOptions(snapshot, settings, parlay.legs, legIndex, now);
  // A tab's row, or the Hedge tab's market row when it can be swapped in (its `leg`).
  const chosen = [...SWAP_TAB_KEYS.flatMap((t) => options[t]), ...(options.hedgeMarket?.leg ? [options.hedgeMarket.leg] : [])].find((l) => !l.current && l.pick.pickId === pickId);
  if (!chosen) return null;
  const out = parlay.legs[legIndex];
  // The leg as the engine builds it: the modal's own fields (note, current) don't travel.
  const picked: SwapOption = { ...chosen };
  delete picked.note;
  delete picked.current;
  delete picked.combinedWinPct;
  delete picked.outsideBetTypes;
  // belowGate travels: the leg card and the confirmation say the leg is below your gate.
  const legs: EngineLeg[] = parlay.legs.map((l, i) => (i === legIndex ? { ...picked, handSwapped: true as const } : { ...l }));
  const perGame = new Map<string, number>();
  for (const l of legs) perGame.set(l.gameId, (perGame.get(l.gameId) ?? 0) + 1);
  for (const l of legs) l.sameGame = (perGame.get(l.gameId) ?? 0) > 1;
  const fromSlip = legs.filter((l) => l.source === "SLIP").length;
  // A slip pick swapped out is one of your picks not used this time; one swapped in no longer is.
  const dropped = parlay.dropped.filter((d) => d.pickId !== chosen.pick.pickId);
  if (out.source === "SLIP") dropped.push({ pickId: out.pick.pickId, label: pickLabel(out.pick), reason: "not_selected", against: null, note: "swapped out — not in this parlay" });
  // Combined: a pick of yours swapped out goes back to the unused line (it wasn't really used); one
  // swapped in is used.
  let combined = parlay.combined;
  if (combined) {
    const r = combined.rotation;
    const slipIds = snapshot.slipPicks.filter((p) => slipPickUsable(p, settings, now)).map((p) => p.pickId);
    const used = new Set(r.used);
    if (out.source === "SLIP") used.delete(out.pick.pickId);
    if (chosen.source === "SLIP") used.add(chosen.pick.pickId);
    combined = { ...combined, manual: fromSlip, auto: legs.length - fromSlip, rotation: rotationAfter(r.build, slipIds, used, combined.manualSlots) };
  }
  return {
    ...parlay,
    legs,
    fromSlip,
    slipUsed: fromSlip,
    generated: legs.length - fromSlip,
    gamesUsed: perGame.size,
    sameGameGames: Array.from(perGame.values()).filter((n) => n > 1).length,
    dropped,
    ...(combined ? { combined } : {}),
  };
}

// A slip pick with no record, in selection's points: below any scored pick, so it
// is drawn only when nothing else fits.
export const UNSCORED_POINTS = -100;

// Rule 6: the leg count of the slip's picks. Generate takes
// the strongest; Regenerate draws, rejects any combination already shown on the
// card, then enumerates for the first unseen one. NO_ALTERNATIVE only when the
// enumeration completes with nothing unseen; a budget running out first returns a
// valid draw that differs from the parlay on screen (BUDGET_EXHAUSTED).
function subsetSelection(
  liveSlip: GeneratorPick[],
  scoreOf: (p: GeneratorPick) => PickScore,
  blocked: ReadonlySet<string>,
  legCount: number,
  maxPerGame: number,
  variation: Variation | null,
  shown: ReadonlySet<string>,
  onScreen: string | null,
  drawAt: (i: number) => Parameters<typeof orderCandidates>[1]
): { chosen: Ranked<GeneratorPick>[]; variety: GeneratedParlay["variety"]; trace: Partial<SelectionTrace> } {
  const cands: SelectionCandidate<GeneratorPick>[] = liveSlip.map((pick) => {
    const s = scoreOf(pick);
    return { item: pick, id: pick.pickId, betKey: betKeyOf(pick), gameId: pick.gameId, score: s.status === "SCORED" ? s.rankScore * 100 : UNSCORED_POINTS };
  });
  const fill: FillRules<GeneratorPick, GeneratorPick> = {
    need: legCount,
    maxPerGame,
    preLegs: [],
    legOf: (p) => p,
    conflict: (a, b) => blocked.has(a.pickId + "|" + b.pickId) || blocked.has(b.pickId + "|" + a.pickId),
    oneLegPerGameFirst: false,
  };
  const base = orderCandidates(cands, null);
  const primary = selectLegs(base, fill);
  if (!variation) return { chosen: primary.chosen, variety: "BEST", trace: { repaired: primary.repaired } };

  const size = primary.chosen.length;
  let rejected = 0;
  let differs: Ranked<GeneratorPick>[] | null = null;
  for (let i = 0; i < SUBSET_DRAW_TRIES; i++) {
    const d = selectLegs(orderCandidates(cands, drawAt(i)), fill).chosen;
    const key = legSetKey(d.map((r) => r.id));
    if (d.length === size && !shown.has(key)) return { chosen: d, variety: "VARIED", trace: { rejectedCombos: rejected } };
    rejected++;
    if (!differs && d.length === size && key !== onScreen) differs = d;
  }
  const e = enumerateCombos(base, fill, size, shown, onScreen, variation.enumerationBudget);
  const trace: Partial<SelectionTrace> = { rejectedCombos: rejected, combos: e.combos };
  if (e.found) return { chosen: e.found, variety: "VARIED", trace };
  if (e.budgetExhausted) {
    // Never "No other parlays" on a budget: a draw that differs from the parlay on screen, else the enumeration's
    // first such combination, else one leg swapped out of Generate's (drop one, refill without it).
    let swapped: Ranked<GeneratorPick>[] | null = null;
    for (let i = primary.chosen.length - 1; i >= 0 && !differs && !e.differsFromScreen && !swapped; i--) {
      const d = fillLegs(base, fill, new Set([primary.chosen[i].id]));
      if (d.length === size && legSetKey(d.map((r) => r.id)) !== onScreen) swapped = d;
    }
    const fallback = differs ?? e.differsFromScreen ?? swapped;
    return fallback
      ? { chosen: fallback, variety: "VARIED", trace: { ...trace, budgetExhausted: true } }
      : { chosen: primary.chosen, variety: "NO_ALTERNATIVE", trace: { ...trace, budgetExhausted: true } };
  }
  return { chosen: primary.chosen, variety: "NO_ALTERNATIVE", trace: { ...trace, exhausted: true } };
}

// Hedge's selection: the draw (null on Generate) and, for the run log, what Swap = All picked.
type HedgeSelect = { draw: { seed: number; beta: number } | null; picked: SelectionLegTrace[] };

// ---------------------------------------------------------------------------
// Hedge / Contrarian: each generated leg searched for an alternate on its own
// game. Hedge uses rankCandidatesByScore (the classifier, then scoring.ts's gate
// and order), and Contrarian searchContrarian (the other side of the same bet,
// contrarian-match.ts, then scoring.ts's gate - the leg's own score is never
// compared); both choose through selection.ts. Only the legs the Swap setting
// covers ('scope', swap-scope.ts) are searched; the others stay as they are. An
// alternate is never one of the parlay's own picks or a slip pick, and never
// breaks a same-game rule against the other legs on its game (as they stand
// after any swap already made there).
// ---------------------------------------------------------------------------
const bySwapScope = (build: (scope: SwapScope) => EngineSwap): Record<SwapScope, EngineSwap> =>
  Object.fromEntries(SWAP_SCOPES.map((scope) => [scope, build(scope)])) as Record<SwapScope, EngineSwap>;

// Contrarian, for one leg: every candidate that is the other side of
// the leg's bet (contrarianMatch), scored by scoring.ts at its own price and kept when
// it passes the gate. The leg's own score is never read: a contrarian is a hedge, not
// an upgrade. `counts` is what the run log shows for the leg.
export type ContrarianCounts = {
  // The other side of this bet within the line tolerance.
  opposite: number;
  // The other side of this bet, but its line is past the tolerance.
  lineTooFar: number;
  // The same bet in another period (1H vs full game).
  periodMismatch: number;
  noRecord: number;
  belowGate: number;
  qualifying: number;
};
type ContrarianCandidate = { pick: GeneratorPick; points: number; market: ContrarianMarket; lineGap: number | null };

export function searchContrarian(
  leg: GeneratorPick,
  candidates: readonly GeneratorPick[],
  scoreOf: (pick: GeneratorPick) => PickScore,
  gate: number
): { qualified: ContrarianCandidate[]; counts: ContrarianCounts; misses: Partial<Record<ContrarianMiss, number>> } {
  const counts: ContrarianCounts = { opposite: 0, lineTooFar: 0, periodMismatch: 0, noRecord: 0, belowGate: 0, qualifying: 0 };
  const misses: Partial<Record<ContrarianMiss, number>> = {};
  const qualified: ContrarianCandidate[] = [];
  const a = asCandidate(leg);
  for (const p of candidates) {
    if (p.pickId === leg.pickId) continue;
    const m = contrarianMatch(a, asCandidate(p));
    if (!m.match) {
      misses[m.why] = (misses[m.why] ?? 0) + 1;
      if (m.why === "LINE_TOO_FAR") counts.lineTooFar++;
      else if (m.why === "PERIOD_MISMATCH") counts.periodMismatch++;
      continue;
    }
    counts.opposite++;
    const s = scoreOf(p);
    if (s.status !== "SCORED") counts.noRecord++;
    else if (!passesGate(s, gate)) counts.belowGate++;
    else {
      counts.qualifying++;
      qualified.push({ pick: p, points: s.rankScore * 100, market: m.market, lineGap: m.lineGap });
    }
  }
  return { qualified, counts, misses };
}

function buildSwap(
  legs: EngineLeg[],
  gameById: Map<string, GeneratorGame>,
  include: IncludeSelection,
  favoritesOnly: boolean,
  snapshot: GeneratorSnapshot,
  mode: SwapMode,
  scope: SwapScope,
  gate: number,
  scoreOf: (pick: GeneratorPick) => PickScore,
  trace: TraceCollector | undefined,
  hedgeSelect: HedgeSelect,
  priceFloor: boolean,
  includeLive: boolean,
  now: Date
): EngineSwap {
  // Contrarian: the other side of the same bet (contrarian-match.ts), gated by
  // scoring.ts at its own price. The leg's own score is never compared.
  const contrarianScore = mode === "CONTRARIAN" ? scoreOf : null;
  // Swap = All sees every leg; the other settings search a subset of them, so only All is traced leg by leg.
  const legTraces: SwapLegTrace[] = [];
  const traceLeg = trace && scope === "ALL" ? (fn: () => SwapLegTrace) => { try { legTraces.push(fn()); } catch (err) { trace.error("TRACE_ERROR", err, "swap"); } } : null;
  const inParlay = new Set([...legs.map((l) => l.pick.pickId), ...snapshot.slipPicks.map((p) => p.pickId)]);
  const current = new Map<string, GeneratorPick>(legs.map((l) => [l.pick.pickId, l.pick]));
  const out: EngineSwapLeg[] = legs.map((leg) => {
    // A leg picked by hand from its swap tray counts as one of your picks.
    // A MARKET leg is always one picked by hand.
    if (!inSwapScope(scope, leg.handSwapped || leg.source === "MARKET" ? "SLIP" : leg.source)) return { original: leg, swap: null, unchangedReason: "OUT_OF_SCOPE" };
    // The price floor (price-floor.ts) holds for alternates too: a capped pick is never one.
    const typePicks = (gameById.get(leg.gameId)?.picks ?? []).filter((p) => keepsPick(include, p) && !(priceFloor && belowPriceFloor(p)));
    // The star filters alternates the same way it filters generated legs.
    const favPicks = favoritesOnly ? typePicks.filter((p) => keepsFavorite(true, p)) : typePicks;
    // Include live games off: nothing on a started game is an alternate (a live slip leg keeps no Hedge / Contrarian).
    const legGame = gameById.get(leg.gameId);
    const gamePicks = legGame && !keepsLiveGame(includeLive, legGame, now) ? [] : favPicks;
    const siblings = legs.filter((l) => l !== leg && l.gameId === leg.gameId).map((l) => current.get(l.pick.pickId)!);
    const others = gamePicks.filter((p) => !inParlay.has(p.pickId) && siblings.every((s) => sameGameConflict(asCandidate(p), asCandidate(s)) === null));
    const primary = toParlayLeg(leg.pick);
    const pickById = new Map(gamePicks.map((p) => [p.pickId, p]));
    const search = contrarianScore ? searchContrarian(leg.pick, others, contrarianScore, gate) : null;
    // Read before this leg changes inParlay / current, so it is the state the search ran on.
    const analysis = traceLeg
      ? (() => {
          try {
            return traceSwapLeg({
              mode,
              leg: leg.pick,
              gamePicks,
              allGamePicks: gameById.get(leg.gameId)?.picks.length ?? 0,
              ...(favoritesOnly ? { favoritesFiltered: typePicks.length - favPicks.length } : {}),
              ...(favPicks.length !== gamePicks.length ? { liveFiltered: favPicks.length - gamePicks.length } : {}),
              slipIds: new Set(snapshot.slipPicks.map((p) => p.pickId)),
              inParlay,
              siblings,
              recordOk: (p) => {
                if (contrarianScore) {
                  const s = contrarianScore(p);
                  return s.status !== "SCORED" ? "NO_RECORD" : passesGate(s, gate) ? "OK" : "BELOW_GATE";
                }
                if (!gateRecord(p, snapshot)) return "NO_RECORD";
                return passesGate(scoreOf(p), gate) ? "OK" : "BELOW_GATE";
              },
              ...(contrarianScore ? { pairs: (p: GeneratorPick) => contrarianMatch(asCandidate(leg.pick), asCandidate(p)).match } : {}),
            });
          } catch (err) {
            trace!.error("TRACE_ERROR", err, "swap");
            return null;
          }
        })()
      : null;
    const note = (result: SwapLegTrace["result"], rule?: string, chosen?: { id: string; lineGap: number | null }) => {
      if (!analysis) return;
      const contrarian = search ? { ...search.counts, ...(chosen ? { chosen: chosen.id, ...(chosen.lineGap !== null ? { lineGap: chosen.lineGap } : {}) } : {}) } : null;
      traceLeg!(() => ({ pick: pickRef(leg.pick), result, ...(rule ? { rule } : {}), ...analysis, ...(contrarian ? { contrarian } : {}) }));
    };
    let best:
      | { leg: { pickId: string }; rule: Rule | "SAME_BET"; record: LegRecord; wilsonLowerBound: number; basis?: "LEAGUE" | "OVERALL"; leagueSlice?: LeagueSlice; propMarket?: PropMarketKey; contrarian?: { market: ContrarianMarket; lineGap: number | null } }
      | undefined;
    if (search) {
      // Every qualifying pick on the other side of this bet is a candidate, whatever
      // the leg's own score. selection.ts picks among them as it does for Hedge.
      if (search.qualified.length > 0) {
        const order = orderCandidates(
          search.qualified.map((c) => ({ item: c, id: c.pick.pickId, betKey: betKeyOf(c.pick), gameId: leg.gameId, score: c.points })),
          hedgeSelect.draw ? { rng: selectionRng(deriveSeed(hedgeSelect.draw.seed, leg.pick.pickId)), beta: hedgeSelect.draw.beta } : null
        );
        const top = order[0].item;
        if (scope === "ALL") hedgeSelect.picked.push(legTrace(order[0]));
        const shown = shownFields(top.pick, snapshot);
        best = shown ? { leg: { pickId: top.pick.pickId }, rule: "SAME_BET", ...shown, contrarian: { market: top.market, lineGap: top.lineGap } } : undefined;
      }
    } else {
      const gated = rankCandidatesByScore(
        primary,
        others.map(toParlayLeg),
        mode,
        (l) => {
          const s = scoreOf(pickById.get(l.pickId)!);
          return passesGate(s, gate) ? s : null;
        },
        compareScores
      );
      let top = gated[0];
      if (gated.length > 0) {
        // selection.ts: score, then betKey, then pick id on Generate; a mode-weighted draw on Regenerate.
        const order = orderCandidates(
          gated.map((g) => ({ item: g, id: g.leg.pickId, betKey: betKeyOf(pickById.get(g.leg.pickId)!), gameId: leg.gameId, score: g.score.status === "SCORED" ? g.score.rankScore * 100 : UNSCORED_POINTS })),
          hedgeSelect.draw ? { rng: selectionRng(deriveSeed(hedgeSelect.draw.seed, leg.pick.pickId)), beta: hedgeSelect.draw.beta } : null
        );
        top = order[0].item;
        if (scope === "ALL") hedgeSelect.picked.push(legTrace(order[0]));
      }
      // Scored means it has a record: the one its row shows.
      const shown = top && shownFields(pickById.get(top.leg.pickId)!, snapshot);
      best = top && shown ? { leg: top.leg, rule: top.rule, ...shown } : undefined;
    }
    const bestPick = best ? others.find((p) => p.pickId === best!.leg.pickId) : undefined;
    if (!best || !bestPick) {
      if (search) {
        note("NO_QUALIFYING_CONTRARIAN");
        return { original: leg, swap: null, unchangedReason: "NO_QUALIFYING_CONTRARIAN" };
      }
      note("NO_ALTERNATE");
      return { original: leg, swap: null, unchangedReason: "NO_ALTERNATE" };
    }
    note("SWAPPED", best.rule, best.contrarian ? { id: bestPick.pickId, lineGap: best.contrarian.lineGap } : undefined);
    inParlay.add(bestPick.pickId);
    current.set(leg.pick.pickId, bestPick);
    const { basis, leagueSlice, rule, record, propMarket, contrarian } = best;
    return {
      original: leg,
      swap: { pick: bestPick, rule, record, wilsonLowerBound: best.wilsonLowerBound, ...(basis ? { basis } : {}), ...(leagueSlice ? { leagueSlice } : {}), ...(propMarket ? { propMarket } : {}), ...(contrarian ? { contrarian } : {}) },
      unchangedReason: null,
    };
  });
  const swapCount = out.filter((l) => l.swap !== null).length;
  if (trace) {
    try {
      trace.swapMode({ mode: mode === "AUTO_HEDGE" ? "AUTO_HEDGE" : "CONTRARIAN", scope, swapCount, legs: legTraces });
    } catch (err) {
      trace.error("TRACE_ERROR", err, "swap");
    }
  }
  return { mode, legs: out, swapCount };
}
