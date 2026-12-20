// Which league a pick's line belongs to, when the same team name plays in two of them: a school both football and
// basketball (NCAAF / NCAAB), or a city both the NFL and the NBA play in. Pure - the import's matching step
// (bulk-import-core.ts resolveGameAndOdds) reads each candidate game and its market lines and asks here what to do.
//
// Why: a league code on the line ("cbb Utah Utes over 62.5") is a hint, not proof. The Telegram script adds one from a
// model's guess, and cappers mislabel too. Before this check a code settled the league outright, so a football total
// of 62.5 was saved on the basketball game (KingCap, 2026-12-04) and a football spread of +14.5 on UCLA's basketball
// game (2026-12-05). Each candidate game's posted line - the number under its game tile - says which game the line is
// about. Where there is no posted line, the static ranges of ambiguous-line-plausibility.ts still rule out a number
// no game in that league could have (a college basketball full-game total of 62).
//
// The decision (approved 2026-12-08; code rows changed 2026-12-17, see below):
//   - exactly one candidate fits      -> that game, whatever the code says (with a code: asked when the code's own
//                                        game has no posted line to rule it out)
//   - none fits                       -> the code's league if the line has one, otherwise review
//   - both fit                        -> the code's league if the line has one, otherwise review
//   - no posted line to compare       -> the code's league if the number is possible there, otherwise review
//   - a moneyline (nothing to compare) with a game in both leagues -> the code's league if the line has one,
//                                        otherwise review
// 2026-12-18: a number that is exactly the other league's posted line, where the code's (or the parse's) league game
// has no posted line, moves the pick instead of asking (see decideLeague).
// 2026-12-17: the reader's "ncaaf" prefix is a model's read of the capper's post, so it is only overruled by a number
// that fits the other league's game and not the code's (or a number impossible for the code's league). A moneyline or
// a line neither game fits was asked every time ("ncaaf Tulsa Golden Hurricane ML" offered the NCAAB game), and every
// such answer on 2026-12-15/16 was the code's league.
// "Fits" means within the tolerances below of a posted line. A candidate with no posted line for this bet (no market,
// a first half, a quarter, a team total) neither fits nor fails unless its static range rules the number out.
import { filterPlausibleCandidates } from "@/lib/ambiguous-line-plausibility";

// A spread fits a posted spread within 3.5 points, read from the pick's own side: line movement, bought points and
// the common alternate lines ("UCLA +16" against a posted +14.5 fits). A football spread on the basketball game
// ("UCLA +14.5" against UCLA -1.5) is 16 points off.
export const SPREAD_FIT_TOLERANCE = 3.5;
// A total fits a posted total within the larger of 7 points or 6% of the posted number: 7 for a college football 61.5
// ("Texas Tech over 55.5" is a real alternate line), about 9 for a college basketball 150, 13.5 for an NBA 225.
export const TOTAL_FIT_MIN_POINTS = 7;
export const TOTAL_FIT_SHARE = 0.06;

export function totalFitTolerance(postedTotal: number): number {
  return Math.max(TOTAL_FIT_MIN_POINTS, TOTAL_FIT_SHARE * Math.abs(postedTotal));
}

// The league a team name is shared with, for the pairs this check covers.
export const PAIRED_LEAGUE: Readonly<Record<string, string>> = { NCAAF: "NCAAB", NCAAB: "NCAAF", NFL: "NBA", NBA: "NFL" };

export type LeagueFit = "fit" | "no" | "unknown";

// The pick as this check reads it. `line` is the pick's own number (importLine), signed from its side for a spread.
export type LeagueFitBet = {
  betType: "SPREAD" | "MONEYLINE" | "TOTAL" | "TEAM_TOTAL" | "PLAYER_PROP" | "NRFI";
  period: string;
  line: number | null;
};

// A candidate game's posted lines. spread: the pick's side's posted spread, or null when the side is unknown or the
// market is not posted; spreadMagnitude: either side's posted spread size, for a pick whose side is unknown.
export type PostedLines = { spread: number | null; spreadMagnitude: number | null; total: number | null };

const QUARTERS = new Set(["FIRST_QUARTER", "SECOND_QUARTER", "THIRD_QUARTER", "FOURTH_QUARTER"]);

// The league a league code on the line names, or null. A code is a hint (see the header), read the same way the
// parser reads one: "cbb" / "ncaab" / "ncaam", "cfb" / "ncaaf", "nfl", "nba".
export function leagueCodeIn(text: string): string | null {
  if (/\b(?:cbb|ncaab|ncaam)\b/i.test(text)) return "NCAAB";
  if (/\b(?:cfb|ncaaf)\b/i.test(text)) return "NCAAF";
  if (/\bnfl\b/i.test(text)) return "NFL";
  if (/\bnba\b/i.test(text)) return "NBA";
  return null;
}

