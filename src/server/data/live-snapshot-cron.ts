// live_snapshots' only writer: the /api/cron/live-snapshots cron, every 5 minutes (vercel.json).
// It grades nothing and has no cap: every user with a live pick gets a row on every live run.
//
// One run, at most four statements:
//   1. readGate: per feed sport, is there a started, ungraded pick that could still be in play
//      (PENDING, not an MLP, started within LIVE_WINDOW_MS, today's slate), or a pick graded in the
//      last FINAL_LOOKBACK_MS? Returns only the sports where either is true; none -> the run ends.
//   2. The score feeds of the sports with a started pick (readCronScores: the shared cache the Live board
//      reads when it is fresh, else the free feed directly - the cache serves expired entries, which put
//      every row one run behind). No database.
//   3. readBetKeys: the DISTINCT bet keys (BetKey, lib/live-portfolio.ts) of every user's PENDING
//      picks near a started feed game, one row per game with its markets as a JSON array. The app
//      values each key ONCE (valueBetKey, the same function the /picks page runs per pick). Egress
//      grows with the number of distinct markets in play, not with users or picks.
//   4. writeSnapshots: ONE INSERT ... SELECT. The keyed outcomes go in as array parameters; the SQL
//      joins every candidate user's slate picks to them, aggregates net cents and the six counts per
//      user and per sport ("bySport", lib/live-snapshot-by-sport.ts), and inserts the rows. Each pick
//      counts at most MARKET_PULSE_UNIT_CAP units (lib/market-pulse-cap.ts); stored units are untouched. It
//      returns one summary row (row counts by source), never the rows.
// Plus, in the first run of the 6 AM America/Chicago hour, the rollup and the 30-day cleanup.
//
// Who gets a row (source 1, LIVE_SOURCE): a user with at least one MOVABLE pick - WINNING, LOSING,
// TIED, or PENDING on a game that is scheduled or in play (BetKeyValue.movable) - once one of their
// handled picks has started. Handled = what grading handles: a league the score feed carries, not an
// MLP. MLP picks, other leagues, and picks the feed can't value (no feed match once started, a live
// game with no settle spec, postponed / cancelled) count as Pending but never keep a user writing.
// Final-but-ungraded picks (AWAITING_GRADE) don't either: no more flat tails. But when the last movable
// pick ends and a grade is still owed, ONE more row records that step (net, awaiting or graded changed
// from the user's last row), so the line ends where the page's number does.
// Delayed or missing scores hold: a league whose feed can't be read (keyUnreadable, lib/live-portfolio.ts)
// gets a user no row when their last row valued a pick of it - a row there would drop that value to 0.
// The final row (source 4, FINAL_SOURCE): exactly one when every handled pick of the slate is graded,
// for a user who wrote a live row since their last final row. Unhandled pending picks don't hold it.
//
// Why there is no "rows held vs rows expected" check any more: the old grade-picks snapshot compared
// the due-pending read (grading.ts dueCandidateSql: no MLP, and a `now` taken before grading) with an
// aggregate that counted every PENDING pick (MLPs included, a later `now`), and skipped the user when
// they differed (skippedMismatch). Here the picks are read and counted by the same statement at one
// `now`, so there is nothing to reconcile.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { addDaysToDateKey, easternDateRange, easternDefaultDayKey } from "@/lib/dates";
import { MAX_GAME_TIME_DRIFT_MS } from "@/lib/game-time-drift";
import { LIVE_WINDOW_MS } from "@/lib/pick-display";
import { keyUnreadable, valueBetKey, type BetKey, type BetKeyValue, type ScoresBySport } from "@/lib/live-portfolio";
import { FREE_SCORE_FEEDS, readFreshLiveScores } from "@/server/data/fresh-live-scores";
import { BY_SPORT_FIELDS, BY_SPORT_VERSION, type BySportField } from "@/lib/live-snapshot-by-sport";
import { SNAPSHOT_SOURCE } from "@/lib/live-points";
import type { SettleSpec } from "@/lib/settle";
import { getLiveScoresForSport, LIVE_SPORTS, toClientScores, type ScoreGame } from "@/server/data/odds";
import { WIN_UNITS } from "@/server/data/capper-list-aggregates";
import { MARKET_PULSE_UNIT_CAP } from "@/lib/market-pulse-cap";
import { liveSettleSpec } from "@/server/data/grading";
import { listLiveReadClients, type SharedSource } from "@/server/data/viewer-scope";

// live_snapshots.source (lib/live-points.ts).
export const LIVE_SOURCE = SNAPSHOT_SOURCE.live;
export const FINAL_SOURCE = SNAPSHOT_SOURCE.final;

