// A parlay's status from its legs' statuses - the one rule ParlayBet grading (server/data/parlay-grading.ts) and
// My Parlays tickets (lib/parlay/my-parlays.ts) both use. Pure and client-safe.
export type LegGradeStatus = "PENDING" | "WIN" | "LOSS" | "PUSH" | "CANCELLED";

// Given every leg's current status, returns what the parlay's status should resolve to, or null if it isn't
// resolvable yet.
export function resolveParlayStatus(legStatuses: readonly LegGradeStatus[]): LegGradeStatus | null {
  if (legStatuses.length === 0) return null;

  const hasLoss = legStatuses.some((s) => s === "LOSS");
  const hasPending = legStatuses.some((s) => s === "PENDING");

  if (hasLoss) {
    // Short-circuit: one LOSS decides the whole parlay immediately, even
    // while other legs are still PENDING (their games haven't finished, or
    // haven't started). Those legs keep grading normally in the background
    // via gradeAllPendingLegs - harmless, and never able to touch this
    // parlay again once it resolves (see recomputeParlayBetStatus's
    // updateMany guard).
    return "LOSS";
  }
  if (hasPending) {
    return null; // no loss yet, but still waiting on at least one leg - not resolvable yet
  }

  // Every leg is now WIN, PUSH, or CANCELLED (no PENDING, no LOSS). A push
  // or cancellation removes that leg from the parlay - "recalculates at N-1
  // legs" - so only WIN legs count as the parlay's effective legs.
  const effectiveLegCount = legStatuses.filter((s) => s === "WIN").length;
  // If every leg pushed/cancelled, there's no bet left to have won or lost -
  // the whole parlay pushes.
  return effectiveLegCount === 0 ? "PUSH" : "WIN";
}
