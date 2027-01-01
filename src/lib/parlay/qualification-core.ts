// Qualification and Ranking for the Parlay Generator (docs/parlay-white-paper.md,
// Sections 3, 5 and 7) - the client-safe core. qualification-ranking.ts
// re-exports all of it and adds rankCandidates, which reads a candidate's
// category with pickCategory (server/data/stats.ts, a module that imports
// prisma). This file imports nothing that does, so the Parlay Generator's
// engine (generator.ts) can run in the browser: it calls rankCandidatesBy with
// the category each pick already carries. Pure functions only - no DB access
// anywhere in this file. Building Parlays A/B/C, Section 9 conflict validation across a whole
// parlay, and the explanation layer are all OUT of scope here (see each
// function's own comment for exactly what it covers) - this module only
// answers, for one primary leg: which same-game candidates are eligible
// (Section 3's 55% gate, Section 5(b)'s Contrarian headcount), and how they
// rank against each other (Section 7 Step 1's Wilson lower bound).
//
// This module has NO user-scoping logic of its own. `candidates`, `records`
// and `sameGamePicks` must already be scoped to the requesting user's own
// tracked cappers by the caller (which has DB access) before being passed
// in - passing unscoped or cross-user data through is a caller bug, this
// module has no way to detect it.
import { classifyPair, describePick, type ParlayCandidate, type PickInput, type GameInput, type Rule } from "@/lib/parlay/relationship-classifier";
import type { CategoryBreakdownItem, PickCategoryKey } from "@/server/data/stats";
import type { GeneratorPick } from "@/lib/parlay/auto-generate";
import { categoryRecordKey } from "@/lib/record-keys";
import { wilsonLowerBound } from "@/lib/wilson-lower-bound";

// One flat leg shape, reused for the primary, every candidate, and every
// same-game pick fed to the headcount check - mirrors build-my-picks.ts's
// BuildCandidate convention. betType/period stay plain strings (like
// relationship-classifier.ts's PickInput) so this module stays decoupled
// from Prisma's generated enum types the same way the classifier is; the one
// place that genuinely needs the stricter Prisma enum type is pickCategory
// (see qualification-ranking.ts's toPickCategoryInput), which gets a narrow,
// local cast.
export type ParlayLeg = {
  pickId: string;
  capperId: string;
  betType: string;
  period: string;
  betDetail: string | null;
  line: number | null;
  odds: number;
  // Where `odds` came from. pickCategory's moneyline odds-sign fallback only trusts a
  // STATED / MARKET price, so the category read off a leg needs it. Missing = unknown.
  oddsSource?: "STATED" | "MARKET" | "DEFAULTED" | null;
  datePosted: Date;
  homeTeam: string;
  awayTeam: string;
  gameTime: Date;
  sportName: string;
  gameId?: string | null;
  // The board's side for a moneyline / spread (GeneratorPick.teamGroup), null otherwise. See PickInput.side.
  side?: "HOME" | "AWAY" | null;
};

export function toParlayCandidate(leg: ParlayLeg): ParlayCandidate {
  return {
    pick: { betType: leg.betType, period: leg.period, betDetail: leg.betDetail, line: leg.line, side: leg.side ?? null },
    game: { homeTeam: leg.homeTeam, awayTeam: leg.awayTeam, gameTime: leg.gameTime, sportName: leg.sportName, gameId: leg.gameId },
  };
}

// A board pick as the qualification functions read it. Moved here from
// auto-generate.ts (which re-exports it) so it stays client-safe.
export function toParlayLeg(p: GeneratorPick): ParlayLeg {
  return {
    pickId: p.pickId,
    capperId: p.capperId,
    betType: p.betType,
    period: p.period,
    betDetail: p.rawBetDetail,
    line: p.line,
    odds: p.odds,
    oddsSource: p.oddsSource ?? null,
    datePosted: new Date(p.datePosted),
    homeTeam: p.homeTeam,
    awayTeam: p.awayTeam,
    gameTime: new Date(p.gameTime),
    sportName: p.leagueName,
    gameId: p.gameId,
    side: sideOfGroup(p.teamGroup),
  };
}