// A pick graded this recently makes its user a final-row candidate. Several 5-minute runs wide, so a
// missed run or two still lands the final row; the INSERT's NOT EXISTS keeps it to one.
export const FINAL_LOOKBACK_MS = 30 * 60 * 1000;

// The feed sports (LIVE_SPORTS: also exactly the leagues grading handles, RESOLVABLE_SPORT_KEYS).
const FEED_SPORT_NAMES: string[] = LIVE_SPORTS.map((s) => s.label);
const KEY_BY_NAME = new Map<string, string>(LIVE_SPORTS.map((s) => [s.label, s.key]));

// ---------------------------------------------------------------------------
// The keyed outcome codes the INSERT reads (o.code), and what each counts as.
//   W / L / T     winning / losing / tied                     (movable)
//   P             pending, can still move                     (movable)
//   X             pending, can't move: the feed can't value it
//   AW/AL/AP/AN   final, awaiting grade: settles WIN / LOSS / PUSH / doesn't settle
//   H             pending, score delayed or missing (keyUnreadable): holds the user's row
// Set in SQL, never sent: G (graded), U (unhandled: MLP or a league the feed doesn't carry), and, for a
// pending pick whose key wasn't read (no started feed game near it), P when it starts later, else X.
export type KeyCode = "W" | "L" | "T" | "P" | "X" | "H" | "AW" | "AL" | "AP" | "AN";

export function codeOf(v: BetKeyValue): KeyCode {
  switch (v.state) {
    case "WINNING":
      return "W";
    case "LOSING":
      return "L";
    case "TIED":
      return "T";
    case "PENDING":
      return v.movable ? "P" : "X";
    case "AWAITING_GRADE":
      return v.settle === "WIN" ? "AW" : v.settle === "LOSS" ? "AL" : v.settle === "PUSH" ? "AP" : "AN";
  }
}

// ---------------------------------------------------------------------------
// Bet keys and their normalization
//
// A key's columns, as the key read returns them and as the INSERT gets them back. Matching is done
// in SQL on both sides by ONE expression (betKeySql), over values of the same SQL types: the pick's
// own columns on one side, the typed array parameters on the other. So the normalization is:
//   - gameTime      -> epoch milliseconds as bigint (timestamp(3): exact both ways)
//   - line          -> float8 rendered by float8out (shortest exact form: 4.5 and 4.50 are one float8,
//                      so one string), never a JS-formatted string
//   - enums         -> their text label
//   - each nullable column (gameNumber, line, pickedSide, betDetail) -> 'N' when NULL, else 'V' + value,
//     so NULL never equals any value (not even '' or 'N')
//   - joined with chr(31) (unit separator), then md5
export type BetKeyColumns = {
  sportId: string;
  homeTeam: string;
  awayTeam: string;
  gameTimeMs: number;
  gameNumber: number | null;
  betType: string;
  period: string;
  line: number | null;
  pickedSide: string | null;
  betDetail: string | null;
};

type KeySqlParts = { sid: Prisma.Sql; h: Prisma.Sql; a: Prisma.Sql; ms: Prisma.Sql; n: Prisma.Sql; b: Prisma.Sql; per: Prisma.Sql; l: Prisma.Sql; side: Prisma.Sql; d: Prisma.Sql };

const nv = (x: Prisma.Sql) => Prisma.sql`CASE WHEN ${x} IS NULL THEN 'N' ELSE 'V' || ${x} END`;

export function betKeySql(c: KeySqlParts): Prisma.Sql {
  return Prisma.sql`md5(concat_ws(chr(31), ${c.sid}, ${c.h}, ${c.a}, (${c.ms})::bigint::text, ${nv(Prisma.sql`(${c.n})::text`)}, ${c.b}, ${c.per}, ${nv(Prisma.sql`(${c.l})::float8::text`)}, ${nv(c.side)}, ${nv(c.d)}))`;
}

// The pick side of the match.
const PICK_KEY = betKeySql({
  sid: Prisma.sql`p."sportId"`,
  h: Prisma.sql`p."homeTeam"`,
  a: Prisma.sql`p."awayTeam"`,
  ms: Prisma.sql`floor(extract(epoch FROM p."gameTime") * 1000)`,
  n: Prisma.sql`p."gameNumber"`,
  b: Prisma.sql`p."betType"::text`,
  per: Prisma.sql`p.period::text`,
  l: Prisma.sql`p.line`,
  side: Prisma.sql`p."pickedSide"::text`,
  d: Prisma.sql`p."betDetail"`,
});

// The parameter side (the unnest alias x below).
const PARAM_KEY = betKeySql({
  sid: Prisma.sql`x.sid`,
  h: Prisma.sql`x.h`,
  a: Prisma.sql`x.a`,
  ms: Prisma.sql`floor(x.ms)`,
  n: Prisma.sql`x.n`,
  b: Prisma.sql`x.b`,
  per: Prisma.sql`x.per`,
  l: Prisma.sql`x.l`,
  side: Prisma.sql`x.side`,
  d: Prisma.sql`x.d`,
});

