// Team identity: which leagues have a `teams` row (the five pro leagues, then NCAAF and NCAAB), and how a team
// NAME from anywhere in the app (a pick's homeTeam, a GameResult's awayTeam, an Odds API outcome) is turned into
// one of those rows.
//
// Pure and dependency-light (no DB, no network) so the resolver's matching can be tested on a fixture and run
// in any context. The DB read + cache around it is server/data/teams.ts; the ESPN seed is team-seed.ts.
//
// Matching is the existing cross-source rule, not a new fuzzy one: a name is keyed with normalizeTeamName
// (team-name-match.ts - accents folded, "St." == "St", case and outer whitespace ignored), so two names match
// exactly when teamNamesMatch says they do for that league (whose CROSS_SOURCE_TEAM_ALIASES rows are part of
// each team's `aliases`, see team-seed.ts). On top of the full name a team also answers to, in this order:
//   1. its ESPN displayName              "Carolina Hurricanes"
//   2. any of its aliases                 "Los Angeles Clippers", "habs", "Utah Hockey Club"
//   3. its ESPN short name (the mascot)   "Hurricanes", "WHITE SOX " (game_results' nickname-only MLB rows)
//   4. its ESPN abbreviation              "CAR"
// always within ONE league - "Kings" is the NHL's Los Angeles Kings when asked for icehockey_nhl and the NBA's
// Sacramento Kings when asked for basketball_nba, never one for the other. A key two teams of the same league
// share at the same tier resolves to nothing (no guessing); a higher tier always beats a lower one.
// College leagues key names a little more loosely (teamIndexKey): apostrophes are dropped ("Hawai'i" ==
// "Hawaii", "Saint Mary's" == "Saint Marys"), and NCAAB also folds the whole word "State" to "St", as
// teamNamesMatch already does for that league ("Norfolk St Spartans" == "Norfolk State Spartans").

import { foldNcaabState, normalizeTeamName } from "@/lib/team-name-match";

export type ProTeamLeague = {
  sportKey: string; // The Odds API key - what GameResult.sportKey holds
  label: string; // the sports.name label - what a pick's sport holds
  espnPath: string; // sports.core.api.espn.com/v2/sports/<espnPath>
  // College only. ESPN groups that make up the league's teams (NCAAF: 80 FBS + 81 FCS; NCAAB: 50 Division I):
  // the seed lists teams per group, and the lines step lists each day's games from the site scoreboard per group
  // (scoreboardPath), since the core API's day listing has every division in it.
  college?: { groups: readonly string[]; scoreboardPath: string; teamCountFloor: number };
};
export type TeamLeague = ProTeamLeague;

export const PRO_TEAM_LEAGUES: readonly ProTeamLeague[] = [
  { sportKey: "icehockey_nhl", label: "NHL", espnPath: "hockey/leagues/nhl" },
  { sportKey: "basketball_nba", label: "NBA", espnPath: "basketball/leagues/nba" },
  { sportKey: "americanfootball_nfl", label: "NFL", espnPath: "football/leagues/nfl" },
  { sportKey: "baseball_mlb", label: "MLB", espnPath: "baseball/leagues/mlb" },
  { sportKey: "basketball_wnba", label: "WNBA", espnPath: "basketball/leagues/wnba" },
];

// NCAAF before NCAAB: its season is over, so after its one-time backfill it costs nothing, and the bigger NCAAB
// backfill gets the rest of the run's lines budget. Group ids are the ones the score feed already uses
// (lib/schedule-store.ts, scripts/generate-college-teams.mjs). The floors are well under today's counts
// (NCAAF ~265 FBS + FCS, NCAAB ~365): a smaller ESPN answer is a partial one and is not written.
export const COLLEGE_TEAM_LEAGUES: readonly TeamLeague[] = [
  {
    sportKey: "americanfootball_ncaaf",
    label: "NCAAF",
    espnPath: "football/leagues/college-football",
    college: { groups: ["80", "81"], scoreboardPath: "football/college-football", teamCountFloor: 200 },
  },
  {
    sportKey: "basketball_ncaab",
    label: "NCAAB",
    espnPath: "basketball/leagues/mens-college-basketball",
    college: { groups: ["50"], scoreboardPath: "basketball/mens-college-basketball", teamCountFloor: 300 },
  },
];

