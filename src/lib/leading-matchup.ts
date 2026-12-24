// "<Team> @ <Team> <Team> <line>": a line that opens with the game's matchup and then names the team bet on
// (2026-12-23 Daily Ref: "Pistons @ Thunder Thunder -1.5"). The text names both teams, so every side reader saw it as
// ambiguous and the pick sat in Pending for a manual grade. The leading "<Team> @|vs|v|at <Team>" is the game, not the
// bet: what follows it says which team was picked.
//
// teamAfterLeadingMatchup reads that shape only:
//   - the text opens with exactly one team, a separator (@, vs, vs., v, v., at), then exactly the OTHER team;
//   - the rest of the line (after the matchup) names exactly one team - that team is the pick.
// Anything else returns null and the caller's own rules stand: "Nets vs Hornets ML" (nothing after the matchup names a
// team), "Pistons @ Thunder -1.5" (same), "Pistons @ Thunder Pistons Thunder -1.5" (both after it) all stay ambiguous.
//
// Pure and generic: `teamsIn(phrase)` is the caller's own reading of which of the game's two teams a piece of text
// names (grading's mascot/school match, import's nickname match), so the shape rule lives in one place.

const SEPARATORS = new Set(["@", "vs", "vs.", "v", "v.", "at"]);
// Longest team mention read right after the separator ("oklahoma city thunder", "texas a&m aggies").
const MAX_TEAM_WORDS = 6;

export function teamAfterLeadingMatchup<T>(text: string, teamsIn: (phrase: string) => T[]): T | null {
  const tokens = text.toLowerCase().replace(/@/g, " @ ").trim().split(/\s+/).filter(Boolean);
  const sepAt = tokens.findIndex((t, i) => i > 0 && SEPARATORS.has(t));
  if (sepAt < 0) return null;

  const left = teamsIn(tokens.slice(0, sepAt).join(" "));
  if (left.length !== 1) return null;

  const after = tokens.slice(sepAt + 1);
  for (let k = 1; k <= Math.min(MAX_TEAM_WORDS, after.length - 1); k++) {
    const named = teamsIn(after.slice(0, k).join(" "));
    // Nothing yet, or only the opening team ("arizona" on the way to "arizona state"): read one more word.
    if (named.length === 0 || (named.length === 1 && named[0] === left[0])) continue;
    // The words right after the separator must be the other team, and only it.
    if (named.length !== 1) return null;
    const rest = teamsIn(after.slice(k).join(" "));
    return rest.length === 1 ? rest[0] : null;
  }
  return null;
}
