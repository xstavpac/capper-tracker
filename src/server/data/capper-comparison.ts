import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getViewableCapper } from "@/server/data/cappers";
import { getViewerScope, pickScopeWhere, type ViewerScope } from "@/server/data/viewer-scope";
import {
  computeStats,
  computeUnitsChartByPickNumber,
  computeMaxDrawdown,
  currentStreak,
  type OverallStats,
  type PickNumberChartPoint,
} from "@/server/data/stats";
import { favoriteOrUnderdog } from "@/lib/bet-line";
import { betTypeFilterCategory, type BetTypeFilterKey } from "@/lib/bet-type-filter";
import { easternDateRange } from "@/lib/dates";
import { comparePicksChronological } from "@/lib/pick-order";

// The only Pick columns the comparison reads: what the filters below inspect
// (sportId, betType, period, betDetail, propMarket, line, odds, pickedSide,
// mlFavoredSide, gameTime, units) and what computeStats / the units series need
// (status, units, odds, plus id + createdAt for the canonical (gameTime, createdAt,
// id) tie-break in lib/pick-order.ts, and gradedAt, which SeriesPick types but
// these functions never read). Deliberately not the full row with its capper /
// sport / league relations: notes, sportsbook, team names and the rest were
// shipped per pick and never looked at, and the capper's name already comes from
// getCapperById.
const COMPARISON_PICK_SELECT = {
  id: true,
  sportId: true,
  betType: true,
  period: true,
  betDetail: true,
  propMarket: true,
  line: true,
  odds: true,
  pickedSide: true,
  mlFavoredSide: true,
  gameTime: true,
  units: true,
  status: true,
  createdAt: true,
  gradedAt: true,
} satisfies Prisma.PickSelect;

export type ComparisonPick = Prisma.PickGetPayload<{ select: typeof COMPARISON_PICK_SELECT }>;

// userId + capperId, gameTime asc (the scope and order of the old getPicksForCapper), no relations.
// A private client under live reads (viewer-scope.ts) can compare the source's cappers too, from their window.
function getComparisonPicks(viewer: ViewerScope, capperId: string): Promise<ComparisonPick[]> {
  return prisma.pick.findMany({
    where: viewer.shared ? { AND: [pickScopeWhere(viewer), { capperId }] } : { userId: viewer.viewerId, capperId },
    select: COMPARISON_PICK_SELECT,
    orderBy: { gameTime: "asc" },
  });
}

// Everything the capper comparison tool's shared filter bar can narrow by.
// Applied entirely in-memory (see applyComparisonFilters below), the same
// architectural pattern the Picks page already uses for its own bet-type
// filter (fetch broadly, filter derived/computed fields in JS) - not a
// second DB-query-building abstraction, and not worth one: a capper's full
// pick history is a bounded, small dataset (this read has no
// pagination), so there's no performance reason to push any of this down
// into SQL.
export type ComparisonFilters = {
  sportId: string | null;
  betType: BetTypeFilterKey | null;
  favDog: "FAVORITE" | "UNDERDOG" | null;
  dayOfWeek: number | null; // 0 (Sunday) - 6 (Saturday), matches Date#getDay()
  month: number | null; // 1-12
  streak: { type: "WIN" | "LOSS"; length: 1 | 2 | 3 | 4 } | null; // 4 means "4+", matching Momentum's own bucketing convention
  dateRange: { start: string; end: string } | null; // "YYYY-MM-DD", Eastern - same shape as Charts' DateRange
  oddsMin: number | null;
  oddsMax: number | null;
  unitsMin: number | null;
  unitsMax: number | null;
};

export const EMPTY_COMPARISON_FILTERS: ComparisonFilters = {
  sportId: null,
  betType: null,
  favDog: null,
  dayOfWeek: null,
  month: null,
  streak: null,
  dateRange: null,
  oddsMin: null,
  oddsMax: null,
  unitsMin: null,
  unitsMax: null,
};

