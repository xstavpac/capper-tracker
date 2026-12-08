// A game's sportsbook lines for the Swap modal's Hedge tab, and what the modal says with them. Pure and client-safe.
//
// Where the lines come from (server/data/generator-snapshot.ts puts them on each GeneratorGame; no new Odds API call):
//   - pre-game: the board the Parlay Generator already loads (the day's odds snapshot, bought once at ~05:05 UTC), and
//     over it, market by market, the import's newer listing when one exists (odds_fresh_fetches, bought at most every
//     2 h by the catalog import; server/data/swap-market-lines.ts reads it trimmed, shared-cached);
//   - a started game: only FanDuel's live listing (live-prices.ts, already fetched for "Include live games"). A
//     pre-game line is never shown for a started game.
// Each quote keeps its own time (the book's last_update), so the row says how old it is:
//   <= 15 min  FRESH  the price as is
//   <= 3 h     AGED   the price with "as of 7:42 PM"
//   >  3 h     STALE  the line only, the price withheld ("opening line, as of ...")
// The row is display-only: it has no capper and can't be swapped in (no MARKET leg type yet).
import type { GeneratorPick } from "@/lib/parlay/auto-generate";
import { betShape, outcomeNote } from "@/lib/parlay/swap-relation";
import { sidesOpposition, overUnderOpposition } from "@/lib/parlay/opposition";
import { periodLabel } from "@/lib/bet-line";
import type { ParlayCandidate } from "@/lib/parlay/relationship-classifier";

// ---- Live prices too long to swap to -------------------------------------------------------------
// A started game's live price longer than this (+1000: a blowout's dead side, Bulls ML +2500) is never offered as a
// swap or shown as a market hedge. Pre-game prices are never judged by it.
export const SWAP_LIVE_MAX_PRICE = 1000;
export function liveTooLong(pick: { liveOdds?: number | null }, max: number = SWAP_LIVE_MAX_PRICE): boolean {
  return pick.liveOdds != null && pick.liveOdds > max;
}

// ---- The lines ---------------------------------------------------------------------------------------
export type MarketQuote = { book: string; price: number; point?: number; asOf: string };
export type MarketLines = {
  // From FanDuel's live listing (a started game).
  live?: true;
  h2h?: { home: MarketQuote; away: MarketQuote };
  spreads?: { home: MarketQuote; away: MarketQuote };
  totals?: { over: MarketQuote; under: MarketQuote };
};
type BookMarket = { key: string; last_update?: string; outcomes: { name: string; price: number; point?: number | null }[] };
type Book = { key: string; title?: string; markets: BookMarket[] };

const quote = (book: string, o: { price: number; point?: number | null }, asOf: string): MarketQuote =>
  typeof o.point === "number" ? { book, price: o.price, point: o.point, asOf } : { book, price: o.price, asOf };

// The game's three markets, each from the first book carrying both sides (FanDuel first when it has them). `asOf`: the
// time to stamp a market with no last_update of its own; null skips such a market (its age is unknown).
export function marketLinesFromBooks(books: readonly Book[], homeTeam: string, awayTeam: string, asOf: string | null, live = false): MarketLines | undefined {
  const ordered = [...books.filter((b) => b.key === "fanduel"), ...books.filter((b) => b.key !== "fanduel")];
  const out: MarketLines = live ? { live: true } : {};
  const find = (key: string, a: string, b: string, needPoint: boolean) => {
    for (const book of ordered) {
      const m = book.markets.find((x) => x.key === key);
      if (!m) continue;
      const oa = m.outcomes.find((o) => o.name === a && Number.isFinite(o.price) && (!needPoint || typeof o.point === "number"));
      const ob = m.outcomes.find((o) => o.name === b && Number.isFinite(o.price) && (!needPoint || typeof o.point === "number"));
      if (!oa || !ob) continue;
      const at = live ? asOf : (m.last_update ?? asOf);
      if (!at) continue;
      const name = book.title || book.key;
      return [quote(name, oa, at), quote(name, ob, at)] as const;
    }
    return null;
  };
  const h2h = find("h2h", homeTeam, awayTeam, false);
  if (h2h) out.h2h = { home: h2h[0], away: h2h[1] };
  const spreads = find("spreads", homeTeam, awayTeam, true);
  if (spreads) out.spreads = { home: spreads[0], away: spreads[1] };
  const totals = find("totals", "Over", "Under", true);
  if (totals) out.totals = { over: totals[0], under: totals[1] };
  return out.h2h || out.spreads || out.totals ? out : undefined;
}

