// Everything /cappers/[capperId] derives from a capper's pick history, computed by ONE statement
// instead of by fetching every pick of the capper with three relation includes
// (docs/design/dashboard-capper-detail-egress.md PR 4; Q2, Q3, Q7, Q8, Q11).
//
// The statement is composed from the shared blocks in page-aggregate-fragments.ts:
//   totals       the hero record/ROI/net units for `window` (all sports)
//   sportTotals  the same totals for `categoryWindow`, one row per sport (the selected sport is
//                only known once the all-time tab list exists, so every sport comes back - Q3)
//   tiles        decided picks per (window, sport, category) for ALL / `window` / `categoryWindow`
//   firstKeys    each sport's first-appearance key, the stable tie-break of the sport-tab sort
//   recent       the newest 10 picks of every sport plus the newest 10 overall
//   series       the capper's DECIDED picks, narrow (no relations), in canonical order
//   meta         pick count / tracked-since / last-pick over every status
//   stakes       (the page only) the selection's totals per stake size - the record by stake
// and everything else runs the EXISTING JS over that narrow series (Q2, no SQL twins): the current
// streak (Q11), momentum, consistency, best odds range and both units charts (Q7, full fidelity,
// no downsampling). Only the totals involve SQL float math (ordered sums, as /cappers has done
// since #123); ROI / winPct / round2 / labels / the tab sort stay in stats.ts and are applied here
// to raw totals, so each rule keeps one implementation.
//
// No cache (Q8/Q9): `now` is taken per request and used for the SQL windows AND the JS window
// filters. capper-detail-legacy.ts is the frozen JS path this replaces;
// capper-detail-acceptance-test.ts and scripts/t2-harness/capper-detail-parity.ts hold the two equal.
//
// totals, sportTotals, tiles and stakes read the daily scoreboard (scoreboard-fragments.ts: whole Eastern days from
// capper_day_records, the window edges from picks); every other part still reads the capper's picks.
import "server-only";
import { evBadgeData, type EvBadgeData } from "@/lib/ev-badge";
import type { EvBadgeJson } from "@/server/data/page-aggregate-fragments";
import type { PickStatus } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { zeroOddsWinUnitsWon, type WindowTotals } from "@/server/data/capper-list-aggregates";
import { scoreboardCategoryTilesSelect, scoreboardWindowTotalsSelect } from "@/server/data/scoreboard-fragments";
import { scopeKeyPart, scopeTags, type ViewerScope } from "@/server/data/viewer-scope";
import { startOfEasternDay } from "@/lib/dates";
import { MAX_STAKE_UNITS } from "@/lib/stake";
import { cacheKeys } from "@/lib/cache-keys";
import { cachedByTag } from "@/server/data/cached";
import {
  CAPPER_RECENT_LIST_ORDER_BY,
  CAPPER_RECENT_ORDER_BY,
  DECIDED_SERIES_ORDER_BY,
  buildPageBundleQuery,
  capperPickMetaFromBundle,
  capperPickMetaSelect,
  capperRecentListFromRows,
  capperRecentListSelect,
  capperRecentPicksFromRows,
  capperRecentPicksSelect,
  categoryTileRowsFromBundle,
  decidedSeriesSelect,
  narrowSeriesFromRows,
  queryPageBundle,
  sportFirstKeysFromBundle,
  sportFirstKeysSelect,
  type BundlePart,
  type CategoryTileRow,
  type NarrowSeriesPick,
} from "@/server/data/page-aggregate-fragments";
import {
  DEFAULT_CHIP_SET,
  categoryBreakdownFromCounts,
  chipSetForLeague,
  computeBestOddsRange,
  computeConsistency,
  computeMomentum,
  computeUnitsChartData,
  currentStreak,
  filterPicksByGameWindow,
  recordStatsFromTotals,
  round2,
  winPctOf,
  scorecardWindowRange,
  STATS_PAGES_MAX_STALE_SECONDS,
  type CategoryBreakdownItem,
  type MomentumBreakdown,
  type OddsRangeStat,
  type ScorecardWindow,
  type UnitsChartPoint,
} from "@/server/data/stats";

export type CapperDetailParams = {
  window: ScorecardWindow;
  categoryWindow: ScorecardWindow;
  // The raw `?categorySport=` value; resolved against the capper's tabs below.
  categorySport?: string;
};

