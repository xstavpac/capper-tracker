// Today's memory (selection.ts TODAY_USE_PENALTY_POINTS): Generate starts with the strongest parlay and, as the user
// SENDS parlays through the day, works through every eligible pick - no mode to choose. Checks:
//   1. No sent parlays: Generate and Regenerate are unchanged from before this change (same seed, same legs - the
//      expected legs below were captured from the code before it, drawing at Best).
//   2. A leg on N sent parlays draws at score - 3N; the gate still reads the real score (a 56% pick on 3 parlays is
//      still eligible at a 55% gate; a 54% pick never is), and the score a leg shows stays the real one.
//   3. Frozen-fixture simulation shaped on the Dec 23 2026 slate (15 games, 44 picks, 40 bets, one leg per game):
//      Generate, send, repeat. Every eligible bet is used within ceil(eligible bets / legs) + 10 parlays, and the
//      top 10 bets by score have more average uses than the bottom 10.
//   4. Slip picks (Your picks only, Combined's manual half), Hedge and Contrarian are unaffected.
//   5. Request validation: bad usage maps are dropped without failing the build.
//   6. The mode toggle no longer renders; the primary button reads Generate parlay, then Regenerate.
// Pure - no DB. Run with:  npx tsx src/lib/parlay/today-memory-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createGeneratorSession, type GenerateCall } from "@/lib/parlay/generator-session";
import { buildGeneratedParlay, eligiblePicks, generateVariation, type GeneratedParlay, type GeneratorSettings, type GeneratorSnapshot } from "@/lib/parlay/generator";
import type { GeneratorGame, GeneratorPick } from "@/lib/parlay/auto-generate";
import type { CategoryBreakdownItem, PickCategoryKey } from "@/server/data/stats";
import type { CapperLeagueRecords } from "@/server/data/picks";
import { makePool, NOW, POOLS, settingsFor } from "@/lib/parlay/__fixtures__/variety-pools";
import {
  MAX_USAGE_COUNT,
  MAX_USAGE_ENTRIES,
  NO_USAGE,
  orderCandidates,
  parseTodayUsage,
  seededRng,
  TODAY_USE_PENALTY_POINTS,
  type SelectionCandidate,
  type TodayUsage,
} from "@/lib/parlay/selection";
import { betKeyOfBet, boardBet, exposureKeyOf } from "@/lib/parlay/exposure";
import { eligibleUse, todayParlays, todayUsageOf } from "@/lib/parlay/exposure-ui";
import type { Ticket, TicketLeg } from "@/lib/parlay/my-parlays";
import { GENERATE_LABEL, generatorPrimaryLabel, REGENERATE_LABEL } from "@/lib/parlay/generator-buttons";
import { sanitizeClientTrace } from "@/lib/parlay/run-trace-validate";
import type { RunTrace } from "@/lib/parlay/run-trace";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const INPUTS = { leagues: ["MLB"], slipPickIds: [] as string[], targets: [] as { gameId: string; leagueName: string }[] };
const ids = (p: GeneratedParlay) => p.legs.map((l) => l.pick.pickId);
const keyOf = (p: GeneratorPick) => exposureKeyOf(betKeyOfBet(boardBet(p)));
// A fake server: the same engine on the same snapshot, today's memory included - what generateParlayAction does.
const serverOf = (snap: GeneratorSnapshot): GenerateCall => async (req) => {
  const s: GeneratorSnapshot = { ...snap, slipPicks: req.slipPickIds.map((id) => snap.games.flatMap((g) => g.picks).find((p) => p.pickId === id)!) };
  return { snapshot: s, parlay: buildGeneratedParlay(s, req.settings, req.draw ? generateVariation(req.draw, parseTodayUsage(req.usage)) : null, NOW) };
};

// "Sending" a parlay: a My Parlays ticket with its legs, as Open FanDuel saves it.
let legId = 0;
function ticketOf(p: GeneratedParlay, n: number): Ticket {
  const legs: TicketLeg[] = p.legs.map((l, i) => ({
    id: "l" + ++legId, legIndex: i, pickId: l.pick.pickId, eventId: l.pick.gameId, betKey: "", leagueName: l.pick.leagueName, homeTeam: l.pick.homeTeam,
    awayTeam: l.pick.awayTeam, gameTime: l.pick.gameTime, betType: l.pick.betType, period: l.pick.period, betDetail: l.pick.rawBetDetail ?? l.pick.betDetail,
    line: l.pick.line, odds: -110, lineAdjusted: false, pickedSide: null, playerName: null, propMarket: null,
  }));
  return { id: "t" + n, number: n, sentAt: NOW.toISOString(), mode: "STANDARD", legs };
}
const usageFrom = (tickets: Ticket[]): TodayUsage => todayUsageOf(todayParlays(tickets, tickets, NOW));

