// Wrong-sign spreads at import. A reader (the Telegram bot's model, a screenshot read, a typo) can save a spread with
// the sign flipped: This Girl BETZ's "Texas A&M -34.5" was saved as "+34.5" on 2026-12-29 while every book had A&M at
// -35.5 / -36.5. The pick then had no price at its own line (it got the -110 placeholder) and was filed as an Underdog
// Spread. The import compares the posted number with the market's number for the SAME team (bulk-import-core.ts,
// resolveInLeague), off the odds it already loaded - no new Odds API call and no new database read.
//
// Pure, so the rule can be tested without a feed.

// The market must have the team laying (or getting) at least this many points before a flipped number that fits it is
// corrected without asking. Below it, a line can move across zero (a 1.5-point favorite becomes a 1.5-point dog on
// injury news), so a flip there is a question, not a correction.
export const SIGN_SLIP_MIN_MARKET = 6;

// How close the flipped number has to be to the market to count as "the same line, sign lost": two points, or 15% of a
// big line (books hang a 36.5 favorite anywhere from 34.5 to 37.5 over a day).
export function signSlipTolerance(market: number): number {
  return Math.max(2, 0.15 * Math.abs(market));
}

// The smallest gap between the posted number and the market that makes an opposite-sign line worth a person's look.
export const SIGN_DOUBT_MIN_GAP = 3;

export type SpreadSignVerdict =
  // Same sign as the market, a pick'em on either side, or an opposite sign too small to matter.
  | { kind: "ok" }
  // The sign was lost: `corrected` is the posted number with its sign flipped (the capper's own number, not the market's).
  | { kind: "slip"; corrected: number }
  // Opposite sign, not clearly a slip. The import holds it for review only when the posted line also has no real price
  // (bulk-import-core.ts): a line the books actually hang (an alternate, a teaser-sized number) is left alone.
  | { kind: "doubt" };

// posted: the pick's signed spread for its team. market: the market's signed spread for that same team.
export function spreadSignVerdict(posted: number, market: number): SpreadSignVerdict {
  if (!Number.isFinite(posted) || !Number.isFinite(market)) return { kind: "ok" };
  if (posted === 0 || market === 0 || Math.sign(posted) === Math.sign(market)) return { kind: "ok" };
  const flipped = -posted;
  if (Math.abs(market) >= SIGN_SLIP_MIN_MARKET && Math.abs(flipped - market) <= signSlipTolerance(market)) {
    return { kind: "slip", corrected: flipped };
  }
  if (Math.abs(posted - market) >= SIGN_DOUBT_MIN_GAP) return { kind: "doubt" };
  return { kind: "ok" };
}

// Does the bet text name this team at all? A guard on the correction: the check compares the text's number with the
// market's number for the side the import matched, so when that side is wrong (the line names another team) a flip
// would only move the error. A whole word of the team's name counts (school or mascot), apart from words many schools
// share. "North Texas +12.5" names "North Texas Mean Green"; "Loyola Marymount +7.5" does not name "Wyoming Cowboys".
const SHARED_NAME_WORDS = new Set(["state", "university", "college", "the", "of", "st", "saint", "city", "north", "south", "east", "west", "central"]);
export function textNamesTeam(text: string, team: string): boolean {
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9&']+/g, " ").trim().split(" ").filter(Boolean);
  const inText = new Set(words(text));
  return words(team).some((w) => w.length >= 3 && !SHARED_NAME_WORDS.has(w) && inText.has(w));
}

// The market's number for one team: the median of every book's main line, so one book hanging an odd number does not
// decide it. null when no book lists the team.
export function consensusSpreadPoint(points: number[]): number | null {
  const sorted = points.filter((p) => Number.isFinite(p)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// The bet text with its spread's sign flipped: the first signed number (the one extractLine reads for a SPREAD) gets
// the other sign, the rest of the text stays as written. "Texas A&M Aggies +34.5" -> "Texas A&M Aggies -34.5".
// null when the text has no signed number.
export function flipSpreadSignInText(text: string): string | null {
  const match = /([+-])(\d+(?:\.\d+)?)/.exec(text);
  if (!match) return null;
  const flipped = (match[1] === "+" ? "-" : "+") + match[2];
  return text.slice(0, match.index) + flipped + text.slice(match.index + match[0].length);
}

// A signed number as a bet line reads: "+34.5", "-3".
export function formatSpread(n: number): string {
  return (n > 0 ? "+" : "") + n;
}

// The note saved on a corrected pick (Pick.notes) and logged.
export function signSlipNote(team: string, posted: number, corrected: number, market: number): string {
  return `Spread sign corrected at import: posted ${formatSpread(posted)}, saved ${formatSpread(corrected)} (the market had ${team} at ${formatSpread(market)}).`;
}

// The review line for a held pick.
export function signDoubtNote(team: string, posted: number, market: number): string {
  return `Posted ${formatSpread(posted)}, but the market has ${team} at ${formatSpread(market)}. Check the sign before logging it.`;
}
