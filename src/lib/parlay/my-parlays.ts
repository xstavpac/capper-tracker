// My Parlays: the parlays the user sent to FanDuel from the Parlay Generator (SentParlay / SentParlayLeg). Pure and
// client-safe: what a saved ticket looks like on the wire, how the "Open FanDuel" tap turns into a save request,
// how the server checks that request, and how a leg's and a ticket's status are read.
//
// Information only. Nothing in the generator, Hedge / Contrarian / Swap or Hybrid reads any of this to choose legs.
//
//   - A ticket holds only the legs actually sent (FanDuel status matched or adjusted), minus legs the user removed
//     from the slip before tapping Open FanDuel.
//   - A leg's status v1: its pick's status when it has a pick and FanDuel took the pick's own line; otherwise
//     NOT_GRADED ("not graded yet") until it has its own grade (SentParlayLeg.status, PR E).
//   - A ticket is Settled when its legs resolve it (resolveParlayStatus, a leg not graded yet counting as pending),
//     or when every leg's game started more than SETTLE_AFTER_MS ago ("Settled · some legs not graded"). Otherwise Open.
import { betKeyOf } from "@/lib/parlay/selection";
import { resolveParlayStatus, type LegGradeStatus } from "@/lib/parlay/parlay-status";
import { normalizeName } from "@/lib/fuzzy-match";
import { MAX_PARLAY_LEGS } from "@/lib/parlay/leg-cap";
import { marketBetFields, marketPickId, parseMarketPickId, type MarketBet } from "@/lib/parlay/market-lines";

export type TicketMode = "STANDARD" | "YOUR_PICKS" | "HYBRID";
export type LegStatus = LegGradeStatus | "NOT_GRADED";

// Every leg's game started more than this long ago -> the ticket is Settled even with legs not graded.
export const SETTLE_AFTER_MS = 6 * 3600_000;
// What the cached read returns: the user's tickets sent in this window, newest first, at most this many.
export const TICKET_WINDOW_MS = 30 * 24 * 3600_000;
export const MAX_TICKETS_READ = 100;

// ---------------------------------------------------------------------------
// A saved ticket as the read returns it (dates as ISO strings: it goes through the Data Cache and to the client).
// ---------------------------------------------------------------------------
export type TicketLeg = {
  id: string;
  legIndex: number;
  pickId: string | null;
  eventId: string;
  betKey: string;
  leagueName: string;
  homeTeam: string;
  awayTeam: string;
  gameTime: string;
  betType: string;
  period: string;
  betDetail: string | null;
  line: number | null;
  odds: number;
  lineAdjusted: boolean;
  pickedSide: "HOME" | "AWAY" | "DRAW" | null;
  playerName: string | null;
  propMarket: string | null;
};

export type Ticket = { id: string; number: number; sentAt: string; mode: TicketMode; legs: TicketLeg[] };

// A leg takes its pick's grade only when FanDuel took the pick's own line.
export const inheritsPickGrade = (leg: Pick<TicketLeg, "pickId" | "lineAdjusted">): boolean => leg.pickId !== null && !leg.lineAdjusted;

// The pick ids whose status the read fetches (SELECT id, status FROM picks WHERE id IN (...)).
export function pickIdsToRead(tickets: readonly Ticket[]): string[] {
  const ids = new Set<string>();
  for (const t of tickets) for (const l of t.legs) if (inheritsPickGrade(l)) ids.add(l.pickId!);
  return Array.from(ids);
}

// The legs graded on their own (server/data/sent-parlay-grading.ts): their statuses are read by leg id.
export function ownLegIdsToRead(tickets: readonly Ticket[]): string[] {
  const ids: string[] = [];
  for (const t of tickets) for (const l of t.legs) if (!inheritsPickGrade(l)) ids.push(l.id);
  return ids;
}

// pickStatuses: pick id -> Pick.status. ownStatuses: leg id -> SentParlayLeg.status, for the legs graded on their own.
export type StatusSource = { pickStatuses: Readonly<Record<string, string>>; ownStatuses?: Readonly<Record<string, string>> };

