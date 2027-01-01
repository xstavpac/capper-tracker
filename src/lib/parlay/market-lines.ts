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
// The row has no capper. It sits in the Hedge tab's own "Unendorsed Hedge Options" section, and a row with a price
// (not STALE) can be swapped in as a MARKET leg (marketSwapPick below): a synthetic pick, id
// "market:<event>:<market>:<side>:<point>", no capper, no record, never gated. A row without a price stays display-only.
import type { GeneratorPick } from "@/lib/parlay/auto-generate";
import { betShape, outcomeNote } from "@/lib/parlay/swap-relation";
import { sidesOpposition, overUnderOpposition, overUnderPushNote, sidesPushNote } from "@/lib/parlay/opposition";
import { periodLabel, totalSideFromText } from "@/lib/bet-line";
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
  const side = totalSideFromText(pick.rawBetDetail ?? pick.betDetail ?? "");
  const dir = side === "OVER" ? "Over" : side === "UNDER" ? "Under" : null;
  if (!dir || pick.line == null || !pick.gameLabel) return pick.betDetail;
  return `${pick.gameLabel} ${periodPrefix(pick.period, pick.leagueName)}${dir} ${pick.line}`;
}

// ---- The Hedge tab's market row --------------------------------------------------------------------------
// The book's bet as data: which market, which outcome, at what number (null for a moneyline). A spread's point is the
// named side's own ("away" at +3.5).
export type MarketBetKey = "h2h" | "spreads" | "totals";
export type MarketBetSide = "home" | "away" | "over" | "under";
export type MarketBet = { market: MarketBetKey; side: MarketBetSide; point: number | null };