// ============================================================================
// 1. No sent parlays: unchanged
// ============================================================================
// Captured from the code before today's memory (session drawing at Best): per pool, 3 x (Generate + 3 Regenerates).
const BEFORE: Record<string, string[][]> = {"b 17g/14L":[["g0-HML","g10-HML","g11-HML","g12-ASP","g14-HML","g15-HML","g16-AML","g3-HML","g4-O85","g5-AML","g6-ASP","g7-AML","g8-HML","g9-HML"],["g0-HML","g1-AML","g10-HML","g11-HML","g12-ASP","g14-HML","g15-HML","g16-AML","g2-HML","g4-O85","g5-AML","g6-ASP","g8-HML","g9-HML"],["g0-HML","g11-HML","g13-AML","g14-HML","g15-HML","g16-AML","g2-AML","g3-HML","g4-O85","g5-AML","g6-AML","g7-AML","g8-HML","g9-O85"],["g0-HML","g1-AML","g10-AML","g11-HML","g12-HML","g15-HML","g16-AML","g2-ASP","g4-O85","g5-HML","g6-ASP","g7-HML","g8-HML","g9-HML"],["g0-HML","g10-HML","g11-HML","g12-HML","g13-AML","g14-HML","g15-HML","g16-AML","g3-HML","g4-O85","g5-AML","g6-ASP","g8-HML","g9-HML"],["g0-HML","g1-HML","g10-HML","g11-HML","g14-HML","g15-HML","g16-AML","g2-AML","g4-O85","g5-AML","g6-ASP","g7-AML","g8-HML","g9-HML"],["g0-HML","g1-AML","g11-HML","g12-ASP","g14-HML","g15-ASP","g16-AML","g3-HML","g4-O85","g5-ASP","g6-ASP","g7-AML","g8-HML","g9-HML"],["g0-HML","g10-AML","g11-HML","g12-AML","g14-HML","g15-HML","g16-AML","g2-ASP","g4-O85","g5-AML","g6-HML","g7-HML","g8-HML","g9-HML"],["g0-HML","g10-HML","g11-HML","g12-ASP","g13-AML","g14-HML","g15-HML","g16-AML","g3-HML","g4-O85","g5-AML","g6-ASP","g8-HML","g9-HML"],["g0-HML","g10-HML","g11-HML","g12-ASP","g14-HML","g15-HML","g16-AML","g3-HML","g4-O85","g5-AML","g6-ASP","g7-AML","g8-HML","g9-AML"],["g0-HML","g1-AML","g11-HML","g12-HML","g14-HML","g15-HML","g16-AML","g2-AML","g4-O85","g5-AML","g6-ASP","g7-HML","g8-HML","g9-HML"],["g0-HML","g10-HML","g11-HML","g13-HML","g14-HML","g15-HML","g16-AML","g2-HML","g4-O85","g5-ASP","g6-ASP","g7-HML","g8-HML","g9-HML"]],"e 16g/8L":[["g10-HML","g2-AML","g4-HML","g5-HML","g6-HML","g7-HML","g8-HML","g9-HML"],["g0-HML","g10-HML","g2-AML","g4-ASP","g5-HML","g6-AML","g7-HML","g8-HML"],["g1-ASP","g15-AML","g3-HML","g4-HML","g5-HML","g6-HML","g7-HML","g8-HML"],["g10-HML","g12-HML","g3-HML","g4-ASP","g5-HML","g6-HML","g8-HML","g9-HML"],["g0-HML","g2-AML","g3-HML","g4-HML","g5-HML","g6-HML","g7-HML","g8-HML"],["g0-HML","g10-HML","g2-AML","g4-ASP","g5-HML","g6-HML","g7-HML","g8-HML"],["g1-ASP","g10-HML","g12-HML","g4-HML","g5-HML","g6-HML","g7-HML","g8-HML"],["g0-HML","g15-AML","g4-HML","g5-HML","g6-HML","g7-HML","g8-HML","g9-HML"],["g0-HML","g10-HML","g2-AML","g4-HML","g5-HML","g6-HML","g7-HML","g8-HML"],["g10-HML","g12-HML","g3-HML","g4-ASP","g5-HML","g6-HML","g7-HML","g8-HML"],["g0-HML","g14-HML","g2-AML","g4-HML","g5-HML","g6-HML","g7-HML","g8-HML"],["g10-HML","g3-HML","g4-ASP","g5-HML","g6-HML","g7-HML","g8-HML","g9-HML"]]};

