// The ~6 team stats a profile shows per league, and how each is read from ESPN core. Pure.
//
// Source "stat" = /seasons/<y>/types/2/teams/<id>/statistics, splits.categories[category].stats[name].value.
// Source "record" = the same team's /record "total" item, stats[name].value - used for points against, which
// /statistics doesn't carry for the NBA (no allowed field) or the NFL (defensive.pointsAllowed reads 0), and
// for NFL / MLB points-for so for and against come from the same place.
//
// format tells the UI how to print `value` (stored as the raw number):
//   "dec1" 33.6 | "dec2" 3.23 | "pct" 25.0 -> "25.0%" (ESPN already gives percent units) | "avg" 0.235 -> ".235"
//   | "signed" 3 -> "+3".

export type StatFormat = "dec1" | "dec2" | "pct" | "avg" | "signed";
export type TeamStat = { key: string; label: string; value: number; format: StatFormat };

// `alt`: other names the same stat goes by in some leagues' documents, tried in order when `name` is missing.
type Source = { from: "stat"; category: string; name: string; alt?: readonly string[] } | { from: "record"; name: string };
type StatSpec = { key: string; label: string; format: StatFormat } & Source;

const stat = (key: string, label: string, format: StatFormat, category: string, name: string, alt?: readonly string[]): StatSpec => ({
  key,
  label,
  format,
  from: "stat",
  category,
  name,
  ...(alt ? { alt } : {}),
});
const rec = (key: string, label: string, format: StatFormat, name: string): StatSpec => ({ key, label, format, from: "record", name });

export const TEAM_PROFILE_STATS: Record<string, readonly StatSpec[]> = {
  icehockey_nhl: [
    stat("goalsPerGame", "Goals/G", "dec2", "offensive", "avgGoals"),
    stat("goalsAgainstPerGame", "Goals Against/G", "dec2", "defensive", "avgGoalsAgainst"),
    stat("shotsPerGame", "Shots/G", "dec1", "offensive", "avgShots"),
    stat("shotsAgainstPerGame", "Shots Against/G", "dec1", "defensive", "avgShotsAgainst"),
    stat("powerPlayPct", "PP%", "pct", "offensive", "powerPlayPct"),
    stat("penaltyKillPct", "PK%", "pct", "defensive", "penaltyKillPct"),
  ],
  basketball_nba: [
    stat("pointsPerGame", "PPG", "dec1", "offensive", "avgPoints"),
    rec("oppPointsPerGame", "Opp PPG", "dec1", "avgPointsAgainst"),
    stat("fieldGoalPct", "FG%", "pct", "offensive", "fieldGoalPct"),
    stat("threePointPct", "3P%", "pct", "offensive", "threePointPct"),
    stat("reboundsPerGame", "Reb/G", "dec1", "general", "avgRebounds"),
    stat("pace", "Pace", "dec1", "offensive", "paceFactor"),
  ],
  basketball_wnba: [
    stat("pointsPerGame", "PPG", "dec1", "offensive", "avgPoints"),
    rec("oppPointsPerGame", "Opp PPG", "dec1", "avgPointsAgainst"),
    stat("fieldGoalPct", "FG%", "pct", "offensive", "fieldGoalPct"),
    stat("threePointPct", "3P%", "pct", "offensive", "threePointPct"),
    stat("reboundsPerGame", "Reb/G", "dec1", "general", "avgRebounds"),
    stat("assistsPerGame", "Ast/G", "dec1", "offensive", "avgAssists"),
  ],
  americanfootball_nfl: [
    rec("pointsPerGame", "PPG", "dec1", "avgPointsFor"),
    rec("oppPointsPerGame", "Opp PPG", "dec1", "avgPointsAgainst"),
    stat("passingYardsPerGame", "Pass Yds/G", "dec1", "passing", "netPassingYardsPerGame"),
    stat("rushingYardsPerGame", "Rush Yds/G", "dec1", "rushing", "rushingYardsPerGame"),
    stat("thirdDownPct", "3rd Down %", "pct", "miscellaneous", "thirdDownConvPct"),
    stat("turnoverDifferential", "TO Diff", "signed", "miscellaneous", "turnOverDifferential"),
  ],
  // College: the same ESPN core stat names as the NFL / WNBA lists (ESPN's college documents share their
  // schema); one ESPN doesn't return is simply left off the card.
  americanfootball_ncaaf: [
    rec("pointsPerGame", "PPG", "dec1", "avgPointsFor"),
    rec("oppPointsPerGame", "Opp PPG", "dec1", "avgPointsAgainst"),
    stat("passingYardsPerGame", "Pass Yds/G", "dec1", "passing", "netPassingYardsPerGame"),
    stat("rushingYardsPerGame", "Rush Yds/G", "dec1", "rushing", "rushingYardsPerGame"),
    stat("thirdDownPct", "3rd Down %", "pct", "miscellaneous", "thirdDownConvPct"),
    stat("turnoverDifferential", "TO Diff", "signed", "miscellaneous", "turnOverDifferential"),
  ],
  basketball_ncaab: [
    stat("pointsPerGame", "PPG", "dec1", "offensive", "avgPoints"),
    rec("oppPointsPerGame", "Opp PPG", "dec1", "avgPointsAgainst"),
    stat("fieldGoalPct", "FG%", "pct", "offensive", "fieldGoalPct"),
    // The first college run (2026-12-21) had no threePointPct for any of the 365 NCAAB teams, so ESPN's other
    // name for it, threePointFieldGoalPct, is tried next.
    stat("threePointPct", "3P%", "pct", "offensive", "threePointPct", ["threePointFieldGoalPct"]),
    stat("reboundsPerGame", "Reb/G", "dec1", "general", "avgRebounds"),
    stat("assistsPerGame", "Ast/G", "dec1", "offensive", "avgAssists"),
  ],
  baseball_mlb: [
    rec("runsPerGame", "Runs/G", "dec2", "avgPointsFor"),
    rec("runsAllowedPerGame", "Runs Allowed/G", "dec2", "avgPointsAgainst"),
    stat("battingAverage", "AVG", "avg", "batting", "avg"),
    stat("ops", "OPS", "avg", "batting", "OPS"),
    stat("era", "ERA", "dec2", "pitching", "ERA"),
    stat("whip", "WHIP", "dec2", "pitching", "WHIP"),
  ],
};

