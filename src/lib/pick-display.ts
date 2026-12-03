// Display-only helpers for the /picks ledger: the pick label, its market tag,
// the Live/Upcoming/Settled split and the "N cappers on this side" hint.
// Nothing here touches grading or import - it only reads stored pick fields.
// Client-safe (no prisma import).
import { extractLine, formatPickLabel, betTypeLabel, nrfiSide, totalSideFromText } from "@/lib/bet-line";
import { winUnits } from "@/lib/settle";
import { teamOrientation } from "@/lib/score-orientation";

export type LedgerPickInput = {
  id: string;
  capperId: string;
  sportName: string;
  homeTeam: string;
  awayTeam: string;
  betType: string;
  betDetail: string | null;
  line: number | null;
  period: string;
  pickedSide: "HOME" | "AWAY" | "DRAW" | null;
  odds: number;
  status: string;
  gameTime: Date;
  // pickCategory()'s stamp (Pick.category): where a game total's and NRFI's side is stored.
  category?: string | null;
};

// How long after first pitch/tip a game is presumed possibly still in progress
// when no feed status exists. Past this with no final result and no grade, a
// pick reads "Awaiting result" rather than Pending or Live.
export const LIVE_WINDOW_MS = 8 * 60 * 60 * 1000;

const PERIOD_TAG: Record<string, string> = {
  SECOND_HALF: "2H",
  FIRST_QUARTER: "Q1",
  SECOND_QUARTER: "Q2",
  THIRD_QUARTER: "Q3",
  FOURTH_QUARTER: "Q4",
  FIRST_PERIOD: "P1",
  SECOND_PERIOD: "P2",
  THIRD_PERIOD: "P3",
  REGULATION: "3-Way",
};

// Sports whose first-half period is the "F5" innings split (see
// bet-type-filter.ts firstHalfLabelPrefixForChipSet: MLB is the only chip set
// with F5 keys). Everything else says 1H.
function firstHalfPrefix(sportName: string): string {
  return sportName === "MLB" ? "F5" : "1H";
}

// Strips things that have their own column (odds, units) or are formatting
// noise from the capper's stored text: "over 5.5 - -135", "Yankees ML (-120)",
// "Lakers -4.5 - 2u", "over 5.5 @ -135".
export function cleanPickText(text: string | null | undefined): string {
  let t = (text ?? "").trim();
  // Trailing units, e.g. "- 2u", "(1.5u)", "2 units".
  t = t.replace(/[\s\-–—@|,(]*\b\d+(?:\.\d+)?\s*(?:u|units?)\b\)?\s*$/i, "");
  // Trailing odds after a separator or in parens/after @: "- -135", "(+110)", "@ -120".
  t = t.replace(/[\s]*(?:[-–—@|,]\s*|\()\s*[+-]\d{3,4}\)?\s*$/, "");
  // Collapse leftover doubled/dangling separators.
  t = t.replace(/\s*[-–—]\s*[-–—]\s*/g, " - ").replace(/[\s\-–—@|,]+$/, "").replace(/\s{2,}/g, " ");
  return t.trim();
}

function signed(n: number): string {
  return n > 0 ? "+" + n : String(n);
}

function pickedTeam(p: LedgerPickInput): string | null {
  if (p.pickedSide === "HOME") return p.homeTeam;
  if (p.pickedSide === "AWAY") return p.awayTeam;
  return null;
}

// The single place a pick's display label is built. Uses structured fields
// (pickedSide/line/betType) where they exist and falls back to the cleaned
// stored text. A future import-time label generator can replace this function
// wholesale - callers only depend on its (pick) => string shape.
export function buildPickLabel(p: LedgerPickInput): string {
  // A capper's MLP (lib/mlp.ts): "MLP · 3 legs" - its line as written is shown under it, its legs when opened.
  if (p.betType === "MLP") return mlpLabel(p.homeTeam);
  const cleaned = cleanPickText(p.betDetail);
  switch (p.betType) {
    case "MONEYLINE": {
      const team = pickedTeam(p);
      if (team) return team;
      break;
    }
    case "SPREAD": {
      const team = pickedTeam(p);
      const line = p.line ?? (cleaned ? extractLine("SPREAD", cleaned) : null);
      if (team && line !== null) return team + " " + signed(line);
      break;
    }
    case "TOTAL": {
      const side = totalSideFromText(cleaned);
      const line = p.line ?? extractLine("TOTAL", cleaned);
      if (side && line !== null) return (side === "OVER" ? "Over " : "Under ") + line;
      break;
    }
    case "NRFI":
      return nrfiSide(p.betDetail) === "YES_RUN" ? "Run in the 1st inning" : "No run in the 1st inning";
  }
  return formatPickLabel(cleaned || null, p.betType, p.line) ?? betTypeLabel(p.betType);
}