// A board pick's teamGroup as a side: HOME / AWAY, null for TOTALS / OTHER (or none).
export function sideOfGroup(group: string | null | undefined): "HOME" | "AWAY" | null {
  return group === "HOME" || group === "AWAY" ? group : null;
}

// ---------------------------------------------------------------------------
// Section 7, Step 1: Wilson score interval lower bound.
//   p = wins/decided, n = decided (pushes excluded, same as computeStats).
//   LB = (p + z²/2n - z*sqrt(p(1-p)/n + z²/4n²)) / (1 + z²/n)
// Only orders candidates that already passed the Section 3 gate below - it
// never decides eligibility and never substitutes for the gate.
// ---------------------------------------------------------------------------
// Lives in lib/wilson-lower-bound.ts (import-free, so client code can share it).
export { wilsonLowerBound };

// ---------------------------------------------------------------------------
// Section 3: the 55% market-specific qualification gate. Exactly the same
// boundary the Sharp Money tab applies (src/server/data/sharp-money.ts:
// `record.winPct < QUALIFYING_WIN_PCT` skips), so winPct === 55.0 passes.
// A gate, not a score - never blended with wilsonLowerBound above.
// ---------------------------------------------------------------------------
// `minWinPct` is the Generator's adjustable gate (lib/parlay/gate.ts); every
// other caller leaves it at 55.
export function qualifies(record: { winPct: number } | null, minWinPct = 55): boolean {
  return record !== null && record.winPct >= minWinPct;
}

// ---------------------------------------------------------------------------
// Section 5(b): Contrarian headcount. Counts DISTINCT tracked cappers on the
// primary's own market+scope (same betType+period, and for TEAM_TOTAL the
// same total target), split by direction - team vs team for MONEYLINE/
// SPREAD, Over vs Under for TOTAL/TEAM_TOTAL, and NRFI vs YRFI (which is
// UNDER vs OVER in describePick's direction vocabulary). "Tracked as of that
// date" = datePosted no later than the primary's own gameTime - a same-day
// headcount, not a point-in-time win-rate lookup (that cutoff lives in the
// caller's win-rate data, not here). This cutoff gates every OTHER same-
// game pick's visibility as of the primary's own moment in time, but it
// does NOT gate the primary itself: the primary is definitionally a member
// of its own side regardless of when it happened to be logged, so a primary
// whose own datePosted lands after its game's gameTime (a real, fairly
// common pattern in imported data - a backfilled/corrected posting time)
// still counts toward its own side unconditionally. Exact duplicates of the
// primary count toward its side the same way as any other same-direction
// pick - no special-casing needed beyond the primary's own unconditional
// membership. Primary's side must be STRICTLY larger than the opposing
// side; a tie (including 1-vs-1) fails.
// ---------------------------------------------------------------------------
export function contrarianHeadcountPasses(primary: ParlayLeg, sameGamePicks: ParlayLeg[]): boolean {
  const primaryGame: GameInput = { homeTeam: primary.homeTeam, awayTeam: primary.awayTeam, gameTime: primary.gameTime, sportName: primary.sportName };
  const primaryDesc = describePick({ betType: primary.betType, period: primary.period, betDetail: primary.betDetail, line: primary.line }, primaryGame);
  if (primaryDesc.status !== "OK") return false;

  const oppositeDirection = primaryDesc.direction === "OVER" ? "UNDER" : primaryDesc.direction === "UNDER" ? "OVER" : null;
  // For SIDE family, direction IS the team name - the "opposing direction"
  // is simply whichever of the game's two teams isn't the primary's team.
  const oppositeSideDirection =
    primaryDesc.family === "SIDE"
      ? primaryDesc.direction === primary.homeTeam
        ? primary.awayTeam
        : primary.homeTeam
      : oppositeDirection;

  // The primary always counts toward its own side - unconditionally, not
  // subject to its own datePosted check (see header comment above).
  const primarySide = new Set<string>([primary.capperId]);
  const opposingSide = new Set<string>();

  // Every OTHER same-game pick still needs to have been posted before the
  // primary's own gameTime to count toward either side.
  for (const gp of sameGamePicks) {
    if (gp.betType !== primary.betType || gp.period !== primary.period) continue;
    if (gp.datePosted.getTime() > primary.gameTime.getTime()) continue;

    const gpDesc = describePick({ betType: gp.betType, period: gp.period, betDetail: gp.betDetail, line: gp.line }, primaryGame);
    if (gpDesc.status !== "OK") continue;

    // TEAM_TOTAL: only the same team's total counts toward either side of
    // THIS primary's headcount - the opposing team's team total is a
    // different market entirely, not a vote on either side of this one.
    if (primary.betType === "TEAM_TOTAL" && gpDesc.teamTarget !== primaryDesc.teamTarget) continue;

    if (gpDesc.direction === primaryDesc.direction) primarySide.add(gp.capperId);
    else if (gpDesc.direction === oppositeSideDirection) opposingSide.add(gp.capperId);
  }

  return primarySide.size > opposingSide.size;
}

