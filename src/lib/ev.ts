// +EV for full-game moneyline / spread / total picks. Pure and import-free (client-safe), so the import, the ev-check
// cron and the badge all read the same math.
//
// Fair probability:
//   1. Pinnacle: devig its two-sided market by proportional normalization (implied probs / their sum).
//   2. No Pinnacle market at all: consensus - devig every other book's two-sided market the same way, take the median,
//      and require at least EV_MIN_CONSENSUS_BOOKS books.
//   3. Otherwise unavailable.
// Spreads and totals must match the pick's line EXACTLY (no interpolation). Pinnacle at the pick's number always wins.
// Pinnacle at ANOTHER number falls back to consensus at the pick's exact number (>= EV_MIN_CONSENSUS_BOOKS books);
// with too few books there it is unavailable (line_mismatch, reporting Pinnacle's number). A consensus book at another
// number is simply not counted.
//
// EV% = 100 x (p_fair x profit_per_unit(pick's logged odds) - (1 - p_fair)).

// A pick is +EV when its EV% is strictly above this.
export const EV_POSITIVE_THRESHOLD_PCT = 0;
export const EV_MIN_CONSENSUS_BOOKS = 3;
export const EV_SHARP_BOOK = "pinnacle";

export type EvMarketKey = "h2h" | "spreads" | "totals";
export type EvSide = "home" | "away" | "over" | "under";
// pinnacle_alt: Pinnacle's alternate_spreads / alternate_totals at the pick's exact number (ev-check cron only, when
// the main market is off the number: see checkEvPinnacleAlt).
export type EvSource = "pinnacle" | "consensus" | "pinnacle_alt";
export type EvStatus = "positive" | "confirmed" | "flipped" | "negative" | "unavailable";

// The slice of an Odds API event this reads (OddsGame's shape, without importing server code).
export type EvOutcome = { name: string; price: number; point?: number };
export type EvBookmaker = { key: string; markets: { key: string; outcomes: EvOutcome[] }[] };
export type EvEvent = { homeTeam: string; awayTeam: string; bookmakers: EvBookmaker[] };

export type EvPickSpec = { market: EvMarketKey; side: EvSide; line: number | null };

export type FairResult =
  | {
      ok: true;
      fairProb: number;
      source: EvSource;
      // Pinnacle's own price for the pick's side (null for consensus), and the line the fair price is for.
      sharpOdds: number | null;
      sharpLine: number | null;
    }
  | {
      ok: false;
      reason: "no_market" | "line_mismatch" | "too_few_books" | "bad_spec";
      // The number the market is at instead, when known (Pinnacle's, else the most common consensus line).
      sharpLine: number | null;
    };

export function americanToImplied(odds: number): number {
  if (odds >= 100) return 100 / (odds + 100);
  if (odds <= -100) return -odds / (-odds + 100);
  return NaN;
}

// Profit on a 1-unit stake at these American odds: +150 -> 1.5, -142 -> 0.7042.
export function profitPerUnit(odds: number): number {
  if (odds >= 100) return odds / 100;
  if (odds <= -100) return 100 / -odds;
  return NaN;
}

// Proportional devig of a two-way market: each side's implied probability over their sum.
export function devigTwoWay(oddsA: number, oddsB: number): [number, number] | null {
  const a = americanToImplied(oddsA);
  const b = americanToImplied(oddsB);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a + b <= 0) return null;
  return [a / (a + b), b / (a + b)];
}

export function evPct(fairProb: number, odds: number): number {
  const profit = profitPerUnit(odds);
  return 100 * (fairProb * profit - (1 - fairProb));
}

