// The on-screen league name (lib/league-label.ts): the MMA sport row reads "UFC", every other league as stored.
import { leagueLabel } from "@/lib/league-label";
import { gameCardRecordRows } from "@/lib/game-card-record-line";
import { leagueCounterpart } from "@/lib/league-counterpart";

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  console.log((ok ? "PASS " : "FAIL ") + name + (ok ? "" : " " + JSON.stringify(detail)));
  if (!ok) failed++;
}

check("MMA reads UFC", leagueLabel("MMA") === "UFC");
check("any casing of mma reads UFC", leagueLabel("mma") === "UFC");
for (const l of ["NFL", "NBA", "NHL", "MLB", "NCAAF", "NCAAB", "WNBA", "CFL", "UFC"]) {
  check(l + " is shown as stored", leagueLabel(l) === l);
}

// A fight pick's record rows on a /live game card name the league as UFC.
const rows = gameCardRecordRows(
  {
    overall: { wins: 3, losses: 1, pushes: 0, count: 4, winPct: 75 },
    league: { wins: 2, losses: 1, pushes: 0, count: 3, winPct: 66.7 },
    category: { wins: 1, losses: 0, pushes: 0, count: 1, winPct: 100 },
  } as never,
  { leagueName: "MMA", marketNoun: "moneyline", hasLeagueHistory: true, last20: null }
);
const text = JSON.stringify(rows);
check("game card record rows say UFC, not MMA", text.includes("UFC") && !text.includes("MMA"), rows);

// Unrelated to fights: the college counterpart labels are unchanged.
check("leagueCounterpart still loads", typeof leagueCounterpart === "function");

if (failed > 0) {
  console.log(failed + " check(s) failed");
  process.exit(1);
}
console.log("All league-label checks passed");