// The record fields the page renders (both the hero cards and the sport strip).
export type CapperRecordView = { wins: number; losses: number; pushes: number; roi: number; netUnits: number };

// The columns a recent-picks row (plus PickStatusButtons and formatPickLabel) reads.
export type CapperRecentPickView = {
  id: string;
  awayTeam: string;
  homeTeam: string;
  betDetail: string | null;
  betType: string;
  line: number | null;
  odds: number;
  units: number;
  gameTime: Date;
  status: PickStatus;
  // The +EV badge (lib/ev-badge.ts). Set only when the pick shows one, so a badge-less row is exactly what it was
  // (capper-detail-legacy.ts, the parity reference, has no such field).
  ev?: EvBadgeData;
};

// The recent-pick SQL's one "ev" json column -> the badge data.
function recentEv(p: { ev?: EvBadgeJson | null; betType: string; line: number | null }): { ev?: EvBadgeData } {
  const ev = p.ev ? evBadgeData({ ...p.ev, betType: p.betType, line: p.line }) : null;
  return ev ? { ev } : {};
}

// Exactly what the page reads - nothing else is computed, so nothing else has to agree with legacy.
export type CapperDetailView = {
  stats: CapperRecordView; // `window`, all sports
  currentStreak: { type: "WIN" | "LOSS" | "NONE"; count: number }; // all-time
  momentum: MomentumBreakdown;
  allTimeUniversalBreakdown: CategoryBreakdownItem[]; // gates the "record by bet type" section
  universalBreakdown: CategoryBreakdownItem[]; // `window`
  chartData: UnitsChartPoint[]; // `window`, full fidelity
  sportTabs: string[]; // sports with >= 1 all-time tile, most tiles first
  selectedCategorySport: string | undefined;
  activeCategoryBreakdown: CategoryBreakdownItem[]; // selected sport x `categoryWindow`
  activeSportStats: CapperRecordView | null; // null when the selected sport has no pick in `categoryWindow`
  activeSportChartData: UnitsChartPoint[];
  recentPicks: CapperRecentPickView[];
  recentPicksSport: string | null;
  trackedSinceMs: number | null;
  lastPickMs: number | null;
  bestOddsRange: OddsRangeStat | null;
  consistency: { label: "Steady" | "Volatile"; cv: number } | null;
  associatedPickCount: number;
};

export function windowsForCapperDetail(p: Pick<CapperDetailParams, "window" | "categoryWindow">): ScorecardWindow[] {
  return Array.from(new Set<ScorecardWindow>(["ALL", p.window, p.categoryWindow]));
}

// A totals part keeps only the rows of ONE window: the bundle's `w` CTE carries every window any
// part needs, and each part reads only its own.
function onlyWindow(select: Prisma.Sql, window: ScorecardWindow): Prisma.Sql {
  return Prisma.sql`SELECT * FROM (${select}) t WHERE t."window" = ${window}`;
}

// The one statement. Exported so the measurement script runs exactly what production runs.
// `recent` replaces the default recent part (the page's own list - getCapperPageData).
// `extra` adds parts only the page reads (its record per stake size).
export function buildCapperDetailBundleQuery(
  userId: string,
  capperId: string,
  params: CapperDetailParams,
  now: Date,
  recent?: BundlePart,
  extra: BundlePart[] = [],
  viewer?: ViewerScope
) {
  const scope = { userId, viewer, capperId };
  return buildPageBundleQuery({
    windows: { windows: windowsForCapperDetail(params), now },
    parts: [
      { name: "totals", select: onlyWindow(scoreboardWindowTotalsSelect({ userId, viewer, capperIds: [capperId] }), params.window) },
      {
        name: "sportTotals",
        select: onlyWindow(scoreboardWindowTotalsSelect({ userId, viewer, capperIds: [capperId], groupBySport: true }), params.categoryWindow),
      },
      { name: "tiles", select: scoreboardCategoryTilesSelect({ ...scope, groupBySport: true, withUnits: true }) },
      { name: "firstKeys", select: sportFirstKeysSelect(scope) },
      recent ?? { name: "recent", select: capperRecentPicksSelect(scope), orderBy: CAPPER_RECENT_ORDER_BY },
      { name: "series", select: decidedSeriesSelect(scope), orderBy: DECIDED_SERIES_ORDER_BY },
      { name: "meta", select: capperPickMetaSelect(scope) },
      ...extra,
    ],
  });
}

