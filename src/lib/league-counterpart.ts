// The same team name in the paired league (league-line-fit.ts PAIRED_LEAGUE), for the import's league check: a
// college school that plays both football and basketball, or - when the line names only the city - a city the NFL and
// the NBA both play in. Pure (parse-catalog / college-teams tables only), so the tests load it under tsx.
import { leagueLabel } from "@/lib/league-label";
import { cityKeysIn, TEAM_NICKNAME_CANONICAL, type AmbiguousOption, type ParsedPick } from "@/lib/parse-catalog";
import { NCAAB_LISTED_TEAMS, ncaabDisplayName, ncaabFootballLevel } from "@/lib/college-teams";
import { teamNameEndsWith } from "@/lib/team-name-match";
import { PAIRED_LEAGUE } from "@/lib/league-line-fit";

export type LeagueCounterpart = {
  // The review question's key: the same key the parser's own question about this name uses (promoteSharedCollegePick's
  // "ucla bruins", or the city key "philadelphia"), so one answer settles every such pick in an import.
  key: string;
  // The pick's own league and the paired one, as the review question's choices (label / sport / nickname).
  current: AmbiguousOption;
  paired: AmbiguousOption;
  // The nicknames to match the paired league's game with (one per team the pick names).
  pairedNicknames: string[];
};

// A college nickname's canonical school (the feed's full name, lowercased), or undefined when it is no NCAAB school.
// Nicknames come as the parser left them: a curated key ("ucla" -> "ucla bruins"), or the feed's own spelling of the
// school ("miami ohio redhawks"), matched the way the game matcher matches it.
function collegeCanonical(nickname: string): string | undefined {
  const mapped = TEAM_NICKNAME_CANONICAL[nickname] ?? nickname;
  if (ncaabFootballLevel(mapped) !== undefined) return mapped;
  const listed = NCAAB_LISTED_TEAMS.find((t) => t.name.toLowerCase() === mapped || teamNameEndsWith(t.name, mapped, "basketball_ncaab"));
  return listed ? listed.name.toLowerCase() : undefined;
}

// A pick the league check held, as the team question the import screen and the review queue already ask
// (AMBIGUOUS_TEAM): the two leagues as choices. Answering restores the pick as parsed, in the chosen league
// (resolveAmbiguousPick's sharedCollegeBase path; an NFL / NBA answer takes the chosen team's nickname).
export function asLeagueQuestion(pick: ParsedPick, hold: { key: string; options: AmbiguousOption[] }): ParsedPick {
  const base: ParsedPick = { ...pick };
  delete base.ambiguous;
  delete base.ambiguousKey;
  delete base.sharedCollegeBase;
  // Whatever answers it, the answer is the league: the check never runs on it again.
  return { ...base, sportName: "", ambiguous: hold.options, ambiguousKey: hold.key, sharedCollegeBase: { ...base, leagueChosen: true } };
}

// What a client sends with a parsed pick for the import's league check: the line itself (its league code) and the
// pick's league signals. Spread into every preview / import item so they all reach the same answer.
export function leagueSignalsOf(p: ParsedPick): { raw: string; sportExplicit?: true; leagueHint?: string; leagueChosen?: true } {
  return {
    raw: p.raw,
    ...(p.sportExplicit ? { sportExplicit: true as const } : {}),
    ...(p.leagueHint ? { leagueHint: p.leagueHint } : {}),
    ...(p.leagueChosen ? { leagueChosen: true as const } : {}),
  };
}

const collegeOption = (canonical: string, sport: string): AmbiguousOption => ({
  label: (ncaabDisplayName(canonical) ?? canonical) + " (" + leagueLabel(sport) + ")",
  sport,
  nickname: canonical,
});

export function leagueCounterpart(pick: { sportName: string; teamNicknames: string[]; raw: string }): LeagueCounterpart | null {
  const pairedSport = PAIRED_LEAGUE[pick.sportName];
  if (!pairedSport || pick.teamNicknames.length === 0) return null;

  if (pick.sportName === "NCAAF" || pick.sportName === "NCAAB") {
    // Every school on the line must play both sports, or the pair has no single game to compare.
    const canonicals = pick.teamNicknames.map(collegeCanonical);
    if (!canonicals.every((c): c is string => c !== undefined && Boolean(ncaabFootballLevel(c)))) return null;
    return {
      key: canonicals.join(" / "),
      current: collegeOption(canonicals[0], pick.sportName),
      paired: collegeOption(canonicals[0], pairedSport),
      pairedNicknames: [...new Set(canonicals)],
    };
  }

  // NFL / NBA: only a line naming the city alone ("Philadelphia -3.5"). A line that names the team ("76ers") said which.
  if (pick.teamNicknames.length !== 1) return null;
  const nickname = TEAM_NICKNAME_CANONICAL[pick.teamNicknames[0]] ?? pick.teamNicknames[0];
  for (const { key, options } of cityKeysIn(pick.raw)) {
    const mine = options.filter((o) => o.sport === pick.sportName);
    const theirs = options.filter((o) => o.sport === pairedSport);
    if (mine.length !== 1 || theirs.length !== 1 || mine[0].nickname !== nickname) continue;
    const mascot = nickname.slice(nickname.lastIndexOf(" ") + 1);
    if (mascot && new RegExp("(?<![\\p{L}\\p{N}])" + mascot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\p{L}\\p{N}])", "iu").test(pick.raw)) return null;
    return { key, current: mine[0], paired: theirs[0], pairedNicknames: [theirs[0].nickname] };
  }
  return null;
}
