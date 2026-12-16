// Proof for first-touchdown prop grading (resolveFirstTouchdown in grading.ts,
// readFirstTouchdown in nfl-first-td.ts).
//
// Real ESPN NFL summaries for two real games, trimmed to the fields grading
// reads (final status, box-score player rows, scoringPlays) and saved in
// __fixtures__/nfl-first-td-summaries.json, so the test makes no network
// request:
//
//   401873123  PIT @ JAX (Dec 14 2026, JAX 27-9). Scoring order: three field
//              goals, then J.K. Dobbins 8 Yd Rush (first TD, Q2), Bhayshul
//              Tuten 5 Yd Rush, later Jakobi Meyers 5 Yd pass from Trevor
//              Lawrence. These are the real pending picks' game.
//   401873052  WSH @ NYG (Nov 13 2026). Field goal, then Cam Skattebo 1 Yd Rush
//              (first TD), Ben Sinnott pass from Jayden Daniels.
//
// The synthetic cases below copy one of those games and swap its scoringPlays
// to cover what the two real games don't (no TD at all, a defensive TD, an
// overtime TD, an unreadable play).
//
// Run with: npx tsx src/server/data/nfl-first-td-grading-acceptance-test.ts
import { resolvePlayerProp, type PlayerPropResolution } from "@/server/data/grading";
import { readFirstTouchdown, scorerNameFromPlayText } from "@/server/data/nfl-first-td";
import type { RosterPlayer } from "@/server/data/nfl-roster";
import { readFileSync } from "node:fs";
import { join } from "node:path";

let failures = 0;

