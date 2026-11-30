// matchFeedGame (lib/pick-display.ts): a pick's live-score game, matched the way
// grading matches a final score (either orientation, sport-scoped team aliases,
// never nickname alone, nearest start, doubleheader legs), and the module stays
// importable from client components.
// Pure; no network, no database.
// Run: npx tsx src/lib/feed-game-match-acceptance-test.ts
// Exits non-zero if any assertion fails.
import { join } from "node:path";
import { buildSync } from "esbuild";
import { matchFeedGame } from "@/lib/pick-display";
import { matchGameResult, MAX_GAME_TIME_DRIFT_MS } from "@/server/data/grading";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

type Feed = { id: string; homeTeam: string; awayTeam: string; commenceTime: string; gameNumber?: number | null };
const feed = (id: string, awayTeam: string, homeTeam: string, commenceTime: string, gameNumber?: number): Feed => ({
  id,
  homeTeam,
  awayTeam,
  commenceTime,
  ...(gameNumber ? { gameNumber } : {}),
});
const pick = (awayTeam: string, homeTeam: string, at: string, gameNumber: number | null = null) => ({
  homeTeam,
  awayTeam,
  gameTime: new Date(at),
  gameNumber,
});

// What the live matcher returns, and what grading returns for the same rows.
function both(games: Feed[], p: ReturnType<typeof pick>, sportKey: string) {
  const live = matchFeedGame(games, p, MAX_GAME_TIME_DRIFT_MS, sportKey);
  const graded = matchGameResult(
    games.map((g) => ({ ...g, gameDate: new Date(g.commenceTime), homeScore: 1, awayScore: 2 })),
    { ...p, betDetail: null },
    sportKey
  );
  return { live: live ? [live.game.id, live.orientation] : null, graded: graded?.game.id ?? null };
}
function agree(label: string, games: Feed[], p: ReturnType<typeof pick>, sportKey: string, expected: [string, "same" | "reversed"] | null) {
  const r = both(games, p, sportKey);
  check(label, r.live, expected);
  check(label + " - grading picks the same game", r.graded, expected?.[0] ?? null);
}

const T = "2026-11-19T23:00:00Z";

// ---- normal ----
agree("exact names, same orientation", [feed("a", "Boston Celtics", "Miami Heat", T)], pick("Boston Celtics", "Miami Heat", T), "basketball_nba", ["a", "same"]);

// ---- reversed (neutral site) ----
agree("feed lists the teams the other way round", [feed("a", "Auburn Tigers", "Notre Dame Fighting Irish", T)], pick("Notre Dame Fighting Irish", "Auburn Tigers", T), "basketball_ncaab", ["a", "reversed"]);

// ---- alias / spelling ----
agree("league alias (LA Clippers)", [feed("a", "Philadelphia 76ers", "LA Clippers", T)], pick("Philadelphia 76ers", "Los Angeles Clippers", T), "basketball_nba", ["a", "same"]);
agree("accents and periods (NHL)", [feed("a", "St. Louis Blues", "Montréal Canadiens", T)], pick("St Louis Blues", "Montreal Canadiens", T), "icehockey_nhl", ["a", "same"]);
agree("NCAAB State / St", [feed("a", "Cleveland State Vikings", "Duke Blue Devils", T)], pick("Cleveland St Vikings", "Duke Blue Devils", T), "basketball_ncaab", ["a", "same"]);
agree("alias and reversed together (NCAAF)", [feed("a", "Troy Trojans", "App State Mountaineers", T)], pick("Appalachian State Mountaineers", "Troy Trojans", T), "americanfootball_ncaaf", ["a", "reversed"]);
check("an alias applies only within its league", matchFeedGame([feed("a", "Philadelphia 76ers", "LA Clippers", T)], pick("Philadelphia 76ers", "Los Angeles Clippers", T), MAX_GAME_TIME_DRIFT_MS, "americanfootball_nfl"), null);

