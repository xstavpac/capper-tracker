// Proof for player-roster-fallback.ts (the roster-based fallback for bare
// NFL player-prop lines with no team prefix), run with:
//   npx tsx src/lib/player-roster-fallback-acceptance-test.ts
//
// Same "never guess" posture as live-team-fallback-acceptance-test.ts: these
// tests lean hard on the non-resolving cases (ambiguous, unresolved,
// non-prop lines) as much as on the happy path.
//
// PART A reproduces the real rejected lines from the 2026-09 bulk-import
// investigation (patrick Mahomes/Jaylen Waddle/Travis Kelce/Courtland
// Sutton/Evan Engram - the six players; 8 of their 10 originally-rejected
// lines, since the other 2 used "Rushing Attempts", a market this app
// doesn't support yet - explicitly out of scope, see the investigation
// report) against the real KC/Denver rosters (extracted from the same
// fixtures nfl-roster-acceptance-test.ts verifies).
//
// PART B adds one real-roster case beyond the original 6 - Kenneth Walker
// III - specifically to cover ESPN's generational-suffix normalization
// (stripNameSuffix), using his real supported-market rushing-yards line (not
// his originally-reported, unsupported "Rushing Attempts" line).
//
// PART C is a constructed (not real-roster) same-name collision: two
// distinct players sharing an identical full name on two different teams -
// exercises the ambiguity mechanism itself, which a real current-NFL exact
// duplicate name isn't needed to prove.
//
// PART D (2026-09, later) is the bare-surname tier added for the "Gibbs over
// 65.5 rushing yards" investigation - a capper-typed line with no first name
// and no team at all. D1/D2 reproduce the real reported line and the
// existing full-name case side by side against the real KC/DEN/DET rosters;
// D3 is a constructed multi-candidate collision (same shape as PART C, but
// for the new surname tier) proving a second same-surname player anywhere on
// the roster keeps the line unresolved rather than guessed; D4 confirms
// resolving never requires a network call (roster here is 100% fixture
// data, same as PART A-C).
import { extractRosterPlayers } from "@/server/data/nfl-roster";
import { resolvePlayerPropAgainstRoster } from "./player-roster-fallback";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RosterPlayer } from "@/server/data/nfl-roster";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const FIX = join(__dirname, "..", "server", "data", "__fixtures__");
function loadFixture(name: string): unknown {
  return JSON.parse(readFileSync(join(FIX, name), "utf8"));
}

const kc = extractRosterPlayers("Kansas City Chiefs", loadFixture("nfl-roster-kc.json"));
const den = extractRosterPlayers("Denver Broncos", loadFixture("nfl-roster-den.json"));
const det = extractRosterPlayers("Detroit Lions", loadFixture("nfl-roster-det.json"));
const ind = extractRosterPlayers("Indianapolis Colts", loadFixture("nfl-roster-ind.json"));
const roster: RosterPlayer[] = [...kc, ...den, ...det, ...ind];

console.log("\n########## PART A: the real rejected lines (8 of 10 - supported markets only) ##########");
{
  const cases: [string, string][] = [
    ["Jaylen Waddle Over 55.5 Receiving Yards", "Denver Broncos"],
    ["Patrick Mahomes Over 13.5 Rushing Yards", "Kansas City Chiefs"],
    ["Travis Kelce Over 39.5 Receiving Yards", "Kansas City Chiefs"],
    ["Patrick Mahomes Over 225 Passing Yards", "Kansas City Chiefs"],
    ["Courtland Sutton Over 41.5 Receiving Yards", "Denver Broncos"],
    ["Evan Engram Over 22.5 Receiving Yards", "Denver Broncos"],
    ["Patrick Mahomes Under 15.5 Rushing Yards", "Kansas City Chiefs"],
    ["Jaylen Waddle Under 59.5 Receiving Yards", "Denver Broncos"],
  ];
  for (const [line, team] of cases) {
    const r = resolvePlayerPropAgainstRoster(line, roster);
    check(`'${line}' resolves NFL, ${team}, exact`, { status: r.status, sport: (r as any).sport, team: (r as any).team, via: (r as any).via }, {
      status: "resolved",
      sport: "NFL",
      team,
      via: "exact",
    });
  }
}

