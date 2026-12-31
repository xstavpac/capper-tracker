// The Live tab's results meter counts (results-meter.ts).
// Run with: npx tsx src/lib/results-meter-acceptance-test.ts
import { resultsMeter } from "./results-meter";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}\n   expected ${JSON.stringify(expected)}\n   actual   ${JSON.stringify(actual)}`);
  if (!pass) failures++;
}

type Opts = { spreadHome?: number; total?: number; mlHome?: number; mlAway?: number; spreadOnAwayOnly?: number };
function game(o: Opts) {
  const markets: { key: string; outcomes: { name: string; price: number; point?: number }[] }[] = [];
  if (o.mlHome !== undefined) markets.push({ key: "h2h", outcomes: [{ name: "Away", price: o.mlAway ?? 100 }, { name: "Home", price: o.mlHome }] });
  if (o.spreadHome !== undefined) markets.push({ key: "spreads", outcomes: [{ name: "Away", price: -110, point: -o.spreadHome }, { name: "Home", price: -110, point: o.spreadHome }] });
  if (o.spreadOnAwayOnly !== undefined) markets.push({ key: "spreads", outcomes: [{ name: "Away", price: -110, point: o.spreadOnAwayOnly }] });
  if (o.total !== undefined) markets.push({ key: "totals", outcomes: [{ name: "Over", price: -110, point: o.total }, { name: "Under", price: -110, point: o.total }] });
  return { id: "g", sportKey: "x", homeTeam: "Home", awayTeam: "Away", commenceTime: "2026-12-30T20:00:00Z", bookmakers: [{ key: "b", title: "B", markets }] } as never;
}
const row = (o: Opts, home: number, away: number) => ({ game: game(o), homeScore: home, awayScore: away });

expect("empty day", resultsMeter([]), { games: 0, over: 0, under: 0, favCovered: 0, dogCovered: 0, dogWon: 0, pushes: 0 });

// Home -5.5, total 140.5: home wins by 10 (covers), 150 total (over).
expect("favorite covers, over", resultsMeter([row({ spreadHome: -5.5, total: 140.5 }, 80, 70)]), { games: 1, over: 1, under: 0, favCovered: 1, dogCovered: 0, dogWon: 0, pushes: 0 });
// Home -5.5: home wins by 3 (dog covers), total under.
expect("dog covers, under", resultsMeter([row({ spreadHome: -5.5, total: 140.5 }, 66, 63)]), { games: 1, over: 0, under: 1, favCovered: 0, dogCovered: 1, dogWon: 0, pushes: 0 });
// Away favorite (home +7): home wins outright.
expect("dog wins outright", resultsMeter([row({ spreadHome: 7, total: 44 }, 24, 20)]), { games: 1, over: 0, under: 0, favCovered: 0, dogCovered: 1, dogWon: 1, pushes: 1 });
// Whole-number lines landed on: spread push and total push.
expect("spread push and total push", resultsMeter([row({ spreadHome: -3, total: 41 }, 22, 19)]), { games: 1, over: 0, under: 0, favCovered: 0, dogCovered: 0, dogWon: 0, pushes: 2 });
// NHL puck line: home -1.5 wins by 1 -> dog covers, favorite won.
expect("puck line: win by one is a dog cover", resultsMeter([row({ spreadHome: -1.5, total: 6.5, mlHome: -160, mlAway: 135 }, 3, 2)]), { games: 1, over: 0, under: 1, favCovered: 0, dogCovered: 1, dogWon: 0, pushes: 0 });
// Pick'em: no cover either way; the moneyline still names the favorite for outright wins.
expect("pick'em counts for no cover", resultsMeter([row({ spreadHome: 0, total: 50, mlHome: -115, mlAway: -105 }, 20, 27)]), { games: 1, over: 0, under: 1, favCovered: 0, dogCovered: 0, dogWon: 1, pushes: 0 });
// No lines at all: counted as a finished game only.
expect("no line: game counted, nothing else", resultsMeter([row({}, 3, 1)]), { games: 1, over: 0, under: 0, favCovered: 0, dogCovered: 0, dogWon: 0, pushes: 0 });
// Spread posted on the away side only is mirrored to the home side.
expect("away-only spread", resultsMeter([row({ spreadOnAwayOnly: -4.5 }, 10, 20)]), { games: 1, over: 0, under: 0, favCovered: 1, dogCovered: 0, dogWon: 0, pushes: 0 });
// A score that isn't a number is skipped entirely.
expect("missing score skipped", resultsMeter([row({ total: 10 }, NaN, 3)]).games, 0);

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nAll results meter tests passed");
