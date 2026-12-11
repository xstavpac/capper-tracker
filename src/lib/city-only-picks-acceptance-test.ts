// Proof that a pick naming its teams only by city imports - run with:
//   npx tsx src/lib/city-only-picks-acceptance-test.ts
//
// No test framework in this repo (see parse-catalog-acceptance-test.ts's
// header). console.logs PASS/FAIL, exits non-zero on any failure.
//
//   PART A - the reported screenshot line, "Lightning locks - Anaheim vs Montreal
//            Over 6.5 Goals": both cities become the Ducks and the Canadiens, and
//            the label in front never becomes the Tampa Bay Lightning.
//   PART B - two cities, more than one league: the market word narrows it, and
//            what is left is asked as whole games, whose answer names both teams.
//   PART C - one city with a line ("Detroit -6.5"): the posted spread picks the
//            team when exactly one candidate's line fits.
//   PART D - what must not change.
import { parseCatalog, resolveAmbiguousPick, type ParsedPick } from "./parse-catalog";
import { runAmbiguousHierarchy, type HierarchyDeps, type ScheduleChecker, type LeagueActivityChecker } from "./ambiguous-hierarchy";
import type { CollegeLineQuery, PostedLinesByTeam } from "./college-line-signal";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

const parse = (line: string, cappers: string[] = []) => parseCatalog(`Cap\n${line}`, cappers);
// What the import goes on: the league and the teams it looks up today's game by.
function read(line: string, cappers: string[] = []) {
  const { picks, unresolved } = parse(line, cappers);
  if (picks.length !== 1) return { picks: picks.length, unresolved };
  const p = picks[0];
  if (p.ambiguous) return { ask: p.ambiguousKey, options: p.ambiguous.map((o) => o.label) };
  return { sport: p.sportName, betType: p.betType, teams: p.teamNicknames };
}

function fakeSchedule(keys: string[] = []): ScheduleChecker {
  const set = new Set(keys);
  return async (queries) => Object.fromEntries(queries.map((q) => [q.nickname + "|" + q.sport, set.has(q.nickname + "|" + q.sport)]));
}
function fakeActivity(table: Record<string, boolean>): LeagueActivityChecker {
  return async (sports) => Object.fromEntries(sports.filter((s) => s in table).map((s) => [s, table[s]]));
}
// The board as it stands, keyed like the real lookup: `${nickname}|${sport}`.
function fakeLines(lines: PostedLinesByTeam, asked: CollegeLineQuery[][] = []) {
  return async (queries: CollegeLineQuery[]) => {
    asked.push(queries);
    return Object.fromEntries(queries.filter((q) => lines[q.nickname + "|" + q.sport]).map((q) => [q.nickname + "|" + q.sport, lines[q.nickname + "|" + q.sport]]));
  };
}

const DEC = new Date("2026-12-10T17:00:00Z");
const DECEMBER = { MLB: false, NFL: true, NBA: true, NHL: true, WNBA: false, NCAAF: true, CFL: false };

async function hierarchy(line: string, deps: Partial<HierarchyDeps>) {
  const log = console.log;
  console.log = () => {};
  try {
    const out = await runAmbiguousHierarchy(parse(line).picks, {}, {
      runScheduleCheck: fakeSchedule(),
      runWideScheduleCheck: fakeSchedule(),
      runLeagueActivityCheck: fakeActivity(DECEMBER),
      now: DEC,
      ...deps,
    });
    const p: ParsedPick = out.picks[0];
    if (p.ambiguous) return { ask: p.ambiguous.map((o) => o.label) };
    return { sport: p.sportName, teams: p.teamNicknames, method: out.logs.at(-1)?.method };
  } finally {
    console.log = log;
  }
}