console.log("\n########## PART B: generational-suffix normalization (real roster, constructed line) ##########");
{
  // Kenneth Walker III's real, currently-listed team (per the KC roster
  // fixture) and a supported market (RUSH_YDS) - the original bug report's
  // own Kenneth Walker line used "Rushing Attempts", which this app doesn't
  // grade yet, so this substitutes the same real player/team on a market
  // this fallback can actually resolve, specifically to prove the "III"
  // suffix ESPN's roster carries doesn't block a capper's un-suffixed text
  // from matching.
  const r = resolvePlayerPropAgainstRoster("Kenneth Walker Over 45.5 Rushing Yards", roster);
  check("'Kenneth Walker Over 45.5 Rushing Yards' resolves NFL, Kansas City Chiefs, exact (suffix-stripped)", {
    status: r.status,
    sport: (r as any).sport,
    team: (r as any).team,
    playerName: (r as any).playerName,
    via: (r as any).via,
  }, {
    status: "resolved",
    sport: "NFL",
    team: "Kansas City Chiefs",
    playerName: "Kenneth Walker III",
    via: "exact",
  });
}

console.log("\n########## PART C: intentional same-name ambiguity - never guessed ##########");
{
  // Constructed, not from a real roster - two distinct players (different
  // externalPlayerId) sharing an identical full name across two teams. This is
  // the textbook case #4 of the roster-lookup task exists to protect
  // against: a lookup that guesses wrong on an ambiguous name reintroduces
  // the exact class of bug #83 fixed, just relocated to the new roster path
  // instead of parse-catalog.ts's team-name matching.
  const ambiguousRoster: RosterPlayer[] = [
    ...roster,
    { playerName: "Marcus Johnson", firstName: "Marcus", lastName: "Johnson", team: "Kansas City Chiefs", position: "WR", externalPlayerId: "9000001" },
    { playerName: "Marcus Johnson", firstName: "Marcus", lastName: "Johnson", team: "Denver Broncos", position: "WR", externalPlayerId: "9000002" },
  ];
  const r = resolvePlayerPropAgainstRoster("Marcus Johnson Over 45.5 Receiving Yards", ambiguousRoster);
  check("a name matching two distinct players on two different teams stays 'ambiguous', not guessed", r, {
    status: "ambiguous",
    tier: "exact",
    matches: [
      { playerName: "Marcus Johnson", team: "Kansas City Chiefs", position: "WR", externalPlayerId: "9000001" },
      { playerName: "Marcus Johnson", team: "Denver Broncos", position: "WR", externalPlayerId: "9000002" },
    ],
  });
}

