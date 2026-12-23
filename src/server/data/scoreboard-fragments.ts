// Readers of the daily scoreboard (capper_day_records, docs/capper-day-records.md): the same totals the picks-scanning
// fragments return, from the scoreboard's small rows instead of every graded pick.
//
// Windows are instant ranges [wstart, wend) on gameTime (or datePosted), and most of them do not start or end on an
// Eastern midnight (LAST_7 is "now - 7 x 24 h"). So every window is split three ways:
//   - the WHOLE Eastern days inside it        -> summed from capper_day_records
//   - the part before its first whole day     -> read from picks (at most one day's picks)
//   - the part after its last whole day       -> read from picks (today so far, for an open window)
// A window with no whole day inside it (TODAY, a few hours) is read from picks alone. ALL (no bounds) is the whole
// scoreboard. The numbers are the same as the picks-scanning fragments', except that units are summed as NUMERIC(18,9)
// per-pick values (the scoreboard's own rounding) instead of float8 in pick order: the two agree to about 1e-9.
//
// Every per-pick expression on the picks side is the scoreboard trigger's own (capper_day_records_apply), so a pick
// counts the same whichever side of a day boundary it falls on.
import "server-only";
import { Prisma } from "@prisma/client";
import { chipSetsBySport, DEFAULT_CHIP_SET } from "@/server/data/stats";
import { pickScopeSql, scoreboardScopeSql, scopeOf, type ViewerScope } from "@/server/data/viewer-scope";

const TZ = Prisma.raw(`'America/New_York'`);

// UTC-naive instant (the picks columns' type) of the Eastern midnight that starts date `d`.
const dayStart = (d: Prisma.Sql) => Prisma.sql`((${d})::timestamp AT TIME ZONE ${TZ} AT TIME ZONE 'UTC')`;
// Eastern wall-clock timestamp of a UTC-naive instant.
const eastern = (t: Prisma.Sql) => Prisma.sql`((${t}) AT TIME ZONE 'UTC' AT TIME ZONE ${TZ})`;

// The window split, as a subquery over a windows source with columns (win, wstart, wend) - the `w` CTE (windowsCte)
// or any VALUES list of the same shape. Columns: win, wstart, wend (NULL bounds = ALL), dfrom / dto (whole days are
// dfrom <= day < dto; NULL for ALL), and two picks ranges [aS, aE) and [bS, bE) (empty when not needed).
// OFFSET 0 keeps the planner from inlining it: the time-zone arithmetic then runs once per window, not once per
// scoreboard row x window (measured on prod: 270 ms inlined).
export function windowSplitSql(source: Prisma.Sql = Prisma.sql`w`): Prisma.Sql {
  return Prisma.sql`(
    SELECT x.win, x.wstart, x.wend, x.dfrom, x.dto,
      x.wstart AS "aS",
      CASE WHEN x.wstart IS NULL THEN NULL WHEN x.dfrom < x.dto THEN ${dayStart(Prisma.sql`x.dfrom`)} ELSE x.wend END AS "aE",
      CASE WHEN x.wstart IS NULL THEN NULL WHEN x.dfrom < x.dto THEN GREATEST(${dayStart(Prisma.sql`x.dto`)}, x.wstart) ELSE x.wend END AS "bS",
      CASE WHEN x.wstart IS NULL THEN NULL ELSE x.wend END AS "bE"
    FROM (
      SELECT s.win, s.wstart, s.wend,
        CASE WHEN s.wstart IS NULL THEN NULL
             WHEN ${eastern(Prisma.sql`s.wstart`)}::time = '00:00'::time THEN ${eastern(Prisma.sql`s.wstart`)}::date
             ELSE ${eastern(Prisma.sql`s.wstart`)}::date + 1 END AS dfrom,
        CASE WHEN s.wstart IS NULL THEN NULL ELSE ${eastern(Prisma.sql`s.wend`)}::date END AS dto
      FROM ${source} s
    ) x
    OFFSET 0
  )`;
}