// Market by market, the newer of two pre-game sets of lines.
export function newerMarketLines(a: MarketLines | undefined, b: MarketLines | undefined): MarketLines | undefined {
  if (!a) return b;
  if (!b) return a;
  const pick = <M extends { asOf: string }>(x: Record<string, M> | undefined, y: Record<string, M> | undefined) => {
    if (!x) return y;
    if (!y) return x;
    const ax = Date.parse(Object.values(x)[0].asOf);
    const ay = Date.parse(Object.values(y)[0].asOf);
    return ay > ax ? y : x;
  };
  const out: MarketLines = {};
  const h2h = pick(a.h2h, b.h2h);
  const spreads = pick(a.spreads, b.spreads);
  const totals = pick(a.totals, b.totals);
  if (h2h) out.h2h = h2h as MarketLines["h2h"];
  if (spreads) out.spreads = spreads as MarketLines["spreads"];
  if (totals) out.totals = totals as MarketLines["totals"];
  return out;
}

// ---- How old a price may be --------------------------------------------------------------------------
export const MARKET_FRESH_MS = 15 * 60_000;
export const MARKET_STALE_MS = 3 * 3600_000;
export type Freshness = "FRESH" | "AGED" | "STALE";
export function freshnessOf(asOf: string, now: Date): Freshness {
  const age = now.getTime() - Date.parse(asOf);
  if (!Number.isFinite(age) || age > MARKET_STALE_MS) return "STALE";
  return age > MARKET_FRESH_MS ? "AGED" : "FRESH";
}

// ---- Labels --------------------------------------------------------------------------------------------
export const signedLine = (n: number) => (n > 0 ? "+" + n : String(n));
// The game's two short names from its label ("Nets @ Bulls").
export function shortNames(gameLabel: string): { away: string; home: string } | null {
  const parts = gameLabel.split(" @ ");
  return parts.length === 2 ? { away: parts[0], home: parts[1] } : null;
}
const periodPrefix = (period: string, league: string) => (period === "FULL_GAME" ? "" : periodLabel(period, league.toUpperCase() === "MLB" ? "F5" : "1H") + " ");

// A game total named at the GAME, never the team the capper's text happens to name: "Nets @ Bulls Under 230.5"
// for "Bulls under 230.5". Every other bet keeps its own label. Display only: the stored pick is unchanged.
export function swapBetLabel(pick: Pick<GeneratorPick, "betType" | "betDetail" | "rawBetDetail" | "line" | "period" | "gameLabel" | "leagueName">): string {
  if (pick.betType !== "TOTAL") return pick.betDetail;
  const text = (pick.rawBetDetail ?? pick.betDetail ?? "").toLowerCase();
  const dir = text.includes("over") ? "Over" : text.includes("under") ? "Under" : null;
  if (!dir || pick.line == null || !pick.gameLabel) return pick.betDetail;
  return `${pick.gameLabel} ${periodPrefix(pick.period, pick.leagueName)}${dir} ${pick.line}`;
}

// ---- The Hedge tab's market row --------------------------------------------------------------------------
export type HedgeMarketRow = {
  // The book's bet on the other side: "Nets +3.5", "Nets ML", "Nets @ Bulls Over 230.5".
  label: string;
  book: string;
  // null when STALE: the line is shown, the price is not.
  price: number | null;
  asOf: string;
  freshness: Freshness;
  live: boolean;
  // false: the book's main line has moved off the leg's number.
  exact: boolean;
  // When not exact: "Book line now Nets +4 (your leg Bulls -3.5)".
  moved?: string;
  // What the two do together when not exact: "Push on Bulls by 4".
  outcome?: string;
};

