import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { OddsGame } from "@/server/data/odds";

// Postgres-side projections of OddsSnapshot.data for the two model-engine
// readers that used to pull every full daily board into JS (a whole day's
// bookmaker x market payload is ~70-320 kB per snapshot; see the PR that added
// this file for measured numbers). Same idea as getOddsGameStubs in odds.ts:
// jsonb_array_elements / jsonb_agg inside Postgres, so only the handful of
// fields each reader actually looks at leave the database.
//
// Each projection returns SYNTHETIC OddsGame objects: one bookmaker holding
// exactly the market slices the existing JS helpers (moneylinePrice,
// totalLine, pregame-facts' findMarket) read. The synthetic shape is what
// keeps the semantics identical - the unchanged helpers run over it and pick
// the same first-match values the full board would have given them. Only
// homeTeam / awayTeam / commenceTime and those market slices are populated;
// nothing else on an OddsGame is read by these callers.

// jsonb_array_elements raises on a non-array, and a missing key yields SQL NULL.
// Both are "nothing here" to the old JS (which would have thrown on a
// malformed board rather than skipped it, so this is strictly more lenient).
const arr = (expr: string) => `(CASE WHEN jsonb_typeof(${expr}) = 'array' THEN ${expr} ELSE '[]'::jsonb END)`;

// [name, price] outcome pairs; price is omitted (not null) when the outcome had
// no price key, so the JS side sees `undefined` exactly as before.
const OUTCOME_PAIR = `CASE WHEN jsonb_exists(o.oc, 'price') THEN jsonb_build_array(o.oc->'name', o.oc->'price') ELSE jsonb_build_array(o.oc->'name') END`;

// Tendencies (moneylinePrice / totalLine): "first bookmaker that has it".
//   ml : the outcomes of each bookmaker's FIRST h2h market, flattened in
//        (bookmaker order, outcome order), keeping only the first outcome of
//        each distinct name. The first name match in that list is the first
//        name match moneylinePrice would find bookmaker by bookmaker: any
//        later outcome with the same name could never be the first match for
//        a query its earlier twin didn't already answer. (A board lists every
//        bookmaker's pair of outcomes; this keeps two entries per game.)
//   pt : the first outcome carrying a `point` key, walking bookmakers in order
//        and using each bookmaker's FIRST totals market - totalLine's rule,
//        including its `!== undefined` (an explicit JSON null point counts).
const TENDENCY_COLS = `
         g.ord::int AS ord,
         g.game->'homeTeam' AS "homeTeam",
         g.game->'awayTeam' AS "awayTeam",
         g.game->'commenceTime' AS "commenceTime",
         (SELECT COALESCE(jsonb_agg(d.pair ORDER BY d.bord, d.oord), '[]'::jsonb)
            FROM (
              SELECT DISTINCT ON (o.oc->'name') b.bord, o.oord, ${OUTCOME_PAIR} AS pair
                FROM jsonb_array_elements(${arr("g.game->'bookmakers'")}) WITH ORDINALITY AS b(bk, bord)
                CROSS JOIN LATERAL (
                  SELECT m.mk FROM jsonb_array_elements(${arr("b.bk->'markets'")}) WITH ORDINALITY AS m(mk, mord)
                   WHERE m.mk->>'key' = 'h2h' ORDER BY m.mord LIMIT 1
                ) fm
                CROSS JOIN LATERAL jsonb_array_elements(${arr("fm.mk->'outcomes'")}) WITH ORDINALITY AS o(oc, oord)
               ORDER BY o.oc->'name', b.bord, o.oord
            ) d
         ) AS ml,
         (SELECT jsonb_build_array(o.oc->'point')
            FROM jsonb_array_elements(${arr("g.game->'bookmakers'")}) WITH ORDINALITY AS b(bk, bord)
            CROSS JOIN LATERAL (
              SELECT m.mk FROM jsonb_array_elements(${arr("b.bk->'markets'")}) WITH ORDINALITY AS m(mk, mord)
               WHERE m.mk->>'key' = 'totals' ORDER BY m.mord LIMIT 1
            ) fm
            CROSS JOIN LATERAL jsonb_array_elements(${arr("fm.mk->'outcomes'")}) WITH ORDINALITY AS o(oc, oord)
           WHERE jsonb_exists(o.oc, 'point')
           ORDER BY b.bord, o.oord LIMIT 1
         ) AS pt`;

