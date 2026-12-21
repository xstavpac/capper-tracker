// Which team mark(s) lead a Parlay Generator leg tile (components/parlay/leg-logo.tsx), and what each one shows.
//
//   - Moneyline / spread (teamGroup AWAY or HOME): the backed team.
//   - Game and team totals (teamGroup TOTALS): both teams, away then home.
//   - Anything else (OTHER: player props, NRFI, a moneyline / spread whose side was never settled): one fallback
//     circle with the league's name. A pick doesn't carry its player's team, so a prop has no team to show.
//
// A mark is an ordered list of logo URLs to try, then an abbreviation on a coloured circle when every URL fails (or
// there are none). Pro logos come from the built-in list (lib/pro-team-logos.ts): no DB read, no request, nothing
// stored. College (NCAAF / NCAAB) logos come from the college team list the page already loads for its team names
// (TeamLink's /api/teams/index?league=..., one shared fetch, Data Cache backed), via collegeLogoUrls below: only
// when the leg's team name is an exact match, inside that one league, for one team's full ESPN name or one of its
// aliases. College names are the ones with the cross-sport ambiguity, so a mascot-only, abbreviation-only,
// ambiguous or unknown name - or a list that hasn't loaded - keeps the abbreviation circle.
//
// The images are ESPN's CDN directly, in a plain <img>: never next/image (Vercel Image Optimization quota) and
// never proxied or stored (Supabase egress). The first URL is ESPN's own resizer at 100px (crisp at 2x for the
// ~40px image inside the 52px circle); the second is the full 500px logo the Live page already uses, in case the
// resizer ever refuses one.
//
// Pure - no DB, no network, no React.

import { proTeamAbbreviation, proTeamLogoUrl } from "@/lib/pro-team-logos";
import { getTeamColor } from "@/lib/team-colors";
import { isCollegeTeamLeague, teamIndexKey, toTeamSportKey } from "@/lib/team-identity";
import { normalizeEspnLogoUrl } from "@/lib/team-logo";

export const FALLBACK_NAVY = "#0B1B3F";
export const LOGO_PX = 100;
const ESPN_HOST = "https://a.espncdn.com";

export type LegTeamMark = {
  // The full team name the mark stands for ("" for a mark with no team: a prop's league circle).
  team: string;
  // Logo URLs to try in order; empty when there is no logo (college until its list resolves, unknown team, no team).
  logos: string[];
  // The fallback circle's text and colour.
  abbr: string;
  color: string;
  // College: the logo and the fallback circle's ESPN abbreviation come from the team list the page already loaded
  // for its team names (TeamLink), so the component asks for it under this key. Null for everyone else.
  collegeSportKey: string | null;
};

export type LegLogos = { kind: "ONE"; mark: LegTeamMark } | { kind: "TWO"; away: LegTeamMark; home: LegTeamMark };

export type LegLogoPick = {
  leagueName: string;
  teamGroup: "AWAY" | "HOME" | "TOTALS" | "OTHER";
  homeTeam: string;
  awayTeam: string;
};

// The 500px ESPN logo -> ESPN's resizer for the same image at `px`. Anything that isn't an ESPN teamlogos URL
// is returned unchanged.
export function smallLogoUrl(full: string, px = LOGO_PX): string {
  if (!full.startsWith(ESPN_HOST + "/i/teamlogos/")) return full;
  return `${ESPN_HOST}/combiner/i?img=${full.slice(ESPN_HOST.length)}&w=${px}&h=${px}`;
}

// A short, upper-case label for a team with no ESPN abbreviation to hand (college before its list loads, an
// unknown team, a fighter). A college / team name drops its last word (the mascot) and takes initials, or the
// first four letters of a one-word school: "Western Michigan Broncos" -> "WM", "Stanford Cardinal" -> "STAN".
// A non-team name (MMA) takes initials: "Charles Oliveira" -> "CO".
export function deriveAbbreviation(name: string, teamLeague = true): string {
  const words = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9& ]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "?";
  const school = teamLeague && words.length > 1 ? words.slice(0, -1) : words;
  if (school.length === 1) return school[0].slice(0, 4).toUpperCase();
  return school
    .map((w) => w[0])
    .join("")
    .slice(0, 4)
    .toUpperCase();
}

export function teamMark(leagueName: string, team: string): LegTeamMark {
  const sportKey = toTeamSportKey(leagueName);
  const color = (sportKey && getTeamColor(sportKey, team)) || FALLBACK_NAVY;
  if (sportKey && isCollegeTeamLeague(sportKey)) {
    return { team, logos: [], abbr: deriveAbbreviation(team), color, collegeSportKey: sportKey };
  }
  const full = sportKey ? proTeamLogoUrl(sportKey, team) : null;
  const abbr = (sportKey && proTeamAbbreviation(sportKey, team)) || deriveAbbreviation(team, Boolean(sportKey));
  return { team, logos: full ? [smallLogoUrl(full), full] : [], abbr, color, collegeSportKey: null };
}

// The college team the page's shared list resolved for a mark (useResolvedTeam), as far as the logo needs it.
export type ResolvedCollegeTeam = { sportKey: string; displayName: string; aliases: readonly string[]; logoUrl?: string | null };

// A college mark's logo URLs (resizer first, full logo second), or [] to keep the abbreviation circle. Stricter
// than the name link's matching on purpose: the resolved team must be in the mark's own league, and the leg's
// name must equal that team's full ESPN name or one of its stored aliases (same normalisation as the index - case,
// accents, apostrophes, NCAAB "State"/"St"). A name that only reached the team through its mascot or abbreviation
// gets no logo. The stored URL must still be an https ESPN teamlogos PNG.
export function collegeLogoUrls(mark: LegTeamMark, resolved: ResolvedCollegeTeam | null | undefined): string[] {
  const league = mark.collegeSportKey;
  if (!league || !resolved || !mark.team || resolved.sportKey !== league) return [];
  const want = teamIndexKey(league, mark.team);
  if (!want) return [];
  const exact = [resolved.displayName, ...resolved.aliases].some((n) => teamIndexKey(league, n) === want);
  if (!exact) return [];
  const full = normalizeEspnLogoUrl(resolved.logoUrl);
  return full ? [smallLogoUrl(full), full] : [];
}

// A mark with no team (a prop, an unsettled side): the league's name on navy.
export function leagueMark(leagueName: string): LegTeamMark {
  return { team: "", logos: [], abbr: leagueName.trim().toUpperCase().slice(0, 5) || "?", color: FALLBACK_NAVY, collegeSportKey: null };
}

export function legLogos(pick: LegLogoPick): LegLogos {
  switch (pick.teamGroup) {
    case "AWAY":
      return { kind: "ONE", mark: teamMark(pick.leagueName, pick.awayTeam) };
    case "HOME":
      return { kind: "ONE", mark: teamMark(pick.leagueName, pick.homeTeam) };
    case "TOTALS":
      return { kind: "TWO", away: teamMark(pick.leagueName, pick.awayTeam), home: teamMark(pick.leagueName, pick.homeTeam) };
    default:
      return { kind: "ONE", mark: leagueMark(pick.leagueName) };
  }
}