console.log("\n########## PART D: bare-surname tier ('Gibbs over 65.5 rushing yards') ##########");
{
  const r1 = resolvePlayerPropAgainstRoster("Gibbs over 65.5 rushing yards", roster);
  check("D1: a bare surname with no first name and no team resolves via the roster's real, current NFL/Detroit Lions Jahmyr Gibbs", r1, {
    status: "resolved",
    sport: "NFL",
    team: "Detroit Lions",
    playerName: "Jahmyr Gibbs",
    via: "surname",
  });

  const r2 = resolvePlayerPropAgainstRoster("Jonathan Taylor over 65.5 rushing yards", roster);
  check("D2: existing full-name resolution is unaffected by the new surname tier - still resolves via 'exact'", r2, {
    status: "resolved",
    sport: "NFL",
    team: "Indianapolis Colts",
    playerName: "Jonathan Taylor",
    via: "exact",
  });

  // Constructed (not a real second NFL Gibbs) - proves the surname tier
  // never loosens into "one token is always enough": a second, distinct
  // player sharing the same surname anywhere on the roster keeps the line
  // 'ambiguous', exactly the same never-guess policy PART C already proved
  // for the full-name tiers.
  const twoGibbsRoster: RosterPlayer[] = [
    ...roster,
    { playerName: "Marcus Gibbs", firstName: "Marcus", lastName: "Gibbs", team: "Denver Broncos", position: "WR", externalPlayerId: "9000003" },
  ];
  const r3 = resolvePlayerPropAgainstRoster("Gibbs over 65.5 rushing yards", twoGibbsRoster);
  check("D3: two distinct players sharing a surname stays 'ambiguous', not guessed", r3, {
    status: "ambiguous",
    tier: "surname",
    matches: [
      { playerName: "Jahmyr Gibbs", team: "Detroit Lions", position: "RB", externalPlayerId: "4429795" },
      { playerName: "Marcus Gibbs", team: "Denver Broncos", position: "WR", externalPlayerId: "9000003" },
    ],
  });

  // Same collision as D3, but now with a COMPLETE slate on which only the
  // Lions play (the Broncos are on a bye) - the one automatic tiebreak.
  const r4 = resolvePlayerPropAgainstRoster("Gibbs over 65.5 rushing yards", twoGibbsRoster, { teams: ["Detroit Lions"], complete: true });
  check("D3b: the same collision resolves when a complete slate has exactly one candidate's team on it", r4, {
    status: "resolved",
    sport: "NFL",
    team: "Detroit Lions",
    playerName: "Jahmyr Gibbs",
    via: "surname",
  });

  // The identical slate, but not known to be complete (a feed failed or came
  // back empty): the Broncos may simply be missing from it, so it decides nothing.
  const r4b = resolvePlayerPropAgainstRoster("Gibbs over 65.5 rushing yards", twoGibbsRoster, { teams: ["Detroit Lions"], complete: false });
  check("D3c: an incomplete slate never breaks the tie", r4b.status, "ambiguous");

  // A single typed word still isn't "always enough" on its own - a
  // multi-word typed name that fails both full-name tiers is a real miss
  // (wrong spelling / not on this roster), never re-tried as a surname.
  const r5 = resolvePlayerPropAgainstRoster("Jahmyr Nobody Over 65.5 Rushing Yards", roster);
  check("D4: a two-word typed name that matches no one stays 'unresolved' - never falls back to matching just the first word as a surname", r5, {
    status: "unresolved",
  });

  // Cached-data-only: resolvePlayerPropAgainstRoster takes a plain
  // RosterPlayer[] and makes no network call of its own - confirmed by
  // making any global fetch call throw for the duration of this check, then
  // re-running the exact D1 resolution above to prove it still succeeds
  // with zero network access.
  const realFetch = globalThis.fetch;
  (globalThis as { fetch?: typeof fetch }).fetch = () => {
    throw new Error("resolvePlayerPropAgainstRoster must never make a network request");
  };
  try {
    const r6 = resolvePlayerPropAgainstRoster("Gibbs over 65.5 rushing yards", roster);
    check("D5: resolution succeeds identically with fetch disabled - matching never touches the network", r6, r1);
  } finally {
    (globalThis as { fetch?: typeof fetch }).fetch = realFetch;
  }
}

