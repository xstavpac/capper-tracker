// The Live tab's results meter box (results-meter.tsx), rendered to static markup.
// Run with: npx tsx src/components/live/results-meter-acceptance-test.ts
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ResultsMeter } from "./results-meter";

(globalThis as unknown as { React: typeof React }).React = React;

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}\n   expected ${JSON.stringify(expected)}\n   actual   ${JSON.stringify(actual)}`);
  if (!pass) failures++;
}
const h = React.createElement;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const game = (spreadHome: number, total: number) =>
  ({
    id: "g",
    homeTeam: "Duke Blue Devils",
    awayTeam: "Wake Forest Demon Deacons",
    commenceTime: "2026-12-30T20:00:00Z",
    bookmakers: [
      {
        key: "b",
        title: "B",
        markets: [
          { key: "spreads", outcomes: [{ name: "Duke Blue Devils", price: -110, point: spreadHome }, { name: "Wake Forest Demon Deacons", price: -110, point: -spreadHome }] },
          { key: "totals", outcomes: [{ name: "Over", price: -110, point: total }] },
        ],
      },
    ],
  }) as never;
const score = (home: string, away: string) =>
  ({ status: "final", scores: [{ name: "Wake Forest Demon Deacons", score: away }, { name: "Duke Blue Devils", score: home }] }) as never;

{
  const t = text(renderToStaticMarkup(h(ResultsMeter, { finals: [], activeSport: "basketball_ncaab" })));
  expect("no finals yet: still shown, reads 0", t.startsWith("0 Completed games today"), true);
  expect("no finals yet: both rows and the footer at 0", t, "0 Completed games today 0 Over Under 0 0 Fav covered Dog 0 covered Underdogs won outright 0 Pushes 0");
}

{
  const html = renderToStaticMarkup(
    h(ResultsMeter, {
      activeSport: "basketball_ncaab",
      finals: [
        { game: game(-6.5, 150.5), score: score("80", "70") }, // fav covers, under
        { game: game(-6.5, 140.5), score: score("70", "72") }, // dog covers and wins, over
      ],
    })
  );
  const t = text(html);
  expect("two finals counted", t.startsWith("2 Completed games today"), true);
  expect("over/under row", t.includes("1 Over Under 1"), true);
  expect("cover row", t.includes("1 Fav covered Dog 1 covered"), true);
  expect("footer", t.includes("Underdogs won outright 1 Pushes 0"), true);
  expect("bars carry a readable label", html.includes('aria-label="1 over, 1 under"'), true);
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nAll results meter render tests passed");
