// First-touchdown scorer from ESPN's NFL game summary: the pure half (no
// fetch, no prisma - fixture-testable). grading.ts's resolveTouchdownProp
// fetches the summary (the same cached URL the box-score props already read)
// and uses this to grade a "first TD scorer" pick.
//
// ESPN's summary carries `scoringPlays`, every score of the game in order,
// each with `scoringType.name` ("touchdown", "field-goal", "safety", ...), the
// scoring `team` and a `text` like
//   "J.K. Dobbins 8 Yd Rush (Cam Little Kick)"
//   "Jakobi Meyers 5 Yd pass from Trevor Lawrence (Cam Little Kick)"
// (checked against real Dec 2026 finals). The scoring plays carry no athlete
// id, so the scorer is the name in front of the yardage - the first name in
// the text on every rushing, receiving, return and recovery touchdown ESPN
// writes. Anything that doesn't read that way stays unreadable (the pick
// stays PENDING), never guessed.
//
// Defensive and special-teams touchdowns count: the first touchdown of the
// game is whoever scored it, which is how sportsbooks settle the market.

export type FirstTouchdown = {
  scorerName: string;
  // The scoring team's ESPN displayName ("Jacksonville Jaguars"), the same
  // name the box score's team entries carry. null when ESPN left it out.
  teamName: string | null;
  text: string;
};

export type FirstTouchdownRead =
  | { kind: "td"; play: FirstTouchdown }
  // The game's scoring plays are listed and none is a touchdown.
  | { kind: "none" }
  // No scoringPlays field at all - nothing to go on yet.
  | { kind: "unavailable" }
  // The first touchdown is there but its text names no scorer we can read.
  | { kind: "unreadable"; text: string };

// "<Name> <N> Yd ..." - the name is everything before the yardage. A name
// holds letters (any accent), dots, apostrophes and hyphens, 2 to 5 words.
const SCORER_RE = /^\s*(.+?)\s+-?\d+\s+(?:yd|yds|yard|yards)\b/i;
const NAME_WORD_RE = /^[\p{L}][\p{L}.'’-]*$/u;

export function scorerNameFromPlayText(text: string): string | null {
  const m = SCORER_RE.exec(text);
  if (!m) return null;
  const name = m[1].trim().replace(/\s{2,}/g, " ");
  const words = name.split(" ");
  if (words.length < 2 || words.length > 5) return null;
  if (!words.every((w) => NAME_WORD_RE.test(w))) return null;
  return name;
}

function isTouchdown(play: any): boolean {
  const scoring = String(play?.scoringType?.name ?? "").toLowerCase();
  if (scoring) return scoring === "touchdown";
  return String(play?.type?.abbreviation ?? "").toUpperCase() === "TD";
}

export function readFirstTouchdown(espnSummaryResponse: unknown): FirstTouchdownRead {
  const plays = (espnSummaryResponse as any)?.scoringPlays;
  if (!Array.isArray(plays)) return { kind: "unavailable" };
  // ESPN lists scoring plays in game order (overtime last); the first
  // touchdown in that list is the game's first touchdown.
  const first = plays.find(isTouchdown);
  if (!first) return { kind: "none" };
  const text = String(first.text ?? "");
  const scorerName = scorerNameFromPlayText(text);
  if (!scorerName) return { kind: "unreadable", text };
  const teamName = typeof first.team?.displayName === "string" ? first.team.displayName : null;
  return { kind: "td", play: { scorerName, teamName, text } };
}