async function unchanged() {
  for (const pi of [1, 4]) {
    const spec = POOLS[pi];
    const snap = makePool(spec);
    const settings = settingsFor(spec);
    for (const variant of ["no usage getter", "an empty usage map"] as const) {
      const s = createGeneratorSession({ generate: serverOf(snap), now: () => NOW, firstSeed: 4242 + pi, ...(variant === "an empty usage map" ? { usage: () => ({}) } : {}) });
      const seq: string[][] = [];
      for (let k = 0; k < 3; k++) {
        const g = await s.generate(INPUTS, settings, { reseed: true });
        if ("error" in g) throw new Error(g.error);
        seq.push(ids(g.parlay));
        for (let i = 0; i < 3; i++) {
          const r = await s.regenerate(INPUTS, settings);
          if ("error" in r) throw new Error(r.error);
          seq.push(ids(r.parlay));
        }
      }
      check(`(${spec.name}) ${variant}: every Generate and Regenerate has the legs it had before`, seq, BEFORE[spec.name]);
    }
    // The engine: an empty map is no map, for the rank order and a draw alike.
    const v0 = buildGeneratedParlay(snap, settings, generateVariation({ seed: 77, mode: "BEST" }), NOW);
    const v1 = buildGeneratedParlay(snap, settings, generateVariation({ seed: 77, mode: "BEST" }, {}), NOW);
    check(`(${spec.name}) engine: an empty usage map builds the same parlay`, JSON.stringify(v1), JSON.stringify(v0));
  }
  const cands: SelectionCandidate<null>[] = [60, 58, 58, 55].map((score, i) => ({ item: null, id: "c" + i, betKey: "b" + i, gameId: "g" + i, score, usageKey: "k" + i }));
  const strip = (r: ReturnType<typeof orderCandidates<null>>) => r.map((x) => [x.id, x.rank, x.weight]);
  check("orderCandidates: no usage = empty usage (rank order)", strip(orderCandidates(cands, null, {})), strip(orderCandidates(cands, null)));
  check(
    "orderCandidates: no usage = empty usage (a draw)",
    strip(orderCandidates(cands, { rng: seededRng(5), beta: 1 }, {})),
    strip(orderCandidates(cands, { rng: seededRng(5), beta: 1 }))
  );
}

// ============================================================================
// 2. score - 3N, and the gate reads the real score
// ============================================================================
// A small pool with explicit combined win %s: one game holds a 56% and a 54% pick, three others one 65% pick each.
type Kind = "HML" | "AML" | "ASP" | "O85" | "U85" | "O95" | "HTT" | "ATT";
const KINDS: Kind[] = ["HML", "AML", "ASP", "O85", "U85", "O95", "HTT", "ATT"];
const KIND_OF: Record<Kind, { betType: string; category: PickCategoryKey; line: number | null; detail: (g: number) => string; away: boolean }> = {
  HML: { betType: "MONEYLINE", category: "FAV_ML" as PickCategoryKey, line: null, detail: (g) => `Home${g} ML`, away: false },
  AML: { betType: "MONEYLINE", category: "DOG_ML" as PickCategoryKey, line: null, detail: (g) => `Away${g} ML`, away: true },
  ASP: { betType: "SPREAD", category: "SPREAD_PLUS" as PickCategoryKey, line: 1.5, detail: (g) => `Away${g} +1.5`, away: true },
  O85: { betType: "TOTAL", category: "OVER" as PickCategoryKey, line: 8.5, detail: () => "Over 8.5", away: false },
  U85: { betType: "TOTAL", category: "UNDER" as PickCategoryKey, line: 8.5, detail: () => "Under 8.5", away: false },
  O95: { betType: "TOTAL", category: "OVER" as PickCategoryKey, line: 9.5, detail: () => "Over 9.5", away: false },
  HTT: { betType: "TEAM_TOTAL", category: "TEAM_TOTAL" as PickCategoryKey, line: 4.5, detail: (g) => `Home${g} team total over 4.5`, away: false },
  ATT: { betType: "TEAM_TOTAL", category: "TEAM_TOTAL" as PickCategoryKey, line: 3.5, detail: (g) => `Away${g} team total over 3.5`, away: true },
};
// `copy`: a second capper on the same bet (a pick id suffixed -b), at `score`.
function explicitPool(spec: { game: number; kind: Kind; score: number; copy?: boolean }[]): GeneratorSnapshot {
  const categoryRecords: Record<string, CategoryBreakdownItem | null> = {};
  const leagueRecords: CapperLeagueRecords = { records: {}, streaks: {}, last20: {} };
  const byGame = new Map<number, GeneratorPick[]>();
  const START = "2099-06-01T23:00:00.000Z";
  for (const s of spec) {
    const [home, away] = [`Home${s.game} City`, `Away${s.game} City`];
    const id = `g${s.game}-${s.kind}${s.copy ? "-b" : ""}`;
    const capperId = "cap-" + id;
    const k = KIND_OF[s.kind];
    const category = k.category;
    const wins = Math.round(s.score * 100);
    const rec = { wins, losses: 10_000 - wins, pushes: 0, winPct: wins / 100, count: 10_000 };
    categoryRecords[capperId + "|" + category] = { key: category, label: category, ...rec };
    leagueRecords.records[capperId + "|MLB|" + category] = { category, label: category, overall: rec, league: rec };
    const detail = k.detail(s.game);
    const pick = {
      pickId: id, capperId, capperName: "Capper " + id, capperColorTag: null, capperIsFavorite: false, category, leagueName: "MLB",
      gameId: "G" + s.game, gameLabel: away + " @ " + home, betDetail: detail, odds: -110, oddsSource: "STATED", units: 1, status: "PENDING", betType: k.betType, period: "FULL_GAME",
      rawBetDetail: detail, propMarket: null, line: k.line, homeTeam: home, awayTeam: away, gameTime: START,
      teamGroup: k.away ? "AWAY" : "HOME", teamLabel: "", teamColor: null, datePosted: "2099-05-31T00:00:00.000Z",
    } as GeneratorPick;
    byGame.set(s.game, [...(byGame.get(s.game) ?? []), pick]);
  }
  const games: GeneratorGame[] = Array.from(byGame.entries()).map(([g, picks]) => ({ gameId: "G" + g, gameLabel: picks[0].gameLabel, gameTime: picks[0].gameTime, leagueName: "MLB", picks }));
  return { builtAt: NOW.toISOString(), games, slipPicks: [], targets: [], leagueRecords, categoryRecords };
}

