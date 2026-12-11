// Proof for deriveTeamTotalTarget - run with:
//   npx tsx src/lib/team-total-target-acceptance-test.ts
import { deriveTeamTotalTarget } from "@/lib/team-total-target";
import { swapRelation } from "@/lib/parlay/swap-relation";
import type { ParlayCandidate } from "@/lib/parlay/relationship-classifier";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const GAME = { homeTeam: "New York Yankees", awayTeam: "Boston Red Sox" };
const SPORT = "MLB";

check(
  "home team total resolves to home team's full name",
  deriveTeamTotalTarget({ betType: "TEAM_TOTAL", betDetail: "Yankees Over 4.5" }, GAME, SPORT),
  "New York Yankees"
);

check(
  "away team total resolves to away team's full name",
  deriveTeamTotalTarget({ betType: "TEAM_TOTAL", betDetail: "Red Sox Under 3.5" }, GAME, SPORT),
  "Boston Red Sox"
);

check(
  "unmatched alias -> null, never a guess",
  deriveTeamTotalTarget({ betType: "TEAM_TOTAL", betDetail: "USC Over 4.5" }, GAME, SPORT),
  null
);

check(
  "non-TEAM_TOTAL betType -> null (not this function's concern)",
  deriveTeamTotalTarget({ betType: "MONEYLINE", betDetail: "Yankees ML" }, GAME, SPORT),
  null
);

// ---------------------------------------------------------------------------
// College team totals (NCAAB / NCAAF). NCAAB has no entry in parse-catalog's
// grouping nickname table, so before the school-list lookup every NCAAB team
// total resolved to null and never showed as Hedge / Partial in Swap Leg.
// ---------------------------------------------------------------------------
const tt = (betDetail: string, awayTeam: string, homeTeam: string, sport: string) =>
  deriveTeamTotalTarget({ betType: "TEAM_TOTAL", betDetail }, { awayTeam, homeTeam }, sport);

const HOU = "Houston Cougars";
const HCU = "Houston Christian Huskies";
const SHSU = "Sam Houston Bearkats";
const BAMA = "Alabama Crimson Tide";
const MIA = "Miami Hurricanes";
const MOH = "Miami (OH) RedHawks";

for (const sport of ["NCAAB", "NCAAF"]) {
  check(`${sport}: "Houston Cougars" -> Houston (away)`, tt("Houston Cougars Over 72.5", HOU, BAMA, sport), HOU);
  check(`${sport}: "Houston Cougars" -> Houston (home)`, tt("Houston Cougars Over 72.5", BAMA, HOU, sport), HOU);
  check(`${sport}: bare "Houston" -> Houston when the opponent's name doesn't hold it`, tt("Houston Over 72.5", HOU, BAMA, sport), HOU);
  check(`${sport}: opponent's team total -> the opponent`, tt("Alabama Under 70.5", HOU, BAMA, sport), BAMA);
  check(`${sport}: both teams named -> null`, tt("Houston Over 70 / Alabama Under", HOU, BAMA, sport), null);

  // Houston vs Houston Christian: "Houston" is part of both names.
  check(`${sport}: bare "Houston" on Houston @ Houston Christian -> null (could be either)`, tt("Houston Over 72.5", HOU, HCU, sport), null);
  check(`${sport}: bare "Houston" on Houston Christian @ Houston -> null (could be either)`, tt("Houston Over 72.5", HCU, HOU, sport), null);
  check(`${sport}: "Houston Cougars" on Houston @ Houston Christian -> Houston`, tt("Houston Cougars Over 72.5", HOU, HCU, sport), HOU);
  check(`${sport}: "Houston Christian" on Houston @ Houston Christian -> Houston Christian`, tt("Houston Christian Over 60.5", HOU, HCU, sport), HCU);
  check(`${sport}: "Houston Christian" on Houston Christian @ Houston -> Houston Christian`, tt("Houston Christian Over 60.5", HCU, HOU, sport), HCU);
  check(`${sport}: "HCU" -> Houston Christian`, tt("HCU Over 60.5", HOU, HCU, sport), HCU);
  check(`${sport}: bare "Houston" on Houston @ Sam Houston -> null`, tt("Houston Over 72.5", HOU, SHSU, sport), null);
  check(`${sport}: "Sam Houston" on Houston @ Sam Houston -> Sam Houston`, tt("Sam Houston Over 65.5", HOU, SHSU, sport), SHSU);

  // Miami (FL) vs Miami (OH): "Miami" is part of both names.
  check(`${sport}: bare "Miami" on Miami (FL) @ Miami (OH) -> null (could be either)`, tt("Miami Over 70.5", MIA, MOH, sport), null);
  check(`${sport}: "Miami Hurricanes" on Miami (FL) @ Miami (OH) -> Miami (FL)`, tt("Miami Hurricanes Over 70.5", MIA, MOH, sport), MIA);
  check(`${sport}: "Miami (OH)" on Miami (FL) @ Miami (OH) -> Miami (OH)`, tt("Miami (OH) Over 70.5", MIA, MOH, sport), MOH);
  check(`${sport}: "Miami OH" on Miami (OH) @ Miami (FL) -> Miami (OH)`, tt("Miami OH Over 70.5", MOH, MIA, sport), MOH);
}