/* eslint-disable @typescript-eslint/no-explicit-any */
// ESPN /statistics document -> "category.name" -> value.
export function statisticsValues(doc: any): Map<string, number> {
  const out = new Map<string, number>();
  for (const cat of Array.isArray(doc?.splits?.categories) ? doc.splits.categories : []) {
    for (const s of Array.isArray(cat?.stats) ? cat.stats : []) {
      if (typeof s?.name === "string" && typeof s?.value === "number" && Number.isFinite(s.value)) out.set(`${cat.name}.${s.name}`, s.value);
    }
  }
  return out;
}

// One /record item's stats -> name -> value.
export function recordStatValues(item: any): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of Array.isArray(item?.stats) ? item.stats : []) {
    if (typeof s?.name === "string" && typeof s?.value === "number" && Number.isFinite(s.value)) out.set(s.name, s.value);
  }
  return out;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const round = (v: number, f: StatFormat) => (f === "avg" ? Math.round(v * 1000) / 1000 : f === "signed" ? Math.round(v) : Math.round(v * 100) / 100);

// The league's stat list for one team; a stat ESPN didn't return is left out (never shown as 0).
export function pickTeamStats(sportKey: string, statistics: Map<string, number>, totalRecord: Map<string, number>): TeamStat[] {
  const out: TeamStat[] = [];
  for (const spec of TEAM_PROFILE_STATS[sportKey] ?? []) {
    const v =
      spec.from === "stat"
        ? [spec.name, ...(spec.alt ?? [])].map((n) => statistics.get(`${spec.category}.${n}`)).find((x) => x !== undefined)
        : totalRecord.get(spec.name);
    if (v !== undefined) out.push({ key: spec.key, label: spec.label, value: round(v, spec.format), format: spec.format });
  }
  return out;
}