function penaltyAndGate() {
  check("the constant", TODAY_USE_PENALTY_POINTS, 3);
  const cands: SelectionCandidate<null>[] = [
    { item: null, id: "a", betKey: "a", gameId: "g1", score: 64, usageKey: "ka" },
    { item: null, id: "b", betKey: "b", gameId: "g2", score: 60, usageKey: "kb" },
    { item: null, id: "slip", betKey: "s", gameId: "g3", score: 70 },
  ];
  const r = orderCandidates(cands, null, { ka: 2, kb: 0, s: 9 });
  check("a leg on N sent parlays draws at score - 3N; score stays real", r.map((x) => [x.id, x.score, x.drawScore, x.usedToday, x.rank]), [
    ["slip", 70, 70, 0, 1],
    ["b", 60, 60, 0, 2],
    ["a", 64, 58, 2, 3],
  ]);
  check("uncapped: 10 parlays is 30 points", orderCandidates([cands[0]], null, { ka: 10 })[0].drawScore, 34);

  const snap = explicitPool([
    { game: 0, kind: "HML", score: 56 },
    { game: 0, kind: "AML", score: 54 },
    { game: 1, kind: "HML", score: 65 },
    { game: 2, kind: "HML", score: 65 },
    { game: 3, kind: "HML", score: 65 },
  ]);
  const settings: GeneratorSettings = { legCount: 4, maxLegsPerGame: 1, include: "ALL", mix: null, fillFrom: "BEST_AVAILABLE", minWinPct: 55 };
  const p56 = snap.games[0].picks[0];
  const usage: TodayUsage = { [keyOf(p56)]: 3, [keyOf(snap.games[1].picks[0])]: 10, [keyOf(snap.games[2].picks[0])]: 10, [keyOf(snap.games[3].picks[0])]: 10 };
  const eligible = eligiblePicks(snap, settings, NOW).map((p) => p.pickId).sort();
  check("gate 55%: the 56% pick is eligible, the 54% pick is not", eligible, ["g0-HML", "g1-HML", "g2-HML", "g3-HML"]);
  const seen54 = new Set<string>();
  let had56 = 0;
  for (let seed = 0; seed < 40; seed++) {
    const p = buildGeneratedParlay(snap, settings, generateVariation({ seed, mode: "BEST" }, usage), NOW);
    for (const id of ids(p)) seen54.add(id);
    if (ids(p).includes("g0-HML")) had56++;
  }
  check("a 56% pick on 3 sent parlays is still drawn (its game needs a leg) in every build", had56, 40);
  check("a 54% pick is never drawn, however much the rest is penalized", seen54.has("g0-AML"), false);
  const one = buildGeneratedParlay(snap, settings, generateVariation({ seed: 1, mode: "BEST" }, usage), NOW);
  const leg56 = one.legs.find((l) => l.pick.pickId === "g0-HML")!;
  const plain = buildGeneratedParlay(snap, settings, generateVariation({ seed: 1, mode: "BEST" }), NOW).legs.find((l) => l.pick.pickId === "g0-HML")!;
  check("the record and win % a leg shows are its real ones", JSON.stringify({ r: leg56.record, s: (leg56 as { score?: unknown }).score }), JSON.stringify({ r: plain.record, s: (plain as { score?: unknown }).score }));
}

