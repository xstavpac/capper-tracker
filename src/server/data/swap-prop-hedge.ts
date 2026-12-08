// The Swap modal's prop hedge price (lib/parlay/prop-hedge.ts holds the pure half). Called only from
// POST /api/parlay/swap-prop-hedge, which the modal calls when someone opens the Hedge tab on a player-prop leg.
// Nothing pre-fetches it.
//
// Order, per (event, market, player):
//   1. the shared cache (cachedByTag: Next's Data Cache, plus one request in flight per key per instance), for
//      propHedgeTtlSeconds: 30 min while the game is more than 3 h away, 5 min after;
//   2. a STORED price, read Postgres-side and trimmed to this player (a few rows): the newest of
//        - odds_prop_lines (the NBA import's on-demand purchases, and this route's own), and
//        - today's odds snapshot row, whose games carry the NFL / NHL prop markets the refresh-odds seed buys at ~05:05 UTC;
//      used as is when it is younger than the cache lifetime;
//   3. a PURCHASE, only when SWAP_PROP_DAILY_CREDIT_CAP (env, default 0) allows it: the game hasn't started, an API
//      key is set, the account is under 95% of its credits, and this route's calls today are under the cap. ONE call
//      per (event, market, time bucket) fleet-wide: a claim row in odds_prop_fetches (unique event + market + bucket)
//      is created before the request; whoever loses the claim uses the stored price. The request is
//      /events/{id}/odds?bookmakers=fanduel&markets=<key> - 1 credit - and its lines are saved to odds_prop_lines in
//      the NBA import's format, so the import and every other player in that market reuse them.
//   With the cap at 0 (the default) step 3 never runs: the answer is the stored price with its time, or none.
//
// Every real call is written to odds_api_usage_log as caller "swap-prop-hedge"; every look-up that reaches step 2 logs
// one "[swap-prop-hedge]" line saying REUSE / STORED / BUY / CAPPED / NONE.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { cachedByTag } from "@/server/data/cached";
import { ODDS_API_BASE_URL, readOddsApiCredits } from "@/server/data/odds";
import { getLatestCreditUsageLevel, persistOddsApiUsage, type CreditUsageLevel } from "@/server/data/odds-api-usage";
import { easternDateKey, easternDayStart } from "@/lib/dates";
import { pickPropHedge, propHedgeTtlSeconds, type PropHedgeAnswer, type PropHedgeQuery, type PropOutcome } from "@/lib/parlay/prop-hedge";

export const SWAP_PROP_HEDGE_CALLER = "swap-prop-hedge" as const;
const LOG_TAG = "[swap-prop-hedge]";
const FETCH_TIMEOUT_MS = 4000;

