// Picks Pulse card states (lib/picks-pulse.ts pulseCardState, live-pulse.tsx PicksPulseWide): which state the Live banner's
// permanent card shows, and the inputs it is chosen from (lib/live-portfolio.ts computeLivePortfolio inPlay / record).
//   loading - no data yet; empty - no picks today; live - a pick's game in progress;
//   finished - none in progress, at least one played; before - picks today, none started.
// Pure: no DOM, no database, no network.
// Run: npx tsx src/lib/picks-pulse-card-state-acceptance-test.ts
import { pulseCardState, pulseRecordPills, pulseWaitingLabel } from "@/lib/picks-pulse";
import { computeLivePortfolio, hasLiveOrSettled, type LivePortfolioRow, type ScoresBySport } from "@/lib/live-portfolio";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  const ok = a === e;
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}${ok ? "" : `  got ${a}, expected ${e}`}`);
  if (!ok) failures++;
}

console.log("\n########## pulseCardState ##########");
expect("no data (no provider): loading", pulseCardState(null), "loading");
expect("no picks today: empty", pulseCardState({ total: 0, inPlay: 0, visible: false }), "empty");
expect("a pick in progress: live", pulseCardState({ total: 3, inPlay: 1, visible: true }), "live");
expect("none in progress, some played: finished", pulseCardState({ total: 3, inPlay: 0, visible: true }), "finished");
expect("picks today, none started: before", pulseCardState({ total: 3, inPlay: 0, visible: false }), "before");

console.log("\n########## chips ##########");
expect("finished: won / lost / pending", pulseRecordPills({ won: 2, lost: 1 }, 4).map((p) => p.label), ["2 won", "1 lost", "4 pending"]);
expect("finished: zeros left out", pulseRecordPills({ won: 0, lost: 3 }, 0).map((p) => p.label), ["3 lost"]);
expect("before: N picks waiting", pulseWaitingLabel(5), "5 picks waiting");
expect("before: 1 pick waiting", pulseWaitingLabel(1), "1 pick waiting");

console.log("\n########## inPlay / record from today's rows ##########");
const NOW = new Date("2026-12-01T22:00:00Z");
const NBA = "basketball_nba";
const iso = (minutesFromNow: number) => new Date(NOW.getTime() + minutesFromNow * 60_000).toISOString();
function row(id: string, home: string, away: string, gameTimeIso: string, status = "PENDING", netUnits: number | null = null): LivePortfolioRow {
  return {
    id,
    units: 1,
    odds: -110,
    betType: "MONEYLINE",
    line: null,
    sportKey: NBA,
    homeTeam: home,
    awayTeam: away,
    gameTimeIso,
    gameNumber: null,
    status,
    netUnits,
    spec: { betType: "MONEYLINE", period: "FULL_GAME", line: null, side: "HOME", totalSide: null, nrfi: null },
  };
}
function game(id: string, home: string, away: string, status: string, hs: string, as: string, commence: string) {
  return { id, homeTeam: home, awayTeam: away, status, scores: [{ name: home, score: hs }, { name: away, score: as }], commenceTime: commence, inningHalf: null, inningOrdinal: null, innings: null, fetchedAt: NOW.toISOString() };
}
function state(rows: LivePortfolioRow[], scores: ScoresBySport) {
  const p = computeLivePortfolio(rows, scores, NOW);
  return { p, s: pulseCardState({ total: rows.length, inPlay: p.inPlay, visible: hasLiveOrSettled(rows, NOW) }) };
}

const started = iso(-60);
const live = row("live", "Los Angeles Lakers", "Boston Celtics", started);
const liveGame = game("g1", "Los Angeles Lakers", "Boston Celtics", "live", "50", "40", started);
const r1 = state([live], { [NBA]: [liveGame as never] });
expect("live game: inPlay 1, live", [r1.p.inPlay, r1.s], [1, "live"]);

// Scores not loaded yet (first poll pending): a started pick inside the live window still reads in progress, so a
// load never flashes "finished" before the first scores land.
const r2 = state([live], {});
expect("started, no feed yet: still live", [r2.p.inPlay, r2.s], [1, "live"]);

const finalGame = game("g1", "Los Angeles Lakers", "Boston Celtics", "final", "110", "100", started);
const r3 = state([live], { [NBA]: [finalGame as never] });
expect("final, not graded: not in play, counted won (provisional), finished", [r3.p.inPlay, r3.p.record, r3.s], [0, { won: 1, lost: 0 }, "finished"]);

const postponed = game("g1", "Los Angeles Lakers", "Boston Celtics", "postponed", "", "", started);
expect("postponed game: not in play", state([live], { [NBA]: [postponed as never] }).p.inPlay, 0);

const gradedW = row("w", "Denver Nuggets", "Utah Jazz", iso(-600), "WIN", 0.91);
const gradedL = row("l", "Miami Heat", "Orlando Magic", iso(-600), "LOSS", -1);
const upcoming = row("u", "Chicago Bulls", "Detroit Pistons", iso(120));
const r4 = state([gradedW, gradedL, upcoming], {});
expect("two graded + one upcoming: record, pending, finished", [r4.p.record, r4.p.counts.pending, r4.s], [{ won: 1, lost: 1 }, 1, "finished"]);

const r5 = state([upcoming, row("u2", "Phoenix Suns", "Dallas Mavericks", iso(30))], {});
expect("all upcoming: before", r5.s, "before");

// Past the live window (8 h) and still ungraded: played, not in progress.
const r6 = state([row("old", "Portland Trail Blazers", "Sacramento Kings", iso(-9 * 60))], {});
expect("started 9 h ago, ungraded, no feed: finished", [r6.p.inPlay, r6.s], [0, "finished"]);

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
process.exit(0);