// ============================================================================
// 3. The simulation: Generate, send, repeat
// ============================================================================
// The Dec 23 2026 slate at a 55% gate, as the investigation measured it: the 40 bets' combined win %s, grouped into its
// 15 games (Stanford's and Oregon State's four bets each, New Mexico's two, the NBA games' two or three), and the four
// bets two cappers posted (44 picks). Team names are placeholders: with one leg per game, only the scores and the
// games matter.
const DEC23_GAMES: number[][] = [
  [65.3, 60.3, 56.9, 55.5], // Stanford: over 60.5, +1.5 (2 cappers), ML, over 64.5
  [63.9, 59.2, 58.2, 57.9], // Oregon State: over 63.5, ML (2 cappers), -2, ML 1Q
  [60.2, 57.1], // New Mexico: +3.5 (2 cappers), under 44.5
  [55.2], // Liberty ML
  [55.5], // Santa Clara +2.5
  [66.5, 58.8, 55.6], // Nets +11.5, Devin Vassell, Wembanyama assists
  [62.3, 61.1, 58.8], // Bam Adebayo, Magic ML, Jalen Suggs
  [61.1, 59.7, 58.8], // Rockets ML (2 cappers), Fred VanVleet, Jamal Shead
  [61.1, 57.0, 55.9], // Lakers ML, Rui Hachimura, Draymond Green assists
  [61.1, 58.8, 55.6], // Suns ML, Ryan Kalkbrenner, Tre Jones
  [59.7, 58.8], // Dejounte Murray, Zaccharie Risacher
  [58.8, 58.8, 57.0], // Lauri Markkanen, Norman Powell, Sam Merrill
  [56.8, 56.6, 55.9], // Nuggets under 233.5, Nuggets +4.5, Jamal Murray assists
  [56.8, 56.6, 55.4], // Knicks under 224, 76ers +5.5, VJ Edgecombe rebounds
  [55.1, 55.1], // Pacers +2.5, Thunder +1.5 (55.0 as the investigation rounded it; here just over the gate after record-score shrinkage)
];
// [game, index in the game] of the bets two cappers posted: Stanford +1.5, Oregon State ML, New Mexico +3.5, Rockets ML.
const DEC23_COPIES: [number, number][] = [[0, 1], [1, 1], [2, 0], [7, 0]];
function dec23Pool(): GeneratorSnapshot {
  const spec: { game: number; kind: Kind; score: number; copy?: boolean }[] = [];
  DEC23_GAMES.forEach((scores, g) => scores.forEach((score, i) => spec.push({ game: g, kind: KINDS[i], score })));
  // The second capper a touch behind the first: the bet ranks by its best capper.
  for (const [g, i] of DEC23_COPIES) spec.push({ game: g, kind: KINDS[i], score: DEC23_GAMES[g][i] - 1, copy: true });
  return explicitPool(spec);
}