// Whether the bet type has a number this check can read: a spread, a total or a team total with a parsed line.
export function hasComparableLine(bet: LeagueFitBet): boolean {
  return (bet.betType === "SPREAD" || bet.betType === "TOTAL" || bet.betType === "TEAM_TOTAL") && bet.line !== null;
}

// Whether a game in `sport` could have this bet at all, with no market to look at: college basketball plays no
// quarters, and a number outside the league's static range (ambiguous-line-plausibility.ts) is out. A bet with no
// line is possible everywhere.
export function isPossibleInLeague(sport: string, bet: LeagueFitBet): boolean {
  if (sport === "NCAAB" && QUARTERS.has(bet.period)) return false;
  if (!hasComparableLine(bet)) return true;
  const partial = bet.period !== "FULL_GAME";
  return filterPlausibleCandidates([{ label: sport, sport, nickname: sport }], bet.betType, bet.line, partial).length > 0;
}

// How the pick's line sits against one candidate game: "fit" within tolerance of its posted line, "no" outside it or
// impossible for the league, "unknown" when there is no posted line for this bet and nothing rules the number out.
// Only a full-game spread or total has a posted line to compare (team totals, halves and quarters are not posted).
export function lineFit(sport: string, bet: LeagueFitBet, posted: PostedLines | null): LeagueFit {
  if (!isPossibleInLeague(sport, bet)) return "no";
  if (!hasComparableLine(bet) || bet.period !== "FULL_GAME" || !posted) return "unknown";
  const line = bet.line as number;
  if (bet.betType === "TOTAL") {
    if (posted.total === null) return "unknown";
    return Math.abs(line - posted.total) <= totalFitTolerance(posted.total) + 1e-9 ? "fit" : "no";
  }
  if (bet.betType === "SPREAD") {
    if (posted.spread !== null) return Math.abs(line - posted.spread) <= SPREAD_FIT_TOLERANCE + 1e-9 ? "fit" : "no";
    if (posted.spreadMagnitude !== null) return Math.abs(Math.abs(line) - Math.abs(posted.spreadMagnitude)) <= SPREAD_FIT_TOLERANCE + 1e-9 ? "fit" : "no";
    return "unknown";
  }
  return "unknown";
}

// Whether the pick's number is exactly the candidate game's posted full-game line (the pick's side's spread, or the
// total). Stronger than "fit": an alternate line or a bought half point fits, only the posted number itself is exact.
export function lineMatchesExactly(bet: LeagueFitBet, posted: PostedLines | null): boolean {
  if (!posted || !hasComparableLine(bet) || bet.period !== "FULL_GAME") return false;
  const line = bet.line as number;
  const same = (n: number | null) => n !== null && Math.abs(line - n) < 1e-9;
  if (bet.betType === "TOTAL") return same(posted.total);
  if (bet.betType === "SPREAD") return posted.spread !== null ? same(posted.spread) : posted.spreadMagnitude !== null && Math.abs(Math.abs(line) - Math.abs(posted.spreadMagnitude)) < 1e-9;
  return false;
}

// One candidate league. hasGame: the matcher found a game for the team in that league inside the window
// (bulk-import-core.ts). fit: lineFit against that game (ignored without a game). exact: lineMatchesExactly.
// onNamedDay: the line names a day or date and this game is on it (undefined when the line names none). bothTeams:
// the line names two teams and this game is between them (the lookup matched both).
export type LeagueCandidate = { sport: string; hasGame: boolean; fit: LeagueFit; exact?: boolean; onNamedDay?: boolean; bothTeams?: boolean };

export type LeagueDecision =
  | { kind: "keep" }
  | { kind: "switch"; sport: string; reason: string }
  | { kind: "review"; reason: string };

