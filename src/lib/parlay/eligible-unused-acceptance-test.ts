// Proof for My Parlays' Eligible picks unused (eligible-unused.ts) and the generator's qualifiedPicks it reads:
// the gate, the price floor and the record are the generator's own (a build's legs are always among them), and the
// list keeps today's pending picks not yet started whose exposure key is on no open parlay. Also the gate clamp.
// Pure - no DB. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/parlay/eligible-unused-acceptance-test.ts
import { buildGeneratedParlay, eligiblePicks, qualifiedPicks, type GeneratorSettings, type GeneratorSnapshot } from "@/lib/parlay/generator";
import { eligibleUnused } from "@/lib/parlay/eligible-unused";
import { clampMinWinPct, GATE_DEFAULT, GATE_MAX, GATE_MIN } from "@/lib/parlay/gate";
import type { GeneratorPick } from "@/lib/parlay/auto-generate";
import type { CapperLeagueRecords } from "@/server/data/picks";
import type { Ticket, TicketLeg } from "@/lib/parlay/my-parlays";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : ` -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`);
  if (!pass) failures++;
}

// Noon Eastern. TONIGHT and STARTED are today (Eastern); TOMORROW isn't.
const NOW = new Date("2099-06-01T16:00:00.000Z");
const TONIGHT = "2099-06-01T23:00:00.000Z";
const STARTED = "2099-06-01T15:30:00.000Z";
const TOMORROW = "2099-06-02T23:00:00.000Z";
const GAMES: { home: string; away: string; time: string }[] = [
  { home: "Boston Celtics", away: "New York Knicks", time: TONIGHT },
  { home: "Denver Nuggets", away: "Utah Jazz", time: TONIGHT },
  { home: "Miami Heat", away: "Orlando Magic", time: STARTED },
  { home: "Phoenix Suns", away: "Dallas Mavericks", time: TOMORROW },
];
const col = (w: number, l: number) => ({ wins: w, losses: l, pushes: 0, winPct: (w / (w + l)) * 100, count: w + l });
const leagueRecords: CapperLeagueRecords = { records: {}, streaks: {}, last20: {} };

type Kind = "HOME_ML" | "AWAY_ML" | "OVER";
function mk(id: string, g: number, kind: Kind, wins: number, losses: number, odds = -110): GeneratorPick {
  const { home, away, time } = GAMES[g];
  const category = kind === "HOME_ML" ? "FAV_ML" : kind === "AWAY_ML" ? "DOG_ML" : kind;
  leagueRecords.records[`cap-${id}|NBA|${category}`] = { category, label: category, overall: col(wins, losses), league: col(wins, losses) };
  const detail = kind === "HOME_ML" ? home + " ML" : kind === "AWAY_ML" ? away + " ML" : "Over 220.5";
  return {
    pickId: id, capperId: "cap-" + id, capperName: "Capper " + id, capperColorTag: null, capperIsFavorite: false, category, leagueName: "NBA",
    gameId: "G" + g, gameLabel: away + " @ " + home, betDetail: detail, rawBetDetail: detail, odds, oddsSource: "MARKET", units: 1, status: "PENDING",
    betType: kind === "OVER" ? "TOTAL" : "MONEYLINE", period: "FULL_GAME", line: kind === "OVER" ? 220.5 : null,
    homeTeam: home, awayTeam: away, gameTime: time, teamGroup: kind === "AWAY_ML" ? "AWAY" : "HOME", teamLabel: "", teamColor: null,
    datePosted: "2099-05-31T00:00:00.000Z", propMarket: null,
  } as GeneratorPick;
}

const PICKS: GeneratorPick[] = [
  mk("g0-home", 0, "HOME_ML", 30, 10), // 75%: clears
  mk("g0-over", 0, "OVER", 26, 14), // 65%: clears, but an open parlay holds Over 221.5 on this game
  mk("g0-fav300", 0, "AWAY_ML", 40, 5, -300), // strong but under the -250 price floor: never a generated leg
  mk("g1-home", 1, "HOME_ML", 25, 15), // 62.5%: clears at 55, not at 70
  mk("g1-weak", 1, "AWAY_ML", 8, 12), // 40%: never clears 55
  mk("g2-started", 2, "HOME_ML", 30, 10), // started: out
  mk("g3-tomorrow", 3, "HOME_ML", 30, 10), // tomorrow: out
];
const snapshot: GeneratorSnapshot = {
  builtAt: NOW.toISOString(),
  games: GAMES.map((g, i) => ({ gameId: "G" + i, gameLabel: g.away + " @ " + g.home, gameTime: g.time, leagueName: "NBA", picks: PICKS.filter((p) => p.gameId === "G" + i) })),
  slipPicks: [],
  targets: [],
  leagueRecords,
  categoryRecords: {},
  propMarketRecords: {},
};
const ids = (xs: { pick: { pickId: string } }[]) => xs.map((x) => x.pick.pickId).sort();