async function simulation() {
  const snap = dec23Pool();
  const picks = snap.games.flatMap((g) => g.picks);
  check("fixture: 15 games, 44 picks", [snap.games.length, picks.length], [15, 44]);
  for (const legs of [5, 12]) {
    const settings: GeneratorSettings = { legCount: legs, maxLegsPerGame: 1, include: "ALL", mix: null, fillFrom: "BEST_AVAILABLE", minWinPct: 55 };
    const eligibleKeys = new Set(eligiblePicks(snap, settings, NOW).map(keyOf));
    check(`(${legs} legs) fixture: 40 eligible bets`, eligibleKeys.size, 40);
    // The score each bet ranks by: its best capper's.
    const scoreOfKey = new Map<string, number>();
    for (const p of picks) {
      const c = snap.categoryRecords[p.capperId + "|" + p.category]!;
      const k = keyOf(p);
      scoreOfKey.set(k, Math.max(scoreOfKey.get(k) ?? 0, c.winPct));
    }
    const budget = Math.ceil(eligibleKeys.size / legs) + 10;
    const tickets: Ticket[] = [];
    const traces: RunTrace[] = [];
    const s = createGeneratorSession({ generate: serverOf(snap), now: () => NOW, firstSeed: 1000 + legs, usage: () => usageFrom(tickets), onTrace: (t) => void traces.push(t) });
    const uses = new Map<string, number>();
    let allUsedAt: number | null = null;
    let first: string[] | null = null;
    for (let n = 1; n <= budget + 10; n++) {
      const g = await s.generate(INPUTS, settings, { reseed: true });
      if ("error" in g) throw new Error(g.error);
      if (!first) first = ids(g.parlay);
      tickets.push(ticketOf(g.parlay, n));
      for (const l of g.parlay.legs) uses.set(keyOf(l.pick), (uses.get(keyOf(l.pick)) ?? 0) + 1);
      if (allUsedAt === null && [...eligibleKeys].every((k) => uses.has(k))) allUsedAt = n;
    }
    const top = [...eligibleKeys].sort((a, b) => scoreOfKey.get(b)! - scoreOfKey.get(a)!);
    const avg = (ks: string[]) => ks.reduce((x, k) => x + (uses.get(k) ?? 0), 0) / ks.length;
    console.log(`  ${legs} legs: every bet used by parlay ${allUsedAt} (budget ${budget}); top-10 avg uses ${avg(top.slice(0, 10)).toFixed(2)}, bottom-10 ${avg(top.slice(-10)).toFixed(2)}`);
    check(`(${legs} legs) every eligible bet used within ceil(40 / ${legs}) + 10 = ${budget} sent parlays`, allUsedAt !== null && allUsedAt <= budget, true);
    check(`(${legs} legs) the top 10 bets by score have more average uses than the bottom 10`, avg(top.slice(0, 10)) > avg(top.slice(-10)), true);
    // The first parlay of the day (nothing sent yet) is the one a session with no memory builds.
    const fresh = createGeneratorSession({ generate: serverOf(snap), now: () => NOW, firstSeed: 1000 + legs });
    const f = await fresh.generate(INPUTS, settings, { reseed: true });
    check(`(${legs} legs) the first Generate of the day is the same as with no memory`, "error" in f ? null : ids(f.parlay), first);
    // The Parlay Summary's count and the generator's agree: every leg on a ticket is counted under its eligible key.
    const today = todayParlays(tickets, tickets, NOW);
    const eligibleBoard = eligiblePicks(snap, settings, NOW);
    check(`(${legs} legs) the Parlay Summary's Eligible picks used is 40/40`, eligibleUse(today, eligibleBoard), { used: 40, eligible: 40 });
    // The run log: the usage map's size and the penalized legs, through the client-trace validator.
    const last = traces[traces.length - 1].extras.selection!;
    check(`(${legs} legs) run log: mode BEST, the usage map's size and penalized legs`, [last.mode, last.usage?.entries, (last.usage?.penalized ?? -1) >= 0], ["BEST", Object.keys(usageFrom(tickets.slice(0, -1))).length, true]);
    const clean = sanitizeClientTrace(JSON.parse(JSON.stringify(traces[traces.length - 1])))?.extras.selection;
    check(`(${legs} legs) run log survives the client-trace validator`, [clean?.usage, clean?.legs.some((l) => (l.usedToday ?? 0) > 0)], [last.usage, last.legs.some((l) => (l.usedToday ?? 0) > 0)]);
    // Nothing sent yet: a build here (the second Generate of a session with no tickets) has no usage block.
    const t0: RunTrace[] = [];
    const quiet = createGeneratorSession({ generate: serverOf(snap), now: () => NOW, firstSeed: 1000 + legs, usage: () => usageFrom([]), onTrace: (t) => void t0.push(t) });
    await quiet.generate(INPUTS, settings, { reseed: true });
    await quiet.generate(INPUTS, settings, { reseed: true });
    check(`(${legs} legs) run log: nothing sent yet, no usage block`, [t0.length, t0[0]?.extras.selection?.usage], [1, undefined]);
  }
  // A parlay generated or regenerated but not sent changes nothing: the next Generate is the one it would have been.
  const settings: GeneratorSettings = { legCount: 5, maxLegsPerGame: 1, include: "ALL", mix: null, fillFrom: "BEST_AVAILABLE", minWinPct: 55 };
  const tickets: Ticket[] = [];
  const a = createGeneratorSession({ generate: serverOf(snap), now: () => NOW, firstSeed: 31, usage: () => usageFrom(tickets) });
  const b = createGeneratorSession({ generate: serverOf(snap), now: () => NOW, firstSeed: 31, usage: () => usageFrom(tickets) });
  await a.generate(INPUTS, settings, { reseed: true });
  for (let i = 0; i < 4; i++) await a.regenerate(INPUTS, settings);
  await b.generate(INPUTS, settings, { reseed: true });
  const na = await a.generate(INPUTS, settings, { reseed: true });
  const nb = await b.generate(INPUTS, settings, { reseed: true });
  check("not sent: Generates and Regenerates that were never sent change nothing", "error" in na || "error" in nb ? null : ids(na.parlay), "error" in nb ? null : ids(nb.parlay));
}