// Every league with teams rows: the order the team-data cron works through them (pro first).
export const TEAM_LEAGUES: readonly TeamLeague[] = [...PRO_TEAM_LEAGUES, ...COLLEGE_TEAM_LEAGUES];

export const isCollegeTeamLeague = (sportKey: string) => COLLEGE_TEAM_LEAGUES.some((l) => l.sportKey === sportKey);

// Either spelling of a league -> its Odds API sport key, or null for a league with no teams rows (KBO, CFL,
// ...). Accepts "icehockey_nhl" or "NHL" (any case), so a pick's sport label and a GameResult's sportKey both
// work.
export function toTeamSportKey(sportKeyOrLabel: string): string | null {
  const s = sportKeyOrLabel.trim();
  const hit = TEAM_LEAGUES.find((l) => l.sportKey === s || l.label === s.toUpperCase());
  return hit ? hit.sportKey : null;
}

// The key a name is indexed and looked up under in one league: normalizeTeamName everywhere, plus the college
// folds described at the top of this file.
export function teamIndexKey(sportKey: string, name: string): string {
  const key = normalizeTeamName(name);
  if (!isCollegeTeamLeague(sportKey)) return key;
  const loose = key.replace(/['’]/g, "");
  return sportKey === "basketball_ncaab" ? foldNcaabState(loose) : loose;
}

// The fields of a teams row the matching reads. The real row (server/data/teams.ts) carries more.
export type TeamIdentityFields = {
  sportKey: string;
  displayName: string;
  shortName: string;
  abbreviation: string;
  aliases: readonly string[];
};

// sportKey -> normalized name -> the team it names (null: two teams of the league share it at the same tier).
export type TeamIndex<T extends TeamIdentityFields> = Map<string, Map<string, T | null>>;

export function buildTeamIndex<T extends TeamIdentityFields>(teams: readonly T[]): TeamIndex<T> {
  const index: TeamIndex<T> = new Map();
  const tierOf = new Map<string, Map<string, number>>();
  const tiers: ((t: T) => readonly string[])[] = [
    (t) => [t.displayName],
    (t) => t.aliases,
    (t) => [t.shortName],
    (t) => [t.abbreviation],
  ];
  tiers.forEach((namesOf, tier) => {
    for (const team of teams) {
      let league = index.get(team.sportKey);
      let leagueTiers = tierOf.get(team.sportKey);
      if (!league || !leagueTiers) {
        league = new Map();
        leagueTiers = new Map();
        index.set(team.sportKey, league);
        tierOf.set(team.sportKey, leagueTiers);
      }
      for (const name of namesOf(team)) {
        const key = teamIndexKey(team.sportKey, name);
        if (!key) continue;
        const existingTier = leagueTiers.get(key);
        if (existingTier === undefined) {
          league.set(key, team);
          leagueTiers.set(key, tier);
        } else if (existingTier === tier && league.get(key) !== team) {
          league.set(key, null); // same tier, different team: ambiguous
        }
        // a key already claimed at a higher tier stays with that team
      }
    }
  });
  return index;
}

// The team `name` refers to within that league, or null (unknown league, unknown name, or ambiguous).
export function matchTeam<T extends TeamIdentityFields>(index: TeamIndex<T>, sportKeyOrLabel: string, name: string): T | null {
  const sportKey = toTeamSportKey(sportKeyOrLabel);
  if (!sportKey || typeof name !== "string") return null;
  const key = teamIndexKey(sportKey, name);
  if (!key) return null;
  return index.get(sportKey)?.get(key) ?? null;
}