async function main() {
  console.log("########## PART A: the screenshot line ##########");
  {
    const ducksHabs = { sport: "NHL", betType: "TOTAL", teams: ["anaheim ducks", "montreal canadiens"] };
    check("'Lightning locks - Anaheim vs Montreal Over 6.5 Goals' is Ducks vs Canadiens", read("Lightning locks - Anaheim vs Montreal Over 6.5 Goals"), ducksHabs);
    check("the same line without the label", read("Anaheim vs Montreal Over 6.5 Goals"), ducksHabs);
    check("with 'Lightning locks' saved as a capper", read("Lightning locks - Anaheim vs Montreal Over 6.5 Goals", ["Lightning locks"]), ducksHabs);
    check("short form 'Anaheim/Montreal o6.5'", read("Anaheim/Montreal o6.5"), ducksHabs);
    check("with the league named 'NHL - Anaheim vs Montreal o6.5'", read("NHL - Anaheim vs Montreal o6.5"), ducksHabs);
    const labelled = parse("Lightning locks - Anaheim vs Montreal Over 6.5 Goals").picks[0];
    check("the pick's text no longer carries the label", labelled?.description.toLowerCase().includes("lightning"), false);
  }

  console.log("\n########## PART B: two cities, more than one league ##########");
  {
    check("'Detroit vs Chicago Over 6.5 Goals' is Red Wings vs Blackhawks", read("Detroit vs Chicago Over 6.5 Goals"), {
      sport: "NHL",
      betType: "TOTAL",
      teams: ["detroit red wings", "chicago blackhawks"],
    });
    check("'Tampa Bay vs Boston over 6.5 goals' keeps Tampa Bay whole", read("Tampa Bay vs Boston over 6.5 goals"), {
      sport: "NHL",
      betType: "TOTAL",
      teams: ["tampa bay lightning", "bruins"],
    });
    const runs = read("Detroit vs Chicago u8.5 runs") as { ask?: string; options?: string[] };
    check("'runs' asks only baseball games", runs.options, ["Detroit Tigers vs Chicago Cubs (MLB)", "Detroit Tigers vs Chicago White Sox (MLB)"]);
    const open = read("Detroit vs Chicago Over 220.5") as { ask?: string; options?: string[] };
    check("no market word: asks which game, one per league", open.ask, "detroit vs chicago");
    check("...with the Pistons vs Bulls game among them", open.options?.includes("Detroit Pistons vs Chicago Bulls (NBA)"), true);
    const pick = parse("Detroit vs Chicago Over 220.5").picks[0];
    const nba = pick.ambiguous!.find((o) => o.sport === "NBA")!;
    check("answering a game matches both teams", resolveAmbiguousPick(pick, nba).teamNicknames, ["detroit pistons", "chicago bulls"]);
    check(
      "the hierarchy picks the game a 220.5 total fits (NBA)",
      await hierarchy("Detroit vs Chicago Over 220.5", {}),
      { sport: "NBA", teams: ["detroit pistons", "chicago bulls"], method: "plausibility" }
    );
  }

  console.log("\n########## PART C: one city with a line ##########");
  {
    const playing = fakeSchedule(["detroit lions|NFL", "detroit pistons|NBA"]);
    const asked: CollegeLineQuery[][] = [];
    check(
      "'Detroit -6.5' is the Lions when their spread is -6.5 and the Pistons' is -2",
      await hierarchy("Detroit -6.5", {
        runScheduleCheck: playing,
        runCollegeLineCheck: fakeLines(
          { "detroit lions|NFL": { spread: -6.5, total: 47.5 }, "detroit pistons|NBA": { spread: -2, total: 228.5 } },
          asked
        ),
      }),
      { sport: "NFL", teams: ["detroit lions"], method: "line_vs_posted" }
    );
    check("only the two teams still in question were looked up", asked.flat().map((q) => q.nickname).sort(), ["detroit lions", "detroit pistons"]);
    check(
      "both lines fit: still asks",
      await hierarchy("Detroit -6.5", {
        runScheduleCheck: playing,
        runCollegeLineCheck: fakeLines({ "detroit lions|NFL": { spread: -6.5, total: 47.5 }, "detroit pistons|NBA": { spread: -6, total: 228.5 } }),
      }),
      { ask: ["Detroit Lions (NFL)", "Detroit Pistons (NBA)"] }
    );
    check(
      "one team has no posted line: still asks",
      await hierarchy("Detroit -6.5", {
        runScheduleCheck: playing,
        runCollegeLineCheck: fakeLines({ "detroit lions|NFL": { spread: -6.5, total: 47.5 } }),
      }),
      { ask: ["Detroit Lions (NFL)", "Detroit Pistons (NBA)"] }
    );
    const ml = (await hierarchy("Detroit ML", {
      runScheduleCheck: playing,
      runCollegeLineCheck: fakeLines({ "detroit lions|NFL": { spread: -6.5, total: 47.5 }, "detroit pistons|NBA": { spread: -2, total: 228.5 } }),
    })) as { ask?: string[] };
    check("a moneyline is never compared: still asks", Array.isArray(ml.ask), true);
  }

  console.log("\n########## PART D: what must not change ##########");
  {
    check("'Tampa Bay Rays Moneyline' is the Rays", read("Tampa Bay Rays Moneyline"), { sport: "MLB", betType: "MONEYLINE", teams: ["rays"] });
    const lc = read("Lakers - Celtics over 220") as { sport?: string; teams?: string[] };
    check("'Lakers - Celtics over 220' keeps both teams", { sport: lc.sport, teams: [...(lc.teams ?? [])].sort() }, { sport: "NBA", teams: ["celtics", "lakers"] });
    check("'Kings - Sacramento ML' is the Sacramento Kings", read("Kings - Sacramento ML"), { sport: "NBA", betType: "MONEYLINE", teams: ["sacramento kings"] });
    check("'Cardinals vs Panthers over 44.5' unchanged", read("Cardinals vs Panthers over 44.5"), { sport: "NFL", betType: "TOTAL", teams: ["cardinals", "panthers"] });
    check("'NHL: Tampa Bay Lightning -1.5' unchanged", read("NHL: Tampa Bay Lightning -1.5"), { sport: "NHL", betType: "SPREAD", teams: ["lightning"] });
    check("'Montreal Canadiens ML' unchanged", read("Montreal Canadiens ML"), { sport: "NHL", betType: "MONEYLINE", teams: ["canadiens"] });
    const single = read("Detroit -6.5") as { ask?: string; options?: string[] };
    check("'Detroit -6.5' alone still asks which Detroit", single.ask, "detroit");
  }

  if (failures > 0) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