console.log("\n########## PART Z: first initial + surname, and a bare stake on the line (2026-12) ##########");
{
  // The Dec 19 skipped lines: "NFL J Allen U41.5 rush yds -110", "E. Wilson over 37.5 rushing yards 1u",
  // "Luther Burden III over 4.5 receptions 1u". Constructed roster rows, the shapes ESPN reports.
  const P = (firstName: string, lastName: string, team: string, position: string, id: string): RosterPlayer => ({
    playerName: firstName + " " + lastName, firstName, lastName, team, position, externalPlayerId: id,
  });
  const r: RosterPlayer[] = [
    P("Josh", "Allen", "Buffalo Bills", "QB", "z1"),
    P("Kyle", "Allen", "Buffalo Bills", "QB", "z2"),
    P("Emanuel", "Wilson", "Seattle Seahawks", "RB", "z3"),
    P("Joel", "Wilson", "Tennessee Titans", "TE", "z4"),
    P("Luther", "Burden III", "Chicago Bears", "WR", "z5"),
    P("Jalen", "Wilson", "Chicago Bears", "WR", "z6"),
  ];
  const team = (res: ReturnType<typeof resolvePlayerPropAgainstRoster>) =>
    res.status === "resolved" ? [res.playerName, res.via] : res.status === "ambiguous" ? [res.tier, res.matches.map((m) => m.playerName)] : res.status;
  check("'J Allen U41.5 rush yds' -> Josh Allen (initial)", team(resolvePlayerPropAgainstRoster("J Allen U41.5 rush yds", r)), ["Josh Allen", "initial"]);
  check("'J. Allen under 41.5 rushing yards' -> Josh Allen", team(resolvePlayerPropAgainstRoster("J. Allen under 41.5 rushing yards", r)), ["Josh Allen", "initial"]);
  check("'K Allen over 10.5 rushing yards' -> Kyle Allen", team(resolvePlayerPropAgainstRoster("K Allen over 10.5 rushing yards", r)), ["Kyle Allen", "initial"]);
  check("'E.Wilson over 37.5 rushing yards' -> Emanuel Wilson", team(resolvePlayerPropAgainstRoster("E.Wilson over 37.5 rushing yards", r)), ["Emanuel Wilson", "initial"]);
  check(
    "'J Wilson over 30.5 receiving yards' -> two players, asked (never guessed)",
    team(resolvePlayerPropAgainstRoster("J Wilson over 30.5 receiving yards", r)),
    ["surname", ["Joel Wilson", "Jalen Wilson"]]
  );
  check(
    "'J Wilson' settled by a complete slate when only one of them plays",
    team(resolvePlayerPropAgainstRoster("J Wilson over 30.5 receiving yards", r, { teams: ["Chicago Bears", "Buffalo Bills"], complete: true })),
    ["Jalen Wilson", "initial"]
  );
  check("'A Allen' (no Allen with that initial) stays unresolved", team(resolvePlayerPropAgainstRoster("A Allen over 10.5 rushing yards", r)), "unresolved");
  check(
    "'Luther Burden III over 4.5 receptions 1u' -> exact (the stake no longer sticks to the name)",
    team(resolvePlayerPropAgainstRoster("Luther Burden III over 4.5 receptions 1u", r)),
    ["Luther Burden III", "exact"]
  );
  check(
    "'Emanuel Wilson over 37.5 rushing yards 2 units' -> exact",
    team(resolvePlayerPropAgainstRoster("Emanuel Wilson over 37.5 rushing yards 2 units", r)),
    ["Emanuel Wilson", "exact"]
  );
}

console.log("\n########## Negative controls ##########");
{
  const r1 = resolvePlayerPropAgainstRoster("Cowboys ML", roster);
  check("a non-player-prop-shaped line (no supported market) is untouched - stays 'unresolved', never routed through roster matching", r1, {
    status: "unresolved",
  });

  const r2 = resolvePlayerPropAgainstRoster("Some Guy Nobody Heard Of Over 5.5 Receiving Yards", roster);
  check("a player-prop-shaped line whose name isn't on either roster stays 'unresolved'", r2, { status: "unresolved" });

  // A team-prefixed player-prop line (the existing, documented shape) is
  // never even routed to this fallback in the real pipeline - parseCatalog
  // already resolves it directly - but confirms this function itself
  // doesn't choke on the extra "Chiefs" token: parsePlayerProp's own
  // extraction leaves the team word in playerName (see bulk-picks.ts's
  // stripTeamNamesFromPlayerName comment), so it correctly does NOT
  // exact/fuzzy-match "chiefs travis kelce" against "Travis Kelce" and stays
  // unresolved here - exactly why the real pipeline resolves this shape
  // earlier and never reaches this fallback for it.
  const r3 = resolvePlayerPropAgainstRoster("Chiefs Travis Kelce Over 42.5 Receiving Yards", roster);
  check("a team-prefixed line isn't (mis)resolved by this fallback either - it's handled earlier in the real pipeline", r3, {
    status: "unresolved",
  });
}

console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
if (failures > 0) process.exit(1);