function recordFromTotals(t: WindowTotals | undefined): CapperRecordView {
  const r = recordStatsFromTotals({
    wins: t?.wins ?? 0,
    losses: t?.losses ?? 0,
    pushes: t?.pushes ?? 0,
    // A WIN at odds = 0 makes the JS unitsWon Infinity/NaN; reproduced, not fixed (Q6).
    unitsWon: zeroOddsWinUnitsWon(t?.zeroOddsWinFlags ?? 0) ?? t?.unitsWon ?? 0,
    unitsLost: t?.unitsLost ?? 0,
    unitsRisked: t?.unitsRisked ?? 0,
  });
  return { wins: r.wins, losses: r.losses, pushes: r.pushes, roi: r.roi, netUnits: r.netUnits };
}

// One sport's tiles / record / chart for a window.
function sportSection(
  parts: { series: NarrowSeriesPick[]; tiles: CategoryTileRow[]; sportTotals: WindowTotals[] },
  sport: string,
  window: ScorecardWindow,
  now: Date
) {
  const total = parts.sportTotals.find((t) => t.sport === sport);
  return {
    breakdown: categoryBreakdownFromCounts(
      parts.tiles.filter((t) => t.window === window && t.sport === sport),
      chipSetForLeague(sport)
    ),
    // A row exists only when the sport has >= 1 pick (any status) in the window - the JS path's
    // `activeSportPicksInWindow.length > 0`.
    stats: total ? recordFromTotals(total) : null,
    chartData: computeUnitsChartData(
      filterPicksByGameWindow(
        parts.series.filter((p) => p.sport.name === sport),
        window,
        now
      )
    ),
  };
}

// Pure: bundle rows -> the page's view. `now` must be the instant the bundle's SQL windows used.
export function capperDetailFromBundle(bundle: Record<string, unknown[]>, params: CapperDetailParams, now: Date): CapperDetailView {
  const series = narrowSeriesFromRows(bundle.series ?? []);
  const tiles = categoryTileRowsFromBundle(bundle.tiles ?? []);
  const meta = capperPickMetaFromBundle(bundle.meta ?? []);

  // Sport tabs: every sport in first-appearance order (its first pick of ANY status, canonical
  // order), keep those with >= 1 all-time tile in the sport's chip set, then a stable sort by
  // total tile count desc - so equal totals keep first-appearance order.
  const firstKeys = sportFirstKeysFromBundle(bundle.firstKeys ?? []).sort((a, b) => (a.firstKey < b.firstKey ? -1 : a.firstKey > b.firstKey ? 1 : 0));
  const tabs = firstKeys
    .map(({ sport }) => ({
      sportName: sport,
      breakdown: categoryBreakdownFromCounts(
        tiles.filter((t) => t.window === "ALL" && t.sport === sport),
        chipSetForLeague(sport)
      ),
    }))
    .filter((s) => s.breakdown.length > 0)
    .sort((a, b) => b.breakdown.reduce((sum, item) => sum + item.count, 0) - a.breakdown.reduce((sum, item) => sum + item.count, 0));

  const selectedCategorySport = tabs.find((s) => s.sportName === params.categorySport)?.sportName ?? tabs[0]?.sportName;

  // The record-by-bet-type section: the six markets every sport shares, summed across sports.
  const universal = (window: ScorecardWindow) =>
    categoryBreakdownFromCounts(
      tiles.filter((t) => t.window === window),
      DEFAULT_CHIP_SET
    );

  const active =
    selectedCategorySport === undefined
      ? null
      : sportSection({ series, tiles, sportTotals: (bundle.sportTotals ?? []) as WindowTotals[] }, selectedCategorySport, params.categoryWindow, now);
  const recent = capperRecentPicksFromRows(bundle.recent ?? [], selectedCategorySport);

  return {
    stats: recordFromTotals(((bundle.totals ?? []) as WindowTotals[])[0]),
    currentStreak: currentStreak(series),
    momentum: computeMomentum(series),
    allTimeUniversalBreakdown: universal("ALL"),
    universalBreakdown: universal(params.window),
    chartData: computeUnitsChartData(filterPicksByGameWindow(series, params.window, now)),
    sportTabs: tabs.map((s) => s.sportName),
    selectedCategorySport,
    activeCategoryBreakdown: active?.breakdown ?? [],
    activeSportStats: active?.stats ?? null,
    activeSportChartData: active?.chartData ?? [],
    recentPicks: recent.picks.map((p) => ({
      id: p.id,
      awayTeam: p.awayTeam,
      homeTeam: p.homeTeam,
      betDetail: p.betDetail,
      betType: p.betType,
      line: p.line,
      odds: p.odds,
      units: p.units,
      gameTime: p.gameTime,
      status: p.status,
      ...recentEv(p),
    })),
    recentPicksSport: recent.scopedSport,
    trackedSinceMs: meta.trackedSinceMs,
    lastPickMs: meta.lastPickMs,
    bestOddsRange: computeBestOddsRange(series),
    consistency: computeConsistency(series),
    associatedPickCount: meta.count,
  };
}