// The scoreboard rows of a window (alias c, joined to the split as ws): every row for ALL, the whole days otherwise.
const SB_IN_WINDOW = Prisma.sql`(ws.wstart IS NULL OR (ws.dfrom < ws.dto AND c.day >= ws.dfrom AND c.day < ws.dto))`;
// The picks of a window outside its whole days (alias p): gradedAt set, gameTime in one of the two edge ranges.
// Never for ALL, which the scoreboard covers whole.
const PICKS_IN_EDGES = Prisma.sql`(ws.wstart IS NOT NULL AND p."gradedAt" IS NOT NULL AND (
  (p."gameTime" >= ws."aS" AND p."gameTime" < ws."aE") OR (p."gameTime" >= ws."bS" AND p."gameTime" < ws."bE")))`;

// Decided picks with no gradedAt on a window's whole days. Windows other than ALL count only picks with gradedAt set,
// but the scoreboard's wins / losses / pushes / units count a decided pick whatever its gradedAt, so these are taken
// back out. The app never leaves a decided pick without gradedAt (prod: none), so this is normally empty; it reads
// picks_userId_gradedAt_idx at gradedAt IS NULL, i.e. only the user's ungraded picks.
const DECIDED_UNGRADED_ON_WHOLE_DAYS = Prisma.sql`(ws.wstart IS NOT NULL AND ws.dfrom < ws.dto AND p."gradedAt" IS NULL
  AND p.status IN ('WIN', 'LOSS', 'PUSH')
  AND p."gameTime" >= ${dayStart(Prisma.sql`ws.dfrom`)} AND p."gameTime" < ${dayStart(Prisma.sql`ws.dto`)})`;

// zeroOddsWinFlags of one scoreboard row (alias c, in window ws): the scoreboard keeps only how many zero-odds wins a
// row has, not their units' signs, so the flags are read back from that row's own picks. Runs only for a row with
// such a win; both pick creators reject odds 0 and prod has none.
const ZERO_ODDS_FLAGS_OF_ROW = Prisma.sql`SELECT COALESCE(bit_or(CASE WHEN z.units > 0 THEN 1 WHEN z.units < 0 THEN 2 ELSE 4 END), 0)
  FROM picks z
  WHERE z."userId" = c."userId" AND z."capperId" = c."capperId" AND z."sportId" = c."sportId"
    AND COALESCE(z.category, '') = c.category AND COALESCE(z."propMarket"::text, '') = c."propMarket"
    AND z."betType" = c."betType" AND z.period = c.period AND round(z.units::numeric, 2) = c.stake AND z."maxStake" = c."isMax"
    AND z."gameTime" >= ${dayStart(Prisma.sql`c.day`)} AND z."gameTime" < ${dayStart(Prisma.sql`c.day + 1`)}
    AND z.status = 'WIN' AND z.odds = 0 AND (ws.wstart IS NULL OR z."gradedAt" IS NOT NULL)`;

// Per-pick values, exactly as capper_day_records_apply computes them.
export const PICK_WON = Prisma.sql`(CASE WHEN p.status = 'WIN' AND p.odds <> 0 THEN round((p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100 ELSE 100 / abs(p.odds)::float8 END))::numeric, 9) ELSE 0 END)`;
export const PICK_LOST = Prisma.sql`(CASE WHEN p.status = 'LOSS' THEN round(p.units::numeric, 9) ELSE 0 END)`;
export const PICK_RISK = Prisma.sql`(CASE WHEN p.status IN ('WIN','LOSS','PUSH') THEN round(p.units::numeric, 9) ELSE 0 END)`;

export type ScoreboardWindowScope = {
  userId: string;
  // Whose rows to read (viewer-scope.ts); omitted = the user's own, exactly as before.
  viewer?: ViewerScope;
  sportName?: string;
  capperIds?: string[];
  favoritesOnly?: boolean;
  pooled?: boolean;
  groupBySport?: boolean;
  groupByStake?: boolean;
};