check('NCAAB: "Duke" team total -> Duke', tt("Duke Over 80.5", "North Carolina Tar Heels", "Duke Blue Devils", "NCAAB"), "Duke Blue Devils");
check('NCAAB: "UNC" team total -> North Carolina', tt("UNC Under 75.5", "North Carolina Tar Heels", "Duke Blue Devils", "NCAAB"), "North Carolina Tar Heels");
check('NCAAF: "USC" on USC @ Troy -> USC (shared "Trojans" mascot)', tt("USC Over 24.5", "USC Trojans", "Troy Trojans", "NCAAF"), "USC Trojans");
check('NCAAF: "Troy" on USC @ Troy -> Troy', tt("Troy Over 24.5", "USC Trojans", "Troy Trojans", "NCAAF"), "Troy Trojans");
check('NCAAF: bare "Trojans" on USC @ Troy -> null', tt("Trojans Over 24.5", "USC Trojans", "Troy Trojans", "NCAAF"), null);
check("pro: both teams named -> null, not the away team", tt("Red Sox vs Yankees: Yankees Over 4.5", "Boston Red Sox", "New York Yankees", "MLB"), null);

// ---------------------------------------------------------------------------
// Swap Leg: a Houston team total Over shows its same-team Under as a Hedge, and
// never treats the opponent's team total as the same quantity.
// ---------------------------------------------------------------------------
const GAME_TIME = new Date("2099-03-01T23:00:00.000Z");
const cand = (betDetail: string, line: number, sportName = "NCAAB", awayTeam = HOU, homeTeam = BAMA): ParlayCandidate => ({
  pick: { betType: "TEAM_TOTAL", period: "FULL_GAME", betDetail, line },
  game: { homeTeam, awayTeam, gameTime: GAME_TIME, sportName, gameId: "G1" },
});

for (const sport of ["NCAAB", "NCAAF"]) {
  const leg = cand("Houston Cougars Over 72.5", 72.5, sport);
  check(`${sport} Swap Leg: Houston Over 72.5 -> same-team Under 72.5 is a Hedge`, swapRelation(leg, cand("Houston Under 72.5", 72.5, sport)).rel, "HEDGE");
  check(`${sport} Swap Leg: Houston Over 72.5 -> same-team Under 75.5 is a Hedge`, swapRelation(leg, cand("Houston Cougars Under 75.5", 75.5, sport)).rel, "HEDGE");
  check(`${sport} Swap Leg: Houston Over 72.5 -> same-team Over 70.5 is the same bet`, swapRelation(leg, cand("Houston Over 70.5", 70.5, sport)).rel, "PRIMARY");
  check(`${sport} Swap Leg: Houston Over 72.5 -> Alabama Under 72.5 is not a Hedge`, swapRelation(leg, cand("Alabama Under 72.5", 72.5, sport)).rel !== "HEDGE", true);
  check(`${sport} Swap Leg: Houston Over 72.5 -> Alabama Over 72.5 is not the same bet`, swapRelation(leg, cand("Alabama Over 72.5", 72.5, sport)).rel !== "PRIMARY", true);
  // Unresolved stays unresolved: a bare "Houston" against Houston Christian is never paired as a Hedge.
  const hcuLeg = cand("Houston Cougars Over 72.5", 72.5, sport, HOU, HCU);
  check(`${sport} Swap Leg: bare "Houston" Under on Houston @ Houston Christian is not a Hedge`, swapRelation(hcuLeg, cand("Houston Under 72.5", 72.5, sport, HOU, HCU)).rel !== "HEDGE", true);
}

console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
if (failures > 0) process.exit(1);