// ---------------------------------------------------------------------------
// 1. The gate

export type GateSport = { sportId: string; name: string; live: boolean; graded: boolean };

// An instant as the UTC `timestamp` every DateTime column here stores. A bare Date parameter is a
// timestamptz, and comparing it with a timestamp column casts through the session's TimeZone: right
// only when that is UTC (Supabase's default), 6 hours off on a server set to America/Chicago.
const utc = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

export async function readGate(now: Date, slateStart: Date, slateEnd: Date): Promise<GateSport[]> {
  const liveLo = utc(new Date(Math.max(slateStart.getTime(), now.getTime() - LIVE_WINDOW_MS)));
  const gradedSince = utc(new Date(now.getTime() - FINAL_LOOKBACK_MS));
  return prisma.$queryRaw<GateSport[]>`
    SELECT g."sportId", g.name, g.live, g.graded FROM (
      SELECT s.id AS "sportId", s.name,
        EXISTS (SELECT 1 FROM picks p WHERE p."sportId" = s.id AND p.status = 'PENDING' AND p."betType" <> 'MLP'
                  AND p."gameTime" >= ${liveLo} AND p."gameTime" <= ${utc(now)}) AS live,
        EXISTS (SELECT 1 FROM picks p WHERE p."sportId" = s.id AND p.status IN ('WIN', 'LOSS', 'PUSH')
                  AND p."gameTime" >= ${utc(slateStart)} AND p."gameTime" < ${utc(slateEnd)} AND p."gradedAt" > ${gradedSince}) AS graded
      FROM sports s WHERE s.name = ANY(${FEED_SPORT_NAMES}::text[])) g
    WHERE g.live OR g.graded`;
}

// ---------------------------------------------------------------------------
// 3. The distinct bet keys near started feed games

// Per sport, the game-time range whose picks can match a started feed game (live, final, or a
// scheduled game past its start time - a delayed start): within MAX_GAME_TIME_DRIFT_MS of the
// earliest and latest such game (matchFeedGame's own window), inside the slate. null = no such game,
// so none of the sport's picks can read anything but Pending, and none is read.
export function keyWindow(games: ScoreGame[], now: Date, slateStart: Date, slateEnd: Date): { lo: number; hi: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const g of games) {
    const t = Date.parse(g.commenceTime);
    if (!Number.isFinite(t)) continue;
    if (g.status === "live" || g.status === "final" || (g.status === "preview" && t <= now.getTime())) {
      min = Math.min(min, t);
      max = Math.max(max, t);
    }
  }
  if (min === Infinity) return null;
  const lo = Math.max(slateStart.getTime(), min - MAX_GAME_TIME_DRIFT_MS);
  const hi = Math.min(slateEnd.getTime() - 1, max + MAX_GAME_TIME_DRIFT_MS);
  return lo <= hi ? { lo, hi } : null;
}

type KeyGameRow = { s: bigint | number; h: string; a: string; t: number; n: number | null; m: [string, string, number | null, string | null, string | null][] };

export type KeyWindow = { sportId: string; lo: number; hi: number };

export async function readBetKeys(windows: KeyWindow[]): Promise<{ keys: BetKeyColumns[]; games: number; bytes: number }> {
  if (windows.length === 0) return { keys: [], games: 0, bytes: 0 };
  const rows = await prisma.$queryRaw<KeyGameRow[]>`
    SELECT k.s, k.h, k.a, floor(extract(epoch FROM k.gt) * 1000)::float8 AS t, k.n,
      json_agg(json_build_array(k.b, k.per, k.l, k.side, k.d)) AS m
    FROM (
      SELECT DISTINCT w.i AS s, p."homeTeam" AS h, p."awayTeam" AS a, p."gameTime" AS gt, p."gameNumber" AS n,
        p."betType"::text AS b, p.period::text AS per, p.line AS l, p."pickedSide"::text AS side, p."betDetail" AS d
      FROM unnest(${windows.map((w) => w.sportId)}::text[], ${windows.map((w) => w.lo)}::float8[], ${windows.map((w) => w.hi)}::float8[])
        WITH ORDINALITY AS w(sid, lo, hi, i)
      JOIN picks p ON p."sportId" = w.sid AND p.status = 'PENDING' AND p."betType" <> 'MLP'
        AND p."gameTime" >= to_timestamp(w.lo / 1000) AT TIME ZONE 'UTC' AND p."gameTime" <= to_timestamp(w.hi / 1000) AT TIME ZONE 'UTC'
    ) k
    GROUP BY k.s, k.h, k.a, k.gt, k.n`;
  const keys: BetKeyColumns[] = [];
  let bytes = 0;
  for (const r of rows) {
    const sportId = windows[Number(r.s) - 1].sportId;
    bytes += JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? Number(v) : v)).length;
    for (const [betType, period, line, pickedSide, betDetail] of r.m) {
      keys.push({ sportId, homeTeam: r.h, awayTeam: r.a, gameTimeMs: Number(r.t), gameNumber: r.n, betType, period, line, pickedSide, betDetail });
    }
  }
  return { keys, games: rows.length, bytes };
}