// The scope predicates of windowTotalsSelect (capper-list-aggregates.ts), for alias `a` (picks p or scoreboard c:
// both have userId, capperId, sportId and betType). A league scope, and a per-sport grouping, never count an MLP.
function scopePredicatesFor(a: "p" | "c", scope: ScoreboardWindowScope): Prisma.Sql {
  const t = Prisma.raw(a);
  const parts: Prisma.Sql[] = [];
  if (scope.favoritesOnly) parts.push(Prisma.sql`AND ${t}."capperId" IN (SELECT id FROM cappers WHERE "userId" = ${scope.userId} AND "isFavorite")`);
  if (scope.sportName) parts.push(Prisma.sql`AND ${t}."sportId" IN (SELECT id FROM sports WHERE name = ${scope.sportName}) AND ${t}."betType" <> 'MLP'`);
  if (scope.capperIds) parts.push(Prisma.sql`AND ${t}."capperId" IN (${Prisma.join(scope.capperIds)})`);
  if (scope.groupBySport && !scope.sportName) parts.push(Prisma.sql`AND ${t}."betType" <> 'MLP'`);
  return parts.length ? Prisma.join(parts, " ") : Prisma.empty;
}

// Drop-in for windowTotalsSelect: the same rows and columns (capperId, window[, sport][, stake], nPicks, wins, losses,
// pushes, unitsWon, unitsLost, unitsRisked, zeroOddsWinFlags), reading the `w` CTE.
export function scoreboardWindowTotalsSelect(scope: ScoreboardWindowScope): Prisma.Sql {
  const sportJoinC = scope.groupBySport ? Prisma.sql`JOIN sports s ON s.id = c."sportId"` : Prisma.empty;
  const sportJoinP = scope.groupBySport ? Prisma.sql`JOIN sports s ON s.id = p."sportId"` : Prisma.empty;
  const keyC = [
    scope.pooled ? Prisma.sql`NULL::text` : Prisma.sql`c."capperId"`,
    Prisma.sql`ws.win`,
    scope.groupBySport ? Prisma.sql`s.name` : Prisma.sql`NULL::text`,
    scope.groupByStake ? Prisma.sql`(CASE WHEN c."isMax" THEN NULL ELSE c.stake::float8 END)` : Prisma.sql`NULL::float8`,
  ];
  const keyP = [
    scope.pooled ? Prisma.sql`NULL::text` : Prisma.sql`p."capperId"`,
    Prisma.sql`ws.win`,
    scope.groupBySport ? Prisma.sql`s.name` : Prisma.sql`NULL::text`,
    scope.groupByStake ? Prisma.sql`(CASE WHEN p."maxStake" THEN NULL ELSE round(p.units::numeric, 2)::float8 END)` : Prisma.sql`NULL::float8`,
  ];
  const outSport = scope.groupBySport ? Prisma.sql`u.sport AS "sport",` : Prisma.empty;
  const outStake = scope.groupByStake ? Prisma.sql`u.stake AS "stake",` : Prisma.empty;
  return Prisma.sql`
    SELECT u.cid AS "capperId", u.win AS "window", ${outSport} ${outStake}
      sum(u.n)::int AS "nPicks", sum(u.w)::int AS "wins", sum(u.l)::int AS "losses", sum(u.pu)::int AS "pushes",
      sum(u.won)::float8 AS "unitsWon", sum(u.lost)::float8 AS "unitsLost", sum(u.risk)::float8 AS "unitsRisked",
      bit_or(u.zf)::int AS "zeroOddsWinFlags"
    FROM (
      SELECT ${keyC[0]} AS cid, ${keyC[1]} AS win, ${keyC[2]} AS sport, ${keyC[3]} AS stake,
        (CASE WHEN ws.wstart IS NULL THEN c.picks ELSE c.graded END) AS n, c.wins AS w, c.losses AS l, c.pushes AS pu,
        c."unitsWon" AS won, c."unitsLost" AS lost, c."unitsRisked" AS risk,
        (CASE WHEN c."zeroOddsWins" > 0 THEN (${ZERO_ODDS_FLAGS_OF_ROW}) ELSE 0 END) AS zf
      FROM capper_day_records c
      JOIN ${windowSplitSql()} ws ON ${SB_IN_WINDOW}
      ${sportJoinC}
      WHERE ${scoreboardScopeSql(scopeOf(scope))} ${scopePredicatesFor("c", scope)}
      UNION ALL
      SELECT ${keyP[0]}, ${keyP[1]}, ${keyP[2]}, ${keyP[3]},
        1, (p.status = 'WIN')::int, (p.status = 'LOSS')::int, (p.status = 'PUSH')::int,
        ${PICK_WON}, ${PICK_LOST}, ${PICK_RISK},
        (CASE WHEN p.status = 'WIN' AND p.odds = 0 THEN (CASE WHEN p.units > 0 THEN 1 WHEN p.units < 0 THEN 2 ELSE 4 END) ELSE 0 END)
      FROM picks p
      JOIN ${windowSplitSql()} ws ON ${PICKS_IN_EDGES}
      ${sportJoinP}
      WHERE ${pickScopeSql(scopeOf(scope))} ${scopePredicatesFor("p", scope)}
      UNION ALL
      SELECT ${keyP[0]}, ${keyP[1]}, ${keyP[2]}, ${keyP[3]},
        0, -(p.status = 'WIN')::int, -(p.status = 'LOSS')::int, -(p.status = 'PUSH')::int,
        -${PICK_WON}, -${PICK_LOST}, -${PICK_RISK}, 0
      FROM picks p
      JOIN ${windowSplitSql()} ws ON ${DECIDED_UNGRADED_ON_WHOLE_DAYS}
      ${sportJoinP}
      WHERE ${pickScopeSql(scopeOf(scope))} AND p."gradedAt" IS NULL ${scopePredicatesFor("p", scope)}
    ) u
    GROUP BY u.cid, u.win, u.sport, u.stake
    HAVING sum(u.n) > 0
  `;
}

