import { buildFeedTeams, type FeedTeam } from "@/lib/feed-teams";
import { NCAAB_LISTED_TEAMS, withCollegeSchoolAliases } from "@/lib/college-teams";
import { getLiveScoresForSport, getNcaafUpcomingFcsGames } from "@/server/data/odds";
import { withLearnedAliases } from "@/lib/learned-team-alias";
import { getLearnedTeamAliases } from "@/server/data/learned-team-aliases";

// The teams catalog import can recognize beyond the hand-kept lists, per college
// sport:
//   - NCAAF, from the feed: the score feed (the one import game-matching, /live
//     scores and grading read) plus the week-ahead FCS schedule the matcher falls
//     back to, so a team recognized here always has a game to match. A feed error
//     degrades to "no extra football teams".
//   - NCAAB, from the generated Division I list: no fetch and no DB read, so it is
//     there whether or not the feed answers.
// With a userId, the user's learned aliases (Needs review "Other game…" answers) join their schools - one cached read,
// and a failed read degrades to the teams without them.
export async function getImportFeedTeams(userId?: string): Promise<FeedTeam[]> {
  const [football, learned] = await Promise.all([
    ncaafFeedTeams(),
    userId ? getLearnedTeamAliases(userId).catch(() => []) : Promise.resolve([]),
  ]);
  return withLearnedAliases([...football, ...NCAAB_LISTED_TEAMS], learned);
}

async function ncaafFeedTeams(): Promise<FeedTeam[]> {
  try {
    const [scores, upcoming] = await Promise.all([
      getLiveScoresForSport("americanfootball_ncaaf"),
      getNcaafUpcomingFcsGames().catch(() => []),
    ]);
    // A football school is the same ESPN school as its basketball side, so it answers to the same aliases
    // (college-teams.ts: curated and generated - "Tennessee-Martin", "UTM", "Miami-Ohio").
    return withCollegeSchoolAliases(buildFeedTeams("NCAAF", [...scores, ...upcoming]));
  } catch (err) {
    console.error("[getImportFeedTeams] score feed read failed", err instanceof Error ? err.message : err);
    return [];
  }
}