export type HedgeMarketRow = {
  // The book's bet on the other side: "Nets +3.5", "Nets ML", "Nets @ Bulls Over 230.5".
  label: string;
  bet: MarketBet;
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

type LegForRow = Pick<GeneratorPick, "betType" | "period" | "rawBetDetail" | "betDetail" | "line" | "homeTeam" | "awayTeam" | "gameTime" | "leagueName" | "gameId" | "gameLabel"> & Partial<Pick<GeneratorPick, "teamGroup">>;
const candidateOf = (p: LegForRow): ParlayCandidate => ({
  pick: { betType: p.betType, period: p.period, betDetail: p.rawBetDetail, line: p.line, side: p.teamGroup === "HOME" || p.teamGroup === "AWAY" ? p.teamGroup : null },
  game: { homeTeam: p.homeTeam, awayTeam: p.awayTeam, gameTime: new Date(p.gameTime), sportName: p.leagueName, gameId: p.gameId },
});

// The only legs that ever get a sportsbook row ("Unendorsed Hedge Options"): a full-game moneyline, spread or game
// total. Never a player prop, team total, NRFI / YRFI or any other market - their Hedge tab is capper hedges, or
// "No hedge available".
export const HEDGE_MARKET_BET_TYPES: readonly string[] = ["MONEYLINE", "SPREAD", "TOTAL"];
export function hedgeMarketEligible(leg: { betType: string; period: string }): boolean {
  return leg.period === "FULL_GAME" && HEDGE_MARKET_BET_TYPES.includes(leg.betType);
}

// The book's line on the exact opposite of `leg` (a full-game ML, spread or game total), or null: no lines, another
// market (period, team total, prop, NRFI), a started game without live lines, or a live price past SWAP_LIVE_MAX_PRICE.
// When the book's main line has moved off the leg's number it is still shown, labelled with both numbers and what
// the pair does at the gap.
export function hedgeMarketRow(leg: LegForRow, lines: MarketLines | undefined, started: boolean, now: Date): HedgeMarketRow | null {
  if (!lines || !hedgeMarketEligible(leg)) return null;
  if (started !== Boolean(lines.live)) return null;
  const shape = betShape(candidateOf(leg));
  if (!shape) return null;
  const names = shortNames(leg.gameLabel) ?? { away: leg.awayTeam, home: leg.homeTeam };
  const nameOf = (side: "HOME" | "AWAY") => (side === "HOME" ? names.home : names.away);
  const build = (q: MarketQuote, label: string, bet: MarketBet, exact: boolean, moved?: string, outcome?: string): HedgeMarketRow | null => {
    if (lines.live && q.price > SWAP_LIVE_MAX_PRICE) return null;
    const freshness: Freshness = lines.live ? "FRESH" : freshnessOf(q.asOf, now);
    const row: HedgeMarketRow = { label, bet, book: q.book, price: freshness === "STALE" ? null : q.price, asOf: q.asOf, freshness, live: Boolean(lines.live), exact };
    if (moved) row.moved = moved;
    if (outcome) row.outcome = outcome;
    return row;
  };
  const sideKey = (side: "HOME" | "AWAY"): MarketBetSide => (side === "HOME" ? "home" : "away");

  if (leg.betType === "MONEYLINE" && shape.side && lines.h2h) {
    const other = shape.side === "HOME" ? "AWAY" : "HOME";
    return build(other === "HOME" ? lines.h2h.home : lines.h2h.away, nameOf(other) + " ML", { market: "h2h", side: sideKey(other), point: null }, true);
  }
  if (leg.betType === "SPREAD" && shape.side && lines.spreads && shape.spread !== undefined) {
    const other = shape.side === "HOME" ? "AWAY" : "HOME";
    const q = other === "HOME" ? lines.spreads.home : lines.spreads.away;
    if (q.point === undefined) return null;
    const label = nameOf(other) + " " + signedLine(q.point);
    const bet: MarketBet = { market: "spreads", side: sideKey(other), point: q.point };
    if (q.point === -shape.spread) return build(q, label, bet, true);
    const moved = `Book line now ${label} (your leg ${nameOf(shape.side)} ${signedLine(shape.spread)})`;
    const [ta, tb] = [nameOf(shape.side), nameOf(other)];
    return build(q, label, bet, false, moved, sidesPushNote(ta, shape.spread, tb, q.point) ?? outcomeNote(sidesOpposition(ta, shape.spread, tb, q.point)));
  }
  if (leg.betType === "TOTAL" && lines.totals) {
    const legOver = shape.orient === "UP";
    const q = legOver ? lines.totals.under : lines.totals.over;
    if (q.point === undefined) return null;
    const dir = legOver ? "Under" : "Over";
    const label = `${leg.gameLabel} ${dir} ${q.point}`;
    const bet: MarketBet = { market: "totals", side: legOver ? "under" : "over", point: q.point };
    if (q.point === shape.k) return build(q, label, bet, true);
    const moved = `Book line now ${dir} ${q.point} (your leg ${legOver ? "Over" : "Under"} ${shape.k})`;
    const [over, under] = legOver ? [shape.k, q.point] : [q.point, shape.k];
    return build(q, label, bet, false, moved, overUnderPushNote(over, under, "total") ?? outcomeNote(overUnderOpposition(over, under, "the total")));
  }
  return null;
}

// ---- The MARKET leg: a sportsbook line swapped in ------------------------------------------------------------
// Its pick id says the whole bet: "market:<event>:<market>:<side>:<point>" (point empty for a moneyline). An event id
// holding ":" (an off-board game, "pick:<id>") never gets one.
export const MARKET_PICK_PREFIX = "market:";
export const isMarketPickId = (id: string): boolean => id.startsWith(MARKET_PICK_PREFIX);
const MARKET_KEYS: readonly MarketBetKey[] = ["h2h", "spreads", "totals"];
const SIDES_OF: Record<MarketBetKey, readonly MarketBetSide[]> = { h2h: ["home", "away"], spreads: ["home", "away"], totals: ["over", "under"] };

export function marketPickId(eventId: string, bet: MarketBet): string | null {
  if (!eventId || eventId.includes(":")) return null;
  return [MARKET_PICK_PREFIX + eventId, bet.market, bet.side, bet.point === null ? "" : String(bet.point)].join(":");
}

// The id read back strictly; null for anything that isn't one marketPickId could have written.
export function parseMarketPickId(id: string): { eventId: string; bet: MarketBet } | null {
  if (!isMarketPickId(id)) return null;
  const parts = id.slice(MARKET_PICK_PREFIX.length).split(":");
  if (parts.length !== 4) return null;
  const [eventId, m, s, p] = parts;
  const market = MARKET_KEYS.find((k) => k === m);
  if (!eventId || !market) return null;
  const side = SIDES_OF[market].find((x) => x === s);
  if (!side) return null;
  if (market === "h2h") return p === "" ? { eventId, bet: { market, side, point: null } } : null;
  const point = p === "" ? NaN : Number(p);
  if (!Number.isFinite(point) || Math.abs(point) >= 1000) return null;
  return { eventId, bet: { market, side, point } };
}

// The bet as the app stores one: its bet type, the text the graders and FanDuel matching read, its line and side.
// Full team names ("Bucknell Bison ML"), as a pickless Hybrid leg is written (my-parlays.ts).
export function marketBetFields(bet: MarketBet, homeTeam: string, awayTeam: string): { betType: "MONEYLINE" | "SPREAD" | "TOTAL"; betDetail: string; line: number | null; pickedSide: "HOME" | "AWAY" | null } {
  if (bet.market === "totals") return { betType: "TOTAL", betDetail: `${bet.side === "over" ? "Over" : "Under"} ${bet.point}`, line: bet.point, pickedSide: null };
  const pickedSide = bet.side === "home" ? "HOME" : "AWAY";
  const team = pickedSide === "HOME" ? homeTeam : awayTeam;
  if (bet.market === "h2h") return { betType: "MONEYLINE", betDetail: `${team} ML`, line: null, pickedSide };
  return { betType: "SPREAD", betDetail: `${team} ${signedLine(bet.point ?? 0)}`, line: bet.point, pickedSide };
}

// A row can be swapped in only with a price: a STALE row (older than 3 h) shows the line alone and stays display-only.
// A started game with no live listing, or a live price past SWAP_LIVE_MAX_PRICE, never makes a row at all.
export const marketRowSelectable = (row: Pick<HedgeMarketRow, "price">): boolean => row.price !== null;

// The synthetic pick a selectable row swaps in, on the leg's own game; null when the row can't be swapped in.
// No capper, no category, no record: capperId is empty and the capper name is the book.
export function marketSwapPick(leg: GeneratorPick, row: HedgeMarketRow): GeneratorPick | null {
  if (!marketRowSelectable(row) || row.price === null) return null;
  const pickId = marketPickId(leg.gameId, row.bet);
  if (!pickId) return null;
  const f = marketBetFields(row.bet, leg.homeTeam, leg.awayTeam);
  const pick: GeneratorPick = {
    pickId,
    capperId: "",
    capperName: row.book,
    capperColorTag: null,
    capperIsFavorite: false,
    category: null,
    leagueName: leg.leagueName,
    gameId: leg.gameId,
    gameLabel: leg.gameLabel,
    betDetail: row.label,
    odds: row.price,
    units: 1,
    status: "PENDING",
    betType: f.betType,
    period: "FULL_GAME",
    rawBetDetail: f.betDetail,
    line: f.line,
    homeTeam: leg.homeTeam,
    awayTeam: leg.awayTeam,
    gameTime: leg.gameTime,
    teamGroup: f.pickedSide ?? "TOTALS",
    teamLabel: "",
    teamColor: null,
    datePosted: row.asOf,
    oddsSource: "MARKET",
  };
  if (leg.gameStatus !== undefined) pick.gameStatus = leg.gameStatus;
  if (leg.liveState !== undefined) pick.liveState = leg.liveState;
  if (leg.gameNumber !== undefined) pick.gameNumber = leg.gameNumber;
  // A live listing's price is a live price: the card marks it "live" and the price floor reads it as one.
  if (row.live) pick.liveOdds = row.price;
  return pick;
}

// "as of 7:42 PM" in the viewer's own time.
export function asOfText(asOf: string): string {
  const d = new Date(asOf);
  return "as of " + d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}