// Drop-in for categoryTilesSelect (page-aggregate-fragments.ts): decided picks with a stored category, per window
// [x sport] x category, reading the `w` CTE. Same filters: one capper, the dashboard's chip set pushed down, or with
// groupBySport each sport's own chip set (chipSetsBySport, the keys tileSetFilter uses). `withUnits` adds the two unit
// sums (a WIN at odds 0 adds nothing).
export function scoreboardCategoryTilesSelect(scope: {
  userId: string;
  viewer?: ViewerScope;
  capperId?: string;
  groupBySport?: boolean;
  chipSet?: string[];
  withUnits?: boolean;
}): Prisma.Sql {
  const tileSet = (a: "p" | "c") => {
    const t = Prisma.raw(a);
    const whens = Object.entries(chipSetsBySport()).map(([sport, keys]) => Prisma.sql`WHEN ${sport} THEN ${[...keys]}::text[]`);
    return Prisma.sql`${t}.category = ANY(CASE upper(s.name) ${Prisma.join(whens, " ")} ELSE ${DEFAULT_CHIP_SET}::text[] END)`;
  };
  const chips = (a: "p" | "c") =>
    scope.chipSet
      ? Prisma.sql`AND ${Prisma.raw(a)}.category = ANY(${scope.chipSet}::text[])`
      : scope.groupBySport
        ? Prisma.sql`AND ${tileSet(a)}`
        : Prisma.empty;
  const capper = (a: "p" | "c") => (scope.capperId ? Prisma.sql`AND ${Prisma.raw(a)}."capperId" = ${scope.capperId}` : Prisma.empty);
  const sportJoin = (a: "p" | "c") => (scope.groupBySport ? Prisma.sql`JOIN sports s ON s.id = ${Prisma.raw(a)}."sportId"` : Prisma.empty);
  const sportCol = scope.groupBySport ? Prisma.sql`s.name` : Prisma.sql`NULL::text`;
  const outSport = scope.groupBySport ? Prisma.sql`u.sport AS "sport",` : Prisma.empty;
  const outUnits = scope.withUnits ? Prisma.sql`, sum(u.won)::float8 AS "unitsWon", sum(u.lost)::float8 AS "unitsLost"` : Prisma.empty;
  return Prisma.sql`
    SELECT u.win AS "window", ${outSport} u.category AS "category",
      sum(u.w)::int AS "wins", sum(u.l)::int AS "losses", sum(u.pu)::int AS "pushes"${outUnits}
    FROM (
      SELECT ws.win, ${sportCol} AS sport, c.category, c.wins AS w, c.losses AS l, c.pushes AS pu, c."unitsWon" AS won, c."unitsLost" AS lost
      FROM capper_day_records c
      JOIN ${windowSplitSql()} ws ON ${SB_IN_WINDOW}
      ${sportJoin("c")}
      WHERE ${scoreboardScopeSql(scopeOf(scope))} ${capper("c")} AND c.category <> '' AND c.wins + c.losses + c.pushes > 0 ${chips("c")}
      UNION ALL
      SELECT ws.win, ${sportCol}, p.category, (p.status = 'WIN')::int, (p.status = 'LOSS')::int, (p.status = 'PUSH')::int, ${PICK_WON}, ${PICK_LOST}
      FROM picks p
      JOIN ${windowSplitSql()} ws ON ${PICKS_IN_EDGES}
      ${sportJoin("p")}
      WHERE ${pickScopeSql(scopeOf(scope))} ${capper("p")} AND p.status IN ('WIN', 'LOSS', 'PUSH') AND p.category IS NOT NULL ${chips("p")}
      UNION ALL
      SELECT ws.win, ${sportCol}, p.category, -(p.status = 'WIN')::int, -(p.status = 'LOSS')::int, -(p.status = 'PUSH')::int, -${PICK_WON}, -${PICK_LOST}
      FROM picks p
      JOIN ${windowSplitSql()} ws ON ${DECIDED_UNGRADED_ON_WHOLE_DAYS}
      ${sportJoin("p")}
      WHERE ${pickScopeSql(scopeOf(scope))} AND p."gradedAt" IS NULL ${capper("p")} AND p.category IS NOT NULL ${chips("p")}
    ) u
    GROUP BY u.win, u.sport, u.category
    HAVING sum(u.w) + sum(u.l) + sum(u.pu) > 0
  `;
}

