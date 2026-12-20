import { PERIOD_TOKEN_RE } from "@/lib/period-token";
import { stripTotalBeforeMarket } from "@/lib/prop-total-modifier";
import { parseNhlPlayerProp, normalizeNhlNPlus, type NhlPropMarket } from "@/lib/nhl-prop";
import { parseMlbPlayerProp, type MlbPropMarket } from "@/lib/mlb-prop";
import { parseNbaPlayerProp, type NbaPropMarket } from "@/lib/nba-prop";
import { NUMBER_WORDS, normalizeSpelledOutPropNumber } from "@/lib/number-words";

// MLP (a capper's multi-leg bet, one pick): no line, no side - every reader below returns null for it.
type BetTypeLike = "SPREAD" | "MONEYLINE" | "TOTAL" | "TEAM_TOTAL" | "PLAYER_PROP" | "NRFI" | "MLP";
type SideLike = "HOME" | "AWAY";

const NUMBER_WORD_PATTERN = new RegExp("\\b(" + Object.keys(NUMBER_WORDS).join("|") + ")\\b", "i");

function extractSpelledOutNumber(text: string): number | null {
  const match = text.match(NUMBER_WORD_PATTERN);
  return match ? NUMBER_WORDS[match[1].toLowerCase()] : null;
}

// Strips a trailing "(G1)"/"(G2)" doubleheader marker (see parse-catalog.ts's
// withGameNumberSuffix) before any number extraction runs below - otherwise
// TOTAL's bare-number fallback would misread the "2" in "Cubs Total (G2)" as
// the total line itself. Every other extractLine caller passes text with no
// such suffix, so this is a no-op for them.
function stripGameNumberSuffix(text: string): string {
  return text.replace(/\s*\(G[12]\)\s*$/i, "");
}

// Pulls the spread/total number out of free text, e.g. "Diamondbacks -1.5" -> -1.5,
// "Over 8.5" -> 8.5. Shared by the catalog parser (to store a real `line` at import
// time) and grading (as a fallback for older picks that predate the `line` column).
export function extractLine(betType: BetTypeLike, rawText: string): number | null {
  const text = stripGameNumberSuffix(rawText);
  if (betType === "SPREAD") {
    const match = text.match(/([+-]\d+(\.\d+)?)/);
    return match ? parseFloat(match[1]) : null;
  }
  if (betType === "TOTAL" || betType === "TEAM_TOTAL") {
    // Prefer the number that actually follows "over"/"under" (or the o5.5/
    // u45.5 shorthand) - the real total line - over a bare "first number
    // anywhere in the text" scan. The old bare scan silently grabbed a
    // period marker's own digit instead: "First 5 Under 4.5" extracted 5
    // (from "First 5"), not 4.5; "1st Half Over 19.5" extracted 1 (from
    // "1st"). Confirmed against real logged picks during the Team Total
    // investigation - this corrupted the stored line on 17 real rows.
    const afterOverUnder =
      text.match(/\b(?:over|under)\s+(\d+(?:\.\d+)?)\b/i) ?? text.match(/\b(?:ov|un|o|u)\.?\s*(\d+(?:\.\d+)?)\b/i);
    if (afterOverUnder) return parseFloat(afterOverUnder[1]);
    const match = text.match(/(\d+(\.\d+)?)/);
    if (match) return parseFloat(match[1]);
    return extractSpelledOutNumber(text);
  }
  return null;
}