// `now` is a parameter only so the parity harness can pin it; the page passes nothing.
export async function getCapperDetailData(
  userId: string,
  capperId: string,
  params: CapperDetailParams,
  now: Date = new Date()
): Promise<CapperDetailView> {
  const bundle = await queryPageBundle(buildCapperDetailBundleQuery(userId, capperId, params, now));
  return capperDetailFromBundle(bundle, params, now);
}

// ---------------------------------------------------------------------------
// The page: ONE sport + time selection drives the summary, chart, tiles and recent picks.
// ---------------------------------------------------------------------------

export const CAPPER_RECENT_PAGE_SIZE = 10;
const CAPPER_RECENT_MAX = 500;

export type CapperPageParams = {
  // The raw `?sport=` value; undefined (or a sport the capper has no pick in) is All Sports.
  sport?: string;
  window: ScorecardWindow;
  recentLimit: number;
};

export type CapperPageView = {
  // All sports, all time - never scoped by the selection.
  currentStreak: CapperDetailView["currentStreak"];
  momentum: MomentumBreakdown;
  trackedSinceMs: number | null;
  lastPickMs: number | null;
  associatedPickCount: number;
  pendingPickCount: number;
  // Every sport the capper has a pick in (any status), A-Z.
  sports: string[];
  selectedSport: string | null; // null = All Sports
  // The selection:
  summary: CapperRecordView;
  chartData: UnitsChartPoint[];
  tiles: CategoryBreakdownItem[]; // All Sports: the core six; a sport: its own chip set
  bestMarkets: BestMarkets | null; // picked from `tiles` (bestMarketsOf); null when there are none
  recentPicks: (CapperRecentPickView & { sport: string })[];
  hasMoreRecent: boolean;
  // The selection's record per stake size ("1U", "2U", ... as each pick was staked, then MAX plays).
  stakes: StakeRecordView[];
};

// One stake size's record: every decided pick of the selection staked at `stake` units (2dp), or,
// when `max`, every decided pick the capper called a MAX play (Pick.maxStake), whatever its units.
export type StakeRecordView = CapperRecordView & { stake: number; max: boolean; label: string; graded: number; winPct: number };

// "1U", "2.5U", or "MAX".
export function stakeLabel(stake: number, max = false): string {
  return max ? "MAX" : String(round2(stake)) + "U";
}

// The stake rows of the page's window, decided picks only (a stake with only pending picks has
// no record yet), smallest stake first and MAX last.
export function stakeRecordsFromRows(rows: WindowTotals[]): StakeRecordView[] {
  return rows
    .filter((t) => (typeof t.stake === "number" || t.stake === null) && t.wins + t.losses + t.pushes > 0)
    .map((t) => {
      const max = t.stake === null;
      const stake = max ? MAX_STAKE_UNITS : (t.stake as number);
      return { ...recordFromTotals(t), stake, max, label: stakeLabel(stake, max), graded: t.wins + t.losses + t.pushes, winPct: winPctOf(t.wins, t.losses) };
    })
    .sort((a, b) => Number(a.max) - Number(b.max) || a.stake - b.stake);
}

// The recent list's game-time range for a window. Unlike the record windows it has no gradedAt
// gate and runs to the end of the Eastern day rather than to `now`, so tonight's ungraded picks
// are listed under Today / Last N days. YESTERDAY is the same day the record uses.
export function capperRecentPicksRange(window: ScorecardWindow, now: Date): { start: Date; end: Date } | null {
  const range = scorecardWindowRange(window, now);
  if (!range || window === "YESTERDAY") return range;
  return { start: range.start, end: startOfEasternDay(new Date(startOfEasternDay(now).getTime() + 36 * 3600000)) };
}