// Drop-in for weeklyTrendSelect (page-aggregate-fragments.ts) on the dashboard: one row per rolling week that has
// anything in it, per kind. 'posted' counts picks of any status by datePosted; 'graded' holds the record and money
// totals of decided picks by gameTime. `weekEdges` are the weeks' bounds, oldest first (length weeks + 1), as
// buildDashboardBundleQuery makes them; week i is [edges[i], edges[i + 1]).
export function scoreboardWeeklyTrendSelect(scope: { userId: string; viewer?: ViewerScope; weekEdges: Date[] }): Prisma.Sql {
  const weeks = Prisma.sql`(SELECT * FROM (VALUES ${Prisma.join(
    scope.weekEdges.slice(0, -1).map(
      (e, i) => Prisma.sql`(${String(i)}::text, ${e.toISOString()}::timestamp, ${scope.weekEdges[i + 1].toISOString()}::timestamp)`
    )
  )}) v(win, wstart, wend))`;
  const postedEdges = Prisma.sql`((p."datePosted" >= ws."aS" AND p."datePosted" < ws."aE") OR (p."datePosted" >= ws."bS" AND p."datePosted" < ws."bE"))`;
  const wholeDays = Prisma.sql`(ws.dfrom < ws.dto AND c.day >= ws.dfrom AND c.day < ws.dto)`;
  // weeklyTrendSelect counts a decided pick by its gameTime whatever its gradedAt, as the scoreboard does.
  const gameEdges = Prisma.sql`((p."gameTime" >= ws."aS" AND p."gameTime" < ws."aE") OR (p."gameTime" >= ws."bS" AND p."gameTime" < ws."bE"))`;
  return Prisma.sql`
    SELECT u.kind AS "kind", u.win::int AS "week", sum(u.n)::int AS "n",
      sum(u.w)::int AS "wins", sum(u.l)::int AS "losses", sum(u.pu)::int AS "pushes",
      sum(u.won)::float8 AS "unitsWon", sum(u.lost)::float8 AS "unitsLost", sum(u.risk)::float8 AS "unitsRisked"
    FROM (
      SELECT 'posted'::text AS kind, ws.win, c."postedPicks" AS n, 0 AS w, 0 AS l, 0 AS pu, 0::numeric AS won, 0::numeric AS lost, 0::numeric AS risk
      FROM capper_day_records c JOIN ${windowSplitSql(weeks)} ws ON ${wholeDays}
      WHERE ${scoreboardScopeSql(scopeOf(scope))} AND c."postedPicks" <> 0
      UNION ALL
      SELECT 'posted', ws.win, 1, 0, 0, 0, 0, 0, 0
      FROM picks p JOIN ${windowSplitSql(weeks)} ws ON ${postedEdges}
      WHERE ${pickScopeSql(scopeOf(scope))}
      UNION ALL
      SELECT 'graded', ws.win, c.wins + c.losses + c.pushes, c.wins, c.losses, c.pushes, c."unitsWon", c."unitsLost", c."unitsRisked"
      FROM capper_day_records c JOIN ${windowSplitSql(weeks)} ws ON ${wholeDays}
      WHERE ${scoreboardScopeSql(scopeOf(scope))} AND c.wins + c.losses + c.pushes > 0
      UNION ALL
      SELECT 'graded', ws.win, 1, (p.status = 'WIN')::int, (p.status = 'LOSS')::int, (p.status = 'PUSH')::int, ${PICK_WON}, ${PICK_LOST}, ${PICK_RISK}
      FROM picks p JOIN ${windowSplitSql(weeks)} ws ON ${gameEdges}
      WHERE ${pickScopeSql(scopeOf(scope))} AND p.status IN ('WIN', 'LOSS', 'PUSH')
    ) u
    GROUP BY u.kind, u.win
    HAVING sum(u.n) > 0
  `;
}

