// The Swap modal's prop hedge price: the book's line on the exact opposite of a player-prop leg (same player, same
// stat, the other direction). Pure and client-safe; the server half is server/data/swap-prop-hedge.ts, called only
// when someone opens the Hedge tab on a prop leg - never pre-fetched.
//
// What it asks for is one Odds API market for one event (the whole market is sold for 1 credit, every player in it),
// so the purchase is keyed by event + market; the player and side are picked out of it here.
import type { GeneratorPick } from "@/lib/parlay/auto-generate";
import { describeProp } from "@/lib/parlay/relationship-classifier";
import { linePropMarketKey } from "@/lib/parlay/fanduel-link";
import { overUnderOpposition } from "@/lib/parlay/opposition";
import { outcomeNote } from "@/lib/parlay/swap-relation";
import { freshnessOf, type Freshness } from "@/lib/parlay/market-lines";

export type PropHedgeQuery = {
  eventId: string;
  sportKey: string;
  marketKey: string;
  // The player's name as the capper wrote it (describeProp), and the side and number of the exact opposite.
  player: string;
  side: "Over" | "Under";
  line: number;
  commenceTime: string;
};

// The query for a prop leg, or null: not a prop, unreadable, a yes / no market (anytime TD: books post "Yes" only, so
// there is no opposite to price), or a market the Odds API keys aren't mapped for.
export function propHedgeQuery(pick: Pick<GeneratorPick, "betType" | "rawBetDetail" | "line" | "period" | "leagueName" | "gameId" | "gameTime">, sportKey: string | undefined): PropHedgeQuery | null {
  if (pick.betType !== "PLAYER_PROP" || pick.period !== "FULL_GAME" || !sportKey) return null;
  const d = describeProp({ betType: pick.betType, period: pick.period, betDetail: pick.rawBetDetail, line: pick.line }, pick.leagueName);
  if (d.status !== "OK" || d.line === null) return null;
  const marketKey = linePropMarketKey(sportKey, d.market);
  if (!marketKey) return null;
  // d.player is normalizeName's joined key ("javontewilliams"); the words keep the name matchable against a book's spelling.
  return { eventId: pick.gameId, sportKey, marketKey, player: d.playerWords.join(" "), side: d.direction === "OVER" ? "Under" : "Over", line: d.line, commenceTime: pick.gameTime };
}

// How long one (event, market) answer is shared before it is looked for again: 30 min while the game is more than
// 3 h away, 5 min after that.
export function propHedgeTtlSeconds(msToStart: number): number {
  return msToStart > 3 * 3600_000 ? 1800 : 300;
}

// One book's outcome as stored or bought: the book's own player spelling.
export type PropOutcome = { book: string; player: string; side: "Over" | "Under"; point: number | null; price: number };

export type PropHedgeQuote = {
  label: string;
  book: string;
  price: number | null;
  asOf: string;
  freshness: Freshness;
  exact: boolean;
  moved?: string;
  outcome?: string;
};
// What the route answers: a quote, or why there is none.
export type PropHedgeAnswer = { quote: PropHedgeQuote | null; source: "STORED" | "BOUGHT" | "NONE" };

const words = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9']+/)
    .map((w) => w.replace(/'/g, ""))
    .filter(Boolean);

// The book outcomes on this player: every word of the capper's name is in the book's name ("Javonte Williams",
// "Williams"). Two different book players matching is ambiguous: nothing.
export function outcomesForPlayer(outcomes: readonly PropOutcome[], player: string): PropOutcome[] {
  const want = words(player);
  if (want.length === 0) return [];
  const hits = outcomes.filter((o) => {
    const have = words(o.player);
    return want.every((w) => have.includes(w));
  });
  return new Set(hits.map((o) => words(o.player).join(" "))).size === 1 ? hits : [];
}

// The book's price on the opposite: the exact number when a book hangs it, else the first book's main line on that side,
// labelled as moved with what the pair does at the gap. null: the player or the side isn't listed.
export function pickPropHedge(outcomes: readonly PropOutcome[], q: PropHedgeQuery, asOf: string, now: Date, statWord = "the stat"): PropHedgeQuote | null {
  const side = outcomesForPlayer(outcomes, q.player).filter((o) => o.side === q.side && o.point !== null);
  if (side.length === 0) return null;
  const exact = side.find((o) => o.point === q.line);
  const o = exact ?? side[0];
  const freshness = freshnessOf(asOf, now);
  const label = `${o.player} ${o.side} ${o.point}`;
  const base: PropHedgeQuote = { label, book: o.book, price: freshness === "STALE" ? null : o.price, asOf, freshness, exact: Boolean(exact) };
  if (exact) return base;
  const legSide = q.side === "Over" ? "Under" : "Over";
  const opp = q.side === "Over" ? overUnderOpposition(o.point!, q.line, statWord) : overUnderOpposition(q.line, o.point!, statWord);
  const out: PropHedgeQuote = { ...base, moved: `Book line now ${q.side} ${o.point} (your leg ${legSide} ${q.line})` };
  const note = outcomeNote(opp);
  if (note) out.outcome = note;
  return out;
}