// Pregame facts (pregame-facts.ts findMarket): "first bookmaker that carries the
// market", then that ONE market's outcomes.
//   ml : all outcomes of the first bookmaker's first h2h market ([] if none).
//   pt : the first `point`-bearing outcome of the first bookmaker's first totals
//        market (NULL if that market has none - the old code stopped at the
//        first bookmaker with a totals market too, it did not keep looking).
const PREGAME_COLS = `
         g.ord::int AS ord,
         g.game->'homeTeam' AS "homeTeam",
         g.game->'awayTeam' AS "awayTeam",
         g.game->'commenceTime' AS "commenceTime",
         (SELECT COALESCE(jsonb_agg(${OUTCOME_PAIR} ORDER BY o.oord), '[]'::jsonb)
            FROM (
              SELECT m.mk FROM jsonb_array_elements(${arr("g.game->'bookmakers'")}) WITH ORDINALITY AS b(bk, bord)
               CROSS JOIN LATERAL jsonb_array_elements(${arr("b.bk->'markets'")}) WITH ORDINALITY AS m(mk, mord)
               WHERE m.mk->>'key' = 'h2h' ORDER BY b.bord, m.mord LIMIT 1
            ) fm
            CROSS JOIN LATERAL jsonb_array_elements(${arr("fm.mk->'outcomes'")}) WITH ORDINALITY AS o(oc, oord)
         ) AS ml,
         (SELECT jsonb_build_array(o.oc->'point')
            FROM (
              SELECT m.mk FROM jsonb_array_elements(${arr("g.game->'bookmakers'")}) WITH ORDINALITY AS b(bk, bord)
               CROSS JOIN LATERAL jsonb_array_elements(${arr("b.bk->'markets'")}) WITH ORDINALITY AS m(mk, mord)
               WHERE m.mk->>'key' = 'totals' ORDER BY b.bord, m.mord LIMIT 1
            ) fm
            CROSS JOIN LATERAL jsonb_array_elements(${arr("fm.mk->'outcomes'")}) WITH ORDINALITY AS o(oc, oord)
           WHERE jsonb_exists(o.oc, 'point')
           ORDER BY o.oord LIMIT 1
         ) AS pt`;

type ProjectionRow = {
  ord: number;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
  ml: unknown[][];
  pt: [number | null] | null;
};

// Rebuilds the minimal OddsGame the unchanged helpers read (see header).
export function synthesizeOddsGame(row: ProjectionRow): OddsGame {
  const outcomes = row.ml.map((pair) => (pair.length > 1 ? { name: pair[0], price: pair[1] } : { name: pair[0] }));
  const markets: { key: string; outcomes: unknown[] }[] = [{ key: "h2h", outcomes }];
  if (row.pt) markets.push({ key: "totals", outcomes: [{ point: row.pt[0] }] });
  return {
    homeTeam: row.homeTeam,
    awayTeam: row.awayTeam,
    commenceTime: row.commenceTime,
    bookmakers: [{ markets }],
  } as unknown as OddsGame;
}