// The label of one SIDE of a market, from stored fields alone (Most Backed, picks-glance.ts): the
// same wording buildPickLabel gives a pick on that side. `side` is HOME / AWAY / DRAW, OVER / UNDER,
// NRFI / YRFI; `line` is only read for a spread or a total.
export function sideLabel(g: { betType: string; side: string; line: number | null; homeTeam: string; awayTeam: string }): string {
  if (g.side === "HOME" || g.side === "AWAY") {
    const team = g.side === "HOME" ? g.homeTeam : g.awayTeam;
    return g.betType === "SPREAD" && g.line !== null ? team + " " + signed(g.line) : team;
  }
  if (g.side === "OVER" || g.side === "UNDER") return (g.side === "OVER" ? "Over" : "Under") + (g.line !== null ? " " + g.line : "");
  if (g.side === "YRFI") return "Run in the 1st inning";
  if (g.side === "NRFI") return "No run in the 1st inning";
  return g.side === "DRAW" ? "Draw" : g.side;
}

// The small market tag after the label (ML, Spread, Run line, F5 total, ...).
export function marketTag(p: { betType: string; period: string; sportName: string; betDetail: string | null }): string {
  if (p.betType === "MLP") return "MLP";
  if (p.betType === "NRFI") return nrfiSide(p.betDetail) === "YES_RUN" ? "YRFI" : "NRFI";
  const base =
    p.betType === "MONEYLINE"
      ? "ML"
      : p.betType === "SPREAD"
        ? p.sportName === "MLB" || p.sportName === "KBO"
          ? "Run line"
          : p.sportName === "NHL"
            ? "Puck line"
            : "Spread"
        : p.betType === "TOTAL"
          ? "Total"
          : p.betType === "TEAM_TOTAL"
            ? "Team total"
            : p.betType === "PLAYER_PROP"
              ? "Player prop"
              : betTypeLabel(p.betType);
  const prefix = p.period === "FIRST_HALF" ? firstHalfPrefix(p.sportName) : PERIOD_TAG[p.period];
  if (!prefix) return base;
  // "F5 ML" / "F5 total" / "Q1 spread" - lowercase the market word after a prefix.
  return prefix + " " + (base === "ML" ? "ML" : base.toLowerCase());
}

export type LedgerSection = "live" | "upcoming" | "settled";

// What a pick's pill says. "pending" means ONLY that the game has not started.
export type PickPhase =
  | "pending" // game hasn't started
  | "live" // started, not final
  | "grading" // game is final, pick not graded yet
  | "awaiting" // started > LIVE_WINDOW_MS ago, no final result, no grade
  | "won"
  | "lost"
  | "push"
  | "cancelled";

// The game's own status from a live-score feed (ScoreGame.status), or null
// when no feed game could be matched.
export type GameFeedStatus = "preview" | "live" | "final" | "postponed" | "cancelled" | null;

export function pickPhase(p: {
  status: string;
  gameTime: Date;
  now: Date;
  // A game_results row exists for this pick's game (i.e. the game is final).
  hasFinalResult: boolean;
  feedStatus: GameFeedStatus;
}): PickPhase {
  if (p.status === "WIN") return "won";
  if (p.status === "LOSS") return "lost";
  if (p.status === "PUSH") return "push";
  if (p.status === "CANCELLED") return "cancelled";
  // Ungraded from here on.
  if (p.hasFinalResult || p.feedStatus === "final") return "grading";
  if (p.feedStatus === "live") return "live";
  const sinceStart = p.now.getTime() - p.gameTime.getTime();
  if (sinceStart < 0) return "pending";
  if (sinceStart > LIVE_WINDOW_MS) return "awaiting";
  // Started within the window: a feed that says "preview" (delayed start)
  // keeps it Pending; with no feed status at all, the time window decides.
  return p.feedStatus === "preview" ? "pending" : "live";
}

