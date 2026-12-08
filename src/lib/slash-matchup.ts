// A line written as a matchup with a slash ("Over 9.5 (Angels/Orioles)", "Yankees/Red Sox o8.5") where the parser
// recognized only one of the two teams: the matcher finds that team's game, which can be against a different opponent
// than the one written. Both sides must fit the same game; when the other side plainly names someone else the pick goes
// to review instead of being saved on the wrong game. Pure.

// Words in a side that are bet text, not team names.
const BET_WORDS = new Set([
  "over", "under", "o", "u", "ml", "moneyline", "tt", "team", "total", "totals", "pk", "game", "first", "half", "1h", "2h",
  "q", "1q", "f5", "spread", "alt", "the", "and", "vs", "at",
]);

function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}][\p{L}'.&-]*/gu) ?? []).map((w) => w.replace(/[.'&-]+$/g, "")).filter((w) => w && !BET_WORDS.has(w));
}

// The two sides of the first "A/B" in the text: letters only on each side (a number ends a side), "over/under" and
// "o/u" are not a matchup.
export function slashSides(text: string): [string, string] | null {
  const m = text.match(/([\p{L}][\p{L} .'&-]*?)\s*\/\s*([\p{L}][\p{L} .'&-]*)/u);
  if (!m) return null;
  const a = words(m[1]);
  const b = words(m[2]);
  if (a.length === 0 || b.length === 0) return null;
  return [a.join(" "), b.join(" ")];
}

const fits = (sideWords: string[], teamName: string) => {
  const team = new Set(words(teamName));
  return sideWords.some((w) => w.length >= 3 && team.has(w));
};

// True when the matched game's opponent is not the other side of the line's slash matchup. pickedTeam / opponent: the
// game's team names (the picked team is the side the matcher matched). A short side ("SF", "LAD") may be an
// abbreviation this check cannot read: it is let through.
export function slashOpponentMismatch(text: string, pickedTeam: string, opponent: string): boolean {
  const sides = slashSides(text);
  if (!sides) return false;
  const [a, b] = sides.map((s) => s.split(" "));
  const other = fits(a, pickedTeam) && !fits(b, pickedTeam) ? b : fits(b, pickedTeam) && !fits(a, pickedTeam) ? a : null;
  if (!other) return false;
  if (other.length === 1 && other[0].length <= 4) return false;
  return !fits(other, opponent);
}
