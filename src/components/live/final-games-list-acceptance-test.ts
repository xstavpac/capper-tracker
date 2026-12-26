// The Live tab's Finals chip and list (final-games-list.tsx), rendered to static markup.
// Run with: npx tsx src/components/live/final-games-list-acceptance-test.ts
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FinalGamesList, FinalsToggle } from "./final-games-list";

// tsx compiles JSX to React.createElement, so the components need React in scope.
(globalThis as unknown as { React: typeof React }).React = React;

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}\n   expected ${JSON.stringify(expected)}\n   actual   ${JSON.stringify(actual)}`);
  if (!pass) failures++;
}
const h = React.createElement;

const game = (id: string, away: string, home: string) =>
  ({ id, awayTeam: away, homeTeam: home, commenceTime: "2026-12-26T20:30:00Z", bookmakers: [] }) as never;
const score = (away: string, as: string, home: string, hs: string) =>
  ({ status: "final", scores: [{ name: away, score: as }, { name: home, score: hs }] }) as never;
const pick = (status: string, units = 1, odds = -110) => ({ status, units, odds }) as never;

{
  const closed = renderToStaticMarkup(h(FinalsToggle, { count: 2, open: false, onToggle: () => {} }));
  const open = renderToStaticMarkup(h(FinalsToggle, { count: 2, open: true, onToggle: () => {} }));
  expect("closed chip shows the count", closed.includes(">Finals<") && closed.includes(">2<"), true);
  expect("closed chip is collapsed", closed.includes('aria-expanded="false"'), true);
  expect("open chip reads Hide finals", open.includes("Hide finals") && open.includes('aria-expanded="true"'), true);
}

{
  const html = renderToStaticMarkup(
    h(FinalGamesList, {
      activeSport: "americanfootball_ncaaf",
      finals: [
        { game: game("g1", "Illinois Fighting Illini", "North Carolina Tar Heels"), gameIndex: 0, score: score("Illinois Fighting Illini", "34", "North Carolina Tar Heels", "14") },
        { game: game("g2", "Marshall Thundering Herd", "Central Michigan Chippewas"), gameIndex: 1, score: score("Marshall Thundering Herd", "17", "Central Michigan Chippewas", "24") },
      ],
      matchedPicksByGame: [[pick("WIN", 1, 100), pick("WIN", 1, 100), pick("LOSS"), pick("PENDING")], []],
    })
  );
  expect("both games listed", html.includes("Illinois Fighting Illini") && html.includes("Central Michigan Chippewas"), true);
  expect("away winner bold", /font-bold[^"]*">Illinois Fighting Illini/.test(html), true);
  expect("home loser greyed", /text-\[#8A93A6\][^"]*">North Carolina Tar Heels/.test(html), true);
  expect("home winner bold", /font-bold[^"]*">Central Michigan Chippewas/.test(html), true);
  expect("game record and units", html.includes(">2-1<") && html.includes(">+1.0u<"), true);
  expect("pending count", html.includes("1 pending"), true);
  expect("pick count on the row", html.includes("4 picks"), true);
  expect("combined record on the top line", html.includes("2-1 · +1.0u"), true);
  expect("a game with no picks gets no record column", (html.match(/border-l/g) ?? []).length, 1);
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll final-games-list checks passed.");