// current: the league the pick was parsed (or answered) as. code: the league a code on the line or a section header
// named, or null. candidates: the current league and its pair, each with what the matcher found.
export function decideLeague(current: string, code: string | null, candidates: LeagueCandidate[], bet: LeagueFitBet): LeagueDecision {
  const anchor = code ?? current;
  const choose = (sport: string, reason: string): LeagueDecision => (sport === current ? { kind: "keep" } : { kind: "switch", sport, reason });
  const anchorPossible = isPossibleInLeague(anchor, bet);
  const playing = candidates.filter((c) => c.hasGame);

  // The line says which game: the day it is played, or both teams. When only one league has that game, it is the
  // pick's league whatever the code says (2026-12-18: "cbb Iowa Hawkeyes +4" from a card showing Iowa @ Tennessee,
  // Dec 19 - the reader's "cbb" was a guess, the opponent and the date on the card were not).
  const onDay = playing.filter((c) => c.onNamedDay === true);
  if (playing.some((c) => c.onNamedDay !== undefined) && onDay.length === 1 && isPossibleInLeague(onDay[0].sport, bet)) {
    return choose(onDay[0].sport, `the line names the day of the ${onDay[0].sport} game`);
  }
  const matchup = playing.filter((c) => c.bothTeams);
  if (matchup.length === 1 && playing.length === 1 && isPossibleInLeague(matchup[0].sport, bet)) {
    return choose(matchup[0].sport, `only the ${matchup[0].sport} game is between the two teams the line names`);
  }

  // A game in only one league (or none): nothing to compare against. The code's (or the parse's) league stands unless
  // the number is impossible there, or that league has no game while the other's game is possible for the pick.
  if (playing.length < 2) {
    const only = playing[0];
    if (only && only.sport !== anchor && only.fit === "fit" && !anchorPossible) return choose(only.sport, `the line fits the ${only.sport} game and is impossible for ${anchor}`);
    // The code's league has no game for the team at all, so keeping it can only refuse the pick: the other league's
    // game stands unless its posted line rules the number out (2026-12-19: "ncaaf Kentucky Wildcats -1" and "ncaaf Tulsa
    // Golden Hurricane +12.5" were basketball games; football was over for both).
    if (only && only.sport !== anchor && only.fit !== "no" && isPossibleInLeague(only.sport, bet)) {
      return choose(only.sport, `the ${anchor} team has no game, and the line ${only.fit === "fit" ? "fits" : "is possible for"} the ${only.sport} game`);
    }
    if (!anchorPossible) return { kind: "review", reason: `the line is impossible for ${anchor}` };
    return { kind: "keep" };
  }

  // A league code on the line (the Telegram reader's "ncaaf" / "cbb" prefix, or a section header) settles it unless
  // the number points at the other league: the line fits the other league's posted line and not the code's, or the
  // number is impossible for the code's league. A moneyline, a line neither game fits, or a line only the code's game
  // has an opinion on stays in the code's league instead of asking (2026-12-17: "ncaaf Tulsa Golden Hurricane ML"
  // was asked NCAAF or NCAAB every time).
  if (code && anchorPossible) {
    const mine = playing.find((c) => c.sport === code);
    const other = playing.find((c) => c.sport !== code);
    const otherOnly = other?.fit === "fit" && mine?.fit !== "fit";
    const bothFit = other?.fit === "fit" && mine?.fit === "fit";
    // The number IS the other league's posted line and the code's game has none to compare: the code was the reader's
    // guess (2026-12-18: "cbb Iowa Hawkeyes +4" and "cbb BYU Cougars +1.5" were Iowa +4 at Tennessee and BYU +1.5 vs
    // Indiana, both the posted football lines, while neither basketball game had a line - they were asked, with the
    // basketball game picked).
    if (other && otherOnly && other.exact && mine?.fit === "unknown") return choose(other.sport, `the line is the ${other.sport} game's posted line and the ${code} game has none`);
    // (Both fitting is the decision table's own "the line's code names" row below.)
    if (!otherOnly && !bothFit) return choose(code, "the line's code names " + code + " and the line does not fit only the " + (other?.sport ?? "other") + " game");
  }

  if (!hasComparableLine(bet)) {
    return bet.betType === "MONEYLINE"
      ? { kind: "review", reason: "a moneyline, with a game in both " + playing.map((c) => c.sport).join(" and ") }
      : { kind: "keep" };
  }

  const fits = playing.filter((c) => c.fit === "fit");
  if (fits.length >= 2) return code ? choose(code, "the line fits both games; the line's code names " + code) : { kind: "review", reason: "the line fits both games" };
  if (fits.length === 1) {
    const other = playing.find((c) => c !== fits[0])!;
    if (other.fit === "no") return choose(fits[0].sport, `the line fits the ${fits[0].sport} game and not the ${other.sport} game`);
    // The other league has no posted line to rule it out: only the league the pick already names may stand - or the
    // fitting league when the number is exactly its posted line.
    if (fits[0].sport === anchor) return choose(anchor, "");
    if (fits[0].exact && other.fit === "unknown") return choose(fits[0].sport, `the line is the ${fits[0].sport} game's posted line and the ${other.sport} game has none`);
    return { kind: "review", reason: `the line fits the ${fits[0].sport} game, and ${other.sport} has no posted line to rule out` };
  }
  if (playing.every((c) => c.fit === "no")) return { kind: "review", reason: "the line fits neither game" };
  const anchorCandidate = playing.find((c) => c.sport === anchor);
  if (anchorCandidate ? anchorCandidate.fit === "unknown" : anchorPossible) return choose(anchor, "");
  return { kind: "review", reason: `the line does not fit the ${anchor} game` };
}
