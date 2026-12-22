// Shared building blocks for the /dashboard and /cappers/[capperId] egress
// reductions - docs/design/dashboard-capper-detail-egress.md §3-§4 (PR "shared
// building blocks"). NOTHING IN THIS FILE IS WIRED TO A PAGE YET: no caller reads
// these outside tests and the parity harness, so no displayed number can change.
//
// Shape (design doc §3.0): every block is an exported `Prisma.Sql` SELECT builder
// (no WITH of its own at the top level a page has to know about) plus a row mapper.
// A page composes the blocks it needs as CTEs of ONE statement (buildPageBundleQuery
// -> one jsonb) because the per-instance connection pool is small (connection_limit
// on DATABASE_URL), so statements queue and one statement per block would just
// re-create today's round-trip count. Every fragment
// returns raw totals/rows only; ROI, winPct, round2, labels and the sort stay in
// stats.ts, applied by the mappers here calling the same functions the JS path uses.
//
// Blocks:
//   3.a  windowTotalsSelect        (capper-list-aggregates.ts; groupBySport added)
//   3.b  categoryTilesSelect + sportFirstKeysSelect, finalizer categoryBreakdownFromCounts (stats.ts)
//   3.c  unitsSeriesSelect         dashboard running sum + downsample, chartPointsFromSeriesRows
//   3.d  dashboardRecentPicksSelect / capperRecentPicksSelect + mappers
//   3.e  pendingCountsSelect
//   4.1  decidedSeriesSelect       the narrow raw series fed to the existing JS functions
//
// Ordering everywhere is the canonical (gameTime, createdAt, id COLLATE "C")
// tie-break (ORDER / ORDER_DESC), the same total order the JS sorts in pick-order.ts use.
import "server-only";
import { Prisma } from "@prisma/client";
import type { PickStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { formatEastern } from "@/lib/dates";
import { formatPickLabel } from "@/lib/bet-line";
import type { EvBadgeColumns } from "@/lib/ev-badge";
import {
  IN_WINDOW,
  ORDER,
  ORDER_DESC,
  WIN_UNITS,
  windowsCte,
  zeroOddsWinUnitsWon,
} from "@/server/data/capper-list-aggregates";
import { UNITS_CHART_MAX_POINTS, downsampleUnitsChart } from "@/server/data/units-chart-downsample";
import { capperNameSql, capperScopeSql, pickScopeSql, scopeOf, type ViewerScope } from "@/server/data/viewer-scope";
import { betTypeLabel, chipSetsBySport, DEFAULT_CHIP_SET, round2, type ScorecardWindow, type SeriesPick, type UnitsChartPoint } from "@/server/data/stats";

// ---------------------------------------------------------------------------
// Bundle composition
// ---------------------------------------------------------------------------

export type BundlePart = {
  // A plain identifier: it becomes a CTE name and the key in the returned object.
  name: string;
  // The fragment's SELECT (any of the *Select builders below).
  select: Prisma.Sql;
  // Bare column names of the part's rows ("idx", `"gameTime", "createdAt", id COLLATE "C"`)
  // to order the returned array by. jsonb_agg's order is otherwise the CTE's arrival
  // order, which the planner does not promise to preserve.
  orderBy?: Prisma.Sql;
  // A CTE other parts read, left out of the returned object (so it is never serialized to the app).
  hidden?: boolean;
};

// ONE statement: WITH [windows], part1 AS (...), part2 AS (...) SELECT jsonb_build_object(
// 'part1', [...rows], 'part2', [...rows]). `windows` is required by any part that reads
// the `w` CTE (windowTotalsSelect, categoryTilesSelect).
export function buildPageBundleQuery(opts: {
  windows?: { windows: ScorecardWindow[]; now: Date };
  parts: BundlePart[];
}): Prisma.Sql {
  for (const p of opts.parts) {
    if (!/^[a-z][a-zA-Z0-9_]*$/.test(p.name)) throw new Error(`bundle part name must be a plain identifier: ${p.name}`);
  }
  const ctes: Prisma.Sql[] = [];
  if (opts.windows) ctes.push(windowsCte(opts.windows.windows, opts.windows.now));
  for (const p of opts.parts) ctes.push(Prisma.sql`${Prisma.raw(p.name)} AS (${p.select})`);
  const outs = opts.parts.filter((p) => !p.hidden).map((p) => {
    const n = Prisma.raw(p.name);
    const order = p.orderBy ? Prisma.sql` ORDER BY ${p.orderBy}` : Prisma.empty;
    return Prisma.sql`${p.name}::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row)${order}) FROM ${n} bundle_row), '[]'::jsonb)`;
  });
  return Prisma.sql`
    WITH ${Prisma.join(ctes, ", ")}
    SELECT jsonb_build_object(${Prisma.join(outs, ", ")}) AS out
  `;
}

// Runs a bundle and returns { partName: rows[] }. Every value is what
// `to_jsonb(row)` produced: numbers as JS numbers (bigint epoch-ms included), so the
// mappers below accept `number | bigint` and Number() them, which also lets them take
// the rows a plain $queryRaw of a single fragment returns.
export async function queryPageBundle(query: Prisma.Sql): Promise<Record<string, unknown[]>> {
  const rows = await prisma.$queryRaw<{ out: Record<string, unknown[]> }[]>(query);
  return rows[0]?.out ?? {};
}

// ---------------------------------------------------------------------------
// SQL round-half-up (design doc §3.c, §8 micro-test 2)
// ---------------------------------------------------------------------------

// JS's round2 is Math.round(x * 100) / 100, and Math.round breaks ties toward +Infinity.
// Postgres round(float8) is half-to-even and round(numeric) is half-away-from-zero, so
// neither may appear. y - floor(y) is exact in IEEE, so `>= 0.5` picks ceil on exactly
// the ties (and above) and floor below. Used ONLY to decide bucket extrema and ties in
// the downsample; the value emitted is the unrounded running sum and JS applies round2.
// `x` is repeated in the text, so pass a plain column/parameter, not a costly expression.
export function round2HalfUpSql(x: Prisma.Sql): Prisma.Sql {
  const y = Prisma.sql`(${x} * 100::float8)`;
  return Prisma.sql`((CASE WHEN ${y} - floor(${y}) >= 0.5::float8 THEN ceil(${y}) ELSE floor(${y}) END) / 100::float8)`;
}

// ---------------------------------------------------------------------------
// 3.b Category tiles
// ---------------------------------------------------------------------------

export type CategoryTileRow = {
  window: ScorecardWindow;
  sport?: string; // only when groupBySport
  category: string;
  wins: number;
  losses: number;
  pushes: number;
  // Only with `withUnits` (the capper page's best-market ranking): net units = unitsWon - unitsLost.
  unitsWon?: number;
  unitsLost?: number;
};

// `p.category` is in its own sport's chip set (chipSetForLeague, as SQL): a CASE on the
// sport name picking that sport's keys, DEFAULT_CHIP_SET for any other sport. Needs the
// `s` (sports) join. Keeps the rows a sport's tiles would drop in JS from ever leaving
// the database (a category no tile of that sport shows - e.g. a legacy blended prop).
export function tileSetFilter(): Prisma.Sql {
  const whens = Object.entries(chipSetsBySport()).map(([sport, keys]) => Prisma.sql`WHEN ${sport} THEN ${[...keys]}::text[]`);
  return Prisma.sql`p.category = ANY(CASE upper(s.name) ${Prisma.join(whens, " ")} ELSE ${DEFAULT_CHIP_SET}::text[] END)`;
}

// Decided picks with a stored category, grouped per (window [, sport], category). Reads
// the `w` CTE (windowsCte). The STORED Pick.category only - never runtime pickCategory().
// `chipSet` pushes the dashboard's DEFAULT_CHIP_SET down (passed in from the JS constant
// so the keys live in one place); the capper page omits it because chip sets vary per
// sport - with groupBySport it filters per sport in SQL instead (tileSetFilter), the same
// keys chipSetForLeague then applies in JS. Counts only, unless `withUnits` asks for the two unit
// sums as well (the capper page; a WIN at odds = 0 adds nothing, as WIN_UNITS is NULL there).
export function categoryTilesSelect(scope: {
  userId: string;
  viewer?: ViewerScope;
  capperId?: string;
  groupBySport?: boolean;
  chipSet?: string[];
  withUnits?: boolean;
}): Prisma.Sql {
  const units = scope.withUnits
    ? Prisma.sql`,
      COALESCE(sum(${WIN_UNITS}) FILTER (WHERE p.status = 'WIN'), 0)::float8 AS "unitsWon",
      COALESCE(sum(p.units) FILTER (WHERE p.status = 'LOSS'), 0)::float8 AS "unitsLost"`
    : Prisma.empty;
  const sportSelect = scope.groupBySport ? Prisma.sql`s.name AS "sport",` : Prisma.empty;
  const sportJoin = scope.groupBySport ? Prisma.sql`JOIN sports s ON s.id = p."sportId"` : Prisma.empty;
  const capper = scope.capperId ? Prisma.sql`AND p."capperId" = ${scope.capperId}` : Prisma.empty;
  const chips = scope.chipSet
    ? Prisma.sql`AND p.category = ANY(${scope.chipSet}::text[])`
    : scope.groupBySport
      ? Prisma.sql`AND ${tileSetFilter()}`
      : Prisma.empty;
  const groupCols = [Prisma.sql`w.win`, scope.groupBySport ? Prisma.sql`s.name` : null, Prisma.sql`p.category`].filter(
    (c): c is Prisma.Sql => c !== null
  );
  return Prisma.sql`
    SELECT
      w.win AS "window",
      ${sportSelect}
      p.category AS "category",
      (count(*) FILTER (WHERE p.status = 'WIN'))::int AS "wins",
      (count(*) FILTER (WHERE p.status = 'LOSS'))::int AS "losses",
      (count(*) FILTER (WHERE p.status = 'PUSH'))::int AS "pushes"${units}
    FROM picks p
    JOIN w ON ${IN_WINDOW}
    ${sportJoin}
    WHERE ${pickScopeSql(scopeOf(scope))} ${capper}
      AND p.status IN ('WIN', 'LOSS', 'PUSH')
      AND p.category IS NOT NULL
      ${chips}
    GROUP BY ${Prisma.join(groupCols)}
  `;
}

export function categoryTileRowsFromBundle(rows: unknown[]): CategoryTileRow[] {
  return (rows as Record<string, unknown>[]).map((r) => ({
    window: r.window as ScorecardWindow,
    ...(r.sport !== undefined ? { sport: r.sport as string } : {}),
    category: r.category as string,
    wins: Number(r.wins),
    losses: Number(r.losses),
    pushes: Number(r.pushes),
    ...(r.unitsWon !== undefined ? { unitsWon: Number(r.unitsWon), unitsLost: Number(r.unitsLost) } : {}),
  }));
}

// Sortable (gameTime, createdAt, id) key: three fixed-width digit fields then the id,
// compared bytewise (COLLATE "C") so SQL's min() and JS's `<` agree - the same
// construction as KEY in capper-list-aggregates.ts with gameTime prepended.
export const CHRONO_KEY = Prisma.sql`(lpad(round(extract(epoch FROM p."gameTime") * 1000)::bigint::text, 15, '0') || lpad(round(extract(epoch FROM p."createdAt") * 1000)::bigint::text, 15, '0') || p.id) COLLATE "C"`;

// The JS twin of CHRONO_KEY, for tests and for any mapper that must compare keys.
export function chronoKeyOf(p: { gameTime: Date; createdAt: Date; id: string }): string {
  return String(p.gameTime.getTime()).padStart(15, "0") + String(p.createdAt.getTime()).padStart(15, "0") + p.id;
}

export type SportFirstKeyRow = { sport: string; firstKey: string };

// Per sport, the smallest (gameTime, createdAt, id) key over ALL of the capper's picks
// (every status, whole history). The capper page's sport tabs sort by total tile count
// desc with a stable sort, so ties keep first-appearance order over `picks` - i.e. this
// key. A separate fragment (not a column of the tile rows) because the tile rows are
// decided-only and window-filtered while first appearance is not (design doc §3.b).
export function sportFirstKeysSelect(scope: { userId: string; viewer?: ViewerScope; capperId: string }): Prisma.Sql {
  return Prisma.sql`
    SELECT s.name AS "sport", min(${CHRONO_KEY}) AS "firstKey"
    FROM picks p
    JOIN sports s ON s.id = p."sportId"
    WHERE ${pickScopeSql(scopeOf(scope))} AND p."capperId" = ${scope.capperId} AND p."betType" <> 'MLP' -- an MLP is in no league tab
    GROUP BY s.name
  `;
}

export function sportFirstKeysFromBundle(rows: unknown[]): SportFirstKeyRow[] {
  return (rows as Record<string, unknown>[]).map((r) => ({ sport: r.sport as string, firstKey: r.firstKey as string }));
}

// ---------------------------------------------------------------------------
// 3.c Dashboard units series: running sum + extrema-preserving downsample, in SQL
// ---------------------------------------------------------------------------

// Number of interior buckets - derived from the JS constant, never restated.
const DOWNSAMPLE_BUCKETS = Math.floor((UNITS_CHART_MAX_POINTS - 2) / 2);

export type UnitsSeriesRow = {
  idx: number; // 0-based position in the FULL settled series (index-bucketing needs it; the mapper drops it)
  t: number | bigint; // gameTime, epoch ms
  run: number; // UNROUNDED running sum through this row - JS applies round2
  flags: number; // running bit_or of zero-odds-WIN kinds (see zeroOddsWinUnitsWon); 0 in every real dataset
};

// The settled (WIN/LOSS/PUSH) picks of a user [or one capper] as the dashboard's chart
// series, already downsampled exactly as downsampleUnitsChart(computeUnitsChartData(...))
// would: identity for n <= UNITS_CHART_MAX_POINTS, otherwise the first point, the
// lowest and highest of each of 999 index buckets (first index wins ties), the last
// point. Bit-exactness with the JS path rests on:
//   - the running sum being the JS `running +=/-=` sequence: ROWS-framed window sum in
//     the canonical order; a LOSS adds (0 - units) (x - u == x + (0 - u) in IEEE, and
//     the 0 keeps a zero-units loss at +0 like JS); PUSH adds 0; WIN adds WIN_UNITS;
//   - bucket bounds computed with the same float64 operations (n-2)/999, b*bs, (b+1)*bs;
//   - comparisons done on round2 values via round2HalfUpSql (JS compares round2 values).
// Zero-odds: float8 division by zero errors in Postgres and JS's Infinity/NaN poison can't
// be summed, so a WIN at odds = 0 adds 0 and sets a RUNNING flag instead (chartPointsFromSeriesRows
// substitutes JS's poison from the first flagged row on). If ANY row in scope is flagged the
// SQL downsample is skipped and the full series comes back, for JS downsampleUnitsChart.
// Unreachable while odds = 0 rows number zero (both creators reject them); Q6 decided no CHECK.
export function unitsSeriesSelect(scope: { userId: string; viewer?: ViewerScope; capperId?: string }): Prisma.Sql {
  const capper = scope.capperId ? Prisma.sql`AND p."capperId" = ${scope.capperId}` : Prisma.empty;
  return Prisma.sql`
    -- s is read once (by c), so it is inlined; only c, which three CTEs read, is materialized.
    WITH s AS (
      SELECT
        (row_number() OVER o - 1)::int AS idx,
        round(extract(epoch FROM p."gameTime") * 1000)::bigint AS t,
        sum(CASE WHEN p.status = 'WIN' THEN COALESCE(${WIN_UNITS}, 0::float8)
                 WHEN p.status = 'LOSS' THEN 0::float8 - p.units
                 ELSE 0::float8 END) OVER o AS run,
        COALESCE(bit_or(CASE WHEN p.status = 'WIN' AND p.odds = 0
                             THEN (CASE WHEN p.units > 0 THEN 1 WHEN p.units < 0 THEN 2 ELSE 4 END)
                             ELSE 0 END) OVER o, 0)::int AS flags
      FROM picks p
      WHERE ${pickScopeSql(scopeOf(scope))} ${capper} AND p.status IN ('WIN', 'LOSS', 'PUSH')
      WINDOW o AS (ORDER BY ${ORDER} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
    ),
    c AS MATERIALIZED (
      SELECT s.idx, s.t, s.run, s.flags,
             ${round2HalfUpSql(Prisma.sql`s.run`)} AS cum,
             count(*) OVER () AS n,
             bool_or(s.flags <> 0) OVER () AS anyflag
      FROM s
    ),
    bk AS (
      SELECT COALESCE(max(n) > ${UNITS_CHART_MAX_POINTS}::int AND NOT bool_or(anyflag), false) AS "on",
             max(n)::int AS n,
             ((max(n) - 2)::float8 / ${DOWNSAMPLE_BUCKETS}::float8) AS bs
      FROM c
    ),
    -- Each interior row's bucket. Candidates b0-1..b0+1 around the analytic bucket, then the
    -- EXACT float64 bounds decide membership, so a row JS's floor() arithmetic puts in no
    -- bucket (or one) is treated identically here.
    asg AS (
      SELECT c.idx, c.cum, x.b
      FROM c CROSS JOIN bk
      CROSS JOIN LATERAL (
        SELECT g AS b
        FROM generate_series(
          GREATEST(floor((c.idx - 1)::float8 / bk.bs)::int - 1, 0),
          LEAST(floor((c.idx - 1)::float8 / bk.bs)::int + 1, ${DOWNSAMPLE_BUCKETS}::int - 1)
        ) g
        WHERE c.idx >= 1 + floor(g::float8 * bk.bs)::int
          AND c.idx < 1 + floor((g + 1)::float8 * bk.bs)::int
      ) x
      WHERE bk."on" AND c.idx >= 1 AND c.idx <= bk.n - 2
    ),
    ext AS (SELECT b, min(cum) AS mn, max(cum) AS mx FROM asg GROUP BY b),
    sel AS (
      SELECT min(a.idx) FILTER (WHERE a.cum = e.mn) AS lo_i,
             min(a.idx) FILTER (WHERE a.cum = e.mx) AS hi_i
      FROM asg a JOIN ext e ON e.b = a.b
      GROUP BY a.b
    ),
    keep AS (
      SELECT 0 AS idx FROM bk WHERE bk."on"
      UNION SELECT bk.n - 1 FROM bk WHERE bk."on"
      UNION SELECT lo_i FROM sel
      UNION SELECT hi_i FROM sel
    )
    SELECT c.idx AS "idx", c.t AS "t", c.run AS "run", c.flags AS "flags"
    FROM c CROSS JOIN bk
    WHERE NOT bk."on" OR c.idx IN (SELECT idx FROM keep)
    ORDER BY c.idx
  `;
}

export const UNITS_SERIES_ORDER_BY = Prisma.sql`idx`;

// SQL rows -> the dashboard's chart points, using the JS the legacy path uses: the date
// label from formatEastern, round2 from stats.ts. Rows past a flagged zero-odds WIN carry
// JS's Infinity/NaN, as the totals adapter does. When the database did not downsample
// (flagged scope; n <= max is already the identity) the existing downsampleUnitsChart
// runs here, so the result always equals downsampleUnitsChart(computeUnitsChartData(picks)).
export function chartPointsFromSeriesRows(rows: UnitsSeriesRow[]): UnitsChartPoint[] {
  const points = rows.map((r) => {
    const poison = r.flags === 0 ? null : zeroOddsWinUnitsWon(r.flags);
    return {
      date: formatEastern(new Date(Number(r.t)), { month: "short", day: "numeric" }),
      cumulativeUnits: round2(poison ?? r.run),
    };
  });
  return downsampleUnitsChart(points);
}

function unitsSeriesRowsFromBundle(rows: unknown[]): UnitsSeriesRow[] {
  return (rows as Record<string, unknown>[]).map((r) => ({
    idx: Number(r.idx),
    t: Number(r.t),
    run: Number(r.run),
    flags: Number(r.flags),
  }));
}
export { unitsSeriesRowsFromBundle };

// Standalone execution (tests, the parity harness). Pages will use the bundle instead.
export async function queryUnitsSeries(scope: { userId: string; viewer?: ViewerScope; capperId?: string }): Promise<UnitsSeriesRow[]> {
  const rows = await prisma.$queryRaw<UnitsSeriesRow[]>(unitsSeriesSelect(scope));
  return rows.map((r) => ({ idx: Number(r.idx), t: Number(r.t), run: r.run, flags: Number(r.flags) }));
}

// ---------------------------------------------------------------------------
// 3.d Recent N picks
// ---------------------------------------------------------------------------

export const DASHBOARD_RECENT_PICKS = 10;
export const CAPPER_RECENT_PICKS = 10;

export type DashboardRecentRow = {
  rn: number;
  id: string;
  awayTeam: string;
  homeTeam: string;
  betDetail: string | null;
  betType: string;
  line: number | null;
  status: PickStatus;
  units: number;
  capperName: string;
};

// Newest `limit` picks (any status), no relations besides the capper's name: exactly the
// columns formatPickLabel plus the dashboard row read.
export function dashboardRecentPicksSelect(scope: { userId: string; viewer?: ViewerScope; limit?: number }): Prisma.Sql {
  return Prisma.sql`
    SELECT row_number() OVER (ORDER BY ${ORDER_DESC})::int AS "rn",
           p.id AS "id", p."awayTeam" AS "awayTeam", p."homeTeam" AS "homeTeam",
           p."betDetail" AS "betDetail", p."betType"::text AS "betType", p.line AS "line",
           p.status::text AS "status", p.units AS "units", ${scopeOf(scope).shared ? capperNameSql(scopeOf(scope), "c") : Prisma.sql`c.name`} AS "capperName"
    FROM picks p
    JOIN cappers c ON c.id = p."capperId"
    WHERE ${pickScopeSql(scopeOf(scope))}
    ORDER BY ${ORDER_DESC}
    LIMIT ${scope.limit ?? DASHBOARD_RECENT_PICKS}::int
  `;
}
export const DASHBOARD_RECENT_ORDER_BY = Prisma.sql`"rn"`;

// Flattened to what computeDashboardSummary's recentPicks has always carried.
export function dashboardRecentPicksFromRows(rows: unknown[]) {
  return (rows as DashboardRecentRow[]).map((r) => ({
    id: r.id,
    awayTeam: r.awayTeam,
    homeTeam: r.homeTeam,
    label: formatPickLabel(r.betDetail, r.betType, r.line) ?? betTypeLabel(r.betType),
    capperName: r.capperName,
    status: r.status,
    units: Number(r.units),
  }));
}

export type CapperRecentRow = {
  rs: number; // rank within the pick's sport, newest first
  ra: number; // rank over all the capper's picks, newest first
  id: string;
  awayTeam: string;
  homeTeam: string;
  betDetail: string | null;
  betType: string;
  line: number | null;
  odds: number;
  units: number;
  gameTime: number | bigint; // epoch ms
  status: PickStatus;
  sport: string;
  // The +EV badge's columns (lib/ev-badge.ts), as one small JSON object - only for a badge state, null otherwise.
  ev: EvBadgeJson | null;
};

// The +EV badge columns for one recent pick, as ONE json column that is NULL unless the pick shows a badge (positive /
// confirmed / flipped), so a list of mostly badge-less picks pays 4 bytes a row. evCheckedAt as epoch ms (a json
// timestamp would carry no zone).
export type EvBadgeJson = Omit<EvBadgeColumns, "evCheckedAt"> & { evCheckedAt: number | null };
const EV_BADGE_SQL = Prisma.sql`CASE WHEN p."evStatus" IN ('positive', 'confirmed', 'flipped') THEN json_build_object(
               'evStatus', p."evStatus", 'evImportPct', p."evImportPct", 'evCurrentPct', p."evCurrentPct",
               'evFairProb', p."evFairProb", 'evSource', p."evSource",
               'evCheckedAt', round(extract(epoch FROM p."evCheckedAt") * 1000),
               'evSharpLine', p."evSharpLine", 'evSharpOdds', p."evSharpOdds") END AS "ev"`;

// Which sport is selected is only known once the all-time tab list exists (design doc Q3),
// so the statement returns the newest `perSport` picks of EVERY sport the capper has plus
// the overall newest `overall` (the no-tab fallback); JS picks the right list. All statuses.
export function capperRecentPicksSelect(scope: {
  userId: string;
  viewer?: ViewerScope;
  capperId: string;
  perSport?: number;
  overall?: number;
}): Prisma.Sql {
  const perSport = scope.perSport ?? CAPPER_RECENT_PICKS;
  const overall = scope.overall ?? CAPPER_RECENT_PICKS;
  return Prisma.sql`
    SELECT * FROM (
      SELECT row_number() OVER (PARTITION BY s.name ORDER BY ${ORDER_DESC})::int AS "rs",
             row_number() OVER (ORDER BY ${ORDER_DESC})::int AS "ra",
             p.id AS "id", p."awayTeam" AS "awayTeam", p."homeTeam" AS "homeTeam",
             p."betDetail" AS "betDetail", p."betType"::text AS "betType", p.line AS "line",
             p.odds AS "odds", p.units AS "units",
             round(extract(epoch FROM p."gameTime") * 1000)::bigint AS "gameTime",
             p.status::text AS "status", s.name AS "sport",
             ${EV_BADGE_SQL}
      FROM picks p
      JOIN sports s ON s.id = p."sportId"
      WHERE ${pickScopeSql(scopeOf(scope))} AND p."capperId" = ${scope.capperId}
    ) r
    WHERE r."rs" <= ${perSport}::int OR r."ra" <= ${overall}::int
  `;
}
export const CAPPER_RECENT_ORDER_BY = Prisma.sql`"ra"`;

// selectCapperRecentPicks's result shape, from the rows above: the newest `limit` picks of
// `selectedCategorySport` (all statuses), or of every sport when the capper has no tab.
export function capperRecentPicksFromRows(
  rows: unknown[],
  selectedCategorySport: string | undefined,
  limit = CAPPER_RECENT_PICKS
): { picks: (Omit<CapperRecentRow, "gameTime" | "rs" | "ra"> & { gameTime: Date })[]; scopedSport: string | null } {
  const scopedSport = selectedCategorySport ?? null;
  const all = (rows as CapperRecentRow[]).map((r) => ({ ...r, gameTime: Number(r.gameTime) }));
  const picked = scopedSport
    ? all.filter((r) => r.sport === scopedSport && r.rs <= limit).sort((a, b) => a.rs - b.rs)
    : all.filter((r) => r.ra <= limit).sort((a, b) => a.ra - b.ra);
  return {
    picks: picked.map(({ rs: _rs, ra: _ra, gameTime, ...rest }) => ({ ...rest, units: Number(rest.units), gameTime: new Date(gameTime) })),
    scopedSport,
  };
}

export type CapperRecentListRow = Omit<CapperRecentRow, "rs" | "ra">;

// The capper page's recent-picks list: the newest `limit` picks (all statuses) of the capper,
// optionally of one sport and/or with a game inside [range.start, range.end). Bounds are bound
// instants (capperRecentPicksRange), not the `w` CTE: the list's window has no gradedAt gate.
export function capperRecentListSelect(scope: {
  userId: string;
  viewer?: ViewerScope;
  capperId: string;
  sport?: string;
  range: { start: Date; end: Date } | null;
  limit: number;
}): Prisma.Sql {
  const sport = scope.sport ? Prisma.sql`AND s.name = ${scope.sport}` : Prisma.empty;
  const range = scope.range
    ? Prisma.sql`AND p."gameTime" >= ${scope.range.start.toISOString()}::timestamp AND p."gameTime" < ${scope.range.end.toISOString()}::timestamp`
    : Prisma.empty;
  return Prisma.sql`
    SELECT row_number() OVER (ORDER BY ${ORDER_DESC})::int AS "rn",
           p.id AS "id", p."awayTeam" AS "awayTeam", p."homeTeam" AS "homeTeam",
           p."betDetail" AS "betDetail", p."betType"::text AS "betType", p.line AS "line",
           p.odds AS "odds", p.units AS "units",
           round(extract(epoch FROM p."gameTime") * 1000)::bigint AS "gameTime",
           p.status::text AS "status", s.name AS "sport",
           ${EV_BADGE_SQL}
    FROM picks p
    JOIN sports s ON s.id = p."sportId"
    WHERE ${pickScopeSql(scopeOf(scope))} AND p."capperId" = ${scope.capperId} ${sport} ${range}
    ORDER BY ${ORDER_DESC}
    LIMIT ${scope.limit}::int
  `;
}
export const CAPPER_RECENT_LIST_ORDER_BY = Prisma.sql`"rn"`;

export function capperRecentListFromRows(rows: unknown[]): (Omit<CapperRecentListRow, "gameTime"> & { gameTime: Date })[] {
  return (rows as (CapperRecentListRow & { rn?: number })[]).map(({ rn: _rn, ...r }) => ({
    ...r,
    line: r.line === null ? null : Number(r.line),
    odds: Number(r.odds),
    units: Number(r.units),
    gameTime: new Date(Number(r.gameTime)),
  }));
}

// ---------------------------------------------------------------------------
// 3.e Pending counts
// ---------------------------------------------------------------------------

export type PendingCounts = { pending: number; stale: number };

// `staleCutoff` is bound from the same `now` the caller uses (now - 24 h): stale is
// PENDING with gameTime strictly before it, as computeDashboardSummary filters.
export function pendingCountsSelect(scope: { userId: string; viewer?: ViewerScope; staleCutoff: Date }): Prisma.Sql {
  return Prisma.sql`
    SELECT count(*)::int AS "pending",
           (count(*) FILTER (WHERE p."gameTime" < ${scope.staleCutoff.toISOString()}::timestamp))::int AS "stale"
    FROM picks p
    WHERE ${pickScopeSql(scopeOf(scope))} AND p.status = 'PENDING'
  `;
}

export function pendingCountsFromBundle(rows: unknown[]): PendingCounts {
  const r = (rows[0] ?? {}) as Record<string, unknown>;
  return { pending: Number(r.pending ?? 0), stale: Number(r.stale ?? 0) };
}

// ---------------------------------------------------------------------------
// 3.f Weekly trend + roster counts (the dashboard stat cards' deltas and sparklines)
// ---------------------------------------------------------------------------

const WEEK_SECONDS = 7 * 86400;

// The dashboard's all-time totals and its per-week "posted" counts in ONE pass over the user's picks (one row, none
// for a user with no picks). The totals are windowTotalsSelect's ALL / pooled aggregates, spelled the same, with the
// same ordered sums (so the floats add in the same order), but with no join to the `w` window CTE: that join is what
// kept the planner from reading picks_userId_gameTime_idx in order and made it sort (and spill) instead.
// `weekEdges` are the weeks' boundaries (length weeks + 1, oldest first): "posted<i>" counts the picks of any status
// whose datePosted is in [edges[i], edges[i + 1]) - the rows weeklyTrendSelect's own 'posted' read produces. datePosted
// has no index, and this scan reads every pick's heap tuple anyway.
export function dashboardScanSelect(scope: { userId: string; viewer?: ViewerScope; weekEdges: Date[] }): Prisma.Sql {
  const posted = Prisma.join(
    scope.weekEdges.slice(0, -1).map(
      (e, i) =>
        Prisma.sql`(count(*) FILTER (WHERE p."datePosted" >= ${e.toISOString()}::timestamp AND p."datePosted" < ${scope.weekEdges[i + 1].toISOString()}::timestamp))::int AS ${Prisma.raw(`"posted${i}"`)}`
    )
  );
  return Prisma.sql`
    SELECT
      count(*)::int AS "nPicks",
      (count(*) FILTER (WHERE p.status = 'WIN'))::int AS "wins",
      (count(*) FILTER (WHERE p.status = 'LOSS'))::int AS "losses",
      (count(*) FILTER (WHERE p.status = 'PUSH'))::int AS "pushes",
      COALESCE(sum(${WIN_UNITS} ORDER BY ${ORDER}) FILTER (WHERE p.status = 'WIN' AND p.odds <> 0), 0)::float8 AS "unitsWon",
      COALESCE(sum(p.units ORDER BY ${ORDER}) FILTER (WHERE p.status = 'LOSS'), 0)::float8 AS "unitsLost",
      COALESCE(sum(p.units ORDER BY ${ORDER}) FILTER (WHERE p.status IN ('WIN', 'LOSS', 'PUSH')), 0)::float8 AS "unitsRisked",
      COALESCE(bit_or(CASE WHEN p.units > 0 THEN 1 WHEN p.units < 0 THEN 2 ELSE 4 END) FILTER (WHERE p.status = 'WIN' AND p.odds = 0), 0)::int AS "zeroOddsWinFlags",
      ${posted}
    FROM picks p
    WHERE ${pickScopeSql(scopeOf(scope))}
    HAVING count(*) > 0
  `;
}

// The `totals` part: exactly the row windowTotalsSelect({ userId, pooled: true }) returns for the ALL window.
export function dashboardTotalsFromScanSelect(scan: string): Prisma.Sql {
  return Prisma.sql`
    SELECT NULL::text AS "capperId", 'ALL'::text AS "window", sc."nPicks", sc."wins", sc."losses", sc."pushes",
           sc."unitsWon", sc."unitsLost", sc."unitsRisked", sc."zeroOddsWinFlags"
    FROM ${Prisma.raw(scan)} sc
  `;
}

// One row per rolling week that has anything in it, per kind: 'posted' counts picks of any
// status by datePosted; 'graded' holds the record and the money totals of decided picks by
// gameTime (the same per-pick expressions as windowTotalsSelect; a WIN at odds = 0 is left
// out of unitsWon). Week 0 starts at `start`; picks at or after `now` are in no week. Reads
// only the picks inside [start, now): at most 2 x weeks rows come back.
// `postedFrom` names a CTE built by dashboardScanSelect (same `start`, `now`): the 'posted' rows then come from the
// per-week counts that scan already took while reading every pick, instead of a second read of the user's picks
// (datePosted has no index). Same rows either way: a week appears only if it holds a pick.
export function weeklyTrendSelect(scope: { userId: string; viewer?: ViewerScope; start: Date; now: Date; postedFrom?: { cte: string; weeks: number } }): Prisma.Sql {
  const t0 = Prisma.sql`${scope.start.toISOString()}::timestamp`;
  const t1 = Prisma.sql`${scope.now.toISOString()}::timestamp`;
  const week = (col: string) => Prisma.sql`floor(extract(epoch FROM p.${Prisma.raw(col)} - ${t0}) / ${WEEK_SECONDS}::int)::int`;
  const posted = scope.postedFrom
    ? Prisma.sql`
    SELECT 'posted'::text AS "kind", v.wk AS "week", v.n AS "n",
           0::int AS "wins", 0::int AS "losses", 0::int AS "pushes",
           0::float8 AS "unitsWon", 0::float8 AS "unitsLost", 0::float8 AS "unitsRisked"
    FROM ${Prisma.raw(scope.postedFrom.cte)} sc
    CROSS JOIN LATERAL (VALUES ${Prisma.join(Array.from({ length: scope.postedFrom.weeks }, (_, i) => Prisma.sql`(${i}::int, sc.${Prisma.raw(`"posted${i}"`)})`))}) v(wk, n)
    WHERE v.n > 0`
    : Prisma.sql`
    SELECT 'posted'::text AS "kind", x.wk AS "week", count(*)::int AS "n",
           0::int AS "wins", 0::int AS "losses", 0::int AS "pushes",
           0::float8 AS "unitsWon", 0::float8 AS "unitsLost", 0::float8 AS "unitsRisked"
    FROM (
      SELECT ${week('"datePosted"')} AS wk
      FROM picks p
      WHERE ${pickScopeSql(scopeOf(scope))} AND p."datePosted" >= ${t0} AND p."datePosted" < ${t1}
    ) x
    GROUP BY x.wk`;
  return Prisma.sql`
    ${posted}
    UNION ALL
    SELECT 'graded'::text, x.wk, count(*)::int,
           (count(*) FILTER (WHERE x.st = 'WIN'))::int, (count(*) FILTER (WHERE x.st = 'LOSS'))::int, (count(*) FILTER (WHERE x.st = 'PUSH'))::int,
           COALESCE(sum(x.win_units) FILTER (WHERE x.st = 'WIN' AND x.odds <> 0), 0)::float8,
           COALESCE(sum(x.units) FILTER (WHERE x.st = 'LOSS'), 0)::float8,
           COALESCE(sum(x.units), 0)::float8
    FROM (
      SELECT ${week('"gameTime"')} AS wk, p.status::text AS st, p.units, p.odds, ${WIN_UNITS} AS win_units
      FROM picks p
      WHERE ${pickScopeSql(scopeOf(scope))} AND p.status IN ('WIN', 'LOSS', 'PUSH') AND p."gameTime" >= ${t0} AND p."gameTime" < ${t1}
    ) x
    GROUP BY x.wk
  `;
}

// The roster as /cappers counts it (test cappers left out): its size now, how many were added
// since `monthAgo`, and its size at each of `weekEnds` (the CURRENT roster by date added -
// deleted / merged cappers leave no history). Always exactly one row.
export function rosterTrendSelect(scope: { userId: string; viewer?: ViewerScope; weekEnds: Date[]; monthAgo: Date }): Prisma.Sql {
  const ends = Prisma.join(scope.weekEnds.map((d, i) => Prisma.sql`(${i}::int, ${d.toISOString()}::timestamp)`));
  return Prisma.sql`
    SELECT count(*)::int AS "count",
           (count(*) FILTER (WHERE c."createdAt" >= ${scope.monthAgo.toISOString()}::timestamp))::int AS "newMonth",
           (SELECT jsonb_agg((SELECT count(*) FROM cappers r WHERE ${capperScopeSql(scopeOf(scope), "r")} AND NOT r."isTest" AND r."createdAt" < e.t)::int ORDER BY e.k)
            FROM (VALUES ${ends}) e(k, t)) AS "tracked"
    FROM cappers c
    WHERE ${capperScopeSql(scopeOf(scope), "c")} AND NOT c."isTest"
  `;
}

// Per rolling week, oldest first (index weeks - 1 is the 7 days ending now).
export type DashboardTrends = {
  capperCount: number;
  newCappersThisMonth: number;
  weekly: {
    tracked: number[]; // roster size at each week's end
    posted: number[]; // picks posted that week, any status
    wins: number[]; // decided picks with a game that week ...
    losses: number[];
    pushes: number[];
    unitsWon: number[]; // ... and their money totals
    unitsLost: number[];
    unitsRisked: number[];
  };
};

export function dashboardTrendsFromBundle(weeklyRows: unknown[], rosterRows: unknown[], weeks: number): DashboardTrends {
  const zeros = () => Array.from({ length: weeks }, () => 0);
  const weekly = { tracked: zeros(), posted: zeros(), wins: zeros(), losses: zeros(), pushes: zeros(), unitsWon: zeros(), unitsLost: zeros(), unitsRisked: zeros() };
  for (const r of weeklyRows as Record<string, unknown>[]) {
    const i = Number(r.week);
    if (!(i >= 0 && i < weeks)) continue;
    if (r.kind === "posted") weekly.posted[i] = Number(r.n);
    else {
      weekly.wins[i] = Number(r.wins);
      weekly.losses[i] = Number(r.losses);
      weekly.pushes[i] = Number(r.pushes);
      weekly.unitsWon[i] = Number(r.unitsWon);
      weekly.unitsLost[i] = Number(r.unitsLost);
      weekly.unitsRisked[i] = Number(r.unitsRisked);
    }
  }
  const roster = (rosterRows[0] ?? {}) as Record<string, unknown>;
  ((roster.tracked as unknown[] | null) ?? []).slice(0, weeks).forEach((v, i) => (weekly.tracked[i] = Number(v)));
  return { capperCount: Number(roster.count ?? 0), newCappersThisMonth: Number(roster.newMonth ?? 0), weekly };
}

// ---------------------------------------------------------------------------
// 4.1 The narrow decided-pick series (capper detail)
// ---------------------------------------------------------------------------

export type NarrowSeriesRow = {
  id: string;
  createdAt: number | bigint; // epoch ms
  gameTime: number | bigint;
  gradedAt: number | bigint | null;
  status: PickStatus;
  units: number;
  odds: number;
  sport: string;
};

// The row the existing JS functions read (SeriesPick) plus the sport name the sport-scoped
// chart needs - what computeStats, currentStreak, computeMomentum, computeConsistency,
// computeBestOddsRange, filterPicksByGameWindow and computeUnitsChartData accept.
export type NarrowSeriesPick = SeriesPick & { sport: { name: string } };

// A capper's DECIDED picks (WIN/LOSS/PUSH), whole history, no relation rows (the sport
// name is one joined column), in the canonical order. Times are epoch-ms bigint (exact for
// timestamp(3)); PENDING/CANCELLED are excluded because no consumer reads them (recents
// and the "any status" counts come from other blocks). No betDetail, teams, notes,
// category etc. - nothing a series consumer never touches.
export function decidedSeriesSelect(scope: { userId: string; viewer?: ViewerScope; capperId: string }): Prisma.Sql {
  return Prisma.sql`
    SELECT p.id AS "id",
           round(extract(epoch FROM p."createdAt") * 1000)::bigint AS "createdAt",
           round(extract(epoch FROM p."gameTime") * 1000)::bigint AS "gameTime",
           CASE WHEN p."gradedAt" IS NULL THEN NULL ELSE round(extract(epoch FROM p."gradedAt") * 1000)::bigint END AS "gradedAt",
           p.status::text AS "status", p.units AS "units", p.odds AS "odds",
           -- An MLP (BetType MLP) counts in the overall series only: no league name, so no per-league chart picks it up.
           CASE WHEN p."betType" = 'MLP' THEN '' ELSE s.name END AS "sport"
    FROM picks p
    JOIN sports s ON s.id = p."sportId"
    WHERE ${pickScopeSql(scopeOf(scope))} AND p."capperId" = ${scope.capperId}
      AND p.status IN ('WIN', 'LOSS', 'PUSH')
    ORDER BY ${ORDER}
  `;
}
export const DECIDED_SERIES_ORDER_BY = Prisma.sql`"gameTime", "createdAt", id COLLATE "C"`;

export function narrowSeriesFromRows(rows: unknown[]): NarrowSeriesPick[] {
  return (rows as NarrowSeriesRow[]).map((r) => ({
    id: r.id,
    createdAt: new Date(Number(r.createdAt)),
    gameTime: new Date(Number(r.gameTime)),
    gradedAt: r.gradedAt === null ? null : new Date(Number(r.gradedAt)),
    status: r.status,
    units: Number(r.units),
    odds: Number(r.odds),
    sport: { name: r.sport },
  }));
}

export type CapperPickMeta = { count: number; pending: number; trackedSinceMs: number | null; lastPickMs: number | null };

// Design doc §4.2: tracked-since / last-pick / pick count over ALL of the capper's picks (every
// status - the decided series cannot supply these). One row always (an aggregate with no GROUP BY);
// count = associatedPickCount, pending = its PENDING picks, min/max are datePosted as epoch ms (NULL when the capper has no picks).
export function capperPickMetaSelect(scope: { userId: string; viewer?: ViewerScope; capperId: string }): Prisma.Sql {
  return Prisma.sql`
    SELECT count(*)::int AS "count",
           (count(*) FILTER (WHERE p.status = 'PENDING'))::int AS "pending",
           round(extract(epoch FROM min(p."datePosted")) * 1000)::bigint AS "trackedSince",
           round(extract(epoch FROM max(p."datePosted")) * 1000)::bigint AS "lastPick"
    FROM picks p
    WHERE ${pickScopeSql(scopeOf(scope))} AND p."capperId" = ${scope.capperId}
  `;
}

export function capperPickMetaFromBundle(rows: unknown[]): CapperPickMeta {
  const r = (rows[0] ?? {}) as Record<string, unknown>;
  return {
    count: Number(r.count ?? 0),
    pending: Number(r.pending ?? 0),
    trackedSinceMs: r.trackedSince === null || r.trackedSince === undefined ? null : Number(r.trackedSince),
    lastPickMs: r.lastPick === null || r.lastPick === undefined ? null : Number(r.lastPick),
  };
}

export async function queryDecidedSeries(scope: { userId: string; viewer?: ViewerScope; capperId: string }): Promise<NarrowSeriesPick[]> {
  return narrowSeriesFromRows(await prisma.$queryRaw<NarrowSeriesRow[]>(decidedSeriesSelect(scope)));
}