// ============================================================================
// 4. Slip picks, Hedge and Contrarian
// ============================================================================
async function unaffected() {
  const snap = makePool(POOLS[2]);
  const all = snap.games.flatMap((g) => g.picks);
  const heavy: TodayUsage = Object.fromEntries(all.map((p) => [keyOf(p), 20]));
  // Your picks only, more picks than legs: Generate and a run of Regenerates draw the same slip subsets.
  const slip = all.slice(0, 9).map((p) => p.pickId);
  const yp: GeneratorSettings = { legCount: 4, maxLegsPerGame: 1, include: "ALL", mix: null, fillFrom: "YOUR_PICKS_ONLY" };
  const run = async (usage?: TodayUsage) => {
    const s = createGeneratorSession({ generate: serverOf(snap), now: () => NOW, firstSeed: 88, ...(usage ? { usage: () => usage } : {}) });
    const out: string[][] = [];
    const g = await s.generate({ ...INPUTS, slipPickIds: slip }, yp, { reseed: true });
    if ("error" in g) throw new Error(g.error);
    out.push(ids(g.parlay));
    for (let i = 0; i < 6; i++) {
      const r = await s.regenerate({ ...INPUTS, slipPickIds: slip }, yp);
      if ("error" in r) throw new Error(r.error);
      out.push(ids(r.parlay));
    }
    return out;
  };
  check("Your picks only: slip picks are never penalized (same subsets, Generate and Regenerate)", await run(heavy), await run());
  // Combined: the manual half is the same; only the generated half may move.
  const cb: GeneratorSettings = { legCount: 8, maxLegsPerGame: 1, include: "ALL", mix: null, fillFrom: "COMBINED", manualSlots: 3 };
  const slip2 = all.slice(0, 6).map((p) => p.pickId);
  const manualOf = async (usage?: TodayUsage) => {
    const s = createGeneratorSession({ generate: serverOf(snap), now: () => NOW, firstSeed: 12, ...(usage ? { usage: () => usage } : {}) });
    const out: string[][] = [];
    const g = await s.generate({ ...INPUTS, slipPickIds: slip2 }, cb, { reseed: true });
    if ("error" in g) throw new Error(g.error);
    out.push(g.parlay.legs.filter((l) => l.source === "SLIP").map((l) => l.pick.pickId));
    for (let i = 0; i < 4; i++) {
      const r = await s.regenerate({ ...INPUTS, slipPickIds: slip2 }, cb);
      if ("error" in r) throw new Error(r.error);
      out.push(r.parlay.legs.filter((l) => l.source === "SLIP").map((l) => l.pick.pickId));
    }
    return out;
  };
  check("Combined: the manual half is never penalized", await manualOf(heavy), await manualOf());
  // Hedge and Contrarian: penalize every candidate but the parlay's own legs (so the legs can't move), heavily -
  // the alternates offered against those legs are the same.
  const settings = settingsFor(POOLS[2]);
  let compared = 0;
  let same = 0;
  for (let seed = 0; seed < 12; seed++) {
    const plain = buildGeneratedParlay(snap, settings, generateVariation({ seed, mode: "BEST" }), NOW);
    const chosen = new Set(ids(plain).map((id) => keyOf(all.find((p) => p.pickId === id)!)));
    const others: TodayUsage = Object.fromEntries(all.filter((p) => !chosen.has(keyOf(p))).map((p) => [keyOf(p), 20]));
    const withUsage = buildGeneratedParlay(snap, settings, generateVariation({ seed, mode: "BEST" }, others), NOW);
    if (JSON.stringify(ids(withUsage)) !== JSON.stringify(ids(plain))) continue;
    compared++;
    if (JSON.stringify([withUsage.hedge, withUsage.contrarian]) === JSON.stringify([plain.hedge, plain.contrarian])) same++;
  }
  const hasHedges = buildGeneratedParlay(snap, settings, null, NOW).hedge.ALL.legs.length > 0;
  check("Hedge and Contrarian: the same alternates with every other pick on 20 sent parlays", [compared, same, hasHedges], [12, 12, true]);
}