export function sectionForPhase(phase: PickPhase): LedgerSection {
  if (phase === "live") return "live";
  if (phase === "pending") return "upcoming";
  return "settled"; // graded, plus grading/awaiting: the game is over or overdue
}

// A live-score feed game matched to a pick, and how it lists the pick's two
// teams: "same" home/away, or "reversed" (a neutral site: the feeds disagree on
// who is home). On "reversed" the feed's home is the pick's AWAY team - read the
// game through mirrorScoreGame (lib/score-orientation.ts), which flips its
// teams, innings and segments, or swap home/away yourself.
export type FeedGameMatch<G> = { game: G; orientation: "same" | "reversed" };

// Matches a pick to a live-score feed game by the rules grading matches a final
// score with (matchGameResult, server/data/grading.ts):
//   - both teams by full identity (teamOrientation: sport-scoped aliases, "St" /
//     "State", accents and periods), never by nickname alone;
//   - a start time within maxDriftMs (a series repeats the same matchup);
//   - a doubleheader pick (gameNumber set) only matches that leg;
//   - exact team names first, then another spelling in the same orientation,
//     then reversed; the nearest start within each.
// Client-safe.
export function matchFeedGame<G extends { homeTeam: string; awayTeam: string; commenceTime: string; gameNumber?: number | null }>(
  games: G[],
  pick: { homeTeam: string; awayTeam: string; gameTime: Date; gameNumber?: number | null },
  maxDriftMs: number,
  sportKey: string
): FeedGameMatch<G> | null {
  let best: FeedGameMatch<G> | null = null;
  let bestTier = Infinity;
  let bestDrift = Infinity;
  for (const g of games) {
    if (pick.gameNumber != null && g.gameNumber !== pick.gameNumber) continue;
    const drift = Math.abs(new Date(g.commenceTime).getTime() - pick.gameTime.getTime());
    if (!(drift <= maxDriftMs)) continue;
    const orientation = teamOrientation(g, pick, sportKey);
    if (orientation === null) continue;
    const exact = g.homeTeam === pick.homeTeam && g.awayTeam === pick.awayTeam;
    const tier = exact ? 0 : orientation === "same" ? 1 : 2;
    if (tier < bestTier || (tier === bestTier && drift < bestDrift)) {
      best = { game: g, orientation };
      bestTier = tier;
      bestDrift = drift;
    }
  }
  return best;
}

// How many picks read Pending (game not started) - the summary strip's Pending
// card and the Upcoming section are both this same set.
export function pendingCount(picks: { phase: PickPhase }[]): number {
  return picks.filter((p) => p.phase === "pending").length;
}

// Live/Upcoming/Settled in that order, empty ones dropped. Upcoming and Live
// ascending by game time, Settled descending.
export function splitIntoSections<T extends { phase: PickPhase; gameTime: Date }>(
  picks: T[]
): { key: LedgerSection; picks: T[] }[] {
  const buckets: Record<LedgerSection, T[]> = { live: [], upcoming: [], settled: [] };
  for (const p of picks) buckets[sectionForPhase(p.phase)].push(p);
  const asc = (a: T, b: T) => a.gameTime.getTime() - b.gameTime.getTime();
  buckets.live.sort(asc);
  buckets.upcoming.sort(asc);
  buckets.settled.sort((a, b) => asc(b, a));
  return (["live", "upcoming", "settled"] as const)
    .filter((key) => buckets[key].length > 0)
    .map((key) => ({ key, picks: buckets[key] }));
}

