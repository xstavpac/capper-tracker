// Team records on the Live card's team headers (lib/feed-team-record.ts): read from the score feed responses the
// app already fetches (ESPN scoreboard competitors[].records, MLB Stats API leagueRecord) - no new request, no DB
// read - and matched to the board's teams by name. Shapes are the live responses of 2026-11-30 (NFL / NCAAF / NBA /
// NCAAB / NHL) and 2026-08-15 (WNBA, MLB). Pure. Run with:
//   npx tsx src/lib/feed-team-record-acceptance-test.ts
import { boardTeamRecords, espnCompetitorRecord, formatTeamRecord, mlbLeagueRecord } from "@/lib/feed-team-record";

let failures = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : ` -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`);
  if (!pass) failures++;
}

const espn = (records: unknown) => ({ homeAway: "home", team: { displayName: "X" }, records });
// NFL / NBA / WNBA shape
const NFL = [{ name: "overall", type: "total", summary: "8-3" }, { name: "Home", type: "home", summary: "4-1" }, { name: "Road", type: "road", summary: "4-2" }];
// NCAAF / NCAAB add a conference row
const NCAAF = [{ name: "overall", type: "total", summary: "11-1" }, { name: "vs. Conf.", type: "vsconf", summary: "8-1" }];
// NHL: no "total" row, a year-to-date W-L-OTL one
const NHL = [{ name: "YTD", type: "ytd", summary: "11-14-2" }, { name: "Home", type: "home", summary: "8-6-1" }];

eq("NFL / NBA / WNBA: the overall (total) row", espnCompetitorRecord(espn(NFL)), "8-3");
eq("NCAAF / NCAAB: overall, not the conference row", espnCompetitorRecord(espn(NCAAF)), "11-1");
eq("NHL: the YTD row, W-L-OTL as ESPN gives it", espnCompetitorRecord(espn(NHL)), "11-14-2");
eq("no records: nothing", espnCompetitorRecord(espn(undefined)), null);
eq("only a home split: nothing (never a split shown as the record)", espnCompetitorRecord(espn([{ type: "home", summary: "4-1" }])), null);
eq("malformed summary: nothing", espnCompetitorRecord(espn([{ type: "total", summary: "eight and three" }])), null);
eq("no competitor at all: nothing", espnCompetitorRecord(undefined), null);

eq("MLB leagueRecord", mlbLeagueRecord({ wins: 64, losses: 58, ties: 0, pct: ".525" }), "64-58");
eq("MLB with ties", mlbLeagueRecord({ wins: 1, losses: 2, ties: 1 }), "1-2-1");
eq("MLB missing: nothing", mlbLeagueRecord(undefined), null);

const score = { homeTeam: "Cleveland Browns", awayTeam: "Las Vegas Raiders", homeRecord: "4-7", awayRecord: "2-9" };
eq("board teams by name", boardTeamRecords(score, { homeTeam: "Cleveland Browns", awayTeam: "Las Vegas Raiders" }, "americanfootball_nfl"), { away: "2-9", home: "4-7" });
eq(
  "neutral site: the board lists home/away the other way round - each team still gets its OWN record",
  boardTeamRecords(score, { homeTeam: "Las Vegas Raiders", awayTeam: "Cleveland Browns" }, "americanfootball_nfl"),
  { away: "4-7", home: "2-9" }
);
eq("no matched score row: nothing", boardTeamRecords(null, { homeTeam: "A", awayTeam: "B" }), { away: null, home: null });
eq("a team the feed has no record for: nothing for it alone", boardTeamRecords({ ...score, homeRecord: undefined }, { homeTeam: "Cleveland Browns", awayTeam: "Las Vegas Raiders" }, "americanfootball_nfl"), { away: "2-9", home: null });

eq("shown with an en dash", [formatTeamRecord("2-9"), formatTeamRecord("11-14-2")], ["2–9", "11–14–2"]);

if (failures) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nAll passed");