// The key's settle spec, resolved exactly as toLivePortfolioRows resolves it for the /picks page.
export function specForKey(k: BetKeyColumns, sportKey: string | null): SettleSpec | null {
  return liveSettleSpec({
    betType: k.betType,
    period: k.period,
    betDetail: k.betDetail,
    homeTeam: k.homeTeam,
    awayTeam: k.awayTeam,
    line: k.line,
    pickedSide: k.pickedSide as Parameters<typeof liveSettleSpec>[0]["pickedSide"],
    sportKey,
  });
}

// Each key valued once (pure).
export function valueKeys(keys: BetKeyColumns[], sportKeyById: Map<string, string>, scores: ScoresBySport, now: Date): KeyCode[] {
  return keys.map((k) => {
    const sportKey = sportKeyById.get(k.sportId) ?? null;
    const key: BetKey = { sportKey, homeTeam: k.homeTeam, awayTeam: k.awayTeam, gameTimeIso: new Date(k.gameTimeMs).toISOString(), gameNumber: k.gameNumber, spec: specForKey(k, sportKey) };
    return keyUnreadable(key, scores, now) ? "H" : codeOf(valueBetKey(key, scores, now));
  });
}

// ---------------------------------------------------------------------------
// 4. The INSERT ... SELECT

// Each bySport array position, from BY_SPORT_FIELDS: the SQL builds the array in that order.
const BY_SPORT_SQL: Record<BySportField, Prisma.Sql> = {
  netCents: Prisma.sql`ps.cents`,
  winning: Prisma.sql`ps.w`,
  losing: Prisma.sql`ps.l`,
  tied: Prisma.sql`ps.t`,
  pending: Prisma.sql`ps.pending`,
  awaitingGrade: Prisma.sql`ps.awaiting`,
  graded: Prisma.sql`ps.graded`,
};
export const BY_SPORT_ARRAY_SQL = Prisma.sql`jsonb_build_array(${Prisma.join(BY_SPORT_FIELDS.map((f) => BY_SPORT_SQL[f]))})`;

// The fields of a stored bySport entry that mean a pick of that sport had a value to hold.
const VALUED_FIELDS: BySportField[] = ["winning", "losing", "tied", "awaitingGrade"];

// JS's Math.round(Math.round(x * 100) / 100 * 100) (computeLivePortfolio's round2, then the old
// snapshot's cents): Math.round is floor(x + 0.5), never Postgres' round().
const cents = (x: Prisma.Sql) => Prisma.sql`floor(floor((${x}) * 100 + 0.5) / 100 * 100 + 0.5)::int`;

export type WriteResult = { users: number; liveRows: number; finalRows: number };

export type WriteParams = {
  slateDate: string;
  slateStart: Date;
  slateEnd: Date;
  now: Date;
  liveSportIds: string[];
  gradedSportIds: string[];
  // Leagues whose feed couldn't be read this run: their started pending picks hold.
  heldSportIds: string[];
  keys: BetKeyColumns[];
  codes: KeyCode[];
  // Private clients reading the source live (viewer-scope.ts): each gets a row from their own non-copy picks plus the
  // source's, whenever the source or they have a relevant pick. Omitted or empty: today's query, unchanged.
  clients?: (SharedSource & { viewerId: string })[];
};