// "PK" / "pick'em": a spread of 0, written without a number.
export const PICK_EM_TOKEN = /\b(?:pk|pick[\s'-]?em)\b/i;

// The line an IMPORT stores on a new pick: extractLine, plus 0 for a pick'em spread. Not used by grading or any
// other reader of a stored pick - those read Pick.line, which this puts the 0 into.
export function importLine(betType: BetTypeLike, text: string): number | null {
  return extractLine(betType, text) ?? (betType === "SPREAD" && PICK_EM_TOKEN.test(text) ? 0 : null);
}

// Favorite/underdog for Spread comes from the line's sign (negative = laying
// points = favorite). Not derivable for Total/Player Prop bets, which don't have
// a favored side.
//
// Moneyline prefers Pick.mlFavoredSide - the side that was actually favored per
// the real h2h market, captured at bulk-import time. The odds sign alone can't
// tell favorite from underdog in a juiced near-pick'em where BOTH sides are
// priced negative (e.g. -112 / -104), and every no-explicit-odds pick defaults
// to -110 and would read as a favorite regardless of side. Using mlFavoredSide
// needs pickedSide too (which side this pick is on); when either is missing - as
// it is for every pick predating that column, every manually entered pick, and
// any import where the market couldn't be resolved - it falls back to the
// odds-sign heuristic, but only where the price is real evidence of a side. A
// DEFAULTED price is the parser's -110 placeholder, a legacy row (null
// oddsSource) can't say whether its price was ever real, and a -110 carries no
// side either way (both sides of a pick'em sit there): all of those return null
// (no FAV_ML / DOG_ML record) rather than be filed as a favorite. Only the
// capper's own STATED price, or a MARKET price off the odds feed, with odds
// other than -110, still reads by sign.
export type OddsSourceLike = "STATED" | "MARKET" | "DEFAULTED";

export function favoriteOrUnderdog(pick: {
  betType: BetTypeLike;
  odds: number;
  line: number | null;
  // "DRAW" (a 3-way moneyline on the draw) is on neither side of the market.
  pickedSide?: SideLike | "DRAW" | null;
  mlFavoredSide?: SideLike | "DRAW" | null;
  // Only the MONEYLINE odds-sign fallback reads it; omitted/null reads as unknown.
  oddsSource?: OddsSourceLike | null;
}): "FAVORITE" | "UNDERDOG" | null {
  if (pick.betType === "MONEYLINE") {
    if (pick.mlFavoredSide && pick.pickedSide) {
      return pick.pickedSide === pick.mlFavoredSide ? "FAVORITE" : "UNDERDOG";
    }
    if (pick.oddsSource !== "STATED" && pick.oddsSource !== "MARKET") return null;
    if (pick.odds === -110) return null;
    if (pick.odds < 0) return "FAVORITE";
    if (pick.odds > 0) return "UNDERDOG";
    return null;
  }
  if (pick.betType === "SPREAD" && pick.line !== null) {
    if (pick.line < 0) return "FAVORITE";
    if (pick.line > 0) return "UNDERDOG";
    return null;
  }
  return null;
}

// The short label shown for a pick on every pick list (/picks, /cappers,
// /live, dashboard, ...). `betDetail` is the capper's own text ("Athletics
// Under"). When that text carries no line of its own but a `line` value was
// captured separately - the total-line confirmation flow at catalog import,
// or the manual pick form's dedicated line field - the number is appended so
// "Under" reads as "Under 7.5". Text that already expresses its line is
// returned untouched: "already expressed" is `extractLine` finding a number,
// the same check grading and import already trust, so "Over 8.5", "u220" and
// "under nine" are all left alone rather than getting a duplicate appended.
// Returns null when betDetail is empty, so each caller keeps its own betType-
// label fallback.
export function formatPickLabel(
  betDetail: string | null | undefined,
  betType: string,
  line: number | null | undefined
): string | null {
  if (!betDetail) return null;
  if (line === null || line === undefined) return betDetail;
  if (extractLine(betType as BetTypeLike, betDetail) !== null) return betDetail;
  const suffix = betType === "SPREAD" && line > 0 ? `+${line}` : `${line}`;
  return `${betDetail} ${suffix}`;
}

// Human-readable label for a raw BetType enum value, for anywhere one is
// shown to the user (catalog-import review, Live tab pick cards, etc.) -
// the enum itself (PLAYER_PROP, MONEYLINE, ...) must never leak into the UI
// as-is. Client-safe (no prisma import) so client components can call it
// directly instead of pulling in server/data/stats.ts's module-level prisma
// import just for this.
export function betTypeLabel(betType: string): string {
  switch (betType) {
    case "SPREAD":
      return "Spread";
    case "MONEYLINE":
      return "Moneyline";
    case "TOTAL":
      return "Total";
    case "TEAM_TOTAL":
      return "Team Total";
    case "PLAYER_PROP":
      return "Player Prop";
    case "MLP":
      return "MLP";
    case "NRFI":
      return "NRFI";
    default:
      return betType;
  }
}

// Shorthand a capper mistyped or ran together, rewritten to the form every
// reader of a pick's text already understands. Applied to each catalog line
// before it is parsed, so the stored betDetail carries the corrected text:
//   - NRFI / YRFI with the middle letters transposed ("NFRI", "NRIF", "NFIR",
//     "YFRI", ...). None of these is a word or a team code, and unread they
//     left a two-team line with no market at all, which defaults to MONEYLINE.
//   - "TTO 3.5" / "TTU 3.5" (team total over/under) -> "TT over 3.5", since
//     the over/under side is re-read from the words "over"/"under".
export function normalizeMarketShorthand(text: string): string {
  return text
    .replace(/\b([ny])(?:fri|rif|fir)\b/gi, (_m, side: string) => side.toUpperCase() + "RFI")
    .replace(/\btt([ou])\s*(?=\.?\d)/gi, (_m, side: string) => "TT " + (side.toLowerCase() === "o" ? "over " : "under "));
}

// Explicit, safe-only signals that a total is about ONE team's own score
// (TEAM_TOTAL), not the combined game total - the "team total" phrase
// (also "team-total" / "team totals"), or the standalone "TT" shorthand real
// cappers use ("Twins TT o5.5 -125"). Deliberately does NOT infer team-total
// from a team name merely being present in the text - a real game total's
// text often names a team too, just to identify the game ("Dodgers/Padres
// Over 8.5"), not as the bet's actual subject - confirmed unreliable during
// the Team Total investigation. "TT" is matched as its own word only (never
// a substring of another word like "MATT"/"ATTACK"). Only ever called from
// within a branch that has already matched an over/under/total keyword (see
// parsePickText, parseFallbackBetText), so a bare "TT" with no total signal
// at all (e.g. a capper's own initials) can never misclassify an
// otherwise-MONEYLINE pick.
export function isTeamTotalText(text: string): boolean {
  return /\bteam[\s-]*totals?\b/i.test(text) || /\bTT\b/i.test(text);
}

export type NrfiSide = "NO_RUN" | "YES_RUN";

// The NRFI/YRFI side of an NRFI-betType pick, derived from betDetail free
// text - same "never stored, always re-read" pattern as favoriteOrUnderdog's
// spread line and TOTAL's over/under side (see parseTouchdownProp's comment
// below). Shared by grading (win/loss against combined first-inning runs)
// and the category/scorecard classifiers, so a pick's side can never drift
// between "how it graded" and "which tile it counts toward". Returns null
// for text that matches neither phrasing (shouldn't happen for a real
// NRFI-betType pick); callers fall back to treating it as NRFI rather than
// dropping it, matching this function's pre-split behavior. Reads a
// transposed "NFRI"/"YFRI" too (normalizeMarketShorthand), so a row stored
// before the importer corrected those still names its side.
export function nrfiSide(betDetail: string | null): NrfiSide | null {
  const detail = normalizeMarketShorthand(betDetail ?? "").toLowerCase();
  if (detail.includes("nrfi") || detail.includes("no run")) return "NO_RUN";
  if (detail.includes("yrfi") || detail.includes("yes run") || detail.includes("run 1st")) return "YES_RUN";
  return null;
}

export type TotalSide = "OVER" | "UNDER";

// The Over/Under side of a TOTAL or TEAM_TOTAL pick, derived from betDetail
// free text - same "never stored, always re-read" pattern as nrfiSide above.
// Extracted out of gradePick (grading.ts), which previously inlined this same
// detail.includes("over")/detail.includes("under") check independently at
// its TOTAL and TEAM_TOTAL branches - one shared function means grading and
// any other caller (e.g. the pick display-label generator) can never
// disagree on which side a pick's text names. "Over" wins when text somehow
// names both (matches the original inline behavior, where the TOTAL/
// TEAM_TOTAL branches checked isOver before isUnder and returned early).
export function totalSideFromText(betDetail: string | null): TotalSide | null {
  // "O/U 6.5" / "over/under 6.5" name the market, not a side: drop the token
  // first, or its "U 6.5" reads as an under and its "over" as an over.
  const detail = stripOverUnderMarket(betDetail ?? "").toLowerCase();
  if (detail.includes("over")) return "OVER";
  if (detail.includes("under")) return "UNDER";
  // The shorthand cappers type instead of the word: "o6.5", "O 6.5", "ov 5"
  // for over; "u6.5", "un 5" for under. A pick written this way imports as a
  // TOTAL / TEAM_TOTAL (its side is read at import), but its text is stored as
  // typed, so without this the grader could never tell which side it was on.
  if (isOverShorthand(detail)) return "OVER";
  if (isUnderShorthand(detail)) return "UNDER";
  return null;
}

// The over/under MARKET token: "o/u", "O/U", "o-u", "ov/un", "over/under",
// with or without spaces around the separator and before the line ("o/u6.5").
// It states no side. (?![a-z]) rather than \b after the last word so the digit
// of "o/u6.5" doesn't hide it.
const OVER_UNDER_MARKET = /\b(?:o|ov|over)\s*[/-]\s*(?:u|un|under)(?![a-z])/gi;
export const stripOverUnderMarket = (text: string): string => text.replace(OVER_UNDER_MARKET, " ");

// True when the text names the over/under market but no side: no over/under
// word and no o6.5 / u6.5 shorthand outside the token. A trailing bare "o" /
// "u" ("o/u 6.5 u") is not a side - it can mean units - so it stays sideless.
// The importer declines these rather than guess a side.
export function isSidelessOverUnder(text: string): boolean {
  if (!new RegExp(OVER_UNDER_MARKET.source, "i").test(text)) return false;
  return totalSideFromText(text) === null;
}

// "o6.5" / "O 6.5" / "ov 5" and "u6.5" / "un 5": one letter (or "ov" / "un"),
// an optional dot and space, then a digit. A digit or letter before it rules it
// out, so "2u 5" (units), "Outlook 5" and "Utah 5" are not sides. Shared by the
// grader (totalSideFromText), the importer's over/under detection
// (parse-catalog.ts, live-team-fallback.ts) and extractLine's line scan.
const OVER_SHORTHAND = /\b(?:o|ov)\.?\s*\d/i;
const UNDER_SHORTHAND = /\b(?:u|un)\.?\s*\d/i;
export const isOverShorthand = (text: string): boolean => OVER_SHORTHAND.test(stripOverUnderMarket(text));
export const isUnderShorthand = (text: string): boolean => UNDER_SHORTHAND.test(stripOverUnderMarket(text));

// Which slice of a game a pick's free text scopes it to, re-derived from
// betDetail every time - the same "never stored, always re-read from
// betDetail" pattern this file already uses for TOTAL's over/under side and
// NRFI's yes/no side. Also the single source of truth for the pick's
// Period: parse-catalog.ts maps this onto Period at import time, and
// grading.ts re-runs it as a cross-check so an old / mis-tagged pick can
// still grade (or safely decline) off its own text.
//
// The string values line up 1:1 with Prisma's Period enum, plus one extra:
//   FULL_GAME      -> GameResult.homeScore / awayScore
//   FIRST_HALF     -> GameResult.firstFive{Home,Away}Score  (F5 for MLB,
//                     Q1+Q2 for NFL/NBA/WNBA/NCAAF - see persistFinalScores)
//   SECOND_HALF    -> final minus first half (includes OT, as books grade it)
//   FIRST_QUARTER..FOURTH_QUARTER   -> GameResult.linescoreJson[0..3]
//                     (NFL, NBA, WNBA, NCAAF)
//   FIRST_PERIOD..THIRD_PERIOD      -> GameResult.linescoreJson[0..2]  (NHL)
//   UNSUPPORTED_SEGMENT -> a segment with no score source at all (a single
//                     inning outside MLB's F5 path, etc.) - grading returns
//                     null so the pick stays PENDING for manual grading
//                     rather than being graded against the full-game score.
//
// A segment that IS a known Period but has no data for a specific game (the
// linescore array came back short, first-half score never captured) also
// ends up PENDING - that check lives in grading.ts, not here.
export type SegmentPeriod =
  | "FULL_GAME"
  | "FIRST_HALF"
  | "SECOND_HALF"
  | "FIRST_QUARTER"
  | "SECOND_QUARTER"
  | "THIRD_QUARTER"
  | "FOURTH_QUARTER"
  | "FIRST_PERIOD"
  | "SECOND_PERIOD"
  | "THIRD_PERIOD"
  // Hockey 3-way moneyline (periods 1-3 combined). Never produced by betScope
  // below - the wording is only read that way on an NHL moneyline, which this
  // sport-blind text scan can't know (see lib/nhl-three-way.ts).
  | "REGULATION";

export type BetScope = SegmentPeriod | "UNSUPPORTED_SEGMENT";

// First match wins, so order matters: quarters and hockey periods (the most
// specific phrasings) are tested before the broader half patterns, and the
// inning fallback is last. Every pattern is word-boundaried and lower-cased.
const BET_SCOPE_RULES: [RegExp, BetScope][] = [
  // ---- Quarters (NFL / NBA / WNBA / NCAAF) ----
  // "1st Q" / "first Q" and the "quater" misspelling count too: unread, the
  // pick was a full-game bet to both the importer and the grader.
  [/\b(1st|first)[\s.-]*(quarter|quater|qtr|q)\b/, "FIRST_QUARTER"],
  [/\b(2nd|second)[\s.-]*(quarter|quater|qtr|q)\b/, "SECOND_QUARTER"],
  [/\b(3rd|third)[\s.-]*(quarter|quater|qtr|q)\b/, "THIRD_QUARTER"],
  [/\b(4th|fourth)[\s.-]*(quarter|quater|qtr|q)\b/, "FOURTH_QUARTER"],
  // "1QTR" / "1 qtr" / "1 quarter". Same guard as the bare "1 half" form
  // below: no sign, digit or decimal point in front, so a line's own number
  // is never read as the quarter.
  [/(?<![+\-.\d])1[\s-]*(quarter|qtr)\b/, "FIRST_QUARTER"],
  [/(?<![+\-.\d])2[\s-]*(quarter|qtr)\b/, "SECOND_QUARTER"],
  [/(?<![+\-.\d])3[\s-]*(quarter|qtr)\b/, "THIRD_QUARTER"],
  [/(?<![+\-.\d])4[\s-]*(quarter|qtr)\b/, "FOURTH_QUARTER"],
  [/\b(quarter|qtr)\s*1\b/, "FIRST_QUARTER"],
  [/\b(quarter|qtr)\s*2\b/, "SECOND_QUARTER"],
  [/\b(quarter|qtr)\s*3\b/, "THIRD_QUARTER"],
  [/\b(quarter|qtr)\s*4\b/, "FOURTH_QUARTER"],
  [/\bq1\b/, "FIRST_QUARTER"],
  [/\bq2\b/, "SECOND_QUARTER"],
  [/\bq3\b/, "THIRD_QUARTER"],
  [/\bq4\b/, "FOURTH_QUARTER"],
  [/\b1q\b/, "FIRST_QUARTER"],
  [/\b2q\b/, "SECOND_QUARTER"],
  [/\b3q\b/, "THIRD_QUARTER"],
  [/\b4q\b/, "FOURTH_QUARTER"],
  // ---- Hockey periods (NHL) ----
  // Spelled forms only for the "Nth period" phrasing; "P1/P2/P3" solid is
  // safe, but the reverse "1P/2P/3P" is deliberately NOT matched here - "3P"
  // is an NBA three-pointers prop. betScope reads it only for an NHL pick
  // (NHL_PERIOD_SHORTHAND_RULES below).
  [/\b(1st|first)[\s.-]*period\b/, "FIRST_PERIOD"],
  [/\b(2nd|second)[\s.-]*period\b/, "SECOND_PERIOD"],
  [/\b(3rd|third)[\s.-]*period\b/, "THIRD_PERIOD"],
  [/\bperiod\s*1\b/, "FIRST_PERIOD"],
  [/\bperiod\s*2\b/, "SECOND_PERIOD"],
  [/\bperiod\s*3\b/, "THIRD_PERIOD"],
  [/\bp1\b/, "FIRST_PERIOD"],
  [/\bp2\b/, "SECOND_PERIOD"],
  [/\bp3\b/, "THIRD_PERIOD"],
  // ---- Second half ----
  [/\b(2nd|second)[\s.-]*half\b/, "SECOND_HALF"],
  [/\b2h\b/, "SECOND_HALF"],
  // ---- First half / first five innings (unchanged from PR #19) ----
  [/\bf5\b/, "FIRST_HALF"],
  [/\b1st\s*5\b/, "FIRST_HALF"],
  [/\bfirst\s*5\b/, "FIRST_HALF"],
  [/\b1st\s+five\b/, "FIRST_HALF"],
  [/\bfirst\s+five\b/, "FIRST_HALF"],
  [/\b1st[\s.-]*half\b/, "FIRST_HALF"],
  [/\bfirst[\s.-]*half\b/, "FIRST_HALF"],
  [/\b1h\b/, "FIRST_HALF"],
  // More first-half shorthands cappers write: "H1", "FH", "1st H", "1 half".
  // The bare "1" form refuses a sign, digit or decimal point in front of it,
  // so a line's own number ("+1 half point", "21 half") is never read as it.
  [/\bh1\b/, "FIRST_HALF"],
  [/\bfh\b/, "FIRST_HALF"],
  [/\b1st[\s.-]*h\b/, "FIRST_HALF"],
  [/(?<![+\-.\d])1[\s-]*half\b/, "FIRST_HALF"],
  // ---- A single inning outside MLB's own F5/NRFI paths: no score source ----
  [
    /\b(1st|2nd|3rd|4th|5th|6th|7th|8th|9th|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)\s+inning\b/,
    "UNSUPPORTED_SEGMENT",
  ],
];

// The bare "1P"/"2P"/"3P" hockey shorthand. Only read when the caller says the
// pick is NHL: elsewhere "3P" is a basketball three-pointers prop. Checked
// after every rule above, so a text the sport-blind rules already scope keeps
// that scope.
const NHL_PERIOD_SHORTHAND_RULES: [RegExp, BetScope][] = [
  [/\b1p\b/, "FIRST_PERIOD"],
  [/\b2p\b/, "SECOND_PERIOD"],
  [/\b3p\b/, "THIRD_PERIOD"],
];

// The bare 1P/2P/3P shorthand anywhere in the text, whatever the sport.
export const PERIOD_SHORTHAND_RE = /\b[1-3]p\b/i;

// `sport` is the pick's sport name ("NHL", "NBA", ...) when the caller knows
// it. Only an explicit "NHL" changes anything (it adds the 1P/2P/3P shorthand);
// every other sport, and no sport at all, reads exactly the rules above.
export function betScope(betDetail: string | null, sport?: string | null): BetScope {
  const t = (betDetail ?? "").toLowerCase();
  for (const [re, scope] of BET_SCOPE_RULES) {
    if (re.test(t)) return scope;
  }
  if (sport === "NHL") {
    for (const [re, scope] of NHL_PERIOD_SHORTHAND_RULES) {
      if (re.test(t)) return scope;
    }
  }
  return "FULL_GAME";
}

// The scope token exactly as the capper wrote it ("1H", "1st Half", "Q3"), or
// null for a full-game text. Lets a caller that is about to discard part of a
// pick's text (parsePickText's parentheticals) carry the token over, so the
// stored betDetail still names the segment betScope reads it back from. Same
// `sport` rule as betScope: "1P" is a token only for an NHL pick.
export function betScopeToken(text: string, sport?: string | null): string | null {
  const t = text.toLowerCase();
  const rules = sport === "NHL" ? [...BET_SCOPE_RULES, ...NHL_PERIOD_SHORTHAND_RULES] : BET_SCOPE_RULES;
  for (const [re] of rules) {
    const m = re.exec(t);
    if (m) return text.slice(m.index, m.index + m[0].length);
  }
  return null;
}

// The Period a freshly-imported pick with this text should be stored as -
// betScope, but with the ungradeable UNSUPPORTED_SEGMENT collapsed to
// FULL_GAME (there's no Period value for it, and grading re-derives the real
// scope from the text anyway and declines it there).
export function pickPeriodFromText(betDetail: string | null, sport?: string | null): SegmentPeriod {
  const scope = betScope(betDetail, sport);
  return scope === "UNSUPPORTED_SEGMENT" ? "FULL_GAME" : scope;
}

// Human-readable label for a Period / BetScope value, for pick-list badges
// and the pending-picks triage reasons. Accepts a plain string so callers can
// pass a Prisma Period without a cast.
export function periodLabel(period: string, firstHalfPrefix: "F5" | "1H" | "1H / F5" = "1H / F5"): string {
  switch (period) {
    case "FIRST_HALF":
      // Sport-aware: "F5" only for baseball, "1st half" for football/basketball.
      // Callers pass firstHalfLabelPrefixForChipSet(chipSetForLeague(sport)); with
      // no sport known the label stays the combined "1st half / F5".
      return firstHalfPrefix === "F5" ? "F5" : firstHalfPrefix === "1H" ? "1st half" : "1st half / F5";
    case "SECOND_HALF":
      return "2nd half";
    case "FIRST_QUARTER":
      return "1st quarter";
    case "SECOND_QUARTER":
      return "2nd quarter";
    case "THIRD_QUARTER":
      return "3rd quarter";
    case "FOURTH_QUARTER":
      return "4th quarter";
    case "FIRST_PERIOD":
      return "1st period";
    case "SECOND_PERIOD":
      return "2nd period";
    case "THIRD_PERIOD":
      return "3rd period";
    case "REGULATION":
      return "regulation (3-way)";
    default:
      return "full game";
  }
}

export type TdPropType = "RUSHING" | "RECEIVING" | "ANY";

// Extracts the player and TD type from an NFL touchdown-prop pick's free
// text, e.g. "Puka Nacua Anytime TD" -> { playerName: "Puka Nacua", propType:
// "ANY" }. Deliberately not stored as structured Pick columns - same "derive
// from betDetail text every time" pattern this file already uses for
// SPREAD/TOTAL's line (see extractLine) and the same pattern grading.ts uses
// for TOTAL's over/under side and NRFI's yes/no side (never stored, always
// re-read from betDetail). Called once at catalog-import time (to classify
// the pick's betType) and again at grading time (to know who to look up in
// the box score) - both calls read the same stored betDetail, so they always
// agree with no separate schema to keep in sync.
//
// Returns null if the text has no touchdown-prop signal at all. Player-name
// extraction is a best-effort strip of TD-related words, not a full NLP
// parse - it assumes the player's name is the part of the text that ISN'T
// TD terminology (a reasonable assumption for how these are typically
// written: name first, prop description after, same convention team-based
// picks already use - "Cubs -1.5", not "-1.5 Cubs"). A capper who also
// includes the player's team name (needed for game resolution, e.g. "Rams
// Puka Nacua Anytime TD") will leave that team name in the extracted
// "player name" here - callers that know the pick's real matched team names
// (grading.ts does, via the resolved game) should strip those separately
// before fuzzy-matching against a real roster; this function has no team
// knowledge of its own; unresolved names beyond a Levenshtein tolerance
// safely fail to match rather than grading incorrectly.
export type TdCountLine = { line: number; direction: "OVER" | "UNDER" };

export function parseTouchdownProp(
  text: string
): { playerName: string; propType: TdPropType; unsupported?: string; count?: TdCountLine; firstTd?: true } | null {
  if (!/\btouchdowns?\b/i.test(text) && !/\btds?\b/i.test(text) && !/\batd\b/i.test(text)) return null;
  // "Watson over 0.5 passing touchdowns" is the PASS_TDS count market, not a TD-scorer prop - see
  // PASSING_TDS_PATTERN. Declined here so it can never be read (or priced) as anytime-TD.
  if (isPassingTdsText(text)) return null;

  // First-TD ("who scores the game's first touchdown") is a different bet than anytime-TD: it's flagged
  // `firstTd` and graded from ESPN's scoring plays (resolveTouchdownProp -> nfl-first-td.ts), never from
  // the box-score "scored at least once" read. It is still a TD prop here, so catalog import classifies it
  // as PLAYER_PROP, not the wrong MONEYLINE/TOTAL default a `null` return would risk. Matched narrowly
  // (the qualifier must sit directly next to the TD word) so it can't misfire on a first-half-scoped
  // anytime-TD pick. "1+ first touchdown" is the same bet (a capper's "at least one" habit), not a count.
  //
  // A TD COUNT is graded (TD_COUNT market): "2+ TDs" / "3 or more TDs" is OVER (N - 0.5), and
  // "Over/Under x TDs" is that line and direction, read through parsePlayerPropLine so the o/u
  // shorthand and spelled-out numbers behave as they do for every other line market. The threshold is
  // returned as `count`; its presence is what makes a TD pick TD_COUNT, not TD.
  const isFirstTd = /\b(?:first|1st)\s+(?:touchdown|td)s?\b/i.test(text);
  const nPlus = !isFirstTd ? /(?<![\w.])(\d+)\s*(?:\+|\s+or\s+more\b)\s*(?:total\s+)?(?:rushing\s+|receiving\s+)*(?:touchdown|td)s?\b/i.exec(text) : null;
  const nPlusN = nPlus ? parseInt(nPlus[1], 10) : 0;
  const lineInfo = !isFirstTd && !nPlus ? parsePlayerPropLine(text) : null;
  const count: TdCountLine | undefined =
    nPlus && nPlusN >= 1 ? { line: nPlusN - 0.5, direction: "OVER" } : lineInfo ? { line: lineInfo.line, direction: lineInfo.direction } : undefined;
  // "0+ TDs" is not a bet: declined rather than read as anytime-TD.
  const unsupported =
    !isFirstTd && nPlus && !count ? "couldn't read a touchdown count threshold from this bet text - needs manual grading" : undefined;

  const isRushing = /\brush(?:ing|er)?\b/i.test(text);
  const isReceiving = /\b(receiving|reception|receptions|receiver|catches|catch|rec)\b/i.test(text);
  // A count line over "rushing + receiving TDs" counts both; an anytime pick keeps its first-match read.
  const propType: TdPropType = count && isRushing && isReceiving ? "ANY" : isRushing ? "RUSHING" : isReceiving ? "RECEIVING" : "ANY";

  const playerName = text
    .replace(/\([^)]*\)/g, " ")
    .replace(PERIOD_TOKEN_RE, " ")
    .replace(/\bany\s*time\b/gi, " ")
    .replace(/\batd\b/gi, " ")
    .replace(/\bor\s+more\b/gi, " ")
    .replace(/\b(?:first|1st)\b/gi, " ")
    // A count line's own words and number ("Kelce Over 1.5 TDs", "Kelce o1.5 TDs") are not part of the
    // name. Only for a count pick, so every anytime / first-TD name reads exactly as it always has.
    .replace(count ? /\b(?:over|under)\b|\b[ou]\s*(?=\d)|\d+\.\d+/gi : /(?!)/g, " ")
    .replace(/\b\d+\+?/g, " ")
    // "over 0.5 total touchdowns": "total" belongs to the market, never to the name.
    .replace(/\btotal\s+(?=(?:(?:rushing|receiving|rush|rec)\s+)*(?:touchdowns?|tds?)\b)/gi, " ")
    .replace(/\b(rushing|rusher|rush|receiving|reception|receptions|rec|receiver|catches|catch|scorer|anytime)\b/gi, " ")
    .replace(/\btouchdowns?\b/gi, " ")
    .replace(/\btds?\b/gi, " ")
    .replace(/[+-]/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (!playerName) return null;

  return { playerName, propType, unsupported, ...(count ? { count } : {}), ...(isFirstTd ? { firstTd: true as const } : {}) };
}

// The full set of structured player-prop markets this app recognizes -
// mirrors the PropMarket enum in schema.prisma exactly (kept as a local
// string-literal union, not a `@prisma/client` import, for the same
// client-bundle-safety reason ParsedPick/BetTypeLike above re-declare their
// own unions instead of importing BetType).
export type PlayerPropMarket =
  | "PASS_YDS"
  | "RUSH_YDS"
  | "REC_YDS"
  | "RECEPTIONS"
  | "TD"
  | "TD_COUNT"
  | "RUSH_REC_YDS"
  | "PASS_RUSH_YDS"
  | "PASS_TDS"
  | "PASS_ATTEMPTS"
  | "RUSH_ATTEMPTS"
  | "PASS_INTERCEPTIONS"
  | "PASS_COMPLETIONS";

// The markets graded from the QB's passing row only (grading.ts's "passers" pool) and resolved against
// the roster's quarterbacks at import (resolveQuarterbackProp, player-roster-fallback.ts).
const QB_ONLY_PROP_MARKETS: ReadonlySet<string> = new Set(["PASS_TDS", "PASS_ATTEMPTS", "PASS_INTERCEPTIONS", "PASS_COMPLETIONS"]);

export function isQbOnlyPropMarket(market: string | null | undefined): boolean {
  return !!market && QB_ONLY_PROP_MARKETS.has(market);
}

// The stat-category word ALONE is enough to identify PASS_YDS/RUSH_YDS - "65.5
// rushing", "245.5 passing" - a real capper catalog import gap found testing
// against the actual UI: requiring the "yards"/"yard" qualifier too rejected
// text that was otherwise completely unambiguous (neither "passing" nor
// "rushing" means anything else in a player-prop line). The yards qualifier,
// when present, is still matched and stripped as part of the same phrase (so
// playerName extraction below removes "Rushing Yards" as one unit, not just
// "Rushing" leaving "Yards" stuck to the name) - it's just no longer
// *required* for the market to be recognized. "y(?:ar|r)?ds?" tolerates every
// common spelling/abbreviation of "yards" seen in real pasted text: yard,
// yards, yd, yds, yrd, yrds (the old pattern only recognized yds/yards/yard).
//
// REC_YDS ("Receiving Yards") vs RECEPTIONS ("Receptions") still must stay
// distinguishable, same as before, but "rec" alone is now ambiguous between
// them without a qualifier - resolved by treating bare "rec" as the
// RECEPTIONS count (the real-world convention: a stat sheet's "REC" column is
// receptions, not yards), and only promoting it to REC_YDS when a yards
// qualifier is actually attached ("rec yds", "rec yards"). "receiving" (the
// adjective form) has no such ambiguity - it's never used as receptions
// shorthand - so it resolves to REC_YDS bare, same as "rushing"/"passing"
// above. Order matters: REC_YDS is checked before RECEPTIONS so "rec" +
// yards is claimed there first, leaving bare "rec" (no yards) to fall through
// to RECEPTIONS; "receptions?" itself never matches inside REC_YDS's patterns
// (no "rec"+yards or "receiving" substring in "receptions").
const YARDS_UNIT = /y(?:ar|r)?ds?/.source;

// Word-order tolerance (2026-09): "yards passing" / "yards rushing" / "yards
// receiving" are as common in real capper text as "passing yards" etc. The
// stat word alone already identified the market either way - the gap was that
// only a TRAILING yards qualifier was consumed by the strip, so the reversed
// order left "yards" stuck to the extracted player name ("Williams yards"),
// which then failed every roster/box-score name match. An optional LEADING
// qualifier is consumed the same way (never required), and is applied to
// every yards-bearing pattern below, combined-category ones included.
const LEADING_YARDS = `(?:\\b${YARDS_UNIT}\\s+)?`;

// Combined-category markets (2026-09, RUSH_REC_YDS/PASS_RUSH_YDS - see
// PropMarket's own comment in schema.prisma for the upstream-market
// confirmation these are built against). Each is two single-category stat
// words joined by a connector ("and", "&", "+", or "/", in either order -
// "rush and rec", "rec + rush" are both real capper phrasings) - matched and
// checked BEFORE the plain single-category patterns below, since e.g. bare
// "rushing" would otherwise claim "rushing and receiving yards" for RUSH_YDS
// first, stripping only "rushing" and leaving "and receiving yards" stuck in
// the extracted player name.
//
// PASS_RUSH_YDS's pattern also matches "passing" + connector + "rec(eiving)"
// - NOT a typo for a real combined market (there is no such market, at this
// or seemingly any provider - see PropMarket's comment), but a known typo
// FOR "passing and rushing" that real capper text uses. Folded directly into
// this one pattern rather than a separate PASS_REC_YDS market/code path,
// since the corrected meaning (pass+rush) is exactly what this pattern
// already produces - no player-position/roster lookup needed to make this
// call: "passing and receiving" cannot be a genuine distinct market for
// ANY player, QB or otherwise, so the typo-correction is safe unconditionally.
// NFL passing touchdowns (PASS_TDS): "passing touchdowns", "passing TDs", "pass TD", "pass touchdowns" -
// the passing qualifier sits directly next to the TD word, so a bare "Watson anytime TD" / "to score a
// TD" (the scorer market) never matches. Hoisted use from parseTouchdownProp is safe: function call time.
const PASSING_TDS_PATTERN = /\bpass(?:ing)?\s+(?:touchdowns?|tds?)\b/i;

export function isPassingTdsText(text: string): boolean {
  return PASSING_TDS_PATTERN.test(text);
}

const PROP_MARKET_CONNECTOR = /\s*(?:and|&|\+|\/)\s*/.source;
// "rec", "receiving", and the verb "receive" ("rush + receive yards" is real capper text).
const REC_WORD = /rec(?:eiv(?:ing|e))?/.source;
// "Longest reception" / "longest rush" / "longest completion" are their own markets (the single longest
// play), which this app doesn't grade. Without this check the stat word alone claimed them as
// RECEPTIONS / RUSH_YDS / PASS_YDS. parsePlayerProp declines them; detectUnsupportedNflStat
// (unsupported-prop-vocab.ts) routes the line to unresolved with the NFL reason.
const LONGEST_PLAY_PATTERN = /\blongest\b/i;
const PLAYER_PROP_STAT_PATTERNS: [Exclude<PlayerPropMarket, "TD">, RegExp][] = [
  // First: "passing touchdowns" would otherwise be claimed by PASS_YDS's bare "passing" below.
  ["PASS_TDS", PASSING_TDS_PATTERN],
  // Attempts / completions / interceptions, ahead of the bare "pass"/"rush" patterns for the same
  // reason: "rushing attempts" would otherwise be RUSH_YDS with "attempts" left in the player name.
  // A bare "attempts" (no pass/rush word) is not claimed - it could be either market. "Carries" is the box
  // score's own word for rushing attempts (the CAR column), so it needs no qualifier. Completions and
  // interceptions are passing-only stats, so the bare word is enough; "INT"/"INTs" is the box score's
  // own column name.
  ["PASS_ATTEMPTS", /\bpass(?:ing)?\s+att(?:empt)?s?\b/i],
  ["RUSH_ATTEMPTS", /\b(?:rush(?:ing)?\s+att(?:empt)?s?|(?:rush(?:ing)?\s+)?carries)\b/i],
  ["PASS_COMPLETIONS", /\b(?:pass(?:ing)?\s+)?completions?\b/i],
  ["PASS_INTERCEPTIONS", /\b(?:pass(?:ing)?\s+)?(?:interceptions?|ints?)(?:\s+thrown)?\b/i],
  [
    "RUSH_REC_YDS",
    new RegExp(
      `${LEADING_YARDS}\\b(?:rush(?:ing)?${PROP_MARKET_CONNECTOR}${REC_WORD}|${REC_WORD}${PROP_MARKET_CONNECTOR}rush(?:ing)?)\\b(?:\\s*${YARDS_UNIT}\\b)?`,
      "i"
    ),
  ],
  [
    "PASS_RUSH_YDS",
    new RegExp(
      `${LEADING_YARDS}\\b(?:pass(?:ing)?${PROP_MARKET_CONNECTOR}(?:rush(?:ing)?|${REC_WORD})|(?:rush(?:ing)?|${REC_WORD})${PROP_MARKET_CONNECTOR}pass(?:ing)?)\\b(?:\\s*${YARDS_UNIT}\\b)?`,
      "i"
    ),
  ],
  ["PASS_YDS", new RegExp(`${LEADING_YARDS}\\bpass(?:ing)?\\b(?:\\s*${YARDS_UNIT}\\b)?`, "i")],
  ["RUSH_YDS", new RegExp(`${LEADING_YARDS}\\brush(?:ing)?\\b(?:\\s*${YARDS_UNIT}\\b)?`, "i")],
  ["REC_YDS", new RegExp(`\\brec\\s*${YARDS_UNIT}\\b|${LEADING_YARDS}\\breceiving\\b(?:\\s*${YARDS_UNIT}\\b)?`, "i")],
  ["RECEPTIONS", /\breceptions?\b|\brec\b/i],
];

// "N+" ("3+ receptions", "80+ rushing yards") is the "N or more" threshold
// phrasing, exactly "over N - 0.5" for these integer-valued stats - the line
// every downstream reader (parsePlayerPropLine for grading, extractLine, the
// market/odds lookup) already understands. Rewritten to that spelled-out form
// ONLY when the text right after the "N+" is one of this app's supported
// yardage/receptions markets (PLAYER_PROP_STAT_PATTERNS), so:
//   - "2+ TDs" is untouched (parseTouchdownProp keeps its own multi-TD
//     "unsupported" handling - TD isn't in PLAYER_PROP_STAT_PATTERNS), but
//     "2+ passing TDs" IS rewritten: PASS_TDS is a count market with a line;
//   - "2+ interceptions" / "20+ completions" ARE rewritten (count markets);
//   - "1+ sacks", "5+ targets" etc. aren't rewritten (see
//     unsupported-prop-vocab.ts, which routes them to unresolved);
//   - text that already states its own over/under number is left alone.
// Integer thresholds only; anything else ("2.5+") is not a real phrasing.
export function normalizeNPlusPlayerProp(text: string): string {
  const nfl = normalizeNPlusNflPlayerProp(text);
  // NHL markets (nhl-prop.ts) only get a turn when the NFL rewrite found
  // nothing to do, so NFL output is byte-identical to before NHL existed.
  return nfl !== text ? nfl : normalizeNhlNPlus(text);
}

function normalizeNPlusNflPlayerProp(text: string): string {
  if (/\b(?:over|under)\s+\d/i.test(text)) return text;
  return text.replace(/(?<![\w.-])(\d+)\+\s*(?=\S)/g, (whole, digits: string, offset: number) => {
    const n = parseInt(digits, 10);
    if (n < 1) return whole;
    const after = text.slice(offset + whole.length);
    // "80+ total rushing yards": a "total" before the market is part of it (prop-total-modifier.ts).
    const isSupportedMarket = PLAYER_PROP_STAT_PATTERNS.some(([, pattern]) =>
      new RegExp("^(?:total\\s+)?(?:" + pattern.source + ")", "i").test(after)
    );
    return isSupportedMarket ? "Over " + (n - 0.5) + " " : whole;
  });
}

// True only for a genuine full-game anytime-TD pick - the one TD shape
// the odds snapshot's player_anytime_td market actually prices. Excludes
// first-TD (parseTouchdownProp's firstTd), everything it flags unsupported,
// TD counts (multi-TD, Over/Under-TD), rushing-/receiving-only TD text (a narrower bet than
// "any TD"), and half/quarter-scoped text. Import-time pricing only; grading
// reads parseTouchdownProp directly and is unaffected.
export function isAnytimeTdPick(text: string): boolean {
  const td = parseTouchdownProp(text);
  if (!td || td.firstTd || td.unsupported || td.count || td.propType !== "ANY") return false;
  return !/\b(?:1st|2nd|first|second)\s+half\b|\b(?:1st|2nd|3rd|4th|first|second|third|fourth)\s+quarter\b|\bq[1-4]\b/i.test(text);
}

// Generalizes parseTouchdownProp to every structured player-prop market this
// app recognizes (PropMarket in schema.prisma) - passing/rushing/receiving
// yards, receptions, and touchdowns - so any caller that needs to know WHICH
// market a pick's free text describes (catalog import, to populate the
// Pick.playerName/propMarket columns at create time; categorization, as its
// propMarket-null fallback for legacy or manually-entered rows) has exactly
// one place to ask. Same "derive from betDetail text every time" pattern as
// extractLine/parseTouchdownProp above - never stored as its own parse
// result, always re-read from the same text every caller already has.
//
// Checks TD first via parseTouchdownProp itself, completely unchanged - its
// player-name extraction and RUSHING/RECEIVING/ANY sub-typing (used by
// resolveTouchdownProp for grading) are untouched by this function's
// existence. The four new markets don't need that sub-typing - their
// propMarket value alone already says which stat they're about - so they
// share one simpler player-name strip (remove the matched stat phrase,
// over/under, numbers, parens) instead of parseTouchdownProp's own.
//
// Returns null when text matches none of the five known markets (a
// malformed or genuinely non-prop betDetail on a manually-entered
// PLAYER_PROP pick) - callers treat that the same as "not a recognized
// player prop", not as a TD prop by default.
export function parsePlayerProp(rawText: string): { playerName: string; propMarket: PlayerPropMarket } | null {
  // "over six receptions" reads as "over 6 receptions" (see normalizeSpelledOutPropNumber).
  const text = normalizeSpelledOutPropNumber(rawText);
  const td = parseTouchdownProp(text);
  if (td) return { playerName: td.playerName, propMarket: td.count ? "TD_COUNT" : "TD" };
  if (LONGEST_PLAY_PATTERN.test(text)) return null;

  const match =PLAYER_PROP_STAT_PATTERNS.find(([, pattern]) => pattern.test(text));
  if (!match) return null;
  const [propMarket, statPattern] = match;

  // "over 80.5 total rushing yards": "total" belongs to the market, never to the name (prop-total-modifier.ts).
  const playerName = stripTotalBeforeMarket(text, statPattern)
    .replace(/\([^)]*\)/g, " ")
    .replace(PERIOD_TOKEN_RE, " ")
    .replace(statPattern, " ")
    .replace(/\b(over|under)\b/gi, " ")
    // A stake written bare on the line ("1u", "2 units", "1.5u") is not part of the name. Without this the
    // number went below and left a stray "u" on the name ("Luther Burden III u"), which then matched no
    // roster player. Removed before the o/u shorthand below, which needs the digit AFTER the letter.
    .replace(/\b\d+(?:\.\d+)?\s*u(?:nits?)?\b/gi, " ")
    // The "o"/"u" shorthand for over/under ("Mike Evans o56.5", "...o 56.5")
    // is a first-class format alongside the spelled-out word above, not an
    // edge case - stripped the same way, but ONLY when it's actually acting
    // as that shorthand: a standalone "o"/"u" token sitting directly in
    // front of a number (optional whitespace between them, matching the
    // same o/u-shorthand recognized elsewhere - see looksLikePick/
    // parsePickText in parse-catalog.ts and parsePlayerPropLine below). The
    // digit itself isn't consumed here (lookahead only) - the next replace
    // strips it. Never touches a bare "o"/"u" anywhere else in the name
    // (an initial, a name fragment before a non-numeric word), so a real
    // name is never corrupted by this.
    .replace(/\b[ou]\s*(?=\d)/gi, " ")
    .replace(/[+-]?\d+(?:\.\d+)?\+?/g, " ")
    .replace(/[+-]/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (!playerName) return null;

  return { playerName, propMarket };
}

// Every structured player-prop market this app recognizes, NFL or NHL. NFL
// is tried FIRST and unchanged; an NHL market is returned only for text the NFL
// parser rejected. Callers that know the sport (grading, roster recovery)
// should prefer the sport-specific parser; this exists for the sport-blind
// spots (import classification, categorization, dedup, filters).
// NBA markets are in the type too: parseAnyPlayerProp returns one when told the pick is an NBA pick.
export type AnyPlayerPropMarket = PlayerPropMarket | NhlPropMarket | MlbPropMarket | NbaPropMarket;
// NFL then NHL only - the two parsers that are safe on a RAW catalog line. The MLB parser is
// sport- and team-blind ("Yankees over 2.5 runs" reads as RUNS for "Yankees"), so raw-line
// classification (parse-catalog.ts) uses this plus its own evidence-gated parseSupportedMlbProp.
export function parseNflNhlPlayerProp(text: string): { playerName: string; propMarket: PlayerPropMarket | NhlPropMarket } | null {
  return parsePlayerProp(text) ?? parseNhlPlayerProp(text);
}
// Every structured market, for callers that ALREADY KNOW the text is a PLAYER_PROP pick (display,
// dedup, filters, import bookkeeping): NFL, then NHL, then MLB.
//
// `sportName` is the pick's own sport, when the caller has it. It matters for exactly one league:
// "points" and "assists" are hockey AND basketball words (one PropMarket value each), and the rest
// of basketball's vocabulary is read by no other parser - so an NBA pick is read by the NBA parser
// alone, and never comes back as another league's market. Every other sport, and a caller with no
// sport to give (a legacy row's text fallback), gets the same NFL -> NHL -> MLB read as before:
// that chain has no NBA parser in it, so it can never hand an NHL pick a basketball market.
export function parseAnyPlayerProp(text: string, sportName?: string | null): { playerName: string; propMarket: AnyPlayerPropMarket } | null {
  if (sportName && sportName.toUpperCase() === "NBA") return parseNbaPlayerProp(text);
  return parseNflNhlPlayerProp(text) ?? parseMlbPlayerProp(text);
}

// Coarse, fixed odds bands - no precedent for this anywhere else in the app
// (odds is a raw Int on Pick), and MLB/NFL/NBA all use roughly the same
// American-odds shape, so one universal set of bands works across sports.
// Deliberately broad rather than tight (e.g. the classic -110/-120/-130
// splits) - narrower bands would leave most cappers without a real sample in
// more than one bucket to compare, defeating the point of "which range are
// they best in." Lives here (not server/data/stats.ts, its only consumer
// until the capper comparison tool) specifically because it's pure and
// needs to be importable from a "use client" component - stats.ts has a
// module-level prisma import, which taints anything defined there for
// client-bundle purposes even if the function itself never touches prisma.
export type OddsBucketKey = "HEAVY_FAV" | "FAV" | "EVEN" | "DOG" | "HEAVY_DOG";

export const ODDS_BUCKET_LABELS: Record<OddsBucketKey, string> = {
  HEAVY_FAV: "-200 or shorter",
  FAV: "-199 to -110",
  EVEN: "-109 to +109",
  DOG: "+110 to +199",
  HEAVY_DOG: "+200 or longer",
};

export function oddsBucket(odds: number): OddsBucketKey {
  if (odds <= -200) return "HEAVY_FAV";
  if (odds <= -110) return "FAV";
  if (odds <= 109) return "EVEN";
  if (odds <= 199) return "DOG";
  return "HEAVY_DOG";
}

export type PlayerPropLineInfo = { line: number; direction: "OVER" | "UNDER" };

// The numeric line + Over/Under side for a PASS_YDS/RUSH_YDS/REC_YDS/
// RECEPTIONS pick, e.g. "Josh Allen Over 275.5 Passing Yards" -> { line:
// 275.5, direction: "OVER" }. Unlike propMarket/playerName (Pick columns
// populated at import since #73), NEITHER of these is ever stored
// structurally for a PLAYER_PROP pick: extractLine above only recognizes
// SPREAD/TEAM_TOTAL/TOTAL betTypes (PLAYER_PROP falls through its final
// `return null`), and the bulk-import flow that lets a client confirm an
// `inferredLine` only runs for TOTAL. So grading re-derives the line/side
// from betDetail free text every time, for a propMarket-populated pick
// exactly the same as for a legacy propMarket-null one - there is no
// structured path to prefer here the way there is for market/playerName.
// Same "over/under followed by a number, or the o/u shorthand" shape
// extractLine's TOTAL branch already matches, reused here for consistency.
// Over and Under are matched independently (not "whichever comes first in
// the string") so that text naming both sides - each with its own number,
// e.g. leftover/duplicated text in a manually-entered pick - returns null
// (can't tell which side this pick actually is) rather than silently
// grading against whichever side happened to appear first.
export function parsePlayerPropLine(rawText: string): PlayerPropLineInfo | null {
  const text = normalizeSpelledOutPropNumber(rawText);
  const overMatch = text.match(/\bover\s+(\d+(?:\.\d+)?)\b/i) ?? text.match(/\bo\s*(\d+(?:\.\d+)?)\b/i);
  const underMatch = text.match(/\bunder\s+(\d+(?:\.\d+)?)\b/i) ?? text.match(/\bu\s*(\d+(?:\.\d+)?)\b/i);
  if (overMatch && !underMatch) return { direction: "OVER", line: parseFloat(overMatch[1]) };
  if (underMatch && !overMatch) return { direction: "UNDER", line: parseFloat(underMatch[1]) };
  return null;
}