const GRADE_STATUSES = new Set<string>(["PENDING", "WIN", "LOSS", "PUSH", "CANCELLED"]);

export function legStatusOf(leg: Pick<TicketLeg, "id" | "pickId" | "lineAdjusted">, src: StatusSource): LegStatus {
  if (inheritsPickGrade(leg)) {
    const s = src.pickStatuses[leg.pickId!];
    return s !== undefined && GRADE_STATUSES.has(s) ? (s as LegGradeStatus) : "NOT_GRADED";
  }
  const own = src.ownStatuses?.[leg.id];
  // An own grade counts once it is one; PENDING there means not graded yet.
  return own !== undefined && own !== "PENDING" && GRADE_STATUSES.has(own) ? (own as LegGradeStatus) : "NOT_GRADED";
}

export type TicketState = {
  // WIN / LOSS / PUSH once the legs decide it; null while they don't.
  result: LegGradeStatus | null;
  settled: boolean;
  // Settled by time with a leg still not graded / pending: "Settled · some legs not graded".
  someNotGraded: boolean;
  legStatuses: LegStatus[];
};

export function ticketState(ticket: Pick<Ticket, "legs">, src: StatusSource, now: Date = new Date()): TicketState {
  const legStatuses = ticket.legs.map((l) => legStatusOf(l, src));
  // A leg not graded yet could still lose, so it counts as pending: never a WIN over it, a LOSS elsewhere still decides.
  const result = resolveParlayStatus(legStatuses.map((s) => (s === "NOT_GRADED" ? "PENDING" : s)));
  if (result !== null) return { result, settled: true, someNotGraded: false, legStatuses };
  const allPast = ticket.legs.length > 0 && ticket.legs.every((l) => now.getTime() - new Date(l.gameTime).getTime() > SETTLE_AFTER_MS);
  return { result: null, settled: allPast, someNotGraded: allPast, legStatuses };
}

// ---------------------------------------------------------------------------
// The save request: what the browser knows at the Open FanDuel tap. The user never comes from here (the action takes
// it from the session); a pick leg's bet is read from the user's own pick row, never taken from the request.
// ---------------------------------------------------------------------------
// The game the leg was shown under (the board's game: Odds API event id, its teams and start).
export type TicketGame = { eventId: string; leagueName: string; homeTeam: string; awayTeam: string; gameTime: string };

export type SavePickLeg = TicketGame & {
  kind: "PICK";
  pickId: string;
  // FanDuel's price for the selection sent.
  odds: number;
  // The line FanDuel took when it differed from the pick's ("adjusted"); null = the pick's own line.
  sentLine: number | null;
};

export type HybridMarket = "alternate_spreads" | "alternate_totals" | "h2h";
export type SaveHybridLeg = TicketGame & { kind: "HYBRID"; marketKey: HybridMarket; outcomeName: string; point: number | null; odds: number };

// A MARKET leg (a sportsbook line swapped in on a Standard / Your picks parlay; market-lines.ts): no pick row, so its
// bet travels as data and is stored with no pickId, graded like a Hybrid leg (sent-parlay-grading.ts).
export type SaveMarketLeg = TicketGame & { kind: "MARKET"; bet: MarketBet; odds: number };

export type SaveTicketInput = { mode: TicketMode; legs: (SavePickLeg | SaveHybridLeg | SaveMarketLeg)[] };

const MAX_TEXT = 120;
const MAX_ID = 64;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim().length > 0 && v.length <= max ? v : null);
const americanOdds = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && Math.abs(v) >= 100 && Math.abs(v) <= 1_000_000 ? v : null;
const lineNum = (v: unknown): number | null | undefined => (v === null ? null : typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1000 ? v : undefined);
const isoTime = (v: unknown): string | null => {
  const s = str(v, 40);
  return s && !Number.isNaN(new Date(s).getTime()) ? s : null;
};