// Every OddsSnapshot game for a sport, in (fetchDate, position-in-board)
// order, as synthetic OddsGames for recomputeTeamTendencies. The old code
// flattened `findMany({ where: { sportKey } })` with NO orderBy, i.e. whatever
// order the heap happened to return; ties between duplicate appearances of one
// game (identical commenceTime across several daily snapshots) resolve to the
// first in that array, so the order is now pinned to fetchDate ascending -
// which is also the order the heap has in practice (one row inserted per day).
export async function getOddsGamesForTendencies(sportKey: string): Promise<{ games: OddsGame[]; snapshotCount: number }> {
  const [rows, counts] = await Promise.all([
    prisma.$queryRaw<ProjectionRow[]>(Prisma.sql`
      SELECT ${Prisma.raw(TENDENCY_COLS)}
      FROM odds_snapshots s
      CROSS JOIN LATERAL jsonb_array_elements(${Prisma.raw(arr("s.data"))}) WITH ORDINALITY AS g(game, ord)
      WHERE s."sportKey" = ${sportKey}
      ORDER BY s."fetchDate", g.ord`),
    prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM odds_snapshots WHERE "sportKey" = ${sportKey}`),
  ]);
  return { games: rows.map(synthesizeOddsGame), snapshotCount: counts[0]?.n ?? 0 };
}

// One day's board for pregame-facts / the pregame sync, in board order. No
// snapshot row and an empty board both come back as [] - the only caller
// treats them identically (no candidate game -> null).
export async function getPregameSnapshotGames(sportKey: string, fetchDate: string): Promise<OddsGame[]> {
  const rows = await prisma.$queryRaw<ProjectionRow[]>(Prisma.sql`
    SELECT ${Prisma.raw(PREGAME_COLS)}
    FROM odds_snapshots s
    CROSS JOIN LATERAL jsonb_array_elements(${Prisma.raw(arr("s.data"))}) WITH ORDINALITY AS g(game, ord)
    WHERE s."sportKey" = ${sportKey} AND s."fetchDate" = ${fetchDate}
    ORDER BY g.ord`);
  return rows.map(synthesizeOddsGame);
}

// The most recent snapshot by fetchDate (what `findFirst({ orderBy: { fetchDate:
// "desc" } })` returned), or null when the sport has none.
export async function getLatestPregameSnapshot(sportKey: string): Promise<{ fetchDate: string; games: OddsGame[] } | null> {
  const latest = await prisma.$queryRaw<{ fetchDate: string }[]>(Prisma.sql`
    SELECT "fetchDate" FROM odds_snapshots WHERE "sportKey" = ${sportKey} ORDER BY "fetchDate" DESC LIMIT 1`);
  if (latest.length === 0) return null;
  return { fetchDate: latest[0].fetchDate, games: await getPregameSnapshotGames(sportKey, latest[0].fetchDate) };
}

// The ONLY places the app reads odds_snapshots.data whole (odds-snapshot-data-reads-acceptance-test.ts holds every
// other file to that): the day's full games, for the readers that genuinely need every game with every book and
// market (getOddsForSport's today read, getPastDayOddsForSport). null when the row doesn't exist.
export async function readSnapshotData(sportKey: string, fetchDate: string): Promise<OddsGame[] | null> {
  const row = await prisma.oddsSnapshot.findUnique({
    where: { sportKey_fetchDate: { sportKey, fetchDate } },
    select: { data: true },
  });
  return row ? (row.data as unknown as OddsGame[]) : null;
}

// Full games of the (sportKey, fetchDate) row, only those whose `id` is in `eventIds`, each with its 1-based position
// in the row (`ord`). The rest of the board never leaves Postgres. An import prices its matched games from these
// (odds.ts createRequestOddsLoader).
//
// kind "batch": the invocation's one read for this (sport, day) - every candidate game its items can match.
// kind "fallback": a game that read did not carry (a match the candidates missed, a stale entry's background
// refresh). A different statement shape (IN (SELECT unnest ...) vs = ANY), so pg_stat_statements - and the DB
// Monitor's "Odds events fallback read" label - count it apart from the batch read.
export type OddsEventRow = { ord: number; game: OddsGame };
export async function readOddsEvents(sportKey: string, fetchDate: string, eventIds: string[], kind: "batch" | "fallback"): Promise<OddsEventRow[]> {
  if (eventIds.length === 0) return [];
  const rows =
    kind === "batch"
      ? await prisma.$queryRaw<OddsEventRow[]>(Prisma.sql`
    SELECT /* odds-events:batch */ g.ord::int AS ord, g.elem AS game
    FROM odds_snapshots s
    CROSS JOIN LATERAL jsonb_array_elements(${Prisma.raw(arr("s.data"))}) WITH ORDINALITY AS g(elem, ord)
    WHERE s."sportKey" = ${sportKey} AND s."fetchDate" = ${fetchDate} AND g.elem->>'id' = ANY(${eventIds}::text[])
    ORDER BY g.ord`)
      : await prisma.$queryRaw<OddsEventRow[]>(Prisma.sql`
    SELECT /* odds-events:fallback */ g.ord::int AS ord, g.elem AS game
    FROM odds_snapshots s
    CROSS JOIN LATERAL jsonb_array_elements(${Prisma.raw(arr("s.data"))}) WITH ORDINALITY AS g(elem, ord)
    WHERE s."sportKey" = ${sportKey} AND s."fetchDate" = ${fetchDate} AND g.elem->>'id' IN (SELECT unnest(${eventIds}::text[]))
    ORDER BY g.ord`);
  return rows.map((r) => ({ ord: Number(r.ord), game: r.game }));
}

// What the event-level prop seeds (nfl-prop-odds.ts, nhl-goal-scorer-odds.ts) need to choose their games, when they
// do not have them in memory (the 16:30 ET NHL cron, a refresh-odds re-run that found the row already there): each
// game's identity and start, and which market keys any of its books already carries. ~200-400 B a game, ~5 KB a
// board, instead of the 0.1-1 MB row. null when the row doesn't exist.
export type OddsEventSummary = Pick<OddsGame, "id" | "sportKey" | "homeTeam" | "awayTeam" | "commenceTime"> & { marketKeys: string[] };
export async function readOddsEventSummaries(sportKey: string, fetchDate: string): Promise<OddsEventSummary[] | null> {
  const rows = await prisma.$queryRaw<{ games: OddsEventSummary[] }[]>(Prisma.sql`
    SELECT /* odds-event-summaries */ COALESCE(
             (SELECT jsonb_agg(
                       jsonb_build_object(
                         'id', g.elem->'id', 'sportKey', g.elem->'sportKey', 'homeTeam', g.elem->'homeTeam',
                         'awayTeam', g.elem->'awayTeam', 'commenceTime', g.elem->'commenceTime',
                         'marketKeys', (SELECT COALESCE(jsonb_agg(DISTINCT m.mk->>'key'), '[]'::jsonb)
                                          FROM jsonb_array_elements(${Prisma.raw(arr("g.elem->'bookmakers'"))}) AS b(bk)
                                          CROSS JOIN LATERAL jsonb_array_elements(${Prisma.raw(arr("b.bk->'markets'"))}) AS m(mk)))
                       ORDER BY g.ord)
                FROM jsonb_array_elements(${Prisma.raw(arr("s.data"))}) WITH ORDINALITY AS g(elem, ord)),
             '[]'::jsonb) AS games
    FROM odds_snapshots s
    WHERE s."sportKey" = ${sportKey} AND s."fetchDate" = ${fetchDate}`);
  return rows.length > 0 ? rows[0].games : null;
}

// The row's games with freshly fetched event-level bookmakers merged in, computed in Postgres: `upd` is a jsonb object
// { eventId: [bookmaker, ...] }. Exactly mergePropBookmakersIntoGame (nfl-prop-odds.ts), per game named in `upd`:
//   - a book the game already lists (its FIRST book with that key) gets each fetched market in place of its first
//     market with the same key, and every other fetched market appended, in fetched order;
//   - a fetched book the game does not list is appended whole, in fetched order;
//   - every other game, book and market is left exactly as it was, in its place.
// (The Odds API never returns one book twice for an event; for that impossible input the JS would fold the copies
// together and this keeps the first.) Shared by the UPDATE below and its tests, which run it as a plain SELECT.
export function mergedEventBookmakersSql(dataExpr: string, updExpr: string): string {
  const em = arr("eb.bk->'markets'");
  const pm = arr("pb.bk->'markets'");
  const books = arr("g.elem->'bookmakers'");
  const fetched = `${arr(`${updExpr} -> (g.elem->>'id')`)}`;
  const mergedMarkets = `
    (SELECT COALESCE(jsonb_agg(x.mk ORDER BY x.grp, x.o), '[]'::jsonb) FROM (
       SELECT 0 AS grp, e.o,
              CASE WHEN e.o = (SELECT min(e2.o) FROM jsonb_array_elements(${em}) WITH ORDINALITY AS e2(mk, o) WHERE e2.mk->>'key' = e.mk->>'key')
                   THEN COALESCE((SELECT p.mk FROM jsonb_array_elements(${pm}) WITH ORDINALITY AS p(mk, o) WHERE p.mk->>'key' = e.mk->>'key' ORDER BY p.o DESC LIMIT 1), e.mk)
                   ELSE e.mk END AS mk
         FROM jsonb_array_elements(${em}) WITH ORDINALITY AS e(mk, o)
       UNION ALL
       SELECT 1, min(p.o), (array_agg(p.mk ORDER BY p.o DESC))[1]
         FROM jsonb_array_elements(${pm}) WITH ORDINALITY AS p(mk, o)
        WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(${em}) AS e3(mk) WHERE e3.mk->>'key' = p.mk->>'key')
        GROUP BY p.mk->>'key'
     ) x)`;
  const mergedBooks = `
    (SELECT COALESCE(jsonb_agg(y.bk ORDER BY y.grp, y.o), '[]'::jsonb) FROM (
       SELECT 0 AS grp, eb.o,
              CASE WHEN pb.bk IS NOT NULL
                        AND eb.o = (SELECT min(b2.o) FROM jsonb_array_elements(${books}) WITH ORDINALITY AS b2(bk, o) WHERE b2.bk->>'key' = eb.bk->>'key')
                   THEN eb.bk || jsonb_build_object('markets', ${mergedMarkets})
                   ELSE eb.bk END AS bk
         FROM jsonb_array_elements(${books}) WITH ORDINALITY AS eb(bk, o)
         LEFT JOIN LATERAL (
           SELECT f.bk FROM jsonb_array_elements(${fetched}) WITH ORDINALITY AS f(bk, o) WHERE f.bk->>'key' = eb.bk->>'key' ORDER BY f.o LIMIT 1
         ) pb ON true
       UNION ALL
       SELECT 1, min(f.o), (array_agg(f.bk ORDER BY f.o))[1]
         FROM jsonb_array_elements(${fetched}) WITH ORDINALITY AS f(bk, o)
        WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(${books}) AS b3(bk) WHERE b3.bk->>'key' = f.bk->>'key')
        GROUP BY f.bk->>'key'
     ) y)`;
  return `COALESCE(
    (SELECT jsonb_agg(
              CASE WHEN ${updExpr} -> (g.elem->>'id') IS NOT NULL THEN g.elem || jsonb_build_object('bookmakers', ${mergedBooks}) ELSE g.elem END
              ORDER BY g.ord)
       FROM jsonb_array_elements(${arr(dataExpr)}) WITH ORDINALITY AS g(elem, ord)),
    '[]'::jsonb)`;
}

// Writes freshly fetched event-level bookmakers into today's row without reading it: one UPDATE merging them in
// Postgres (mergedEventBookmakersSql), atomic against any other write to the row (a concurrent backfill's appended
// games are kept - the old read-modify-write would have dropped them). Returns whether the row exists (and so was
// written). Raw SQL: the CALLER must revalidateTag(cacheKeys.odds(sportKey, fetchDate)) after it, like every write.
export async function mergeOddsEventBookmakers(
  sportKey: string,
  fetchDate: string,
  updates: Map<string, OddsGame["bookmakers"]>
): Promise<boolean> {
  if (updates.size === 0) return false;
  const upd = JSON.stringify(Object.fromEntries(updates));
  const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    WITH u AS (SELECT ${upd}::jsonb AS upd)
    UPDATE odds_snapshots s /* odds-event-merge */
       SET data = ${Prisma.raw(mergedEventBookmakersSql("s.data", "(SELECT upd FROM u)"))}
     WHERE s."sportKey" = ${sportKey} AND s."fetchDate" = ${fetchDate} AND jsonb_typeof(s.data) = 'array'
    RETURNING s.id`);
  return rows.length > 0;
}

// /live's carried-over-from-yesterday games (getYesterdayOddsForSport, odds.ts).
// The whole board is merged into the page's odds list, but every reader of a
// yesterday game uses only its top-level fields (id, teams, commenceTime - dedup,
// pick matching, ordering, links) and, for the few still-live ones that render
// a card, `bookmakers[0].title` plus the FIRST h2h / spreads / totals market
// found walking the bookmakers in order (LiveScoreboard's findMarketAcrossBooks).
// So each game keeps every top-level key except `bookmakers`, and its bookmakers
// shrink to the books those readers can reach - the first one, and the first
// one carrying each of the three markets - with only those three markets kept
// (order, duplicates and every other key on a kept book/market untouched). The
// stored board is typically 70-320 kB per snapshot (props can add far more for
// NFL); the projection is a few kB.
const LIVE_MARKET_KEYS = ["h2h", "spreads", "totals"] as const;

export async function getYesterdayBoardGames(sportKey: string, fetchDate: string): Promise<OddsGame[]> {
  return (await getBoardGamesProjection(sportKey, fetchDate)) ?? [];
}

// The same projection for any day's snapshot - also today's board
// (getBoardOddsForSport, odds.ts), whose readers are the same LiveScoreboard plus
// the game page (bookmakers[0].title, first h2h / spreads / totals). null when
// the (sportKey, fetchDate) row doesn't exist, so a caller can tell "no snapshot
// yet" (seed it) from "a snapshot with no games".
export async function getBoardGamesProjection(sportKey: string, fetchDate: string): Promise<OddsGame[] | null> {
  const rows = await prisma.$queryRaw<{ games: OddsGame[] }[]>(Prisma.sql`
    SELECT COALESCE(
             (SELECT jsonb_agg(
                       (g.elem - 'bookmakers') || jsonb_build_object('bookmakers', bb.books)
                       ORDER BY g.ord)
                FROM jsonb_array_elements(${Prisma.raw(arr("s.data"))}) WITH ORDINALITY AS g(elem, ord)
                CROSS JOIN LATERAL (
                  SELECT COALESCE(
                           jsonb_agg((f.bk - 'markets') || jsonb_build_object('markets', f.ms) ORDER BY f.bord)
                             FILTER (WHERE f.bord = 1
                                        OR (f.has_h2h AND NOT f.seen_h2h)
                                        OR (f.has_spreads AND NOT f.seen_spreads)
                                        OR (f.has_totals AND NOT f.seen_totals)),
                           '[]'::jsonb) AS books
                    FROM (
                      SELECT w.bk, w.bord, w.ms, w.has_h2h, w.has_spreads, w.has_totals,
                             COALESCE(bool_or(w.has_h2h) OVER prev, false) AS seen_h2h,
                             COALESCE(bool_or(w.has_spreads) OVER prev, false) AS seen_spreads,
                             COALESCE(bool_or(w.has_totals) OVER prev, false) AS seen_totals
                        FROM (
                          SELECT b.bk, b.bord, x.ms,
                                 EXISTS (SELECT 1 FROM jsonb_array_elements(x.ms) e WHERE e->>'key' = ${LIVE_MARKET_KEYS[0]}) AS has_h2h,
                                 EXISTS (SELECT 1 FROM jsonb_array_elements(x.ms) e WHERE e->>'key' = ${LIVE_MARKET_KEYS[1]}) AS has_spreads,
                                 EXISTS (SELECT 1 FROM jsonb_array_elements(x.ms) e WHERE e->>'key' = ${LIVE_MARKET_KEYS[2]}) AS has_totals
                            FROM jsonb_array_elements(${Prisma.raw(arr("g.elem->'bookmakers'"))}) WITH ORDINALITY AS b(bk, bord)
                            CROSS JOIN LATERAL (
                              SELECT COALESCE(jsonb_agg(m.mk ORDER BY m.mord), '[]'::jsonb) AS ms
                                FROM jsonb_array_elements(${Prisma.raw(arr("b.bk->'markets'"))}) WITH ORDINALITY AS m(mk, mord)
                               WHERE m.mk->>'key' IN (${Prisma.join([...LIVE_MARKET_KEYS])})
                            ) x
                        ) w
                      WINDOW prev AS (ORDER BY w.bord ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
                    ) f
                ) bb
             ),
             '[]'::jsonb
           ) AS games
    FROM odds_snapshots s
    WHERE s."sportKey" = ${sportKey} AND s."fetchDate" = ${fetchDate}
  `);
  return rows.length > 0 ? rows[0].games : null;
}