// Drop-in for League Savant's sv_g (league-savant.ts): decided-pick totals per league and roster capper from the
// league's window start (the later of `lookback` and the league's own start) onward, last-30-day (`trend`) totals
// included. Reads the sv_league and roster CTEs. sv_g counts a decided pick by its gameTime whatever its gradedAt, as
// the scoreboard does, so no correction part is needed. Three parts:
//   - the league's whole days                      -> scoreboard (u30 / n30 only on days from the trend's first whole day)
//   - the league's first part day [s, aE)          -> picks (u30 / n30 when gameTime >= trend)
//   - the trend's part day [trend, tS) when it lies on a whole league day -> picks, u30 / n30 only (the day's
//     scoreboard row already counted those picks in the season totals)
export function scoreboardSavantGroupsSelect(scope: { userId: string; viewer?: ViewerScope; lookback: Date; trend: Date }): Prisma.Sql {
  const lookback = Prisma.sql`${scope.lookback.toISOString()}::timestamp`;
  const trend = Prisma.sql`${scope.trend.toISOString()}::timestamp`;
  const firstWholeDay = (t: Prisma.Sql) =>
    Prisma.sql`(CASE WHEN ${eastern(t)}::time = '00:00'::time THEN ${eastern(t)}::date ELSE ${eastern(t)}::date + 1 END)`;
  // One row per league that sv_g reads, with its window split, computed once (MATERIALIZED). Each league's part days
  // are read per league row through the gameTime indexes: the OFFSET 0 inside each LATERAL keeps the planner from
  // flattening it into a scan of every pick of the user's roster (measured on prod: 2 x 18.5k buffers).
  const lw = Prisma.sql`
    SELECT y.league, y.sid, y.s, y.dfrom, ${dayStart(Prisma.sql`y.dfrom`)} AS "aE", y.tday, ${dayStart(Prisma.sql`y.tday`)} AS "tS"
    FROM (
      SELECT x.league, x.sid, x.s, ${firstWholeDay(Prisma.sql`x.s`)} AS dfrom, ${firstWholeDay(trend)} AS tday
      FROM (
        SELECT l.league, l.sid, GREATEST(${lookback}, l.start) AS s
        FROM sv_league l
        WHERE l.sid IS NOT NULL AND (l.in_season OR NOT EXISTS (SELECT 1 FROM sv_league a WHERE a.in_season))
      ) x
    ) y`;
  const pickNet = Prisma.sql`(${PICK_WON} - ${PICK_LOST})`;
  const decidedPicksOfLeague = Prisma.sql`${pickScopeSql(scopeOf(scope))} AND p."sportId" = l.sid AND p.status IN ('WIN', 'LOSS', 'PUSH') AND p."betType" <> 'MLP'`;
  return Prisma.sql`
    WITH lw AS MATERIALIZED (${lw})
    SELECT u.league, u.cid,
      sum(u.d)::int AS decided, sum(u.n)::int AS picks,
      COALESCE(sum(u.net), 0)::float8 AS units, COALESCE(sum(u.net30), 0)::float8 AS u30, sum(u.n30)::int AS n30
    FROM (
      SELECT l.league, c."capperId" AS cid, c.wins + c.losses AS d, c.wins + c.losses + c.pushes AS n,
        c."unitsWon" - c."unitsLost" AS net,
        (CASE WHEN c.day >= l.tday THEN c."unitsWon" - c."unitsLost" ELSE 0 END) AS net30,
        (CASE WHEN c.day >= l.tday THEN c.wins + c.losses + c.pushes ELSE 0 END) AS n30
      FROM capper_day_records c
      JOIN lw l ON l.sid = c."sportId" AND c.day >= l.dfrom
      WHERE ${scoreboardScopeSql(scopeOf(scope))} AND c."betType" <> 'MLP' AND c."capperId" IN (SELECT id FROM roster)
        AND c.wins + c.losses + c.pushes > 0
      UNION ALL
      SELECT l.league, e.cid, e.d, 1, e.net, (CASE WHEN e.gt >= ${trend} THEN e.net ELSE 0 END), (e.gt >= ${trend})::int
      FROM lw l
      CROSS JOIN LATERAL (
        SELECT p."capperId" AS cid, (p.status IN ('WIN', 'LOSS'))::int AS d, ${pickNet} AS net, p."gameTime" AS gt
        FROM picks p
        WHERE ${decidedPicksOfLeague} AND p."gameTime" >= l.s AND p."gameTime" < l."aE"
        OFFSET 0
      ) e
      WHERE e.cid IN (SELECT id FROM roster)
      UNION ALL
      SELECT l.league, e.cid, 0, 0, 0, e.net, 1
      FROM lw l
      CROSS JOIN LATERAL (
        SELECT p."capperId" AS cid, ${pickNet} AS net
        FROM picks p
        WHERE ${decidedPicksOfLeague} AND p."gameTime" >= GREATEST(${trend}, l."aE") AND p."gameTime" < l."tS"
        OFFSET 0
      ) e
      WHERE e.cid IN (SELECT id FROM roster)
    ) u
    GROUP BY u.league, u.cid
    HAVING sum(u.d) >= 1
  `;
}

// The cappers with at least one pick posted (datePosted, any status) at or after `since`: the whole Eastern days
// after since's own day from the scoreboard's posted counters, since's own day from picks (picks_user_posted_idx).
export function scoreboardPostedSinceCappersSelect(scope: { userId: string; viewer?: ViewerScope; since: Date }): Prisma.Sql {
  const since = Prisma.sql`${scope.since.toISOString()}::timestamp`;
  return Prisma.sql`
    SELECT c."capperId" FROM capper_day_records c
    WHERE ${scoreboardScopeSql(scopeOf(scope))} AND c.day > ${eastern(since)}::date AND c."postedPicks" > 0
    UNION
    SELECT p."capperId" FROM picks p
    WHERE ${pickScopeSql(scopeOf(scope))} AND p."datePosted" >= ${since} AND p."datePosted" < ${dayStart(Prisma.sql`${eastern(since)}::date + 1`)}
  `;
}