export async function writeSnapshots(w: WriteParams): Promise<WriteResult> {
  const liveLo = utc(new Date(Math.max(w.slateStart.getTime(), w.now.getTime() - LIVE_WINDOW_MS)));
  const gradedSince = utc(new Date(w.now.getTime() - FINAL_LOOKBACK_MS));
  const now = utc(w.now);
  const slateStart = utc(w.slateStart);
  const slateEnd = utc(w.slateEnd);
  const col = <K extends keyof BetKeyColumns>(k: K) => w.keys.map((x) => x[k]);
  const clients = w.clients ?? [];
  // With live-read clients: lc maps each client to the source and window; a client is a candidate whenever the source
  // is, and their slate picks are their own non-copies plus the source's. Without any: the original join, untouched.
  const lcCte = clients.length
    ? Prisma.sql`lc(vid, src, from_ts) AS (
        SELECT * FROM unnest(${clients.map((c) => c.viewerId)}::text[], ${clients.map((c) => c.sourceUserId)}::text[],
          ${clients.map((c) => c.from.toISOString())}::timestamptz[]) AS x(vid, src, from_ts)
      ),`
    : Prisma.empty;
  const clientCand = clients.length
    ? Prisma.sql`UNION SELECT lc.vid AS "userId" FROM lc WHERE lc.src IN (SELECT "userId" FROM cand0)`
    : Prisma.empty;
  const pickJoin = clients.length
    ? Prisma.sql`LEFT JOIN lc ON lc.vid = c."userId"
      JOIN picks p ON (
          (p."userId" = c."userId" AND (lc.vid IS NULL OR NOT p."isRecipientCopy"))
          OR (lc.vid IS NOT NULL AND p."userId" = lc.src AND NOT p."isRecipientCopy" AND p."gameTime" >= (lc.from_ts AT TIME ZONE 'UTC')))
        AND p."gameTime" >= ${slateStart} AND p."gameTime" < ${slateEnd} AND p.status <> 'CANCELLED'`
    : Prisma.sql`JOIN picks p ON p."userId" = c."userId" AND p."gameTime" >= ${slateStart} AND p."gameTime" < ${slateEnd} AND p.status <> 'CANCELLED'`;
  const [r] = await prisma.$queryRaw<{ users: number; liveRows: number; finalRows: number }[]>`
    WITH o AS (
      SELECT ${PARAM_KEY} AS k, x.code
      FROM unnest(${col("sportId")}::text[], ${col("homeTeam")}::text[], ${col("awayTeam")}::text[], ${col("gameTimeMs")}::float8[],
        ${col("gameNumber")}::int[], ${col("betType")}::text[], ${col("period")}::text[], ${col("line")}::float8[],
        ${col("pickedSide")}::text[], ${col("betDetail")}::text[], ${w.codes}::text[])
        AS x(sid, h, a, ms, n, b, per, l, side, d, code)
    ),
    ${lcCte}
    cand0 AS (
      SELECT p."userId" FROM picks p
      WHERE p."sportId" = ANY(${w.liveSportIds}::text[]) AND p.status = 'PENDING' AND p."betType" <> 'MLP'
        AND p."gameTime" >= ${liveLo} AND p."gameTime" <= ${now}
      UNION
      SELECT p."userId" FROM picks p
      WHERE p."sportId" = ANY(${w.gradedSportIds}::text[]) AND p.status IN ('WIN', 'LOSS', 'PUSH')
        AND p."gameTime" >= ${slateStart} AND p."gameTime" < ${slateEnd} AND p."gradedAt" > ${gradedSince}
    ),
    cand AS (SELECT "userId" FROM cand0 ${clientCand}),
    sp AS (
      SELECT c."userId", s.name AS sport, LEAST(p.units, ${MARKET_PULSE_UNIT_CAP}::float8) AS units, p.odds,
        (p."gameTime" <= ${now} AND p."betType" <> 'MLP' AND s.name = ANY(${FEED_SPORT_NAMES}::text[])) AS started,
        (p.status = 'PENDING' AND p."betType" <> 'MLP' AND p."gameTime" >= ${liveLo} AND p."gameTime" <= ${now}
          AND (p."sportId" = ANY(${w.heldSportIds}::text[]) OR COALESCE(o.code = 'H', false))) AS held,
        CASE
          WHEN p.status <> 'PENDING' THEN 'G' || p.status::text
          WHEN p."betType" = 'MLP' OR NOT (s.name = ANY(${FEED_SPORT_NAMES}::text[])) THEN 'U'
          ELSE COALESCE(o.code, CASE WHEN p."gameTime" > ${now} THEN 'P' ELSE 'X' END)
        END AS code
      FROM cand c
      ${pickJoin}
      JOIN sports s ON s.id = p."sportId"
      LEFT JOIN o ON p.status = 'PENDING' AND o.k = ${PICK_KEY}
    ),
    ps AS (
      SELECT x.*, ${cents(Prisma.sql`x.net`)} AS cents FROM (
        SELECT p."userId", p.sport,
          COALESCE(sum(${WIN_UNITS}) FILTER (WHERE p.code = 'GWIN' AND p.odds <> 0), 0)::float8 AS win_units,
          COALESCE(sum(p.units) FILTER (WHERE p.code = 'GLOSS'), 0)::float8 AS loss_units,
          COALESCE(sum(${WIN_UNITS}) FILTER (WHERE p.code IN ('W', 'AW') AND p.odds <> 0), 0)::float8 AS live_win,
          COALESCE(sum(p.units) FILTER (WHERE p.code IN ('L', 'AL')), 0)::float8 AS live_loss,
          (count(*) FILTER (WHERE p.code = 'W'))::int AS w,
          (count(*) FILTER (WHERE p.code = 'L'))::int AS l,
          (count(*) FILTER (WHERE p.code = 'T'))::int AS t,
          (count(*) FILTER (WHERE p.code IN ('P', 'X', 'H', 'U')))::int AS pending,
          (count(*) FILTER (WHERE p.code LIKE 'A%'))::int AS awaiting,
          (count(*) FILTER (WHERE p.code LIKE 'G%'))::int AS graded,
          (count(*) FILTER (WHERE p.code IN ('W', 'L', 'T', 'P')))::int AS movable,
          (count(*) FILTER (WHERE p.code NOT LIKE 'G%' AND p.code <> 'U'))::int AS blocking,
          bool_or(p.started) AS started,
          bool_or(p.held) AS held
        FROM sp p
        GROUP BY p."userId", p.sport
      ) y
      CROSS JOIN LATERAL (SELECT y.*, y.win_units - y.loss_units + y.live_win - y.live_loss AS net) x
    ),
    pu AS (
      SELECT ps."userId",
        ${cents(Prisma.sql`sum(ps.win_units) - sum(ps.loss_units) + sum(ps.live_win) - sum(ps.live_loss)`)} AS cents,
        sum(ps.w)::int AS w, sum(ps.l)::int AS l, sum(ps.t)::int AS t, sum(ps.pending)::int AS pending,
        sum(ps.awaiting)::int AS awaiting, sum(ps.graded)::int AS graded,
        sum(ps.movable)::int AS movable, sum(ps.blocking)::int AS blocking, bool_or(ps.started) AS started,
        jsonb_build_object('v', ${BY_SPORT_VERSION}::int, 's', jsonb_object_agg(ps.sport, ${BY_SPORT_ARRAY_SQL})) AS "bySport"
      FROM ps
      GROUP BY ps."userId"
    ),
    ins AS (
      INSERT INTO live_snapshots ("userId", "slateDate", ts, "netCents", winning, losing, tied, pending, "awaitingGrade", graded, "bySport", source)
      SELECT u."userId", ${w.slateDate}::date, (now() AT TIME ZONE 'UTC')::timestamp(3), u.cents,
        u.w, u.l, u.t, u.pending, u.awaiting, u.graded, u."bySport",
        CASE WHEN u.movable > 0 OR u.blocking > 0 THEN ${LIVE_SOURCE}::smallint ELSE ${FINAL_SOURCE}::smallint END
      FROM pu u
      LEFT JOIN LATERAL (
        SELECT s."netCents", s."awaitingGrade", s.graded, s."bySport" FROM live_snapshots s
        WHERE s."userId" = u."userId" AND s."slateDate" = ${w.slateDate}::date
        ORDER BY s.ts DESC LIMIT 1) prev ON true
      WHERE NOT EXISTS (
          SELECT 1 FROM ps h
          WHERE h."userId" = u."userId" AND h.held
            AND (${Prisma.join(VALUED_FIELDS.map((f) => Prisma.sql`COALESCE((prev."bySport" -> 's' -> h.sport ->> ${BY_SPORT_FIELDS.indexOf(f)}::int)::int, 0)`), " + ")}) > 0)
        AND ((u.movable > 0 AND u.started)
          OR (u.movable = 0 AND u.blocking > 0 AND prev."netCents" IS NOT NULL
              AND (prev."netCents", prev."awaitingGrade", prev.graded) IS DISTINCT FROM (u.cents, u.awaiting, u.graded))
          OR (u.movable = 0 AND u.blocking = 0 AND EXISTS (
              SELECT 1 FROM live_snapshots s
              WHERE s."userId" = u."userId" AND s."slateDate" = ${w.slateDate}::date AND s.source = ${LIVE_SOURCE}
                AND NOT EXISTS (
                  SELECT 1 FROM live_snapshots f
                  WHERE f."userId" = u."userId" AND f."slateDate" = ${w.slateDate}::date AND f.source = ${FINAL_SOURCE} AND f.ts >= s.ts))))
      RETURNING source
    )
    SELECT (SELECT count(*) FROM pu)::int AS users,
      (SELECT count(*) FROM ins WHERE source = ${LIVE_SOURCE})::int AS "liveRows",
      (SELECT count(*) FROM ins WHERE source = ${FINAL_SOURCE})::int AS "finalRows"`;
  return r ?? { users: 0, liveRows: 0, finalRows: 0 };
}