// The streak filter needs each pick's OWN preceding-streak state, which is a
// running/positional property (depends on every earlier pick), not a
// per-pick field - computed once up front (same currentStreak-over-a-
// growing-prefix approach computeMomentum already uses in stats.ts, reused
// directly rather than re-derived) so the actual filter pass below is a
// plain O(1) lookup per pick, not an O(n) rescan per pick.
function precedingStreakByPickId(picks: ComparisonPick[]): Map<string, { type: "WIN" | "LOSS"; count: number }> {
  const decided = [...picks]
    .filter((p) => p.status === "WIN" || p.status === "LOSS")
    .sort(comparePicksChronological);

  const byId = new Map<string, { type: "WIN" | "LOSS"; count: number }>();
  for (let i = 1; i < decided.length; i++) {
    const preceding = currentStreak(decided.slice(0, i));
    if (preceding.type === "NONE") continue;
    byId.set(decided[i].id, { type: preceding.type, count: preceding.count });
  }
  return byId;
}

// Applies every selected filter dimension as one combined in-memory pass.
// Each dimension reuses existing classification logic where it already
// existed elsewhere in the app (favoriteOrUnderdog, betTypeFilterCategory,
// currentStreak) rather than re-deriving it - day/month/units-range have no
// existing precedent anywhere in the codebase (confirmed during
// investigation), so those are new, deliberately small (one line each)
// derivations straight off fields already on Pick.
export function applyComparisonFilters(picks: ComparisonPick[], filters: ComparisonFilters): ComparisonPick[] {
  const streakByPickId = filters.streak ? precedingStreakByPickId(picks) : null;
  const dateRange = filters.dateRange ? easternDateRange(filters.dateRange.start, filters.dateRange.end) : null;

  return picks.filter((p) => {
    if (filters.sportId && p.sportId !== filters.sportId) return false;
    if (filters.betType && betTypeFilterCategory(p) !== filters.betType) return false;
    if (filters.favDog && favoriteOrUnderdog(p) !== filters.favDog) return false;
    if (filters.dayOfWeek !== null && p.gameTime.getDay() !== filters.dayOfWeek) return false;
    if (filters.month !== null && p.gameTime.getMonth() + 1 !== filters.month) return false;
    if (dateRange && (p.gameTime < dateRange.start || p.gameTime >= dateRange.end)) return false;
    if (filters.oddsMin !== null && p.odds < filters.oddsMin) return false;
    if (filters.oddsMax !== null && p.odds > filters.oddsMax) return false;
    if (filters.unitsMin !== null && p.units < filters.unitsMin) return false;
    if (filters.unitsMax !== null && p.units > filters.unitsMax) return false;
    if (filters.streak) {
      const preceding = streakByPickId!.get(p.id);
      if (!preceding) return false;
      if (preceding.type !== filters.streak.type) return false;
      const matchesLength = filters.streak.length === 4 ? preceding.count >= 4 : preceding.count === filters.streak.length;
      if (!matchesLength) return false;
    }
    return true;
  });
}

export type CapperComparisonProfile = {
  capperId: string;
  capperName: string;
  stats: OverallStats;
  chartData: PickNumberChartPoint[];
  maxDrawdown: number;
  betCount: number; // decided (win+loss) picks after filtering - what "sample size" means for this comparison
};

async function buildProfile(viewer: ViewerScope, capperId: string, filters: ComparisonFilters): Promise<CapperComparisonProfile> {
  const capper = await getViewableCapper(viewer, capperId);
  if (!capper) throw new Error("Capper not found.");

  const allPicks = await getComparisonPicks(viewer, capperId);
  const filtered = applyComparisonFilters(allPicks, filters);

  return {
    capperId,
    capperName: capper.name,
    stats: computeStats(filtered),
    chartData: computeUnitsChartByPickNumber(filtered),
    maxDrawdown: computeMaxDrawdown(filtered),
    betCount: filtered.filter((p) => p.status === "WIN" || p.status === "LOSS").length,
  };
}

// Both cappers built independently and in parallel - deliberately NOT a
// single combined query, since ownership (getCapperById/getComparisonPicks,
// both userId-scoped) and filtering are identical work per capper regardless
// of whether they're fetched together or apart, and comparing two capperIds
// says nothing about whether they belong to the same sport/league/anything
// else that could be pushed into one query.
export async function getCapperComparison(
  userId: string,
  capperAId: string,
  capperBId: string,
  filters: ComparisonFilters
): Promise<{ a: CapperComparisonProfile; b: CapperComparisonProfile }> {
  const viewer = await getViewerScope(userId);
  const [a, b] = await Promise.all([buildProfile(viewer, capperAId, filters), buildProfile(viewer, capperBId, filters)]);
  return { a, b };
}