// ---- qualifiedPicks: the generator's own qualification ------------------------------------
const q55 = qualifiedPicks(snapshot, 55, NOW);
check("at 55%: the clearing picks, live games off (the started game is out), price floor applied", ids(q55), ["g0-home", "g0-over", "g1-home", "g3-tomorrow"]);
check("at 65%: only the 30-10 records (69% combined after shrinkage)", ids(qualifiedPicks(snapshot, 65, NOW)), ["g0-home", "g3-tomorrow"]);
check("best first (combined win %)", q55.map((q) => q.combinedWinPct >= q55[q55.length - 1].combinedWinPct), [true, true, true, true]);
const settings: GeneratorSettings = { legCount: 3, maxLegsPerGame: 1, include: "ALL", mix: null, fillFrom: "BEST_AVAILABLE", minWinPct: 55, includeLive: false };
const built = buildGeneratedParlay(snapshot, settings, null, NOW);
check("every leg a build takes at the same gate is a qualified pick", built.legs.every((l) => q55.some((q) => q.pick.pickId === l.pick.pickId)), true);

// ---- eligibleUnused --------------------------------------------------------------------------
const leg = (over: Partial<TicketLeg>): TicketLeg => ({
  id: "l1", legIndex: 0, pickId: "other", eventId: "G0", betKey: "", leagueName: "NBA", homeTeam: "Boston Celtics", awayTeam: "New York Knicks", gameTime: TONIGHT,
  betType: "TOTAL", period: "FULL_GAME", betDetail: "Over 221.5", line: 221.5, odds: -110, lineAdjusted: false, pickedSide: null, playerName: null, propMarket: null, ...over,
});
const open: Ticket[] = [{ id: "t1", number: 1, sentAt: NOW.toISOString(), mode: "STANDARD", legs: [leg({})] }];
const r = eligibleUnused(q55, open, 55, NOW);
check("today, not started, on no open parlay (Over 220.5 is on #1 at 221.5: same exposure key)", r.items.map((i) => i.pickId), ["g0-home", "g1-home"]);
check("count", [r.count, r.minWinPct], [2, 55]);
check("an item: pick, game, capper, the generator's record line", r.items[0] && [r.items[0].label, r.items[0].gameLabel, r.items[0].capperName, r.items[0].recordLine], ["Boston Celtics ML", "New York Knicks @ Boston Celtics", "Capper g0-home", "75% (30–10) · Favorite moneyline · NBA 30–10"]);
check("no open parlays: the Over is eligible again", eligibleUnused(q55, [], 55, NOW).items.map((i) => i.pickId), ["g0-home", "g0-over", "g1-home"]);
const graded = q55.map((q) => (q.pick.pickId === "g1-home" ? { ...q, pick: { ...q.pick, status: "WIN" } as GeneratorPick } : q));
check("a graded pick is out", eligibleUnused(graded, [], 55, NOW).items.map((i) => i.pickId), ["g0-home", "g0-over"]);

// ---- eligiblePicks: the Parlay Summary's "Eligible picks" under the card's current settings ----------
const eids = (ps: GeneratorPick[]) => ps.map((p) => p.pickId).sort();
check("eligible at 55%: today's clearing picks, the started game included (live games off), tomorrow out, price floor applied", eids(eligiblePicks(snapshot, settings, NOW)), ["g0-home", "g0-over", "g1-home", "g2-started"]);
check("eligible follows the Minimum capper win rate (65%)", eids(eligiblePicks(snapshot, { ...settings, minWinPct: 65 }, NOW)), ["g0-home", "g2-started"]);
check("eligible follows Bet Types (moneylines only: the Over is out)", eids(eligiblePicks(snapshot, { ...settings, include: ["MONEYLINE"] }, NOW)), ["g0-home", "g1-home", "g2-started"]);
check("eligible ignores the Favorites star (a build-time filter)", eids(eligiblePicks(snapshot, { ...settings, favoritesOnly: true }, NOW)), ["g0-home", "g0-over", "g1-home", "g2-started"]);
const overSnap: GeneratorSnapshot = { ...snapshot, games: snapshot.games.map((g) => (g.gameId === "G2" ? { ...g, gameStatus: "final" as const } : g)) };
check("a game that is over is not counted", eids(eligiblePicks(overSnap, settings, NOW)).includes("g2-started"), false);

// ---- the gate from the client, clamped ---------------------------------------------------------
check("clamp: in range kept, out of range clamped, not a number is the default", [clampMinWinPct(60), clampMinWinPct(120), clampMinWinPct(-5), clampMinWinPct(55.4), clampMinWinPct("60"), clampMinWinPct(NaN)], [60, GATE_MAX, GATE_MIN, 55, GATE_DEFAULT, GATE_DEFAULT]);

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
