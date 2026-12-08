import { requireUser } from "@/server/auth";
import { getSwapPropHedge } from "@/server/data/swap-prop-hedge";
import type { PropHedgeQuery } from "@/lib/parlay/prop-hedge";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

// The Swap modal's Hedge tab on a player-prop leg: the book's price on the exact opposite (same player, same stat,
// other direction). Called when that tab is opened and at no other time. The answer is shared across users
// (server/data/swap-prop-hedge.ts); it buys from the Odds API only when SWAP_PROP_DAILY_CREDIT_CAP allows (default 0:
// never).
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SPORT = /^[a-z0-9_]{1,64}$/;
const MARKET = /^player_[a-z_]{1,60}$/;

function parse(body: unknown): PropHedgeQuery | null {
  const b = body as Record<string, unknown> | null;
  if (!b) return null;
  const { eventId, sportKey, marketKey, player, side, line, commenceTime } = b;
  if (typeof eventId !== "string" || !ID.test(eventId)) return null;
  if (typeof sportKey !== "string" || !SPORT.test(sportKey)) return null;
  if (typeof marketKey !== "string" || !MARKET.test(marketKey)) return null;
  if (typeof player !== "string" || player.trim().length === 0 || player.length > 80) return null;
  if (side !== "Over" && side !== "Under") return null;
  if (typeof line !== "number" || !Number.isFinite(line) || line < 0 || line > 1000) return null;
  if (typeof commenceTime !== "string" || !Number.isFinite(Date.parse(commenceTime))) return null;
  return { eventId, sportKey, marketKey, player: player.trim(), side, line, commenceTime };
}

export async function POST(request: Request) {
  try {
    await requireUser();
  } catch {
    return new Response("Unauthorized", { status: 401 });
  }
  const q = parse(await request.json().catch(() => null));
  if (!q) return Response.json({ error: "invalid query" }, { status: 400 });
  try {
    return Response.json(await getSwapPropHedge(q));
  } catch (err) {
    console.error("[swap-prop-hedge] request failed", JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    return Response.json({ error: "failed" }, { status: 500 });
  }
}