export function clampRecentLimit(raw: number): number {
  return Number.isFinite(raw) ? Math.min(Math.max(Math.floor(raw), CAPPER_RECENT_PAGE_SIZE), CAPPER_RECENT_MAX) : CAPPER_RECENT_PAGE_SIZE;
}

// A market-breakdown tile plus its net units (2dp, the figure the banner prints).
export type MarketStat = CategoryBreakdownItem & { netUnits: number };

// The banner's two picks from the tiles. `highestWinPct` is null only when no tile has a win or a
// loss (pushes only); it may be the same market as `mostProfitable`.
export type BestMarkets = { mostProfitable: MarketStat; highestWinPct: MarketStat | null };

// The first tile nothing later beats: `order` lists what to compare, most important first, so a
// full tie keeps the tiles' own (chip set) order.
function topMarket(tiles: MarketStat[], order: ((t: MarketStat) => number)[]): MarketStat | null {
  const beats = (a: MarketStat, b: MarketStat) => {
    for (const value of order) if (value(a) !== value(b)) return value(a) > value(b);
    return false;
  };
  return tiles.reduce<MarketStat | null>((best, t) => (best === null || beats(t, best) ? t : best), null);
}

// The tiles' most profitable market (plain net units) and their highest win % (wins / (wins +
// losses), so a tile with pushes only has none). No sample adjustment and no minimum sample: any
// graded tile can win either, and the banner prints its real record next to it. Ties - most
// profitable: higher win %, then more graded picks; highest win %: more graded picks, then more
// units; then the tiles' own order. `rows` are the tiles' own SQL rows (same window and sport).
export function bestMarketsOf(
  tiles: CategoryBreakdownItem[],
  rows: Pick<CategoryTileRow, "category" | "unitsWon" | "unitsLost">[]
): BestMarkets | null {
  const netUnits = new Map<string, number>();
  for (const r of rows) netUnits.set(r.category, (netUnits.get(r.category) ?? 0) + (r.unitsWon ?? 0) - (r.unitsLost ?? 0));
  const markets = tiles.map((t) => ({ ...t, netUnits: round2(netUnits.get(t.key) ?? 0) }));
  const units = (t: MarketStat) => t.netUnits;
  const winPct = (t: MarketStat) => t.winPct;
  const graded = (t: MarketStat) => t.count;
  const mostProfitable = topMarket(markets, [units, winPct, graded]);
  if (mostProfitable === null) return null;
  return {
    mostProfitable,
    highestWinPct: topMarket(
      markets.filter((t) => t.wins + t.losses > 0),
      [winPct, graded, units]
    ),
  };
}

// The banner's market stats: one "Best market" when the same market wins both (or nothing has a
// win %), else the two side by side. `lead` is the figure the stat is about.
export type BestMarketStat = { label: "Best market" | "Most profitable" | "Highest win %"; lead: "units" | "winPct"; market: MarketStat };
export function bestMarketStats(best: BestMarkets): BestMarketStat[] {
  const { mostProfitable, highestWinPct } = best;
  if (highestWinPct === null || highestWinPct.key === mostProfitable.key) return [{ label: "Best market", lead: "units", market: mostProfitable }];
  return [
    { label: "Most profitable", lead: "units", market: mostProfitable },
    { label: "Highest win %", lead: "winPct", market: highestWinPct },
  ];
}