export function isPositiveEv(pct: number | null | undefined): boolean {
  return typeof pct === "number" && Number.isFinite(pct) && pct > EV_POSITIVE_THRESHOLD_PCT;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

type BookRead =
  | { kind: "ok"; prob: number; price: number; line: number | null }
  | { kind: "no_market" }
  | { kind: "line_mismatch"; line: number | null };

// One book's devigged probability for the pick's side, at the pick's exact line.
function readBook(book: EvBookmaker, event: EvEvent, spec: EvPickSpec): BookRead {
  const market = book.markets.find((m) => m.key === spec.market);
  if (!market) return { kind: "no_market" };
  let mine: EvOutcome | undefined;
  let other: EvOutcome | undefined;
  if (spec.market === "totals") {
    mine = market.outcomes.find((o) => o.name === (spec.side === "over" ? "Over" : "Under"));
    other = market.outcomes.find((o) => o.name === (spec.side === "over" ? "Under" : "Over"));
  } else {
    const myTeam = spec.side === "home" ? event.homeTeam : event.awayTeam;
    const theirTeam = spec.side === "home" ? event.awayTeam : event.homeTeam;
    mine = market.outcomes.find((o) => o.name === myTeam);
    other = market.outcomes.find((o) => o.name === theirTeam);
  }
  if (!mine || !other) return { kind: "no_market" };
  if (spec.market !== "h2h") {
    if (mine.point === undefined || other.point === undefined) return { kind: "no_market" };
    // A spread's two sides are +x / -x; a total's are both x. The pick's own side must be at its exact number.
    const pairOk = spec.market === "spreads" ? other.point === -mine.point : other.point === mine.point;
    if (!pairOk) return { kind: "no_market" };
    if (mine.point !== spec.line) return { kind: "line_mismatch", line: mine.point };
  }
  const probs = devigTwoWay(mine.price, other.price);
  if (!probs) return { kind: "no_market" };
  return { kind: "ok", prob: probs[0], price: mine.price, line: spec.market === "h2h" ? null : mine.point ?? null };
}

export function fairProbability(event: EvEvent, spec: EvPickSpec): FairResult {
  if (spec.market !== "h2h" && (spec.line === null || !Number.isFinite(spec.line))) return { ok: false, reason: "bad_spec", sharpLine: null };
  if (spec.market === "totals" ? spec.side !== "over" && spec.side !== "under" : spec.side !== "home" && spec.side !== "away") {
    return { ok: false, reason: "bad_spec", sharpLine: null };
  }

  const sharp = event.bookmakers.find((b) => b.key === EV_SHARP_BOOK);
  // Pinnacle's number when it is off the pick's: consensus may still price the pick at the pick's own number.
  let pinnacleOffLine: number | null | undefined;
  if (sharp) {
    const r = readBook(sharp, event, spec);
    if (r.kind === "ok") return { ok: true, fairProb: r.prob, source: "pinnacle", sharpOdds: r.price, sharpLine: r.line };
    if (r.kind === "line_mismatch") pinnacleOffLine = r.line;
    // Pinnacle off the number, or listed without this market: fall through to consensus.
  }

  const probs: number[] = [];
  const otherLines = new Map<number, number>();
  for (const book of event.bookmakers) {
    if (book.key === EV_SHARP_BOOK) continue;
    const r = readBook(book, event, spec);
    if (r.kind === "ok") probs.push(r.prob);
    else if (r.kind === "line_mismatch" && r.line !== null) otherLines.set(r.line, (otherLines.get(r.line) ?? 0) + 1);
  }
  if (probs.length >= EV_MIN_CONSENSUS_BOOKS) {
    return { ok: true, fairProb: median(probs), source: "consensus", sharpOdds: null, sharpLine: spec.market === "h2h" ? null : spec.line };
  }
  // Pinnacle off the number and too few books at the pick's: unavailable, at Pinnacle's number.
  if (pinnacleOffLine !== undefined) return { ok: false, reason: "line_mismatch", sharpLine: pinnacleOffLine };
  let commonLine: number | null = null;
  let best = 0;
  for (const [line, n] of otherLines) if (n > best) [commonLine, best] = [line, n];
  if (probs.length === 0 && otherLines.size === 0) return { ok: false, reason: "no_market", sharpLine: null };
  if (probs.length === 0 && best >= EV_MIN_CONSENSUS_BOOKS) return { ok: false, reason: "line_mismatch", sharpLine: commonLine };
  return { ok: false, reason: "too_few_books", sharpLine: commonLine };
}

export type EvCheck =
  | { ok: true; pct: number; fairProb: number; source: EvSource; sharpOdds: number | null; sharpLine: number | null }
  | { ok: false; reason: Extract<FairResult, { ok: false }>["reason"] | "bad_odds"; sharpLine: number | null };

export function checkEv(event: EvEvent, spec: EvPickSpec, pickOdds: number): EvCheck {
  if (!Number.isFinite(profitPerUnit(pickOdds))) return { ok: false, reason: "bad_odds", sharpLine: null };
  const fair = fairProbability(event, spec);
  if (!fair.ok) return fair;
  return { ok: true, pct: evPct(fair.fairProb, pickOdds), fairProb: fair.fairProb, source: fair.source, sharpOdds: fair.sharpOdds, sharpLine: fair.sharpLine };
}

// The alternate-line market that carries a main market's other numbers (per-event endpoint only).
export type EvAltMarketKey = "alternate_spreads" | "alternate_totals";
export function evAltMarketFor(market: EvMarketKey): EvAltMarketKey | null {
  return market === "spreads" ? "alternate_spreads" : market === "totals" ? "alternate_totals" : null;
}

// A spread / total pick priced from Pinnacle's ALTERNATE line at the pick's exact number. Both sides must be listed:
// a spread's +x / -x (team names as in the main market), a total's Over / Under at the same x. Devigged the same way
// as the main market. Anything else is unavailable (line_mismatch): no interpolation, no other book.
export function checkEvPinnacleAlt(event: EvEvent, spec: EvPickSpec, pickOdds: number): EvCheck {
  if (!Number.isFinite(profitPerUnit(pickOdds))) return { ok: false, reason: "bad_odds", sharpLine: null };
  const altKey = evAltMarketFor(spec.market);
  if (!altKey || spec.line === null || !Number.isFinite(spec.line)) return { ok: false, reason: "bad_spec", sharpLine: null };
  const market = event.bookmakers.find((b) => b.key === EV_SHARP_BOOK)?.markets.find((m) => m.key === altKey);
  if (!market) return { ok: false, reason: "line_mismatch", sharpLine: null };
  let mine: EvOutcome | undefined;
  let other: EvOutcome | undefined;
  if (altKey === "alternate_totals") {
    const [me, them] = spec.side === "over" ? ["Over", "Under"] : spec.side === "under" ? ["Under", "Over"] : [null, null];
    if (!me) return { ok: false, reason: "bad_spec", sharpLine: null };
    mine = market.outcomes.find((o) => o.name === me && o.point === spec.line);
    other = market.outcomes.find((o) => o.name === them && o.point === spec.line);
  } else {
    if (spec.side !== "home" && spec.side !== "away") return { ok: false, reason: "bad_spec", sharpLine: null };
    const myTeam = spec.side === "home" ? event.homeTeam : event.awayTeam;
    const theirTeam = spec.side === "home" ? event.awayTeam : event.homeTeam;
    mine = market.outcomes.find((o) => o.name === myTeam && o.point === spec.line);
    other = market.outcomes.find((o) => o.name === theirTeam && o.point === -spec.line!);
  }
  if (!mine || !other) return { ok: false, reason: "line_mismatch", sharpLine: null };
  const probs = devigTwoWay(mine.price, other.price);
  if (!probs) return { ok: false, reason: "line_mismatch", sharpLine: null };
  return { ok: true, pct: evPct(probs[0], pickOdds), fairProb: probs[0], source: "pinnacle_alt", sharpOdds: mine.price, sharpLine: spec.line };
}

// Why the latest check (import, T-20 or T-2) could not price a pick: picks."evUnavailableReason" (CHECK constraint).
// Null whenever the latest check produced a number.
//   window_no_event    the odds request returned no events at all for the sport
//   event_unmatched    events came back, none of them this pick's game (team pair, inside the start window)
//   event_started      the matched event had already started: in-game odds are never used
//   line_mismatch      the market is at another number and too few books are at the pick's
//   insufficient_books no Pinnacle market and fewer than EV_MIN_CONSENSUS_BOOKS books
//   market_missing     no book lists the market (two-sided)
//   request_failed     the odds request was not made or failed (credit gate, daily cap, HTTP error)
//   priced_at_sharp    the pick's own odds were taken from Pinnacle (pricedAtSharp): there is no edge to measure against
//                      the same book, so it is never checked
export const EV_UNAVAILABLE_REASONS = [
  "window_no_event",
  "event_unmatched",
  "event_started",
  "line_mismatch",
  "insufficient_books",
  "market_missing",
  "request_failed",
  "priced_at_sharp",
] as const;
export type EvUnavailableReason = (typeof EV_UNAVAILABLE_REASONS)[number];

// The market price on the pick is Pinnacle's own. A price the capper stated is theirs, whatever book it matches.
export function pricedAtSharp(pick: { oddsSource?: string | null; oddsBook?: string | null }): boolean {
  return pick.oddsSource === "MARKET" && pick.oddsBook === EV_SHARP_BOOK;
}

export function evUnavailableReasonFor(reason: Extract<EvCheck, { ok: false }>["reason"]): EvUnavailableReason {
  if (reason === "line_mismatch") return "line_mismatch";
  if (reason === "too_few_books") return "insufficient_books";
  return "market_missing";
}

// The status a pick gets at import.
export function importStatus(pct: number | null): EvStatus {
  if (pct === null) return "unavailable";
  return isPositiveEv(pct) ? "positive" : "negative";
}

// The status after a recheck (T-20 or T-2). A recheck with no number (unavailable) changes nothing.
//   was +EV (positive / confirmed / flipped back) and still above the threshold -> confirmed
//   was positive / confirmed and now at or below it                          -> flipped
//   was flipped and still at or below it                                     -> flipped
//   never +EV before, now above it                                           -> positive
//   never +EV before, still not                                              -> negative
export function recheckStatus(prev: EvStatus, pct: number | null): EvStatus {
  if (pct === null) return prev;
  const wasPositive = prev === "positive" || prev === "confirmed" || prev === "flipped";
  if (isPositiveEv(pct)) return wasPositive ? "confirmed" : "positive";
  if (prev === "positive" || prev === "confirmed" || prev === "flipped") return "flipped";
  return "negative";
}

// Which market and side a stored pick is, or null when it gets no EV at all (props, periods, team totals, parlays,
// a side the import could not tell, a spread or total with no line).
export function evSpecForPick(pick: {
  betType: string;
  period: string | null | undefined;
  pickedSide: string | null | undefined;
  totalSide: "OVER" | "UNDER" | null;
  line: number | null | undefined;
}): EvPickSpec | null {
  if ((pick.period ?? "FULL_GAME") !== "FULL_GAME") return null;
  const teamSide = pick.pickedSide === "HOME" ? "home" : pick.pickedSide === "AWAY" ? "away" : null;
  const line = pick.line ?? null;
  if (pick.betType === "MONEYLINE") return teamSide ? { market: "h2h", side: teamSide, line: null } : null;
  if (pick.betType === "SPREAD") return teamSide && line !== null ? { market: "spreads", side: teamSide, line } : null;
  if (pick.betType === "TOTAL") {
    const side = pick.totalSide === "OVER" ? "over" : pick.totalSide === "UNDER" ? "under" : null;
    return side && line !== null ? { market: "totals", side, line } : null;
  }
  return null;
}

// Check windows, in minutes before the start. Wide enough that a late or skipped minute still lands inside.
export const EV_T20_WINDOW_MIN = { from: 18, to: 22 } as const;
export const EV_T2_WINDOW_MIN = { from: 1, to: 3 } as const;
// A pick imported closer than this to its start skips the T-20 check.
export const EV_T20_SKIP_IF_IMPORTED_WITHIN_MIN = 20;