// ---------------------------------------------------------------------------
// The run

export type LiveSnapshotRunSummary = {
  at: string;
  slateDate: string;
  idle: boolean;
  // Feed sports with a started, ungraded pick / with a pick graded in the last FINAL_LOOKBACK_MS.
  liveSports: string[];
  gradedSports: string[];
  // Games per feed read; sports whose feed failed (their keys aren't read: they read Pending).
  feeds: Record<string, number>;
  feedErrors: string[];
  keyGames: number;
  keys: number;
  // Bytes of the key rows as JSON: the egress proxy for the one read that grows with the slate.
  keyBytes: number;
  codes: Partial<Record<KeyCode, number>>;
  users: number;
  liveRows: number;
  finalRows: number;
  ms: { gate: number; feeds: number; keys: number; value: number; insert: number; total: number };
  maintenance: MaintenanceResult | null;
};

export type LiveSnapshotDeps = {
  getScores: (sportKey: string) => Promise<ScoreGame[]>;
};

// Never an expired cache entry for a free feed; a feed that can't be read throws (its picks hold).
async function readCronScores(sportKey: string): Promise<ScoreGame[]> {
  if (!FREE_SCORE_FEEDS.has(sportKey)) return getLiveScoresForSport(sportKey);
  const read = await readFreshLiveScores(sportKey, new Date());
  if (read.kind === "UNAVAILABLE") throw new Error("score feed unavailable");
  return read.scores;
}