export type RankedCandidate = {
  leg: ParlayLeg;
  rule: Rule; // R2 | R3 (Contrarian) or R4 | R5 (Auto Hedge) - R1/R6 never reach here
  record: { wins: number; losses: number; n: number; winPct: number };
  wilsonLowerBound: number;
};

// ---------------------------------------------------------------------------
// Section 7, Steps 1-2: classify every candidate against the primary leg,
// keep only the ones matching `mode` (AUTO_HEDGE keeps R4/R5 -> INDEPENDENT;
// CONTRARIAN keeps R2/R3 -> OPPOSING, and only when the Section 5(b)
// headcount also passes for the primary), drop anything failing the Section
// 3 gate regardless of its Wilson score, then rank the survivors by Wilson
// lower bound descending. Deterministic tie-break: decided-n descending,
// then pick id ascending (string compare) - so equal scores never depend on
// input array order.
//
// `sameGamePicks` defaults to `candidates` (the common case: the candidate
// pool already covers every same-game pick worth considering), but a caller
// with a broader same-game pool for the headcount check specifically (e.g.
// picks that don't classify as valid CONTRARIAN candidates themselves but
// still count toward the majority/minority headcount) can pass it
// separately. The headcount is a property of the primary leg alone - it
// does not vary per candidate - so it's evaluated once, not per candidate.
//
// Section 9 (conflict validation against the OTHER legs already in the
// parlay) is out of scope here entirely - this only ranks candidates for
// ONE primary leg in isolation.
//
// `categoryOf` says which market record a candidate is gated and ranked on:
// qualification-ranking.ts's rankCandidates computes it with pickCategory, the
// Parlay Generator's engine passes the category its board pick already carries.
// ---------------------------------------------------------------------------
export function rankCandidatesBy(
  primary: ParlayLeg,
  candidates: ParlayLeg[],
  mode: "AUTO_HEDGE" | "CONTRARIAN",
  records: Record<string, CategoryBreakdownItem | null>,
  categoryOf: (leg: ParlayLeg) => PickCategoryKey | null,
  sameGamePicks: ParlayLeg[] = candidates
): RankedCandidate[] {
  return rankCandidatesByRecord(
    primary,
    candidates,
    mode,
    (leg) => {
      const category = categoryOf(leg);
      return category ? (records[categoryRecordKey(leg.capperId, category)] ?? null) : null;
    },
    { contrarianHeadcount: true, sameGamePicks }
  ).map(({ gateRecord: _, ...ranked }) => ranked);
}