type LegForRow = Pick<GeneratorPick, "betType" | "period" | "rawBetDetail" | "betDetail" | "line" | "homeTeam" | "awayTeam" | "gameTime" | "leagueName" | "gameId" | "gameLabel">;
const candidateOf = (p: LegForRow): ParlayCandidate => ({
  pick: { betType: p.betType, period: p.period, betDetail: p.rawBetDetail, line: p.line },
  game: { homeTeam: p.homeTeam, awayTeam: p.awayTeam, gameTime: new Date(p.gameTime), sportName: p.leagueName, gameId: p.gameId },
});

// The book's line on the exact opposite of `leg` (a full-game ML, spread or game total), or null: no lines, another
// market (period, team total, prop), a started game without live lines, or a live price past SWAP_LIVE_MAX_PRICE.
// When the book's main line has moved off the leg's number it is still shown, labelled with both numbers and what
// the pair does at the gap.
export function hedgeMarketRow(leg: LegForRow, lines: MarketLines | undefined, started: boolean, now: Date): HedgeMarketRow | null {
  if (!lines || leg.period !== "FULL_GAME") return null;
  if (started !== Boolean(lines.live)) return null;
  const shape = betShape(candidateOf(leg));
  if (!shape) return null;
  const names = shortNames(leg.gameLabel) ?? { away: leg.awayTeam, home: leg.homeTeam };
  const nameOf = (side: "HOME" | "AWAY") => (side === "HOME" ? names.home : names.away);
  const build = (q: MarketQuote, label: string, exact: boolean, moved?: string, outcome?: string): HedgeMarketRow | null => {
    if (lines.live && q.price > SWAP_LIVE_MAX_PRICE) return null;
    const freshness: Freshness = lines.live ? "FRESH" : freshnessOf(q.asOf, now);
    const row: HedgeMarketRow = { label, book: q.book, price: freshness === "STALE" ? null : q.price, asOf: q.asOf, freshness, live: Boolean(lines.live), exact };
    if (moved) row.moved = moved;
    if (outcome) row.outcome = outcome;
    return row;
  };

  if (leg.betType === "MONEYLINE" && shape.side && lines.h2h) {
    const other = shape.side === "HOME" ? "AWAY" : "HOME";
    return build(other === "HOME" ? lines.h2h.home : lines.h2h.away, nameOf(other) + " ML", true);
  }
  if (leg.betType === "SPREAD" && shape.side && lines.spreads && shape.spread !== undefined) {
    const other = shape.side === "HOME" ? "AWAY" : "HOME";
    const q = other === "HOME" ? lines.spreads.home : lines.spreads.away;
    if (q.point === undefined) return null;
    const label = nameOf(other) + " " + signedLine(q.point);
    if (q.point === -shape.spread) return build(q, label, true);
    const moved = `Book line now ${label} (your leg ${nameOf(shape.side)} ${signedLine(shape.spread)})`;
    return build(q, label, false, moved, outcomeNote(sidesOpposition(nameOf(shape.side), shape.spread, nameOf(other), q.point)));
  }
  if (leg.betType === "TOTAL" && lines.totals) {
    const legOver = shape.orient === "UP";
    const q = legOver ? lines.totals.under : lines.totals.over;
    if (q.point === undefined) return null;
    const dir = legOver ? "Under" : "Over";
    const label = `${leg.gameLabel} ${dir} ${q.point}`;
    if (q.point === shape.k) return build(q, label, true);
    const moved = `Book line now ${dir} ${q.point} (your leg ${legOver ? "Over" : "Under"} ${shape.k})`;
    const o = legOver ? overUnderOpposition(shape.k, q.point, "the total") : overUnderOpposition(q.point, shape.k, "the total");
    return build(q, label, false, moved, outcomeNote(o));
  }
  return null;
}

// "as of 7:42 PM" in the viewer's own time.
export function asOfText(asOf: string): string {
  const d = new Date(asOf);
  return "as of " + d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}