// The day's credit cap for purchases: SWAP_PROP_DAILY_CREDIT_CAP, a whole number; anything else (unset included) is 0,
// which never buys. One purchase is one credit.
export function swapPropDailyCreditCap(env: string | undefined = process.env.SWAP_PROP_DAILY_CREDIT_CAP): number {
  const n = Number(env);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export type PlayerMarket = { outcomes: PropOutcome[]; asOf: string; source: "STORED" | "BOUGHT" } | { outcomes: null };

export type SwapPropHedgeDeps = {
  now: () => Date;
  cap: () => number;
  cached: <T>(key: string, ttlSeconds: number, fn: () => Promise<T>) => Promise<T>;
  // The newest stored outcomes on this player in this market, or null.
  readStored: (q: PropHedgeQuery, now: Date) => Promise<{ outcomes: PropOutcome[]; asOf: string } | null>;
  apiKey: () => string | undefined;
  creditLevel: () => Promise<CreditUsageLevel>;
  callsToday: (now: Date) => Promise<number>;
  // Creates the claim row; "taken" when another request holds this (event, market, bucket).
  claim: (row: { sportKey: string; eventId: string; marketKey: string; commenceTime: Date; bucket: number }) => Promise<{ id: string } | "taken">;
  release: (id: string) => Promise<void>;
  // One call for the whole market (every player), FanDuel only. Throws on failure.
  fetchMarket: (q: PropHedgeQuery, apiKey: string) => Promise<PropOutcome[]>;
  save: (fetchId: string, outcomes: PropOutcome[], fetchedAt: Date) => Promise<void>;
  log: (line: Record<string, unknown>) => void;
};

export const swapPropHedgeKey = (q: PropHedgeQuery) => `swap-prop-hedge:${q.eventId}:${q.marketKey}:${q.player.toLowerCase().replace(/\s+/g, "-")}`;

// The answer for one prop leg's Hedge tab.
export async function getSwapPropHedge(q: PropHedgeQuery, deps: SwapPropHedgeDeps = prismaSwapPropHedgeDeps): Promise<PropHedgeAnswer> {
  const now = deps.now();
  const ttl = propHedgeTtlSeconds(Date.parse(q.commenceTime) - now.getTime());
  const market = await deps.cached(swapPropHedgeKey(q), ttl, () => loadPlayerMarket(q, ttl, deps));
  if (!market.outcomes) return { quote: null, source: "NONE" };
  const quote = pickPropHedge(market.outcomes, q, market.asOf, deps.now());
  return quote ? { quote, source: market.source } : { quote: null, source: "NONE" };
}

export async function loadPlayerMarket(q: PropHedgeQuery, ttlSeconds: number, deps: SwapPropHedgeDeps): Promise<PlayerMarket> {
  const now = deps.now();
  const ctx = { eventId: q.eventId, marketKey: q.marketKey };
  const stored = await deps.readStored(q, now);
  const storedAnswer: PlayerMarket = stored ? { ...stored, source: "STORED" } : { outcomes: null };
  if (stored && now.getTime() - Date.parse(stored.asOf) < ttlSeconds * 1000) {
    deps.log({ ...ctx, outcome: "REUSE", asOf: stored.asOf });
    return storedAnswer;
  }
  const notBought = (why: string) => {
    deps.log({ ...ctx, outcome: stored ? "STORED" : "NONE", why, ...(stored ? { asOf: stored.asOf } : {}) });
    return storedAnswer;
  };
  const cap = deps.cap();
  if (cap <= 0) return (deps.log({ ...ctx, outcome: "CAPPED", cap: 0, stored: Boolean(stored) }), storedAnswer);
  if (!(Date.parse(q.commenceTime) > now.getTime())) return notBought("started");
  const apiKey = deps.apiKey();
  if (!apiKey) return notBought("no-api-key");
  if ((await deps.creditLevel()) === "stop_lower_priority") return notBought("credits>=95%");
  if ((await deps.callsToday(now)) >= cap) return (deps.log({ ...ctx, outcome: "CAPPED", cap, stored: Boolean(stored) }), storedAnswer);
  const claim = await deps.claim({ sportKey: q.sportKey, eventId: q.eventId, marketKey: q.marketKey, commenceTime: new Date(q.commenceTime), bucket: Math.floor(now.getTime() / (ttlSeconds * 1000)) });
  if (claim === "taken") return notBought("claim-taken");
  let outcomes: PropOutcome[];
  try {
    outcomes = await deps.fetchMarket(q, apiKey);
  } catch (err) {
    await deps.release(claim.id).catch(() => undefined);
    return notBought("fetch-failed: " + (err instanceof Error ? err.message : String(err)));
  }
  const fetchedAt = deps.now();
  await deps.save(claim.id, outcomes, fetchedAt).catch((err) => deps.log({ ...ctx, outcome: "SAVE_FAILED", error: err instanceof Error ? err.message : String(err) }));
  deps.log({ ...ctx, outcome: "BUY", lines: outcomes.length });
  return { outcomes, asOf: fetchedAt.toISOString(), source: "BOUGHT" };
}

// ---- Production ------------------------------------------------------------------------------------------
// "%williams%": the last word of the player's name, for a Postgres-side ILIKE (the exact match is made in JS).
function namePattern(player: string): string {
  const last = player.trim().split(/\s+/).pop() ?? "";
  return "%" + last.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
}

type Row = { book: string; player: string; side: string; point: number | null; price: number; asOf: Date | string | null };
const toOutcomes = (rows: Row[]): PropOutcome[] =>
  rows.filter((r) => (r.side === "Over" || r.side === "Under") && Number.isFinite(Number(r.price))).map((r) => ({ book: r.book, player: r.player, side: r.side as "Over" | "Under", point: r.point === null ? null : Number(r.point), price: Number(r.price) }));
const iso = (d: Date | string | null): string | null => (d === null ? null : d instanceof Date ? d.toISOString() : new Date(d).toISOString());

async function readStored(q: PropHedgeQuery, now: Date): Promise<{ outcomes: PropOutcome[]; asOf: string } | null> {
  const pattern = namePattern(q.player);
  // The newest completed purchase of this market for this event (index: event, market, createdAt), this player's rows only.
  const lines = await prisma.$queryRaw<Row[]>`
    SELECT /* swap-prop-hedge:lines */ l."bookKey" AS book, l."playerName" AS player, l.side, l.point, l.price, f."fetchedAt" AS "asOf"
    FROM odds_prop_lines l
    JOIN (SELECT id, "fetchedAt" FROM odds_prop_fetches
          WHERE "eventId" = ${q.eventId} AND "marketKey" = ${q.marketKey} AND "fetchedAt" IS NOT NULL
          ORDER BY "createdAt" DESC LIMIT 1) f ON f.id = l."fetchId"
    WHERE l."playerName" ILIKE ${pattern}
    ORDER BY l."bookOrder" LIMIT 60`;
  // Today's snapshot row: the event's market as the seed stored it, this player's outcomes only.
  const seeded = await prisma.$queryRaw<Row[]>`
    SELECT /* swap-prop-hedge:seed */ b.bk->>'key' AS book, o.oc->>'description' AS player, o.oc->>'name' AS side,
           (o.oc->>'point')::float8 AS point, (o.oc->>'price')::int AS price, m.mk->>'last_update' AS "asOf"
    FROM odds_snapshots s
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END) AS g(elem)
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(g.elem->'bookmakers') = 'array' THEN g.elem->'bookmakers' ELSE '[]'::jsonb END) WITH ORDINALITY AS b(bk, bord)
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(b.bk->'markets') = 'array' THEN b.bk->'markets' ELSE '[]'::jsonb END) AS m(mk)
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(m.mk->'outcomes') = 'array' THEN m.mk->'outcomes' ELSE '[]'::jsonb END) AS o(oc)
    WHERE s."sportKey" = ${q.sportKey} AND s."fetchDate" = ${easternDateKey(now)} AND g.elem->>'id' = ${q.eventId}
      AND m.mk->>'key' = ${q.marketKey} AND o.oc->>'description' ILIKE ${pattern} AND jsonb_exists(o.oc, 'price')
    ORDER BY b.bord LIMIT 60`;
  const candidates = [lines, seeded]
    .map((rows) => ({ outcomes: toOutcomes(rows), asOf: rows.map((r) => iso(r.asOf)).find((a): a is string => a !== null) ?? null }))
    .filter((c): c is { outcomes: PropOutcome[]; asOf: string } => c.outcomes.length > 0 && c.asOf !== null);
  if (candidates.length === 0) return null;
  return candidates.reduce((a, b) => (Date.parse(b.asOf) > Date.parse(a.asOf) ? b : a));
}

type RawOutcome = { name?: unknown; description?: unknown; price?: unknown; point?: unknown };
type RawEvent = { bookmakers?: { key?: unknown; title?: unknown; markets?: { key?: unknown; outcomes?: RawOutcome[] }[] }[] };
export function trimMarketResponse(raw: unknown, marketKey: string): PropOutcome[] {
  const out: PropOutcome[] = [];
  for (const b of (raw as RawEvent | null)?.bookmakers ?? []) {
    if (typeof b.key !== "string") continue;
    for (const m of b.markets ?? []) {
      if (m.key !== marketKey) continue;
      for (const o of m.outcomes ?? []) {
        if ((o.name !== "Over" && o.name !== "Under") || typeof o.description !== "string" || typeof o.price !== "number") continue;
        out.push({ book: b.key, player: o.description, side: o.name, point: typeof o.point === "number" ? o.point : null, price: o.price });
      }
    }
  }
  return out;
}

async function fetchMarket(q: PropHedgeQuery, apiKey: string): Promise<PropOutcome[]> {
  const url =
    ODDS_API_BASE_URL + "/sports/" + q.sportKey + "/events/" + encodeURIComponent(q.eventId) + "/odds?apiKey=" + apiKey + "&bookmakers=fanduel&markets=" + q.marketKey + "&oddsFormat=american";
  // The url carries the key: never logged.
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  const credits = readOddsApiCredits(res, { sportKey: q.sportKey, requestSportKey: q.sportKey });
  await persistOddsApiUsage({ sportKey: q.sportKey, marketsRequested: [q.marketKey], eventsRequested: 1, credits, httpStatus: res.status, caller: SWAP_PROP_HEDGE_CALLER }).catch((err) =>
    console.error(LOG_TAG + " usage log failed", JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
  );
  if (!res.ok) throw new Error("HTTP " + res.status);
  return trimMarketResponse(await res.json(), q.marketKey);
}

export const prismaSwapPropHedgeDeps: SwapPropHedgeDeps = {
  now: () => new Date(),
  cap: () => swapPropDailyCreditCap(),
  cached: (key, ttl, fn) => cachedByTag(key, ttl, fn),
  readStored,
  apiKey: () => process.env.ODDS_API_KEY,
  creditLevel: getLatestCreditUsageLevel,
  callsToday: (now) => prisma.oddsApiUsageLog.count({ where: { caller: SWAP_PROP_HEDGE_CALLER, createdAt: { gte: easternDayStart(easternDateKey(now)) } } }),
  claim: async (data) => {
    try {
      return await prisma.oddsPropFetch.create({ data, select: { id: true } });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return "taken";
      throw err;
    }
  },
  release: async (id) => {
    await prisma.oddsPropFetch.delete({ where: { id }, select: { id: true } });
  },
  fetchMarket,
  // The NBA import's format (bookOrder = the book's position in the response), so its reader can price from it too.
  save: async (fetchId, outcomes, fetchedAt) => {
    const order = new Map<string, number>();
    for (const o of outcomes) if (!order.has(o.book)) order.set(o.book, order.size);
    await prisma.$transaction([
      prisma.oddsPropLine.createMany({ data: outcomes.map((o) => ({ fetchId, bookOrder: order.get(o.book) ?? 0, bookKey: o.book, playerName: o.player, side: o.side, point: o.point, price: o.price })) }),
      prisma.oddsPropFetch.update({ where: { id: fetchId }, data: { fetchedAt, linesStored: outcomes.length }, select: { id: true } }),
    ]);
  },
  log: (line) => console.info(LOG_TAG, JSON.stringify(line)),
};
