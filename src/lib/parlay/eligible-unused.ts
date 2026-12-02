// My Parlays' "Eligible picks unused": today's pending picks, not yet started, that clear the user's Minimum capper
// win rate the way the generator qualifies a leg (generator.ts qualifiedPicks - reused, never re-implemented), and
// whose exposure key (exposure.ts, line-agnostic) is on none of the user's open parlays. Pure, client-safe; the
// server reads its inputs (server/data/my-parlays-eligible.ts). Information only: nothing that builds a parlay
// reads it.
import { easternDateKey } from "@/lib/dates";
import { hasKickedOff } from "@/lib/parlay/game-over";
import { boardBet, betKeyOfBet, computeExposure, exposureKeyOf } from "@/lib/parlay/exposure";
import { legRecordLabel } from "@/lib/parlay/swap-modal";
import type { QualifiedPick } from "@/lib/parlay/generator";
import type { GeneratorPick } from "@/lib/parlay/auto-generate";
import type { Ticket } from "@/lib/parlay/my-parlays";

// The list holds at most this many (best first); `count` is every eligible pick.
export const MAX_ELIGIBLE_ITEMS = 100;

export type EligiblePick = {
  pickId: string;
  // "Bears ML" - the pick as the board shows it.
  label: string;
  gameLabel: string;
  gameTime: string;
  leagueName: string;
  capperName: string;
  // The record line the generator shows for a leg (swap-modal.ts legRecordLabel): "63% (19–11) · Spread · NBA 8–4".
  recordLine: string;
  combinedWinPct: number;
  // The pick itself, for Add to slip (the slip holds board picks).
  pick: GeneratorPick;
};

export type EligibleUnused = { minWinPct: number; count: number; items: EligiblePick[] };

export function eligibleUnused(qualified: readonly QualifiedPick[], openTickets: readonly Ticket[], minWinPct: number, now: Date): EligibleUnused {
  const today = easternDateKey(now);
  const onParlays = computeExposure(openTickets).perKeyCounts;
  const out: EligiblePick[] = [];
  for (const q of qualified) {
    const p = q.pick;
    if (p.status !== "PENDING") continue;
    if (hasKickedOff(q.game.gameTime, now) || easternDateKey(new Date(q.game.gameTime)) !== today) continue;
    if (onParlays[exposureKeyOf(betKeyOfBet(boardBet(p)))]) continue;
    out.push({
      pickId: p.pickId,
      label: p.betDetail,
      gameLabel: p.gameLabel ?? q.game.gameLabel,
      gameTime: q.game.gameTime,
      leagueName: q.game.leagueName,
      capperName: p.capperName,
      recordLine: legRecordLabel(q.record, q.basis, p, q.propMarket, q.leagueSlice),
      combinedWinPct: q.combinedWinPct,
      pick: p,
    });
  }
  return { minWinPct, count: out.length, items: out.slice(0, MAX_ELIGIBLE_ITEMS) };
}