const defaultDeps: LiveSnapshotDeps = { getScores: readCronScores };

export async function runLiveSnapshots(now: Date, deps: LiveSnapshotDeps = defaultDeps): Promise<LiveSnapshotRunSummary> {
  const t0 = Date.now();
  let lap = t0;
  const split = () => {
    const n = Date.now();
    const ms = n - lap;
    lap = n;
    return ms;
  };
  const slateDate = easternDefaultDayKey(now);
  const { start: slateStart, end: slateEnd } = easternDateRange(slateDate, slateDate);
  const summary: LiveSnapshotRunSummary = {
    at: now.toISOString(),
    slateDate,
    idle: true,
    liveSports: [],
    gradedSports: [],
    feeds: {},
    feedErrors: [],
    keyGames: 0,
    keys: 0,
    keyBytes: 0,
    codes: {},
    users: 0,
    liveRows: 0,
    finalRows: 0,
    ms: { gate: 0, feeds: 0, keys: 0, value: 0, insert: 0, total: 0 },
    maintenance: null,
  };

  const gate = await readGate(now, slateStart, slateEnd);
  summary.ms.gate = split();
  const live = gate.filter((g) => g.live);
  const graded = gate.filter((g) => g.graded);
  summary.liveSports = live.map((g) => g.name);
  summary.gradedSports = graded.map((g) => g.name);

  if (gate.length > 0) {
    summary.idle = false;
    // 2. Feeds, only for sports with a started pick; the browser's shape (toClientScores).
    const scores: ScoresBySport = {};
    const sportKeyById = new Map<string, string>();
    const windows: KeyWindow[] = [];
    const heldSportIds: string[] = [];
    await Promise.all(
      live.map(async (g) => {
        const sportKey = KEY_BY_NAME.get(g.name);
        if (!sportKey) return;
        sportKeyById.set(g.sportId, sportKey);
        try {
          const games = toClientScores(await deps.getScores(sportKey));
          scores[sportKey] = games;
          summary.feeds[g.name] = games.length;
          // No game at all on the slate: that date's request failed (it reads as "no events").
          if (!games.some((x) => Date.parse(x.commenceTime) >= slateStart.getTime() && Date.parse(x.commenceTime) < slateEnd.getTime())) heldSportIds.push(g.sportId);
          const win = keyWindow(games, now, slateStart, slateEnd);
          if (win) windows.push({ sportId: g.sportId, ...win });
        } catch (err) {
          summary.feedErrors.push(g.name);
          heldSportIds.push(g.sportId);
          console.error("[live-snapshots] score feed failed:", g.name, err instanceof Error ? err.message : String(err));
        }
      })
    );
    summary.ms.feeds = split();

    // 3. Each distinct key, valued once.
    const { keys, games, bytes } = await readBetKeys(windows);
    summary.ms.keys = split();
    const codes = valueKeys(keys, sportKeyById, scores, now);
    for (const c of codes) summary.codes[c] = (summary.codes[c] ?? 0) + 1;
    summary.keyGames = games;
    summary.keys = keys.length;
    summary.keyBytes = bytes;
    summary.ms.value = split();

    // 4. Every user's row, in SQL.
    const r = await writeSnapshots({
      slateDate,
      slateStart,
      slateEnd,
      now,
      liveSportIds: live.map((g) => g.sportId),
      gradedSportIds: graded.map((g) => g.sportId),
      heldSportIds,
      keys,
      codes,
      clients: await listLiveReadClients(now),
    });
    summary.users = r.users;
    summary.liveRows = r.liveRows;
    summary.finalRows = r.finalRows;
    summary.ms.insert = split();
  }

  const step = maintenanceStep(now);
  if (step !== null) summary.maintenance = await maintainLiveSnapshots(now, step);
  summary.ms.total = Date.now() - t0;
  return summary;
}