// ============================================================================
// 5. Request validation
// ============================================================================
function validation() {
  check("not an object", [parseTodayUsage(null), parseTodayUsage("x"), parseTodayUsage(3), parseTodayUsage([1, 2])], [{}, {}, {}, {}]);
  const good = parseTodayUsage({ a: 1, b: 50 });
  check("good entries kept", good, { a: 1, b: 50 });
  check("bad entries dropped, good ones kept", parseTodayUsage({ ok: 2, zero: 0, neg: -1, frac: 1.5, big: 51, str: "2", nan: NaN, ["k".repeat(201)]: 3, [""]: 2 }), { ok: 2 });
  check("a 200-char key is kept", Object.keys(parseTodayUsage({ ["k".repeat(200)]: 1 })).length, 1);
  const many = Object.fromEntries(Array.from({ length: MAX_USAGE_ENTRIES + 1 }, (_, i) => ["k" + i, 1]));
  check("more than 200 entries: dropped whole", parseTodayUsage(many), {});
  const exactly = Object.fromEntries(Array.from({ length: MAX_USAGE_ENTRIES }, (_, i) => ["k" + i, MAX_USAGE_COUNT]));
  check("exactly 200 entries at the max count: kept", Object.keys(parseTodayUsage(exactly)).length, 200);
  const evil = { get a() { throw new Error("boom"); } };
  check("a map that throws when read: none", parseTodayUsage(evil), {});
  // A build on a garbage map never fails: it is the build with no map.
  const snap = makePool(POOLS[2]);
  const settings = settingsFor(POOLS[2]);
  const plain = buildGeneratedParlay(snap, settings, generateVariation({ seed: 3, mode: "BEST" }), NOW);
  for (const junk of [null, "x", { [`${"k".repeat(300)}`]: 5 }, many, { a: "1" }]) {
    const p = buildGeneratedParlay(snap, settings, generateVariation({ seed: 3, mode: "BEST" }, parseTodayUsage(junk)), NOW);
    check("a bad usage map is dropped and the build still runs: " + JSON.stringify(junk)?.slice(0, 30), ids(p), ids(plain));
  }
  // todayUsageOf bounds the browser's map the way the server reads it.
  check("todayUsageOf: no parlays today is no map", todayUsageOf(todayParlays([], [], NOW)), NO_USAGE);
  // The server action reads the map through parseTodayUsage, only with a draw, and passes it to the Generate's draw.
  const action = readFileSync(join(process.cwd(), "src/server/actions/parlay-generate.ts"), "utf8");
  check("server action: validates the usage map", action.includes("parseTodayUsage(usage)"), true);
  check("server action: hands it to the Generate draw", action.includes("generateVariation(req.draw, req.usage)"), true);
  check("server action: no new read (no prisma, no ticket fetch)", /prisma|getSentParlays|sent_parlays/.test(action), false);
}

// ============================================================================
// 6. The UI: no mode toggle; Generate parlay, then Regenerate
// ============================================================================
function ui() {
  const result = readFileSync(join(process.cwd(), "src/components/parlay/generator-result.tsx"), "utf8");
  const card = readFileSync(join(process.cwd(), "src/components/parlay/generator-card.tsx"), "utf8");
  check("the result banner renders no mode picker", [/ModePicker|Regenerate mode|MODE_LABELS|Diversified|Explore/.test(result), /selectionMode/.test(result)], [false, false]);
  check("the card holds no mode (no stored preference read or written)", [/readStoredMode|writeStoredMode|selectionMode|DIVERSIFIED|EXPLORE/.test(card)], [false]);
  check("the card clears the retired preference", card.includes("clearRetiredGeneratorStorage(userId)"), true);
  check("the card's primary button reads its label from generatorPrimaryLabel", card.includes("generatorPrimaryLabel(shownForPool, busy || revealing"), true);
  check("before a parlay is shown: Generate parlay", generatorPrimaryLabel(false, false), GENERATE_LABEL);
  check("once one is shown: Regenerate", generatorPrimaryLabel(true, false), REGENERATE_LABEL);
  check("labels", [GENERATE_LABEL, REGENERATE_LABEL, generatorPrimaryLabel(false, true), generatorPrimaryLabel(true, true, true)], ["Generate parlay", "Regenerate", "Generating…", "Regenerating…"]);
  check("the shown parlay's button regenerates", card.includes('shownForPool ? run("regenerate", true) : run("generate", true, true)'), true);
}

(async () => {
  await unchanged();
  penaltyAndGate();
  await simulation();
  await unaffected();
  validation();
  ui();
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
})();