function parseGame(r: Record<string, unknown>): TicketGame | null {
  const eventId = str(r.eventId, MAX_ID);
  const leagueName = str(r.leagueName, 40);
  const homeTeam = str(r.homeTeam, MAX_TEXT);
  const awayTeam = str(r.awayTeam, MAX_TEXT);
  const gameTime = isoTime(r.gameTime);
  return eventId && leagueName && homeTeam && awayTeam && gameTime ? { eventId, leagueName, homeTeam, awayTeam, gameTime } : null;
}

const HYBRID_MARKETS: readonly HybridMarket[] = ["alternate_spreads", "alternate_totals", "h2h"];

// The request rebuilt from a strict shape; null when anything is off (the whole save is refused, nothing partial).
export function parseSaveTicketInput(raw: unknown): SaveTicketInput | null {
  if (!isObj(raw)) return null;
  const mode = raw.mode;
  if (mode !== "STANDARD" && mode !== "YOUR_PICKS" && mode !== "HYBRID") return null;
  if (!Array.isArray(raw.legs) || raw.legs.length === 0 || raw.legs.length > MAX_PARLAY_LEGS) return null;
  const legs: SaveTicketInput["legs"] = [];
  for (const l of raw.legs) {
    if (!isObj(l)) return null;
    const game = parseGame(l);
    const odds = americanOdds(l.odds);
    if (!game || odds === null) return null;
    if (l.kind === "PICK" && mode !== "HYBRID") {
      const pickId = str(l.pickId, MAX_ID);
      const sentLine = lineNum(l.sentLine);
      if (!pickId || sentLine === undefined) return null;
      legs.push({ kind: "PICK", ...game, pickId, odds, sentLine });
    } else if (l.kind === "HYBRID" && mode === "HYBRID") {
      const marketKey = HYBRID_MARKETS.find((m) => m === l.marketKey);
      const outcomeName = str(l.outcomeName, MAX_TEXT);
      const point = lineNum(l.point);
      if (!marketKey || !outcomeName || point === undefined) return null;
      if ((marketKey === "h2h") !== (point === null)) return null;
      legs.push({ kind: "HYBRID", ...game, marketKey, outcomeName, point, odds });
    } else if (l.kind === "MARKET" && mode !== "HYBRID") {
      // The bet as its market id spells it, so one strict reader checks it (parseMarketPickId), on the leg's own game.
      const b = isObj(l.bet) ? l.bet : null;
      const point = b && (b.point === null || typeof b.point === "number") ? b.point : undefined;
      const id = b && point !== undefined && typeof b.market === "string" && typeof b.side === "string" ? marketPickId(game.eventId, { market: b.market, side: b.side, point } as MarketBet) : null;
      const parsed = id ? parseMarketPickId(id) : null;
      if (!parsed) return null;
      legs.push({ kind: "MARKET", ...game, bet: parsed.bet, odds });
    } else return null;
  }
  const pickIds = legs.flatMap((l) => (l.kind === "PICK" ? [l.pickId] : []));
  if (new Set(pickIds).size !== pickIds.length) return null;
  return { mode, legs };
}

// ---------------------------------------------------------------------------
// Building the stored legs.
// ---------------------------------------------------------------------------
// A pick row's own bet, as the server reads it for the user (owned rows only).
export type PickBetRow = {
  id: string;
  betType: string;
  period: string;
  betDetail: string | null;
  line: number | null;
  pickedSide: "HOME" | "AWAY" | "DRAW" | null;
  playerName: string | null;
  propMarket: string | null;
  // The row's own teams: pickedSide was recorded against these.
  homeTeam: string;
  awayTeam: string;
};

export type NewTicketLeg = Omit<TicketLeg, "id" | "legIndex">;

const fmt = (n: number | null) => (n === null ? "" : String(n));