// pickId -> hint text, for picks where 2+ distinct cappers in the loaded set
// took the same game + market + side. Only sides we can identify reliably:
// over/under on totals and team totals, NRFI/YRFI, and a picked team on
// moneyline/spread (needs pickedSide). Player props are skipped.
export function consensusHints(picks: LedgerPickInput[]): Map<string, string> {
  const groups = new Map<string, { cappers: Set<string>; ids: string[]; word: string }>();
  for (const p of picks) {
    let side: string | null = null;
    let word = "side";
    if (p.betType === "TOTAL" || p.betType === "TEAM_TOTAL") {
      const s = totalSideFromText(p.betDetail);
      if (s) {
        side = s + (p.betType === "TEAM_TOTAL" ? ":" + cleanPickText(p.betDetail).toLowerCase().replace(/\b(over|under)\b|[\d.]+/g, "").trim() : "");
        word = s === "OVER" ? "over" : "under";
      }
    } else if (p.betType === "NRFI") {
      const s = nrfiSide(p.betDetail) === "YES_RUN" ? "YRFI" : "NRFI";
      side = s;
      word = s === "YRFI" ? "YRFI" : "NRFI";
    } else if (p.betType === "MONEYLINE" || p.betType === "SPREAD") {
      side = p.pickedSide;
    }
    if (!side) continue;
    const key = [p.homeTeam, p.awayTeam, p.gameTime.getTime(), p.betType, p.period, side].join("|");
    const g = groups.get(key) ?? { cappers: new Set<string>(), ids: [], word };
    g.cappers.add(p.capperId);
    g.ids.push(p.id);
    groups.set(key, g);
  }
  const hints = new Map<string, string>();
  for (const g of Array.from(groups.values())) {
    if (g.cappers.size < 2) continue;
    const text = g.cappers.size + " cappers on this " + g.word;
    for (const id of g.ids) hints.set(id, text);
  }
  return hints;
}

// The side a pick is on from its STORED fields (never its text), or null when the market stores none
// (team totals, player props). The same rule as picks-glance.ts's SIDE_SQL.
export function storedSide(p: { betType: string; pickedSide: string | null; category?: string | null }): string | null {
  if (p.betType === "MONEYLINE" || p.betType === "SPREAD") return p.pickedSide;
  const c = p.category ?? "";
  if (p.betType === "TOTAL") return c.endsWith("OVER") ? "OVER" : c.endsWith("UNDER") ? "UNDER" : null;
  if (p.betType === "NRFI") return c === "NRFI" || c === "YRFI" ? c : null;
  return null;
}

// One side of one market of one game: the key getDayConsensus counts cappers under.
export function sideGroupKey(g: { homeTeam: string; awayTeam: string; gameTime: Date; betType: string; period: string }, side: string): string {
  return [g.homeTeam, g.awayTeam, g.gameTime.getTime(), g.betType, g.period, side].join("|");
}

// pickId -> hint text for the picks on screen, counted over the WHOLE day rather than over what is
// on screen: `dayCounts` is getDayConsensus (sideGroupKey -> distinct cappers, every pick of the day),
// so a capper / sport / bet type / result filter never changes a pill's number.
// A pick with no stored side (a team total, or a row from before sides were stored) has no day count
// to read and keeps consensusHints' text-derived hint, counted among the picks given.
export function dayConsensusHints(picks: LedgerPickInput[], dayCounts: Map<string, number>): Map<string, string> {
  const unsided = picks.filter((p) => storedSide(p) === null);
  const hints = consensusHints(unsided);
  for (const p of picks) {
    const side = storedSide(p);
    if (!side) continue;
    const n = dayCounts.get(sideGroupKey(p, side));
    if (n === undefined || n < 2) continue;
    const word = side === "OVER" ? "over" : side === "UNDER" ? "under" : side === "NRFI" || side === "YRFI" ? side : "side";
    hints.set(p.id, n + " cappers on this " + word);
  }
  return hints;
}

export function capperInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export function formatOdds(odds: number): string {
  return odds > 0 ? "+" + odds : String(odds);
}

// A leg's price: "—" for an MLP leg with no price recorded at its exact line and side (Leg.odds null).
export function formatLegOdds(odds: number | null): string {
  return odds === null ? "—" : formatOdds(odds);
}

// Units returned on a win: unitsWonOnBet's formula (lib/settle.ts, the one
// copy), with odds 0 paying nothing. Re-exported so call sites stay as they are.
export { winUnits };

// "MLP · 3 legs", from the MLP pick's stored home-team placeholder ("3-leg MLP" - lib/mlp.ts mlpHomeTeam).
export function mlpLabel(homeTeam: string): string {
  const n = parseInt(homeTeam, 10);
  return Number.isFinite(n) && n > 0 ? "MLP · " + n + " leg" + (n === 1 ? "" : "s") : "MLP";
}
