// NFL yardage / receptions / TD props on a player who played but whose only box-score line is outside
// the offense groups (a kick or punt return, a fumble, a special-teams tackle). ESPN lists a player only
// in the stat groups he has a number in, so a blocking TE with zero catches and one coverage tackle sits
// under "defensive" alone. The roster ties the typed name to his ESPN id and that id is in the box score,
// so he played: his missing receiving / rushing rows are real 0s and the pick grades, instead of stopping
// with "couldn't find ... in the box score" (Ben Yurosek, MIN, Dec 27 2026).
//
// Saved real ESPN box scores, no network, roster injected. Ground truth:
//   401872660 HOU @ BUF  Greg Dortch (BUF, id 4037235): kickReturns + puntReturns only, no offense row
//   401872658 PIT @ ATL  Zachariah Branch (ATL, id 4870612): kickReturns + puntReturns only
//   401872658 PIT @ ATL  Pat Freiermuth (PIT): receiving row, 5 rec / 46 yds (unchanged path)
//
// Run with: npx tsx src/server/data/nfl-no-stat-row-prop-grading-acceptance-test.ts
import fs from "node:fs";
import path from "node:path";
import { resolvePlayerProp, type NflPropDeps } from "@/server/data/grading";
import { parsePlayerProp, normalizeNPlusPlayerProp } from "@/lib/bet-line";
import type { RosterPlayer } from "@/server/data/nfl-roster";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} - expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`);
  if (!pass) failures++;
}

// These saved files hold the boxscore only; ESPN sends the "final" header with them.
const FINAL = { competitions: [{ status: { type: { completed: true } } }] };
const load = (file: string): any => ({ ...JSON.parse(fs.readFileSync(path.join(__dirname, "__fixtures__", file), "utf8")), header: FINAL });

const HOU_BUF = { id: "401872660", file: "nfl-boxscore-401872660-hou-buf.json", home: "Buffalo Bills", away: "Houston Texans" };
const PIT_ATL = { id: "401872658", file: "nfl-boxscore-401872658-pit-atl.json", home: "Atlanta Falcons", away: "Pittsburgh Steelers" };
type Game = typeof HOU_BUF;

function rp(externalPlayerId: string, playerName: string, team: string, position: string): RosterPlayer {
  const [firstName, ...rest] = playerName.split(" ");
  return { externalPlayerId, playerName, firstName, lastName: rest.join(" "), team, position };
}
const ROSTER: RosterPlayer[] = [
  rp("4037235", "Greg Dortch", "Buffalo Bills", "WR"),
  rp("4870612", "Zachariah Branch", "Atlanta Falcons", "WR"),
  rp("9100010", "Bench Tightend", "Buffalo Bills", "TE"), // on BUF, absent from every group: did not play
  rp("9100011", "Elsewhere Receiver", "Dallas Cowboys", "WR"), // on neither team in HOU @ BUF
];

async function run(game: Game, betDetail: string, opts: { data?: any; roster?: RosterPlayer[] } = {}) {
  const data = opts.data ?? load(game.file);
  const deps: NflPropDeps = { fetchSummary: async () => data, getRoster: async () => opts.roster ?? ROSTER };
  const text = normalizeNPlusPlayerProp(betDetail);
  const parsed = parsePlayerProp(text);
  return resolvePlayerProp(
    { betDetail: text, propMarket: parsed?.propMarket ?? null, playerName: parsed?.playerName ?? null, homeTeam: game.home, awayTeam: game.away },
    game.id,
    "NFL",
    deps
  );
}

async function main() {
  // ---- played (return-only line), no receiving / rushing row -> graded as 0 ----
  check("return-only WR over 0.5 receptions -> LOSS (0 catches)", await run(HOU_BUF, "Greg Dortch over 0.5 receptions"), { outcome: "LOSS" });
  check("return-only WR under 0.5 receptions -> WIN", await run(HOU_BUF, "Greg Dortch under 0.5 receptions"), { outcome: "WIN" });
  check("return-only WR over 9.5 receiving yards -> LOSS", await run(HOU_BUF, "Greg Dortch over 9.5 receiving yards"), { outcome: "LOSS" });
  check("return-only WR over 2.5 rushing yards -> LOSS", await run(PIT_ATL, "Zachariah Branch over 2.5 rushing yards"), { outcome: "LOSS" });
  check("return-only WR anytime TD -> LOSS", await run(PIT_ATL, "Zachariah Branch Anytime TD"), { outcome: "LOSS" });

  // ---- unchanged paths ----
  check("player with a receiving row still grades from it", await run(PIT_ATL, "Pat Freiermuth over 4.5 receptions"), { outcome: "WIN" });
  check("rostered on this game's team, in no group at all -> PUSH (did not play)", await run(HOU_BUF, "Bench Tightend over 0.5 receptions"), { outcome: "PUSH" });
  check(
    "rostered on neither team -> stays pending",
    await run(HOU_BUF, "Elsewhere Receiver over 0.5 receptions"),
    { outcome: null, reason: 'couldn\'t find "Elsewhere Receiver" in the box score' }
  );
  check(
    "not on the roster at all -> stays pending",
    await run(HOU_BUF, "Greg Dortch over 0.5 receptions", { roster: [] }),
    { outcome: null, reason: 'couldn\'t find "Greg Dortch" in the box score' }
  );

  console.log(failures === 0 ? `\nAll checks passed.` : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