// betKeyOf (selection.ts) at the line actually sent. A side / total reads its line from `line` first, so passing the
// sent line is enough; a player prop reads its line from its text, so its key's last part (always the line) is set.
export function betKeyAtLine(
  p: { eventId: string; betType: string; period: string; betDetail: string | null; homeTeam: string; awayTeam: string; gameTime: string; leagueName: string },
  line: number | null,
  lineAdjusted: boolean
): string {
  const key = betKeyOf({ gameId: p.eventId, betType: p.betType, period: p.period, rawBetDetail: p.betDetail, line, homeTeam: p.homeTeam, awayTeam: p.awayTeam, gameTime: p.gameTime, leagueName: p.leagueName });
  if (!lineAdjusted) return key;
  const parts = key.split("|");
  parts[parts.length - 1] = fmt(line);
  return parts.join("|");
}

// pickedSide names a side of the ROW's teams; the board can list them the other way round (neutral site). Flipped to
// the board's orientation only when both teams match crossed; otherwise kept.
function sideOnBoard(row: PickBetRow, game: TicketGame): PickBetRow["pickedSide"] {
  const side = row.pickedSide;
  if (side !== "HOME" && side !== "AWAY") return side;
  const n = normalizeName;
  const crossed = n(row.homeTeam) === n(game.awayTeam) && n(row.awayTeam) === n(game.homeTeam) && n(game.homeTeam) !== n(game.awayTeam);
  return crossed ? (side === "HOME" ? "AWAY" : "HOME") : side;
}

export function pickTicketLeg(leg: SavePickLeg, row: PickBetRow): NewTicketLeg {
  const lineAdjusted = leg.sentLine !== null && leg.sentLine !== row.line;
  const line = lineAdjusted ? leg.sentLine : row.line;
  const base = { eventId: leg.eventId, leagueName: leg.leagueName, homeTeam: leg.homeTeam, awayTeam: leg.awayTeam, gameTime: leg.gameTime, betType: row.betType, period: row.period, betDetail: row.betDetail };
  return {
    ...base,
    pickId: row.id,
    betKey: betKeyAtLine(base, line, lineAdjusted),
    line,
    odds: leg.odds,
    lineAdjusted,
    pickedSide: sideOnBoard(row, leg),
    playerName: row.playerName,
    propMarket: row.propMarket,
  };
}

const signed = (n: number) => (n > 0 ? "+" + n : String(n));

// A MARKET leg as a bet: full game, the side by team (the board's teams), no pick. The same fields a Hybrid leg gets,
// so the grade-picks cron grades it the same way.
export function marketTicketLeg(leg: SaveMarketLeg): NewTicketLeg {
  const f = marketBetFields(leg.bet, leg.homeTeam, leg.awayTeam);
  const base = { eventId: leg.eventId, leagueName: leg.leagueName, homeTeam: leg.homeTeam, awayTeam: leg.awayTeam, gameTime: leg.gameTime, betType: f.betType, period: "FULL_GAME", betDetail: f.betDetail };
  return { ...base, pickId: null, betKey: betKeyAtLine(base, f.line, false), line: f.line, odds: leg.odds, lineAdjusted: false, pickedSide: f.pickedSide, playerName: null, propMarket: null };
}

// A Hybrid leg as a bet: full game, the outcome as FanDuel names it (a team, "Over" / "Under").
export function hybridTicketLeg(leg: SaveHybridLeg): NewTicketLeg {
  const betType = leg.marketKey === "h2h" ? "MONEYLINE" : leg.marketKey === "alternate_spreads" ? "SPREAD" : "TOTAL";
  const betDetail =
    betType === "MONEYLINE" ? `${leg.outcomeName} ML` : betType === "SPREAD" ? `${leg.outcomeName} ${signed(leg.point ?? 0)}` : `${leg.outcomeName} ${leg.point}`;
  const n = normalizeName;
  const pickedSide = betType === "TOTAL" ? null : n(leg.outcomeName) === n(leg.homeTeam) ? "HOME" : n(leg.outcomeName) === n(leg.awayTeam) ? "AWAY" : null;
  const base = { eventId: leg.eventId, leagueName: leg.leagueName, homeTeam: leg.homeTeam, awayTeam: leg.awayTeam, gameTime: leg.gameTime, betType, period: "FULL_GAME", betDetail };
  return { ...base, pickId: null, betKey: betKeyAtLine(base, leg.point, false), line: leg.point, odds: leg.odds, lineAdjusted: false, pickedSide, playerName: null, propMarket: null };
}

