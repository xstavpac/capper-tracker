// The import's newest pre-game listing (odds_fresh_fetches, bought at most every 2 h by the catalog import - see
// fresh-odds.ts), trimmed IN POSTGRES to what the Swap modal's Hedge row needs: per upcoming game, for each of h2h /
// spreads / totals, the one book's market it reads (FanDuel first, else the first book). A few KB per sport instead of
// the 40-120 KB listing. No Odds API call: this only reuses what the import already bought.
//
// Shared-cached per sport for 10 minutes (Next Data Cache), tagged with the listing's own tag, which the purchase
// revalidates - so a sport is read at most once per 10 minutes fleet-wide, plus once per new purchase. "No listing"
// is cached too (it is not an odds row: the purchase that creates one invalidates it through the same tag).
import { prisma } from "@/lib/prisma";
import { cachedByTag } from "@/server/data/cached";
import { cacheKeys } from "@/lib/cache-keys";
import { marketLinesFromBooks, type MarketLines } from "@/lib/parlay/market-lines";

const TTL_SECONDS = 600;

type Row = { fetchedAt: Date | string; id: string; home: string; away: string; markets: { book: string; key: string; market: { key: string; last_update?: string; outcomes: { name: string; price: number; point?: number }[] } }[] | null };
type Stored = { fetchedAt: string | null; games: { id: string; home: string; away: string; markets: Row["markets"] }[] };

async function readTrimmed(sportKey: string): Promise<Stored> {
  const rows = await prisma.$queryRaw<Row[]>`
    SELECT /* swap-market-lines */ f."fetchedAt", g.elem->>'id' AS id, g.elem->>'homeTeam' AS home, g.elem->>'awayTeam' AS away,
      (SELECT jsonb_agg(x.v) FROM (
         SELECT DISTINCT ON (m.mk->>'key') jsonb_build_object('book', COALESCE(b.bk->>'title', b.bk->>'key'), 'key', b.bk->>'key', 'market', m.mk) AS v
         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(g.elem->'bookmakers') = 'array' THEN g.elem->'bookmakers' ELSE '[]'::jsonb END) WITH ORDINALITY AS b(bk, bord)
         CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(b.bk->'markets') = 'array' THEN b.bk->'markets' ELSE '[]'::jsonb END) AS m(mk)
         WHERE m.mk->>'key' IN ('h2h', 'spreads', 'totals')
         ORDER BY m.mk->>'key', (b.bk->>'key' = 'fanduel') DESC, b.bord
      ) x) AS markets
    FROM (SELECT data, "fetchedAt" FROM odds_fresh_fetches WHERE "sportKey" = ${sportKey} AND "fetchedAt" IS NOT NULL ORDER BY "fetchedAt" DESC LIMIT 1) f
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(f.data) = 'array' THEN f.data ELSE '[]'::jsonb END) AS g(elem)
    WHERE (g.elem->>'commenceTime')::timestamptz > now()`;
  if (rows.length === 0) return { fetchedAt: null, games: [] };
  const fetchedAt = rows[0].fetchedAt instanceof Date ? rows[0].fetchedAt.toISOString() : new Date(rows[0].fetchedAt).toISOString();
  return { fetchedAt, games: rows.map((r) => ({ id: r.id, home: r.home, away: r.away, markets: r.markets })) };
}

// Per event id, the newest listing's lines (stamped with each market's last_update, else the listing's fetchedAt).
// Empty when there is no listing or it can't be read: the board's own lines are used then.
export async function freshMarketLines(sportKey: string): Promise<Map<string, MarketLines>> {
  const out = new Map<string, MarketLines>();
  let stored: Stored;
  try {
    stored = await cachedByTag("swap-market-lines:" + sportKey, TTL_SECONDS, () => readTrimmed(sportKey), [cacheKeys.oddsFresh(sportKey)]);
  } catch (err) {
    console.warn("[swap-market-lines] read failed - board lines used", JSON.stringify({ sportKey, error: err instanceof Error ? err.message : String(err) }));
    return out;
  }
  if (!stored.fetchedAt) return out;
  for (const g of stored.games) {
    const books = (g.markets ?? []).map((m) => ({ key: m.key, title: m.book, markets: [m.market] }));
    const lines = marketLinesFromBooks(books, g.home, g.away, stored.fetchedAt);
    if (lines) out.set(g.id, lines);
  }
  return out;
}