function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} - expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`);
  if (!pass) failures++;
}

const PIT_JAX = "401873123";
const WSH_NYG = "401873052";
const JAX = { homeTeam: "Jacksonville Jaguars", awayTeam: "Pittsburgh Steelers" };
const NYG = { homeTeam: "New York Giants", awayTeam: "Washington Commanders" };

// Chris Rodriguez Jr. is on the Jaguars' roster but has no row in this game's
// box score - he didn't play.
const ROSTER: RosterPlayer[] = [
  {
    playerName: "Chris Rodriguez Jr.",
    firstName: "Chris",
    lastName: "Rodriguez Jr.",
    team: "Jacksonville Jaguars",
    position: "RB",
    externalPlayerId: "4362619",
  },
];

const real: Record<string, any> = JSON.parse(readFileSync(join(__dirname, "__fixtures__", "nfl-first-td-summaries.json"), "utf8"));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

// completed: null drops the status header (ESPN not saying either way).
function withPlays(eventId: string, plays: any[] | undefined, completed: boolean | null = true) {
  const s = clone(real[eventId]);
  if (plays === undefined) delete s.scoringPlays;
  else s.scoringPlays = plays;
  if (completed === null) delete s.header;
  else s.header.competitions[0].status.type.completed = completed;
  return s;
}

const fg = (text: string, team: string, period = 1) => ({
  type: { abbreviation: "FG", text: "Field Goal Good" },
  scoringType: { name: "field-goal" },
  text,
  team: { displayName: team },
  period: { number: period },
});
const td = (text: string, team: string, period = 1, typeText = "Rushing Touchdown") => ({
  type: { abbreviation: "TD", text: typeText },
  scoringType: { name: "touchdown" },
  text,
  team: { displayName: team },
  period: { number: period },
});

async function grade(betDetail: string, playerName: string, teams: { homeTeam: string; awayTeam: string }, summary: unknown, sport = "NFL") {
  let fetches = 0;
  const resolution: PlayerPropResolution = await resolvePlayerProp(
    { betDetail, playerName, propMarket: "TD", period: "FULL_GAME", ...teams },
    "event",
    sport,
    {
      fetchSummary: async () => {
        fetches++;
        return summary;
      },
      getRoster: async () => ROSTER,
    }
  );
  return { resolution, fetches };
}

async function check(label: string, betDetail: string, playerName: string, teams: { homeTeam: string; awayTeam: string }, summary: unknown, expected: PlayerPropResolution) {
  const { resolution, fetches } = await grade(betDetail, playerName, teams, summary);
  expect(label, resolution, expected);
  if (fetches > 1) expect(label + " (one summary fetch)", fetches, 1);
}

async function main() {
  // ---- The scoring-play reader on its own ----
  expect("reader: PIT@JAX first TD is Dobbins", readFirstTouchdown(real[PIT_JAX]), {
    kind: "td",
    play: { scorerName: "J.K. Dobbins", teamName: "Jacksonville Jaguars", text: "J.K. Dobbins 8 Yd Rush (Cam Little Kick)" },
  });
  expect("reader: WSH@NYG first TD is Skattebo", (readFirstTouchdown(real[WSH_NYG]) as any).play?.scorerName, "Cam Skattebo");
  expect("reader: no scoringPlays array -> unavailable", readFirstTouchdown(withPlays(PIT_JAX, undefined)), { kind: "unavailable" });
  expect("reader: only field goals -> none", readFirstTouchdown(withPlays(PIT_JAX, [fg("Cam Little 28 Yd Field Goal", JAX.homeTeam)])), { kind: "none" });
  expect("scorer name keeps a suffix", scorerNameFromPlayText("Kenneth Walker III 5 Yd Rush (Jason Myers Kick)"), "Kenneth Walker III");
  expect("scorer name with an apostrophe", scorerNameFromPlayText("Ka'imi Fairbairn 40 Yd Field Goal"), "Ka'imi Fairbairn");
  expect("scorer name from a pass TD is the receiver", scorerNameFromPlayText("Jakobi Meyers 5 Yd pass from Trevor Lawrence (Cam Little Kick)"), "Jakobi Meyers");
  expect("unreadable play text -> null", scorerNameFromPlayText("Touchdown, see replay"), null);

  // ---- The real pending picks (PIT @ JAX) ----
  const jax = real[PIT_JAX];
  await check("Jakobi Meyers 1st TD -> LOSS (scored the last TD, not the first)", "Jakobi Meyers 1st TD", "Jakobi Meyers", JAX, jax, { outcome: "LOSS" });
  await check("Trevor Lawrence 1st TD -> LOSS", "Trevor Lawrence 1st TD", "Trevor Lawrence", JAX, jax, { outcome: "LOSS" });
  await check("Trevor Lawrence 1+ first touchdown -> LOSS", "Trevor Lawrence 1+ first touchdown", "Trevor Lawrence", JAX, jax, { outcome: "LOSS" });
  await check("Jaylen Warren 1+ first touchdown -> LOSS", "Jaylen Warren 1+ first touchdown", "Jaylen Warren", JAX, jax, { outcome: "LOSS" });
  await check("Darnell Washington 1+ first touchdown scorer -> LOSS", "Darnell Washington 1+ first touchdown scorer", "Darnell Washington", JAX, jax, { outcome: "LOSS" });
  await check(
    "Chris Rodriguez Jr. 1+ first touchdown scorer -> PUSH (on the Jaguars roster, didn't play)",
    "Chris Rodriguez Jr. 1+ first touchdown scorer",
    "Chris Rodriguez Jr.",
    JAX,
    jax,
    { outcome: "PUSH" }
  );
  await check("J.K. Dobbins first TD -> WIN", "J.K. Dobbins first TD", "J.K. Dobbins", JAX, jax, { outcome: "WIN" });
  await check("bare surname: Dobbins 1st TD scorer -> WIN", "Dobbins 1st TD scorer", "Dobbins", JAX, jax, { outcome: "WIN" });
  await check("Bhayshul Tuten first TD -> LOSS (scored the second TD)", "Bhayshul Tuten first TD", "Bhayshul Tuten", JAX, jax, { outcome: "LOSS" });

  // ---- Past manually graded picks agree (WSH @ NYG) ----
  const nyg = real[WSH_NYG];
  await check("Cam Skattebo first TD -> WIN", "Cam Skattebo first TD", "Cam Skattebo", NYG, nyg, { outcome: "WIN" });
  await check("Stefon Diggs 1st TD -> LOSS (graded LOSS by hand)", "Stefon Diggs 1st TD", "Stefon Diggs", NYG, nyg, { outcome: "LOSS" });
  await check("Jayden Daniels 1st TD -> LOSS (graded LOSS by hand)", "Jayden Daniels 1st TD", "Jayden Daniels", NYG, nyg, { outcome: "LOSS" });

  // ---- Edge cases ----
  const fgOnly = [fg("Chris Boswell 32 Yd Field Goal", JAX.awayTeam), fg("Cam Little 28 Yd Field Goal", JAX.homeTeam, 4)];
  await check("no touchdown in a final game -> LOSS", "J.K. Dobbins first TD", "J.K. Dobbins", JAX, withPlays(PIT_JAX, fgOnly), { outcome: "LOSS" });
  await check("no touchdown without an explicit final -> stays pending", "J.K. Dobbins first TD", "J.K. Dobbins", JAX, withPlays(PIT_JAX, fgOnly, null), {
    outcome: null,
    reason: "the box score isn't final yet for this game",
  });
  await check("game not final -> stays pending", "J.K. Dobbins first TD", "J.K. Dobbins", JAX, withPlays(PIT_JAX, jax.scoringPlays, false), {
    outcome: null,
    reason: "the box score isn't final yet for this game",
  });
  await check("no scoring plays in ESPN's data -> stays pending", "J.K. Dobbins first TD", "J.K. Dobbins", JAX, withPlays(PIT_JAX, undefined), {
    outcome: null,
    reason: "this game's scoring plays aren't available yet, so the first touchdown can't be read",
  });

  const defensive = [
    fg("Chris Boswell 32 Yd Field Goal", JAX.awayTeam),
    td("Jalen Ramsey 45 Yd Interception Return (Chris Boswell Kick)", JAX.awayTeam, 1, "Interception Return Touchdown"),
    ...jax.scoringPlays.slice(3),
  ];
  await check("defensive TD counts: Jalen Ramsey first TD -> WIN", "Jalen Ramsey first TD", "Jalen Ramsey", JAX, withPlays(PIT_JAX, defensive), { outcome: "WIN" });
  await check("defensive TD first: DK Metcalf first TD -> LOSS", "DK Metcalf first TD", "DK Metcalf", JAX, withPlays(PIT_JAX, defensive), { outcome: "LOSS" });
  await check("defensive TD first: J.K. Dobbins first TD -> LOSS", "J.K. Dobbins first TD", "J.K. Dobbins", JAX, withPlays(PIT_JAX, defensive), { outcome: "LOSS" });

  const overtime = [fg("Chris Boswell 32 Yd Field Goal", JAX.awayTeam), td("J.K. Dobbins 8 Yd Rush", JAX.homeTeam, 5)];
  await check("overtime counts: the only TD came in OT -> WIN", "J.K. Dobbins first TD", "J.K. Dobbins", JAX, withPlays(PIT_JAX, overtime), { outcome: "WIN" });

  const unreadable = [td("Touchdown, see replay", JAX.homeTeam)];
  await check("unreadable scoring play -> stays pending", "J.K. Dobbins first TD", "J.K. Dobbins", JAX, withPlays(PIT_JAX, unreadable), {
    outcome: null,
    reason: 'couldn\'t read who scored the first touchdown from ESPN\'s play "Touchdown, see replay"',
  });

  await check("first TD of a half -> stays pending", "J.K. Dobbins 1H first TD", "J.K. Dobbins", JAX, jax, {
    outcome: null,
    reason: "a first-touchdown bet scoped to a half or quarter isn't graded automatically - needs manual grading",
  });

  {
    const { resolution, fetches } = await grade("J.K. Dobbins first TD", "J.K. Dobbins", JAX, jax, "NCAAF");
    expect("non-NFL first TD -> NFL-only reason", resolution, {
      outcome: null,
      reason: "player-prop grading is NFL-only; this NCAAF pick needs manual grading",
    });
    expect("non-NFL first TD makes no summary request", fetches, 0);
  }

  console.log(failures === 0 ? "\nAll first-TD grading checks passed." : `\n${failures} check(s) FAILED.`);
  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