// The stored legs in send order; a pick leg whose pick isn't the user's (or is gone) is left out. Null when none is left.
export function buildTicketLegs(input: SaveTicketInput, rows: ReadonlyMap<string, PickBetRow>): NewTicketLeg[] | null {
  const out: NewTicketLeg[] = [];
  for (const l of input.legs) {
    if (l.kind === "HYBRID") out.push(hybridTicketLeg(l));
    else if (l.kind === "MARKET") out.push(marketTicketLeg(l));
    else {
      const row = rows.get(l.pickId);
      if (row) out.push(pickTicketLeg(l, row));
    }
  }
  return out.length > 0 ? out : null;
}

// ---------------------------------------------------------------------------
// The browser side of the tap: the save request from what Send to FanDuel answered.
// ---------------------------------------------------------------------------
// One sent leg of Send to FanDuel's answer (FanDuelLegResult's fields read here).
export type SentFanDuelLeg = { pickId: string; status: string; fanDuelOdds: number | null; pickOdds: number | null; sentLine: { fanDuel: number } | null };

// legs: the answer's legs left in the slip (removed ones already out); games: pick id -> the game it was shown under.
export function standardTicketInput(mode: "STANDARD" | "YOUR_PICKS", legs: readonly SentFanDuelLeg[], games: ReadonlyMap<string, TicketGame>): SaveTicketInput | null {
  const out: (SavePickLeg | SaveMarketLeg)[] = [];
  for (const l of legs) {
    if (l.status !== "matched" && l.status !== "adjusted") continue;
    const game = games.get(l.pickId);
    const odds = l.fanDuelOdds ?? l.pickOdds;
    if (!game || odds === null) continue;
    const sentLine = l.status === "adjusted" && l.sentLine ? l.sentLine.fanDuel : null;
    // A MARKET leg: saved with no pickId, at the line FanDuel took.
    const market = parseMarketPickId(l.pickId);
    if (market) out.push({ kind: "MARKET", ...game, bet: sentLine !== null && market.bet.point !== null ? { ...market.bet, point: sentLine } : market.bet, odds });
    else out.push({ kind: "PICK", ...game, pickId: l.pickId, odds, sentLine });
  }
  return out.length > 0 ? { mode, legs: out } : null;
}

// A Hybrid's legs (HybridLeg's fields read here) priced at what FanDuel answered (matched legs' prices, by leg).
export type HybridTicketSource = {
  eventId: string;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
  sport: string;
  marketKey: HybridMarket;
  outcomeName: string;
  point: number | null;
  price: number;
};
export const hybridLegKey = (l: { eventId: string; marketKey: string; outcomeName: string; point: number | null }) =>
  [l.eventId, l.marketKey, l.outcomeName, l.point ?? ""].join("|");

export function hybridTicketInput(legs: readonly HybridTicketSource[], fanDuelPrices: ReadonlyMap<string, number>): SaveTicketInput | null {
  if (legs.length === 0) return null;
  return {
    mode: "HYBRID",
    legs: legs.map((l) => ({
      kind: "HYBRID" as const,
      eventId: l.eventId,
      leagueName: l.sport,
      homeTeam: l.homeTeam,
      awayTeam: l.awayTeam,
      gameTime: l.commenceTime,
      marketKey: l.marketKey,
      outcomeName: l.outcomeName,
      point: l.point,
      odds: fanDuelPrices.get(hybridLegKey(l)) ?? l.price,
    })),
  };
}
