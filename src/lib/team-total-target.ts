import { teamGroupAliases, teamPhraseRegex, normalizeForGrouping } from "@/lib/parse-catalog";
import { ncaabTeamAliases } from "@/lib/ncaab-pick-side";

// Which team a TEAM_TOTAL pick's total is for, e.g. "Yankees Over 4.5" on a
// Yankees @ Red Sox game -> "New York Yankees". pick-side.ts's
// classifyPickTeamGroup deliberately returns "OTHER" for TEAM_TOTAL (only
// MONEYLINE/SPREAD are "team-tied" there - see its own comment), so this
// doesn't touch pick-side.ts or change derivePickSide's behavior at all; it's
// a sibling lookup for the one betType pick-side.ts explicitly excludes.
//
// Reuses the exact same nickname-matching primitives classifyPickTeamGroup
// itself calls (teamGroupAliases / teamPhraseRegex / normalizeForGrouping
// from parse-catalog.ts) - not a new parsing heuristic. College teams also
// read the Division I school list (ncaabTeamAliases, ncaab-pick-side.ts) - the
// same lookup classifyPickTeamGroup's NCAAB fallback uses. Without it every
// NCAAB team total resolved to null (teamGroupAliases has no NCAAB entries),
// and an NCAAF school whose nickname key is a shared mascot ("trojans" for
// both USC and Troy) never matched "USC Over 24.5".
//
// Which team, never a guess:
//   - neither team's aliases appear -> null;
//   - both appear: when the shorter match sits inside the longer one
//     ("Houston" inside "Houston Christian", "Miami" inside "Miami (OH)") the
//     longer one's team, since the shorter mention is only part of that name;
//     when both teams are named on their own -> null; when both matched the
//     same alias, only one team's own name words in the text settle it;
//   - only one team's aliases appear, but every alias it matched is also part
//     of the OTHER team's own name (a bare "Houston" on Houston @ Houston
//     Christian, a bare "Miami" on Miami (FL) @ Miami (OH)) -> the name could
//     be either school, so null - unless the text also carries one of that
//     team's own name words the other team doesn't share ("Houston Cougars",
//     "Miami Hurricanes").
//
// The parlay relationship classifier needs this to tell whether two
// TEAM_TOTAL picks share the "same total" (R1/R3/R5) or target different
// teams (UNCLASSIFIED) - see src/lib/parlay/relationship-classifier.ts - and
// Swap Leg / My Parlays read it for Hedge and Partial coverage
// (swap-relation.ts). Returns null when the text doesn't match either team's
// alias set (a real, if rare, gap - an unregistered nickname/alias) or can't
// tell the two teams apart.
const COLLEGE_SPORTS = new Set(["NCAAB", "NCAAF"]);

function teamAliases(teamName: string, sportName: string): string[] {
  const base = teamGroupAliases(teamName, sportName);
  if (!COLLEGE_SPORTS.has(sportName)) return base;
  return Array.from(new Set([...base.map(normalizeForGrouping), ...ncaabTeamAliases(teamName)]));
}

const words = (name: string): string[] => normalizeForGrouping(name).split(/[^a-z0-9&]+/).filter(Boolean);

// The longest of the aliases the (already folded) text names, or null.
function longestMention(text: string, aliases: string[]): string | null {
  let best: string | null = null;
  for (const a of aliases) {
    if ((best === null || a.length > best.length) && teamPhraseRegex(a).test(text)) best = a;
  }
  return best;
}

function mentionsAny(text: string, aliases: string[]): boolean {
  return aliases.some((a) => teamPhraseRegex(a).test(text));
}

// `team`'s own name words that `other`'s name doesn't share ("cougars" for
// Houston Cougars against Houston Christian Huskies).
function ownWords(team: string, other: string): string[] {
  const otherWords = new Set(words(other));
  return words(team).filter((w) => !otherWords.has(w));
}

function namesOwnWord(text: string, team: string, other: string): boolean {
  return ownWords(team, other).some((w) => teamPhraseRegex(w).test(text));
}

// Whether a text that names only `team` (through `aliases`) could just as well
// mean `other`: every alias it matched is also a phrase in the other team's own
// name, and none of `team`'s own name words is in the text.
function couldBeOther(text: string, aliases: string[], team: string, other: string): boolean {
  const otherName = normalizeForGrouping(other);
  const matched = aliases.filter((a) => teamPhraseRegex(a).test(text));
  if (!matched.every((a) => teamPhraseRegex(a).test(otherName))) return false;
  return !namesOwnWord(text, team, other);
}

// Both teams matched an alias. The longer match wins when the other team isn't
// named anywhere outside it ("Houston Christian" holds "Houston"). Two matches
// of the same length (the same alias on both teams, or two different names)
// are settled only by one team's own name words, never by position.
function settleBoth(
  text: string,
  away: { team: string; hit: string; aliases: string[] },
  home: { team: string; hit: string; aliases: string[] }
): string | null {
  if (away.hit.length !== home.hit.length) {
    const [longer, shorter] = away.hit.length > home.hit.length ? [away, home] : [home, away];
    const rest = text.replace(new RegExp(teamPhraseRegex(longer.hit).source, "gi"), " ");
    return mentionsAny(rest, shorter.aliases) ? null : longer.team;
  }
  const awayOwn = namesOwnWord(text, away.team, home.team);
  const homeOwn = namesOwnWord(text, home.team, away.team);
  if (awayOwn === homeOwn) return null;
  return awayOwn ? away.team : home.team;
}

export function deriveTeamTotalTarget(
  pick: { betType: string; betDetail: string | null },
  game: { homeTeam: string; awayTeam: string },
  sportName: string
): string | null {
  if (pick.betType !== "TEAM_TOTAL") return null;

  const text = normalizeForGrouping(pick.betDetail ?? "");
  const awayAliases = teamAliases(game.awayTeam, sportName);
  const homeAliases = teamAliases(game.homeTeam, sportName);
  const away = longestMention(text, awayAliases);
  const home = longestMention(text, homeAliases);

  if (away === null && home === null) return null;
  if (home === null) return couldBeOther(text, awayAliases, game.awayTeam, game.homeTeam) ? null : game.awayTeam;
  if (away === null) return couldBeOther(text, homeAliases, game.homeTeam, game.awayTeam) ? null : game.homeTeam;
  return settleBoth(text, { team: game.awayTeam, hit: away, aliases: awayAliases }, { team: game.homeTeam, hit: home, aliases: homeAliases });
}