// ---------------------------------------------------------------------------
// Rollup + cleanup
//
// In the first four runs of the 6 AM America/Chicago hour (6:02, 6:07, 6:12, 6:17 CT), one step each.
// By then the default /picks day has rolled over (4 AM ET); every cut is counted from that day, so a
// slate is never touched while its late West Coast and overtime games can still be running.
export const CLEANUP_HOUR_CHICAGO = 6;

export function chicagoHour(now: Date): number {
  return Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", hourCycle: "h23" }).formatToParts(now).find((p) => p.type === "hour")?.value
  );
}

// The 6 AM CT hour (sent-parlay-settle.ts keys its own daily cleanup on this too).
export function cleanupDue(now: Date): boolean {
  return chicagoHour(now) === CLEANUP_HOUR_CHICAGO;
}

// One maintenance step per 5-minute run of that hour, so no single run carries all of it (10k-user
// benchmark, 2026-12-07: one unreduced slate ~19 s, all three at once ~57 s against the 60 s limit).
// Step i runs in minutes [5i, 5i + 5) (Chicago's offset is whole hours, so its minutes are UTC's):
// 0..ROLLUP_CATCH_UP_SLATES-1 roll up slate today-(FULL_RESOLUTION_SLATES + i), then one 30-day cleanup.
export function maintenanceStep(now: Date): number | null {
  if (!cleanupDue(now)) return null;
  const step = Math.floor(now.getUTCMinutes() / 5);
  return step < MAINTENANCE_STEPS ? step : null;
}

export function maintenanceDue(now: Date): boolean {
  return maintenanceStep(now) !== null;
}

// Snapshot history is kept for this many slates before today's (2026-12-07: 30-day retention).
export const RETENTION_DAYS = 30;
// Slates kept at full 5-minute resolution: today's and the 2 before it (the 3-day chart).
export const FULL_RESOLUTION_SLATES = 3;
// Older slates keep the last row of each 15-minute bucket (and always the final row).
export const ROLLUP_BUCKET_SECONDS = 15 * 60;
// The rollup re-checks this many of the newest rolled-up slates each day, so a missed day catches up.
export const ROLLUP_CATCH_UP_SLATES = 3;
// The rollup steps, then the cleanup step.
export const MAINTENANCE_STEPS = ROLLUP_CATCH_UP_SLATES + 1;

// The oldest slate kept: today's default /picks day minus RETENTION_DAYS. Rows of an earlier slate are deleted.
export function cleanupCutoffDayKey(now: Date): string {
  return addDaysToDateKey(easternDefaultDayKey(now), -RETENTION_DAYS);
}

// The one slate rollup step `step` reduces: today - (FULL_RESOLUTION_SLATES + step). Steps 0..2 cover
// today-3 (the slate that just left the 3-day chart), then today-4 and today-5 (catch-up for a missed day).
export function rollupSlate(now: Date, step: number): string {
  return addDaysToDateKey(easternDefaultDayKey(now), -(FULL_RESOLUTION_SLATES + step));
}

// APPROVED EXCEPTION to the project's delete-by-id rule (2026-12-01, extended to the rollup 2026-12-07):
// live_snapshots is a throwaway, per-slate table, and reading every id first would cost a read per row.
// These date-scoped DELETEs are allowed for THIS TABLE ONLY. Never copy them to another table.
export async function rollupLiveSnapshots(slate: string): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM live_snapshots d USING (
      SELECT r.id FROM (
        SELECT s.id, s.source, row_number() OVER (
          PARTITION BY s."userId", s."slateDate", floor(extract(epoch FROM s.ts) / ${ROLLUP_BUCKET_SECONDS})
          ORDER BY s.ts DESC, s.id DESC) AS rn
        FROM live_snapshots s
        WHERE s."slateDate" = ${slate}::date
      ) r
      WHERE r.rn > 1 AND r.source <> ${FINAL_SOURCE}
    ) x
    WHERE d.id = x.id`;
}

export async function cleanupLiveSnapshots(now: Date): Promise<number> {
  return prisma.$executeRaw(Prisma.sql`DELETE FROM live_snapshots WHERE "slateDate" < ${cleanupCutoffDayKey(now)}::date`);
}

export type MaintenanceResult = { step: number; slate: string | null; rolledUp: number; cleanedUp: number };

// One statement per step: a rollup of one slate, or the 30-day cleanup.
export async function maintainLiveSnapshots(now: Date, step: number): Promise<MaintenanceResult> {
  if (step < ROLLUP_CATCH_UP_SLATES) {
    const slate = rollupSlate(now, step);
    return { step, slate, rolledUp: await rollupLiveSnapshots(slate), cleanedUp: 0 };
  }
  return { step, slate: null, rolledUp: 0, cleanedUp: await cleanupLiveSnapshots(now) };
}