// Pure: the same bundle (with the page's recent part) -> what the page renders.
export function capperPageFromBundle(bundle: Record<string, unknown[]>, params: CapperPageParams, now: Date): CapperPageView {
  const sports = sportFirstKeysFromBundle(bundle.firstKeys ?? [])
    .map((k) => k.sport)
    .sort((a, b) => a.localeCompare(b));
  const selectedSport = params.sport !== undefined && sports.includes(params.sport) ? params.sport : null;
  const detail = capperDetailFromBundle(bundle, { window: params.window, categoryWindow: params.window }, now);
  const tileRows = categoryTileRowsFromBundle(bundle.tiles ?? []);
  const section =
    selectedSport === null
      ? null
      : sportSection(
          {
            series: narrowSeriesFromRows(bundle.series ?? []),
            tiles: tileRows,
            sportTotals: (bundle.sportTotals ?? []) as WindowTotals[],
          },
          selectedSport,
          params.window,
          now
        );
  const recent = capperRecentListFromRows(bundle.recent ?? []);
  const tiles = section ? section.breakdown : detail.universalBreakdown;
  return {
    currentStreak: detail.currentStreak,
    momentum: detail.momentum,
    trackedSinceMs: detail.trackedSinceMs,
    lastPickMs: detail.lastPickMs,
    associatedPickCount: detail.associatedPickCount,
    pendingPickCount: capperPickMetaFromBundle(bundle.meta ?? []).pending,
    sports,
    selectedSport,
    summary: section ? (section.stats ?? recordFromTotals(undefined)) : detail.stats,
    chartData: section ? section.chartData : detail.chartData,
    tiles,
    bestMarkets: bestMarketsOf(
      tiles,
      tileRows.filter((t) => t.window === params.window && (selectedSport === null || t.sport === selectedSport))
    ),
    recentPicks: recent.slice(0, params.recentLimit).map(({ ev: _ev, ...p }) => ({ ...p, ...recentEv({ ...p, ev: _ev }) })),
    hasMoreRecent: recent.length > params.recentLimit,
    stakes: stakeRecordsFromRows((bundle.stakes ?? []) as WindowTotals[]),
  };
}

// A `?sport=` the capper has no pick in comes back as selectedSport null with an EMPTY recent list
// (the SQL filtered on it); the page redirects to All Sports rather than render that.
//
// Cached per (user, capper, sport, window, recent limit) in the shared Data
// Cache for CAPPER_PAGE_CACHE_TTL_SECONDS, tagged with the user's dashboard tag
// - every mutation of that user's picks or cappers already revalidates it
// (docs/cache-invalidation-contract.md). The cached value is the statement's
// own jsonb bundle plus the instant it was built for: the mapping below is
// relative to `now` (windows, "recent"), so a cached bundle is always mapped
// with the SAME instant its query used, never a later one. A caller that pins
// `now` (the acceptance tests) is not cached.
const CAPPER_PAGE_CACHE_TTL_SECONDS = 60;

export function capperPageCacheParams(params: CapperPageParams): string {
  return JSON.stringify([params.sport ?? "", params.window, params.recentLimit]);
}

// `viewer`: a private client under live reads (viewer-scope.ts) also reads the source's picks, so a source capper's
// page works for them, from their window; its entry gets its own key and the source's tag too.
export async function getCapperPageData(userId: string, capperId: string, params: CapperPageParams, now?: Date, viewer?: ViewerScope): Promise<CapperPageView> {
  const load = async () => {
    const at = now ?? new Date();
    return { bundle: await queryCapperPageBundle(userId, capperId, params, at, viewer), nowMs: at.getTime() };
  };
  const { bundle, nowMs } = now
    ? await load()
    : await cachedByTag(
        cacheKeys.capperPage(userId, capperId, capperPageCacheParams(params) + (viewer ? scopeKeyPart(viewer) : "")),
        CAPPER_PAGE_CACHE_TTL_SECONDS,
        load,
        // The user's own edits clear it; background changes are picked up by the TTL's background rebuild.
        viewer?.shared ? scopeTags(viewer, cacheKeys.statsPages) : [cacheKeys.statsPages(userId)],
        { maxStaleSeconds: STATS_PAGES_MAX_STALE_SECONDS }
      );
  return capperPageFromBundle(bundle, params, new Date(nowMs));
}

function queryCapperPageBundle(userId: string, capperId: string, params: CapperPageParams, now: Date, viewer?: ViewerScope): Promise<Record<string, unknown[]>> {
  const recent: BundlePart = {
    name: "recent",
    select: capperRecentListSelect({
      userId,
      viewer,
      capperId,
      sport: params.sport,
      range: capperRecentPicksRange(params.window, now),
      limit: params.recentLimit + 1,
    }),
    orderBy: CAPPER_RECENT_LIST_ORDER_BY,
  };
  // The record per stake size for the selection: a handful of rows (one per stake size the capper
  // has used), totalled in Postgres. A sport scope leaves MLPs out, as the sport's own record does.
  const stakes: BundlePart = {
    name: "stakes",
    select: onlyWindow(scoreboardWindowTotalsSelect({ userId, viewer, capperIds: [capperId], sportName: params.sport, groupByStake: true }), params.window),
  };
  const query = buildCapperDetailBundleQuery(userId, capperId, { window: params.window, categoryWindow: params.window }, now, recent, [stakes], viewer);
  return queryPageBundle(query);
}