// rankCandidatesBy with the record supplied per candidate - the Parlay
// Generator passes recordForGate (pick-record.ts: in-league first, then all
// time) so Hedge and Contrarian gate and rank on the same record as its own
// legs. The same classifier, 55% gate and Wilson order. `contrarianHeadcount`
// off drops Section 5(b): any opposite-side capper who clears the gate is a
// candidate, whatever the headcount. `z` is the Wilson z (default 1.96, the
// shared one; the generator passes its own).
export function rankCandidatesByRecord<R extends { wins: number; losses: number; winPct: number }>(
  primary: ParlayLeg,
  candidates: ParlayLeg[],
  mode: "AUTO_HEDGE" | "CONTRARIAN",
  recordOf: (leg: ParlayLeg) => R | null,
  opts: { contrarianHeadcount: boolean; sameGamePicks?: ParlayLeg[]; z?: number; minWinPct?: number }
): (RankedCandidate & { gateRecord: R })[] {
  if (mode === "CONTRARIAN" && opts.contrarianHeadcount && !contrarianHeadcountPasses(primary, opts.sameGamePicks ?? candidates)) return [];

  const primaryCandidate = toParlayCandidate(primary);
  const scored: (RankedCandidate & { gateRecord: R })[] = [];

  for (const candidate of candidates) {
    const outcome = classifyPair(primaryCandidate, toParlayCandidate(candidate));
    if (outcome.outcome !== "RULE" || outcome.mode !== mode) continue;

    const record = recordOf(candidate);
    if (!record || !qualifies(record, opts.minWinPct)) continue;

    const { wins, losses, winPct } = record;
    scored.push({
      leg: candidate,
      rule: outcome.rule,
      record: { wins, losses, n: wins + losses, winPct },
      wilsonLowerBound: wilsonLowerBound(wins, losses, opts.z),
      gateRecord: record,
    });
  }

  scored.sort((a, b) => compareByWilson({ ...a, pickId: a.leg.pickId }, { ...b, pickId: b.leg.pickId }));

  return scored;
}

// The same classifier walk for a pick scored by lib/parlay/scoring.ts (Hedge):
// `gatedScore` is the candidate's score, or null when it has no record or fails the
// gate; `compare` is the score's own ordering. Wilson plays no part.
export function rankCandidatesByScore<S>(
  primary: ParlayLeg,
  candidates: ParlayLeg[],
  mode: "AUTO_HEDGE" | "CONTRARIAN",
  gatedScore: (leg: ParlayLeg) => S | null,
  compare: (a: S, b: S) => number
): { leg: ParlayLeg; rule: Rule; score: S }[] {
  const primaryCandidate = toParlayCandidate(primary);
  const scored: { leg: ParlayLeg; rule: Rule; score: S }[] = [];
  for (const candidate of candidates) {
    const outcome = classifyPair(primaryCandidate, toParlayCandidate(candidate));
    if (outcome.outcome !== "RULE" || outcome.mode !== mode) continue;
    const score = gatedScore(candidate);
    if (score !== null) scored.push({ leg: candidate, rule: outcome.rule, score });
  }
  return scored.sort((a, b) => compare(a.score, b.score));
}

// Section 7's one ordering for gated candidates: Wilson lower bound
// descending, then decided-n descending, then pick id ascending. Shared with
// Auto-Generate's same-game fill (auto-generate.ts) so both order identically.
export function compareByWilson(
  a: { pickId: string; wilsonLowerBound: number; record: { n: number } },
  b: { pickId: string; wilsonLowerBound: number; record: { n: number } }
): number {
  if (b.wilsonLowerBound !== a.wilsonLowerBound) return b.wilsonLowerBound - a.wilsonLowerBound;
  if (b.record.n !== a.record.n) return b.record.n - a.record.n;
  return a.pickId < b.pickId ? -1 : a.pickId > b.pickId ? 1 : 0;
}
