// My Parlays' "Eligible picks unused" (lib/parlay/eligible-unused.ts): read only when the panel opens, cached per
// user, gate and league set for ELIGIBLE_TTL_SECONDS and busted with the tickets (myParlaysTag) on a save or delete.
//
// Reads, on a cache miss: the generator's own snapshot loader with an empty slip and no targets (one board per
// league - the boards' shared caches - and ONE record bundle query for the pool's cappers), plus the tickets
// (getMyParlays, cached) and their legs' statuses by id (two small id reads). No new query shape.
import { cachedByTag } from "@/server/data/cached";
import { cacheKeys } from "@/lib/cache-keys";
import { loadGeneratorSnapshot } from "@/server/data/generator-snapshot";
import { loadMyParlays } from "@/server/data/my-parlays";
import { PARLAY_SPORTS } from "@/server/data/odds";
import { qualifiedPicks } from "@/lib/parlay/generator";
import { clampMinWinPct } from "@/lib/parlay/gate";
import { openTicketsOf } from "@/lib/parlay/exposure";
import { eligibleUnused, type EligibleUnused } from "@/lib/parlay/eligible-unused";

export const ELIGIBLE_TTL_SECONDS = 5 * 60;

const LIVE_LABELS = PARLAY_SPORTS.map((s) => s.label);

// Leagues from the client: only Live's labels, deduped; none valid (or none sent) is every league.
export function eligibleLeagues(raw: unknown): string[] {
  const asked = Array.isArray(raw) ? raw.filter((l): l is string => typeof l === "string" && LIVE_LABELS.includes(l)) : [];
  return asked.length > 0 ? LIVE_LABELS.filter((l) => asked.includes(l)) : [...LIVE_LABELS];
}

export async function readEligibleUnused(userId: string, minWinPct: number, leagues: string[], now: Date = new Date()): Promise<EligibleUnused> {
  const loaded = await loadGeneratorSnapshot(userId, { leagues, slipPickIds: [], targets: [], includeLive: false }, now);
  if ("error" in loaded) return { minWinPct, count: 0, items: [] };
  const my = await loadMyParlays(userId);
  return eligibleUnused(qualifiedPicks(loaded.snapshot, minWinPct, now), openTicketsOf(my.tickets, my, now), minWinPct, now);
}

// rawGate: the card's Minimum capper win rate (a localStorage value), clamped here to the allowed range.
export function getEligibleUnused(userId: string, rawGate: unknown, rawLeagues: unknown): Promise<EligibleUnused> {
  const gate = clampMinWinPct(rawGate);
  const leagues = eligibleLeagues(rawLeagues);
  return cachedByTag(cacheKeys.myParlaysEligible(userId, gate, leagues), ELIGIBLE_TTL_SECONDS, () => readEligibleUnused(userId, gate, leagues), [cacheKeys.myParlaysTag(userId)]);
}
