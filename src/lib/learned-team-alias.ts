// Learned team aliases (2026-12-02): a spelling the user taught the importer by logging a held college pick through
// Needs review's "Other game…" ("cbb Tennessee-Martin over 145.5" -> UT Martin @ E Kentucky). Pure: what to learn
// from one such answer (decideLearnedAlias), and how a stored alias joins the parser's team list (withLearnedAliases).
// Stored per user and per league, NCAAB / NCAAF only (server/data/learned-team-aliases.ts).
import type { FeedTeam } from "@/lib/feed-teams";
import { teamNamesMatch } from "@/lib/team-name-match";
import { withoutLeadingLeagueCode } from "@/lib/parse-catalog";
import { collegeSchoolAliases } from "@/lib/college-teams";

export const LEARNABLE_SPORTS = ["NCAAB", "NCAAF"] as const;
export type LearnableSport = (typeof LEARNABLE_SPORTS)[number];
export function isLearnableSport(sportName: string): sportName is LearnableSport {
  return (LEARNABLE_SPORTS as readonly string[]).includes(sportName);
}

const SPORT_KEY: Record<LearnableSport, string> = { NCAAB: "basketball_ncaab", NCAAF: "americanfootball_ncaaf" };

export type LearnedTeamAlias = { sportName: string; aliasText: string; teamName: string };

// The stored form of a team spelling: lowercase, accents folded, every run of anything but a letter, digit or "&" one
// space. "Tennessee-Martin" and "tennessee  martin" are the same alias.
export function normalizeAliasText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9&]+/g, " ")
    .trim();
}

// Where a line's team text ends: the first bet word, line, price or period.
const BET_TOKEN =
  /^(ml|moneyline|money|ats|pk|pick|pickem|over|under|o|u|[ou]\d[\d.]*|[+-]?\d[\d.]*|[+-]|tt|team|total|totals|spread|alt|reg|1h|2h|h1|h2|fh|sh|1st|2nd|first|second|half|[1-4]q|q[1-4]|\(.*|units?|\d+u)$/i;
// Two teams named in the text: never one team's spelling.
const MATCHUP_SEPARATOR = /\s\/\s|\/|\s@\s|@|\bvs\.?\b|\bv\.?\s|\bat\s/i;

// The team part of a held pick's line ("cbb Tennessee-Martin over 145.5" -> "Tennessee-Martin"), or null when it has
// none or names a matchup.
export function pickTeamText(lineText: string): string | null {
  const rest = withoutLeadingLeagueCode(lineText);
  const words: string[] = [];
  for (const token of rest.split(/\s+/)) {
    if (!token || BET_TOKEN.test(token)) break;
    words.push(token);
  }
  const text = words.join(" ").trim();
  if (!text || MATCHUP_SEPARATOR.test(text)) return null;
  return /[a-z]/i.test(text) ? text : null;
}

// Words that say nothing about which school it is.
const GENERIC = new Set(["state", "st", "university", "univ", "college", "u", "the", "of", "and", "at", "a&m"]);

function tokens(text: string): Set<string> {
  return new Set(
    normalizeAliasText(text)
      .split(" ")
      .filter((t) => t.length >= 3 && !GENERIC.has(t))
  );
}

// Whether the text plausibly names this team: a meaningful word in common with any spelling of the school (its feed
// name, ESPN location / short name and every alias), or the text written as the school's initials ("utm").
export function plausiblyNames(text: string, teamName: string): boolean {
  const spellings = [teamName, ...collegeSchoolAliases(teamName)];
  const textTokens = tokens(text);
  const teamTokens = new Set(spellings.flatMap((s) => [...tokens(s)]));
  if ([...textTokens].some((t) => teamTokens.has(t))) return true;
  const compact = normalizeAliasText(text).replace(/ /g, "");
  return compact.length >= 3 && spellings.some((s) => normalizeAliasText(s).replace(/ /g, "") === compact);
}

export type LearnInput = {
  sportName: string;
  lineText: string;
  // The game chosen through "Other game…", and the side clicked (null for a total / prop).
  game: { homeTeam: string; awayTeam: string };
  side: "HOME" | "AWAY" | null;
  // The feed team names the text already resolves to (the parser's own reading of the team text, with the user's
  // current learned aliases). Nothing is learned when one of them is a team in the chosen game.
  resolvedTeams: string[];
};

// What to remember from one "Other game…" answer, or null:
//   - NCAAB / NCAAF only, and the line must have a team text that is not a matchup;
//   - the text must not already resolve to either team in the chosen game;
//   - a side bet: stored for the clicked team, unless the text plausibly names the OTHER team;
//   - a total / prop (no side): stored only when exactly one of the game's teams is a plausible match.
export function decideLearnedAlias(input: LearnInput): LearnedTeamAlias | null {
  if (!isLearnableSport(input.sportName)) return null;
  const text = pickTeamText(input.lineText);
  if (!text) return null;
  const aliasText = normalizeAliasText(text);
  if (aliasText.length < 2) return null;
  const sportKey = SPORT_KEY[input.sportName];
  const { homeTeam, awayTeam } = input.game;
  const inGame = (name: string) => teamNamesMatch(name, homeTeam, sportKey) || teamNamesMatch(name, awayTeam, sportKey);
  if (input.resolvedTeams.some(inGame)) return null;

  const home = plausiblyNames(text, homeTeam);
  const away = plausiblyNames(text, awayTeam);
  let teamName: string | null;
  if (input.side === "HOME") teamName = away && !home ? null : homeTeam;
  else if (input.side === "AWAY") teamName = home && !away ? null : awayTeam;
  else teamName = home !== away ? (home ? homeTeam : awayTeam) : null;
  return teamName ? { sportName: input.sportName, aliasText, teamName } : null;
}

// The parser's team list with the user's learned aliases added to their schools: each alias joins the aliases of the
// team of its league whose name matches (either feed's spelling). An alias whose team is not on the list is left out.
export function withLearnedAliases(teams: FeedTeam[], aliases: LearnedTeamAlias[]): FeedTeam[] {
  if (aliases.length === 0) return teams;
  return teams.map((t) => {
    if (!isLearnableSport(t.sport)) return t;
    const sportKey = SPORT_KEY[t.sport];
    const mine = aliases.filter((a) => a.sportName === t.sport && teamNamesMatch(a.teamName, t.name, sportKey)).map((a) => a.aliasText);
    return mine.length > 0 ? { ...t, aliases: [...new Set([...(t.aliases ?? []), ...mine])] } : t;
  });
}