// ---- no false match across different games on the same day ----
const collide = [feed("other", "Jackson State Tigers", "Mississippi State Bulldogs", T)];
agree("shared nicknames, different teams -> no match", collide, pick("Louisiana Tech Bulldogs", "LSU Tigers", T), "americanfootball_ncaaf", null);
agree("one shared team is not enough", [feed("a", "Boston Celtics", "Orlando Magic", T)], pick("Boston Celtics", "Miami Heat", T), "basketball_nba", null);
agree("Michigan is not Michigan State", [feed("a", "Duke Blue Devils", "Michigan State Spartans", T)], pick("Duke Blue Devils", "Michigan Wolverines", T), "basketball_ncaab", null);
agree(
  "the right one of a day's slate",
  [feed("x", "Boston Celtics", "Orlando Magic", T), feed("a", "New York Knicks", "Miami Heat", T), feed("y", "Chicago Bulls", "Atlanta Hawks", T)],
  pick("New York Knicks", "Miami Heat", T),
  "basketball_nba",
  ["a", "same"]
);

// ---- series: time and orientation ----
const series = [feed("yesterday", "New York Yankees", "Boston Red Sox", "2026-09-28T23:00:00Z"), feed("today", "New York Yankees", "Boston Red Sox", "2026-09-29T23:05:00Z")];
agree("nearest day of a series", series, pick("New York Yankees", "Boston Red Sox", "2026-09-29T23:00:00Z"), "baseball_mlb", ["today", "same"]);
agree("a day outside the drift -> no match", [series[0]], pick("New York Yankees", "Boston Red Sox", "2026-09-29T23:00:00Z"), "baseball_mlb", null);
agree(
  "same orientation is preferred over a nearer reversed row",
  [feed("flip", "Boston Red Sox", "New York Yankees", "2026-09-29T23:00:00Z"), feed("same", "New York Yankees", "Boston Red Sox", "2026-09-29T20:00:00Z")],
  pick("New York Yankees", "Boston Red Sox", "2026-09-29T23:00:00Z"),
  "baseball_mlb",
  ["same", "same"]
);

// ---- doubleheaders ----
const dh = [
  feed("g1", "New York Yankees", "Boston Red Sox", "2026-09-29T17:05:00Z", 1),
  feed("g2", "New York Yankees", "Boston Red Sox", "2026-09-29T17:35:00Z", 2),
];
agree("leg 1 pick takes leg 1 though leg 2 is nearer", dh, pick("New York Yankees", "Boston Red Sox", "2026-09-29T17:30:00Z", 1), "baseball_mlb", ["g1", "same"]);
agree("leg 2 pick takes leg 2", dh, pick("New York Yankees", "Boston Red Sox", "2026-09-29T17:05:00Z", 2), "baseball_mlb", ["g2", "same"]);
agree("leg not on the feed -> no match, never the other leg", [dh[0]], pick("New York Yankees", "Boston Red Sox", "2026-09-29T17:35:00Z", 2), "baseball_mlb", null);
agree("no gameNumber on the pick -> nearest start", dh, pick("New York Yankees", "Boston Red Sox", "2026-09-29T17:34:00Z"), "baseball_mlb", ["g2", "same"]);

check("empty feed -> null", matchFeedGame([], pick("A", "B", T), MAX_GAME_TIME_DRIFT_MS, "basketball_nba"), null);

// ---- client safety ----
const built = buildSync({
  entryPoints: [join(__dirname, "pick-display.ts")],
  bundle: true,
  platform: "browser",
  format: "esm",
  write: false,
  metafile: true,
  logLevel: "silent",
});
const inputs = Object.keys(built.metafile.inputs).map((p) => p.replace(/\\/g, "/"));
check(
  "pick-display's browser bundle pulls in no server module, prisma or the import parser",
  inputs.filter((p) => /src\/server\/|prisma|parse-catalog/.test(p)),
  []
);

if (failures > 0) {
  console.log(`\n${failures} assertion(s) failed`);
  process.exit(1);
}
console.log("\nAll feed match checks passed");
process.exit(0);
