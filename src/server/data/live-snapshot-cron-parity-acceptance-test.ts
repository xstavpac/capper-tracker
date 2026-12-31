// Per-bet-key valuation == per-pick valuation, without a database.
//
//   A. The refactor: computeLivePortfolio (which now calls valueBetKey per PENDING row) returns
//      exactly what main's computeLivePortfolio returned (frozen below as legacyPortfolio, copied
//      from 631604a) - net, at risk, ROI, every count, inPlay, record, and every pick's state + label.
//   B. Per key: valueBetKey on a key built from the pick's own columns (the cron's path: the key
//      columns -> specForKey -> valueBetKey -> codeOf) gives every PENDING pick the state the per-pick
//      path gives it; picks sharing a key are valued once and get one code.
//   C. The cron's SQL aggregate, mirrored here operation for operation (sqlMirror: the code each pick
//      gets in `sp`, the sums in `ps` / `pu`, the write rule in `ins`), gives the same net cents and
//      counts as computeLivePortfolio over every slate row. The SQL itself runs against a real
//      Postgres in live-snapshot-cron-statements-acceptance-test.ts.
//   D. The write rule: who gets a live row (source 1), who stops, who gets the one final row
//      (source 4) - MLP and unsupported-league picks never keep a user writing or hold the final.
//   E. keyWindow, bySport encode / decode, the rollup / cleanup dates, the 6 AM CT gate.
//
// Covers every sport the feed carries: NBA (ML, spread before / after Q1, over / under open and
// past the line, 1H), MLB (ML in the 6th, NRFI, F5), NHL (P1, a 3-way regulation draw), NFL (Q2),
// a feed that lists the teams the other way round, a doubleheader game number, a start time 2 h off
// the feed's, a postponed game, a scheduled game, a delayed start, a started pick the feed can't
// match, a player prop on a live game, an MLP, a league with no feed (EPL), and a 2,000-slate sweep.
// Run: node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/live-snapshot-cron-parity-acceptance-test.ts
import { LIVE_WINDOW_MS } from "@/lib/pick-display";
import {
  computeLivePortfolio,
  currentPeriod,
  feedGameForPick,
  holdScores,
  keyUnreadable,
  scoreLabel,
  valueBetKey,
  type LivePickView,
  type LivePortfolio,
  type LivePortfolioRow,
  type ScoresBySport,
} from "@/lib/live-portfolio";
import { provisionalOutcome, segmentFromLinescore, settleOutcome, winUnits, type SegmentScore, type SettleSpec } from "@/lib/settle";
import { BY_SPORT_FIELDS, BY_SPORT_VERSION, decodeBySport, encodeBySport } from "@/lib/live-snapshot-by-sport";
import { easternDateRange, easternDefaultDayKey } from "@/lib/dates";
import { toLivePortfolioRows, type LivePortfolioSourcePick } from "@/server/data/live-portfolio-rows";
import { toClientScores, type ScoreGame } from "@/server/data/odds";
import {
  chicagoHour,
  cleanupCutoffDayKey,
  cleanupDue,
  codeOf,
  keyWindow,
  MAINTENANCE_STEPS,
  maintenanceDue,
  maintenanceStep,
  rollupSlate,
  valueKeys,
  type BetKeyColumns,
  type KeyCode,
} from "@/server/data/live-snapshot-cron";
import { GRADING_PICK_SELECT } from "@/server/data/grading";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

// ---------------------------------------------------------------------------
// A frozen copy of main's (631604a) per-row valuation - the reference the refactor must equal.
function scoreOfRef(g: ScoreGame, team: string): number | null {
  const raw = g.scores?.find((s) => s.name === team)?.score;
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}
function fullScoreRef(g: ScoreGame): SegmentScore | null {
  const home = scoreOfRef(g, g.homeTeam);
  const away = scoreOfRef(g, g.awayTeam);
  return home !== null && away !== null ? { home, away } : null;
}
function sliceScoreRef(spec: SettleSpec, sportKey: string, g: ScoreGame, full: SegmentScore): SegmentScore | null {
  const segs = Array.isArray(g.segments) ? g.segments : null;
  if (spec.betType === "NRFI") {
    const first = segs?.[0];
    return first && typeof first.home === "number" && typeof first.away === "number" ? { home: first.home, away: first.away } : null;
  }
  return segmentFromLinescore(spec.period, sportKey, segs, full);
}
const isOverRef = (s: ScoreGame["status"]) => s === "final" || s === "postponed" || s === "cancelled";
const isActiveRef = (row: LivePortfolioRow, now: Date) => {
  if (row.status !== "PENDING" || !row.sportKey) return false;
  const since = now.getTime() - new Date(row.gameTimeIso).getTime();
  return since >= 0 && since <= LIVE_WINDOW_MS;
};
function legacyPortfolio(rows: LivePortfolioRow[], scoresBySport: ScoresBySport, now: Date): Omit<LivePortfolio, "awaiting" | "movable" | "byLeague" | "gamesLive"> {
  let net = 0;
  let risk = 0;
  const counts = { winning: 0, losing: 0, tied: 0, pending: 0, awaitingGrade: 0, settled: 0 };
  const perPick = new Map<string, LivePickView>();
  let inPlay = 0;
  const record = { won: 0, lost: 0 };
  for (const row of rows) {
    if (row.status === "WIN") record.won++;
    else if (row.status === "LOSS") record.lost++;
    if (row.status === "WIN" || row.status === "LOSS" || row.status === "PUSH") {
      net += row.netUnits ?? (row.status === "WIN" ? winUnits(row.units, row.odds) : row.status === "LOSS" ? -row.units : 0);
      risk += row.units;
      counts.settled++;
      perPick.set(row.id, { state: "SETTLED", scoreLabel: null });
      continue;
    }
    if (row.status !== "PENDING") continue;
    const g = feedGameForPick(row, scoresBySport);
    if (isActiveRef(row, now) && !(g && isOverRef(g.status))) inPlay++;
    const full = g ? fullScoreRef(g) : null;
    const label = g && row.sportKey ? scoreLabel(g, row.sportKey, full) : null;
    const pending = () => {
      counts.pending++;
      perPick.set(row.id, { state: "PENDING", scoreLabel: label });
    };
    if (!g || !row.sportKey) {
      pending();
      continue;
    }
    if (g.status === "final") {
      counts.awaitingGrade++;
      perPick.set(row.id, { state: "AWAITING_GRADE", scoreLabel: label });
      const slice = row.spec && full ? sliceScoreRef(row.spec, row.sportKey, g, full) : null;
      const outcome = row.spec && slice ? settleOutcome(row.spec, slice.home, slice.away) : null;
      if (outcome === "WIN") {
        net += winUnits(row.units, row.odds);
        record.won++;
      } else if (outcome === "LOSS") {
        net -= row.units;
        record.lost++;
      }
      if (outcome) risk += row.units;
      continue;
    }
    if (g.status !== "live" || !row.spec) {
      pending();
      continue;
    }
    const segment = full ? sliceScoreRef(row.spec, row.sportKey, g, full) : null;
    const state = provisionalOutcome(row.spec, segment, {
      status: g.status,
      sportKey: row.sportKey,
      currentPeriod: currentPeriod(g),
      score: full,
      clock: g.clock ?? null,
      inningHalf: g.inningHalf ?? null,
    });
    if (state === "PENDING") {
      pending();
      continue;
    }
    if (state === "WINNING") {
      counts.winning++;
      net += winUnits(row.units, row.odds);
    } else if (state === "LOSING") {
      counts.losing++;
      net -= row.units;
    } else counts.tied++;
    risk += row.units;
    perPick.set(row.id, { state, scoreLabel: label });
  }
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const netUnits = round2(net);
  const unitsAtRisk = round2(risk);
  return { netUnits, unitsAtRisk, roiPct: unitsAtRisk > 0 ? Math.round((net / risk) * 1000) / 10 : null, counts, inPlay, record, perPick };
}

// ---------------------------------------------------------------------------
// Fixture

const H = 3600_000;
// 8 PM ET on Dec 6: the default /picks day (and the slate) is 2026-12-06.
const NOW = new Date("2026-12-07T01:00:00.000Z");
const T = NOW.getTime();
const SLATE = easternDefaultDayKey(NOW);
const { start: SLATE_START, end: SLATE_END } = easternDateRange(SLATE, SLATE);

const SPORT_ID: Record<string, string> = { NBA: "s-nba", MLB: "s-mlb", NHL: "s-nhl", NFL: "s-nfl", EPL: "s-epl" };
const KEY_OF_ID = new Map<string, string>([["s-nba", "basketball_nba"], ["s-mlb", "baseball_mlb"], ["s-nhl", "icehockey_nhl"], ["s-nfl", "americanfootball_nfl"]]);
const FEED_NAMES = new Set(["NBA", "MLB", "NHL", "NFL"]);

type Status = "PENDING" | "WIN" | "LOSS" | "PUSH";
type Fixture = {
  id: string;
  userId: string;
  sport: string;
  homeTeam: string;
  awayTeam: string;
  gameTime: Date;
  gameNumber: number | null;
  betType: string;
  period: string;
  line: number | null;
  pickedSide: "HOME" | "AWAY" | "DRAW" | null;
  betDetail: string | null;
  units: number;
  odds: number;
  status: Status;
};

let seq = 0;
function pick(p: Partial<Fixture> & { homeTeam: string; awayTeam: string; gameTime: Date }): Fixture {
  seq++;
  return {
    id: "p" + seq,
    userId: "u1",
    sport: "NBA",
    gameNumber: null,
    betType: "MONEYLINE",
    period: "FULL_GAME",
    line: null,
    pickedSide: "HOME",
    betDetail: null,
    units: 1,
    odds: -110,
    status: "PENDING",
    ...p,
  };
}

type GameOpts = { period?: number | null; clock?: string; segments?: { home: number; away: number }[]; inningOrdinal?: string; inningHalf?: string; gameNumber?: number };
function game(id: string, home: string, away: string, startMs: number, status: ScoreGame["status"], hs: number | null, as: number | null, o: GameOpts = {}): ScoreGame {
  return {
    id,
    homeTeam: home,
    awayTeam: away,
    status,
    scores: hs === null || as === null ? null : [{ name: home, score: String(hs) }, { name: away, score: String(as) }],
    commenceTime: new Date(startMs).toISOString(),
    inningHalf: o.inningHalf ?? null,
    inningOrdinal: o.inningOrdinal ?? null,
    innings: null,
    period: o.period === undefined ? (status === "live" ? 3 : 4) : o.period,
    clock: o.clock,
    segments: o.segments,
    gameNumber: o.gameNumber ?? null,
    fetchedAt: NOW.toISOString(),
  } as unknown as ScoreGame;
}

const LAL = ["Los Angeles Lakers", "Boston Celtics"] as const; // live Q3, Lakers 80-70
const DEN = ["Denver Nuggets", "Utah Jazz"] as const; // final 101-99
const NYK = ["New York Knicks", "Miami Heat"] as const; // live Q3 tied 60-60
const CHI = ["Chicago Bulls", "Detroit Pistons"] as const; // live Q1 6:00, Bulls 4-0
const PHX = ["Phoenix Suns", "Portland Trail Blazers"] as const; // scheduled, 3 h out
const SAC = ["Sacramento Kings", "Golden State Warriors"] as const; // postponed
const NYY = ["New York Yankees", "Boston Red Sox"] as const; // MLB live, top 6th, 3-1; doubleheader game 2
const TOR = ["Toronto Maple Leafs", "Montreal Canadiens"] as const; // NHL live P2, 2-2
const KC = ["Kansas City Chiefs", "Buffalo Bills"] as const; // NFL live Q2, 10-7
const games: Record<string, ScoreGame[]> = {
  basketball_nba: [
    game("g-lal", LAL[0], LAL[1], T - H, "live", 80, 70, { period: 3, clock: "5:00", segments: [{ home: 25, away: 20 }, { home: 30, away: 30 }, { home: 25, away: 20 }] }),
    game("g-den", DEN[0], DEN[1], T - 3 * H, "final", 101, 99, { segments: [{ home: 25, away: 25 }, { home: 25, away: 25 }, { home: 25, away: 25 }, { home: 26, away: 24 }] }),
    game("g-nyk", NYK[0], NYK[1], T - 0.5 * H, "live", 60, 60, { period: 3, clock: "9:00" }),
    // The feed lists this one the other way round (Pistons at home): the matcher mirrors it.
    game("g-chi", CHI[1], CHI[0], T - 0.1 * H, "live", 0, 4, { period: 1, clock: "6:00" }),
    game("g-phx", PHX[0], PHX[1], T + 3 * H, "preview", null, null, { period: null }),
    game("g-sac", SAC[0], SAC[1], T - 2 * H, "postponed", null, null, { period: null }),
  ],
  baseball_mlb: [
    game("g-nyy1", NYY[0], NYY[1], T - 6 * H, "final", 5, 2, { gameNumber: 1, segments: [{ home: 1, away: 0 }] }),
    game("g-nyy2", NYY[0], NYY[1], T - 1.5 * H, "live", 3, 1, { gameNumber: 2, period: null, inningOrdinal: "6th", inningHalf: "Top", segments: [{ home: 0, away: 0 }, { home: 1, away: 0 }, { home: 0, away: 1 }, { home: 2, away: 0 }, { home: 0, away: 0 }] }),
  ],
  icehockey_nhl: [game("g-tor", TOR[0], TOR[1], T - 0.75 * H, "live", 2, 2, { period: 2, clock: "8:10", segments: [{ home: 1, away: 1 }, { home: 1, away: 1 }] })],
  americanfootball_nfl: [game("g-kc", KC[0], KC[1], T - 0.6 * H, "live", 10, 7, { period: 2, clock: "2:00", segments: [{ home: 7, away: 7 }, { home: 3, away: 0 }] })],
};
const scores: ScoresBySport = Object.fromEntries(Object.entries(games).map(([k, g]) => [k, toClientScores(g)]));

const at = (g: readonly [string, string], ms: number) => ({ homeTeam: g[0], awayTeam: g[1], gameTime: new Date(ms) });
const slate: Fixture[] = [
  // graded earlier
  pick({ ...at(DEN, T - 3 * H), status: "WIN", odds: -110 }),
  pick({ ...at(DEN, T - 3 * H), status: "WIN", odds: 150, units: 1.5, pickedSide: "AWAY" }),
  pick({ ...at(DEN, T - 3 * H), status: "WIN", odds: 0 }), // no real price: pays nothing
  pick({ ...at(DEN, T - 3 * H), status: "LOSS", odds: -120, units: 2 }),
  pick({ ...at(DEN, T - 3 * H), status: "PUSH", betType: "SPREAD", betDetail: "Nuggets -2", line: -2 }),
  // NBA live
  pick({ ...at(LAL, T - H), odds: -145, units: 1.25 }), // winning
  pick({ ...at(LAL, T - H), odds: 125, pickedSide: "AWAY" }), // losing
  pick({ ...at(LAL, T - H), betType: "TOTAL", betDetail: "Over 180.5", line: 180.5, pickedSide: null }), // under the line, ahead of pace (150 at Q3 5:00 projects ~232): winning
  pick({ ...at(LAL, T - H), betType: "TOTAL", betDetail: "Under 145.5", line: 145.5, pickedSide: null }), // past the line: losing
  pick({ ...at(LAL, T - H), betType: "SPREAD", betDetail: "Lakers -5.5", line: -5.5 }), // winning
  pick({ ...at(LAL, T - H), betType: "MONEYLINE", period: "FIRST_HALF", betDetail: "Lakers 1H ML" }), // 1H done, Lakers led 55-50
  pick({ ...at(NYK, T - 0.5 * H), odds: -105, units: 2 }), // tied
  pick({ ...at(CHI, T - 0.1 * H), betType: "SPREAD", betDetail: "Bulls -5.5", line: -5.5 }), // Q1: pending (movable), reversed feed
  pick({ ...at(CHI, T - 0.1 * H), odds: -200 }), // Bulls ML, reversed feed: winning
  pick({ ...at(LAL, T - H), betType: "PLAYER_PROP", betDetail: "LeBron James Over 25.5 Points", line: 25.5, pickedSide: null }), // live, no settle: pending, can't move
  // final, awaiting grade (Nuggets 101-99)
  pick({ ...at(DEN, T - 3 * H), odds: -160, units: 1.6 }), // AW
  pick({ ...at(DEN, T - 3 * H), odds: 110, pickedSide: "AWAY" }), // AL
  pick({ ...at(DEN, T - 3 * H), betType: "SPREAD", betDetail: "Nuggets -2", line: -2 }), // AP
  // start time 2 h off the feed's: still the Lakers game (within 6 h)
  pick({ ...at(LAL, T + H), odds: -150 }),
  // scheduled, postponed, no feed match
  pick({ ...at(PHX, T + 3 * H) }), // scheduled: pending, movable
  pick({ ...at(SAC, T - 2 * H) }), // postponed: pending, can't move
  pick({ homeTeam: "Orlando Magic", awayTeam: "Atlanta Hawks", gameTime: new Date(T - 2 * H) }), // started, no feed game: can't move
  pick({ homeTeam: "Orlando Magic", awayTeam: "Atlanta Hawks", gameTime: new Date(T + 2 * H) }), // later, no feed game yet: movable
  // MLB doubleheader game 2, live top 6th 3-1
  pick({ ...at(NYY, T - 1.5 * H), sport: "MLB", gameNumber: 2, odds: -130 }), // winning
  pick({ ...at(NYY, T - 1.5 * H), sport: "MLB", gameNumber: 2, betType: "NRFI", betDetail: "NRFI", period: "FIRST_HALF", pickedSide: null }), // 1st inning 0-0
  pick({ ...at(NYY, T - 1.5 * H), sport: "MLB", gameNumber: 2, period: "FIRST_HALF", betDetail: "Red Sox F5 ML", pickedSide: "AWAY" }),
  pick({ ...at(NYY, T - 6 * H), sport: "MLB", gameNumber: 1, odds: 120 }), // game 1 final 5-2: AW
  // NHL live P2 2-2
  pick({ ...at(TOR, T - 0.75 * H), sport: "NHL", period: "FIRST_PERIOD", betDetail: "Maple Leafs P1 ML" }), // P1 1-1
  pick({ ...at(TOR, T - 0.75 * H), sport: "NHL", period: "REGULATION", pickedSide: "DRAW", betDetail: "Draw (60 min)", odds: 350 }),
  // NFL live Q2 10-7
  pick({ ...at(KC, T - 0.6 * H), sport: "NFL", betType: "SPREAD", betDetail: "Chiefs -3.5", line: -3.5 }),
  pick({ ...at(KC, T - 0.6 * H), sport: "NFL", betType: "TOTAL", betDetail: "Over 44.5", line: 44.5, pickedSide: null }),
  // never moves, never holds the final
  pick({ ...at(LAL, T - H), betType: "MLP", betDetail: "3-leg MLP", odds: 600 }),
  pick({ homeTeam: "Arsenal", awayTeam: "Chelsea", gameTime: new Date(T - H), sport: "EPL", odds: 120 }),
  // tomorrow's slate (outside the window): in neither
  pick({ ...at(PHX, SLATE_END.getTime() + H) }),
];

const inSlate = (f: Fixture) => f.gameTime >= SLATE_START && f.gameTime < SLATE_END;
const clientRow = (f: Fixture): LivePortfolioRow => toLivePortfolioRows([{ ...f, sport: { name: f.sport } } as unknown as LivePortfolioSourcePick])[0];
const keyColumns = (f: Fixture): BetKeyColumns => ({
  sportId: SPORT_ID[f.sport],
  homeTeam: f.homeTeam,
  awayTeam: f.awayTeam,
  gameTimeMs: f.gameTime.getTime(),
  gameNumber: f.gameNumber,
  betType: f.betType,
  period: f.period,
  line: f.line,
  pickedSide: f.pickedSide,
  betDetail: f.betDetail,
});
const keyString = (k: BetKeyColumns) => JSON.stringify(k);
const full = (p: Omit<LivePortfolio, "awaiting" | "movable" | "byLeague" | "gamesLive">) => ({ net: p.netUnits, risk: p.unitsAtRisk, roi: p.roiPct, counts: p.counts, inPlay: p.inPlay, record: p.record, perPick: Array.from(p.perPick.entries()) });

// ---------------------------------------------------------------------------
// The cron's SQL (writeSnapshots), mirrored operation for operation.

// The code a pick gets in `sp`: G<status> graded, U unhandled, the key's code, else P (starts later) / X.
function codeInSql(f: Fixture, codeByKey: Map<string, KeyCode>, now: Date): string {
  if (f.status !== "PENDING") return "G" + f.status;
  if (f.betType === "MLP" || !FEED_NAMES.has(f.sport)) return "U";
  return codeByKey.get(keyString(keyColumns(f))) ?? (f.gameTime.getTime() > now.getTime() ? "P" : "X");
}
const WIN = (f: Fixture) => f.units * (f.odds > 0 ? f.odds / 100 : 100 / Math.abs(f.odds));
const centsOf = (x: number) => Math.floor((Math.floor(x * 100 + 0.5) / 100) * 100 + 0.5);
type Agg = { win_units: number; loss_units: number; live_win: number; live_loss: number; w: number; l: number; t: number; pending: number; awaiting: number; graded: number; movable: number; blocking: number; started: boolean };
function sqlMirror(all: Fixture[], codeByKey: Map<string, KeyCode>, now: Date) {
  const bySport = new Map<string, Agg>();
  for (const f of all) {
    if (!inSlate(f)) continue;
    const code = codeInSql(f, codeByKey, now);
    let a = bySport.get(f.sport);
    if (!a) bySport.set(f.sport, (a = { win_units: 0, loss_units: 0, live_win: 0, live_loss: 0, w: 0, l: 0, t: 0, pending: 0, awaiting: 0, graded: 0, movable: 0, blocking: 0, started: false }));
    if (code === "GWIN" && f.odds !== 0) a.win_units += WIN(f);
    if (code === "GLOSS") a.loss_units += f.units;
    if ((code === "W" || code === "AW") && f.odds !== 0) a.live_win += WIN(f);
    if (code === "L" || code === "AL") a.live_loss += f.units;
    if (code === "W") a.w++;
    if (code === "L") a.l++;
    if (code === "T") a.t++;
    if (code === "P" || code === "X" || code === "U") a.pending++;
    if (code.startsWith("A")) a.awaiting++;
    if (code.startsWith("G")) a.graded++;
    if (["W", "L", "T", "P"].includes(code)) a.movable++;
    if (!code.startsWith("G") && code !== "U") a.blocking++;
    if (f.gameTime.getTime() <= now.getTime() && f.betType !== "MLP" && FEED_NAMES.has(f.sport)) a.started = true;
  }
  const sports = Array.from(bySport.entries());
  const sum = (k: keyof Agg) => sports.reduce((s, [, a]) => s + (a[k] as number), 0);
  const net = sum("win_units") - sum("loss_units") + sum("live_win") - sum("live_loss");
  return {
    netCents: centsOf(net),
    counts: { winning: sum("w"), losing: sum("l"), tied: sum("t"), pending: sum("pending"), awaitingGrade: sum("awaiting"), settled: sum("graded") },
    movable: sum("movable"),
    blocking: sum("blocking"),
    started: sports.some(([, a]) => a.started),
    bySport: Object.fromEntries(
      sports.map(([s, a]) => [s, { netCents: centsOf(a.win_units - a.loss_units + a.live_win - a.live_loss), winning: a.w, losing: a.l, tied: a.t, pending: a.pending, awaitingGrade: a.awaiting, graded: a.graded }])
    ),
  };
}

// What `ins` writes for a user: "live" (source 1), "final" (source 4) or nothing. A user with no
// slate pick has no `pu` row at all.
// `changed`: the net, awaiting or graded differs from the user's last row (one row for the step at a final).
function writeRule(m: ReturnType<typeof sqlMirror>, hasOpenLiveRow: boolean, changed = false): "live" | "final" | null {
  if (Object.keys(m.bySport).length === 0) return null;
  if (m.movable > 0 && m.started) return "live";
  if (m.movable === 0 && m.blocking > 0 && changed) return "live";
  if (m.movable === 0 && m.blocking === 0 && hasOpenLiveRow) return "final";
  return null;
}

// The cron's whole path for a set of picks: distinct keys of the PENDING handled picks, valued once.
function cronPath(all: Fixture[], now: Date) {
  const distinct = new Map<string, BetKeyColumns>();
  for (const f of all) if (inSlate(f) && f.status === "PENDING" && f.betType !== "MLP" && FEED_NAMES.has(f.sport)) distinct.set(keyString(keyColumns(f)), keyColumns(f));
  const keys = Array.from(distinct.values());
  const codes = valueKeys(keys, KEY_OF_ID, scores, now);
  const codeByKey = new Map(keys.map((k, i) => [keyString(k), codes[i]]));
  return { keys, codeByKey, mirror: sqlMirror(all, codeByKey, now) };
}

const stateOfCode: Record<KeyCode, string> = { W: "WINNING", L: "LOSING", T: "TIED", P: "PENDING", X: "PENDING", H: "PENDING", AW: "AWAITING_GRADE", AL: "AWAITING_GRADE", AP: "AWAITING_GRADE", AN: "AWAITING_GRADE" };

// ===========================================================================
// A. The refactor changes nothing
{
  const rows = slate.filter(inSlate).map(clientRow);
  const now = computeLivePortfolio(rows, scores, NOW);
  const ref = legacyPortfolio(rows, scores, NOW);
  check("A. computeLivePortfolio == main's, every field and every pick's state + label (mixed 4-sport slate)", full(now), full(ref));
  check("...sanity: the slate's counts", now.counts, { winning: 9, losing: 5, tied: 2, pending: 8, awaitingGrade: 4, settled: 5 });
  const states = (id: string) => now.perPick.get(id)?.state;
  const byDetail = (d: string) => slate.find((f) => f.betDetail === d)!.id;
  check("...reversed feed (Pistons listed home): Bulls ML winning, Bulls -5.5 pending in Q1", [states(slate[13].id), states(byDetail("Bulls -5.5"))], ["WINNING", "PENDING"]);
  check("...MLB doubleheader: game 2 live (winning), game 1 final (awaiting)", [states(slate[23].id), states(slate[26].id)], ["WINNING", "AWAITING_GRADE"]);
}

// ===========================================================================
// B. Each key valued once == each pick valued on its own
{
  const rows = slate.filter(inSlate).map(clientRow);
  const perPick = computeLivePortfolio(rows, scores, NOW).perPick;
  const { keys, codeByKey } = cronPath(slate, NOW);
  let mismatches = 0;
  const detail: string[] = [];
  for (const f of slate.filter(inSlate)) {
    if (f.status !== "PENDING" || f.betType === "MLP" || !FEED_NAMES.has(f.sport)) continue;
    const code = codeByKey.get(keyString(keyColumns(f)))!;
    if (stateOfCode[code] !== perPick.get(f.id)?.state) {
      mismatches++;
      detail.push(f.id + ":" + code + "/" + perPick.get(f.id)?.state);
    }
  }
  check("B. every PENDING pick's key state == its per-pick state " + detail.join(","), mismatches, 0);

  const codesFor = (pred: (f: Fixture) => boolean) => slate.filter(pred).map((f) => codeByKey.get(keyString(keyColumns(f))));
  check("...codes: winning / losing / tied", [codesFor((f) => f.odds === -145)[0], codesFor((f) => f.betDetail === "Under 145.5")[0], codesFor((f) => f.odds === -105)[0]], ["W", "L", "T"]);
  check("...a Q1 spread, a scheduled game, a pick before its game: P (movable)", [codesFor((f) => f.betDetail === "Bulls -5.5")[0], codesFor((f) => f.homeTeam === PHX[0] && inSlate(f))[0], codesFor((f) => f.homeTeam === "Orlando Magic" && f.gameTime.getTime() > T)[0]], ["P", "P", "P"]);
  // Full-game totals under their line go by pace (lib/settle.ts livePaceOutcome), in the cron as on the page.
  check("...totals by pace: NBA Over 180.5 ahead of pace W, NFL Over 44.5 behind pace (17 at Q2 2:00 projects ~36) L", [codesFor((f) => f.betDetail === "Over 180.5")[0], codesFor((f) => f.betDetail === "Over 44.5")[0]], ["W", "L"]);
  check("...a live prop (no settle), postponed, started with no feed game: X (can't move)", [codesFor((f) => f.betType === "PLAYER_PROP")[0], codesFor((f) => f.homeTeam === SAC[0])[0], codesFor((f) => f.homeTeam === "Orlando Magic" && f.gameTime.getTime() < T)[0]], ["X", "X", "X"]);
  check("...finals: AW / AL / AP", [codesFor((f) => f.odds === -160)[0], codesFor((f) => f.odds === 110 && f.homeTeam === DEN[0])[0], codesFor((f) => f.betDetail === "Nuggets -2" && f.status === "PENDING")[0]], ["AW", "AL", "AP"]);
  check("...MLP and EPL are never keys", keys.some((k) => k.betType === "MLP" || k.sportId === SPORT_ID.EPL), false);

  // Ten users holding the same markets at different stakes and prices: the same keys, valued once.
  const crowd: Fixture[] = [];
  for (let u = 0; u < 10; u++) for (const f of slate) crowd.push({ ...f, id: f.id + "-u" + u, userId: "u" + u, units: f.units + u * 0.5, odds: f.odds === 0 ? 0 : f.odds < 0 ? f.odds - u * 5 : f.odds + u * 5 });
  check("...10 users x the slate: still one key per market (the same " + keys.length + " keys)", cronPath(crowd, NOW).keys.length, keys.length);
  check("...valueBetKey is pure: a key valued twice gives the same answer", JSON.stringify(valueBetKey(clientRow(slate[5]), scores, NOW)) === JSON.stringify(valueBetKey(clientRow(slate[5]), scores, NOW)), true);
  check("codeOf: AWAITING_GRADE with no outcome -> AN", codeOf({ state: "AWAITING_GRADE", settle: null, movable: false, inPlay: false, scoreLabel: null }), "AN");
}

// ===========================================================================
// C. The SQL aggregate (mirrored) == the page's value
{
  const rows = slate.filter(inSlate).map(clientRow);
  const client = computeLivePortfolio(rows, scores, NOW);
  const { mirror } = cronPath(slate, NOW);
  check("C. mixed slate: net cents == the page's", mirror.netCents, Math.round(client.netUnits * 100));
  check("...the six counts == the page's", mirror.counts, client.counts);
  const nba = slate.filter((f) => f.sport === "NBA" && inSlate(f)).map(clientRow);
  const nbaClient = computeLivePortfolio(nba, scores, NOW);
  check("...bySport NBA == the page's value over the NBA picks alone", mirror.bySport.NBA, {
    netCents: Math.round(nbaClient.netUnits * 100),
    winning: nbaClient.counts.winning,
    losing: nbaClient.counts.losing,
    tied: nbaClient.counts.tied,
    pending: nbaClient.counts.pending,
    awaitingGrade: nbaClient.counts.awaitingGrade,
    graded: nbaClient.counts.settled,
  });
  check("...bySport has one entry per sport the user has on the slate (EPL included)", Object.keys(mirror.bySport).sort(), ["EPL", "MLB", "NBA", "NFL", "NHL"]);
  const sumOf = (f: "winning" | "pending" | "graded") => Object.values(mirror.bySport).reduce((s, x) => s + x[f], 0);
  check("...bySport counts add up to the totals", [sumOf("winning"), sumOf("pending"), sumOf("graded")], [mirror.counts.winning, mirror.counts.pending, mirror.counts.settled]);

  // 2,000 random NBA slates: prices, stakes, sides, games, statuses.
  let rnd = 12345;
  const rand = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648;
  const odds = () => (rand() < 0.5 ? -Math.round(100 + rand() * 400) : Math.round(100 + rand() * 600));
  const units = () => Math.round((0.1 + rand() * 4.9) * 100) / 100;
  let netMismatch = 0;
  let countMismatch = 0;
  let refMismatch = 0;
  for (let i = 0; i < 2000; i++) {
    const n = 5 + Math.floor(rand() * 40);
    const fs: Fixture[] = [];
    for (let k = 0; k < n; k++) {
      const x = rand();
      const status: Status = x < 0.3 ? "WIN" : x < 0.5 ? "LOSS" : x < 0.55 ? "PUSH" : "PENDING";
      const y = rand();
      const g = y < 0.35 ? LAL : y < 0.6 ? DEN : y < 0.8 ? NYK : CHI;
      const startMs = g === LAL ? T - H : g === DEN ? T - 3 * H : g === NYK ? T - 0.5 * H : T - 0.1 * H;
      const z = rand();
      const market = z < 0.5 ? {} : z < 0.75 ? { betType: "SPREAD", betDetail: g[0].split(" ").pop() + " -4.5", line: -4.5 } : { betType: "TOTAL", betDetail: (rand() < 0.5 ? "Over " : "Under ") + "150.5", line: 150.5, pickedSide: null };
      fs.push(pick({ ...at(g, startMs), ...market, status, odds: odds(), units: units(), pickedSide: "pickedSide" in market ? null : rand() < 0.5 ? "HOME" : "AWAY" }));
    }
    const rows = fs.map(clientRow);
    const client = computeLivePortfolio(rows, scores, NOW);
    if (JSON.stringify(full(client)) !== JSON.stringify(full(legacyPortfolio(rows, scores, NOW)))) refMismatch++;
    const { mirror } = cronPath(fs, NOW);
    if (mirror.netCents !== Math.round(client.netUnits * 100)) netMismatch++;
    if (JSON.stringify(mirror.counts) !== JSON.stringify(client.counts)) countMismatch++;
  }
  check("2,000 random slates: computeLivePortfolio == main's every time", refMismatch, 0);
  check("...the keyed SQL path's counts == the page's every time", countMismatch, 0);
  check("...the keyed SQL path's net cents == the page's every time", netMismatch, 0);
}

// ===========================================================================
// D. The write rule
{
  const rule = (fs: Fixture[], hasOpenLiveRow: boolean, now = NOW) => writeRule(cronPath(fs, now).mirror, hasOpenLiveRow);
  check("D. the mixed slate: a live row", rule(slate, false), "live");

  const graded = [pick({ ...at(DEN, T - 3 * H), status: "WIN" }), pick({ ...at(DEN, T - 3 * H), status: "LOSS" })];
  const mlp = pick({ ...at(LAL, T - H), betType: "MLP", betDetail: "4-leg MLP", odds: 900 });
  check("an MLP pending + graded picks, after live rows: the final row", rule([...graded, mlp], true), "final");
  check("...and nothing more once it's written (the INSERT's NOT EXISTS: no open live row)", rule([...graded, mlp], false), null);
  check("...the MLP still counts as pending in that final row", cronPath([...graded, mlp], NOW).mirror.counts.pending, 1);

  const epl = pick({ homeTeam: "Arsenal", awayTeam: "Chelsea", gameTime: new Date(T - 3 * H), sport: "EPL" });
  check("an unsupported-league pick + graded picks: the final row, then nothing all evening", [rule([...graded, epl], true), rule([...graded, epl], false), rule([...graded, epl], false, new Date(T + 3 * H))], ["final", null, null]);
  check("an unsupported-league pick alone, started: never a row", rule([epl], false), null);
  check("an MLP alone, started: never a row", rule([mlp], false), null);

  const awaiting = [...graded, pick({ ...at(DEN, T - 3 * H), odds: -160 })];
  check("only a final awaiting its grade left: no row (no flat tail) and no final yet", rule(awaiting, true), null);
  check("...but the step itself gets one row when it changed the number", writeRule(cronPath(awaiting, NOW).mirror, true, true), "live");
  check("a postponed pick left: no row, and the final waits for it (grading handles it)", rule([...graded, pick({ ...at(SAC, T - 2 * H) })], true), null);
  check("a live game: a row", rule([...graded, pick({ ...at(LAL, T - H) })], false), "live");
  check("between games (one final awaiting, one later today): still a row", rule([...awaiting, pick({ ...at(PHX, T + 3 * H) })], false), "live");
  check("nothing started yet: no row", rule([pick({ ...at(PHX, T + 3 * H) })], false), null);
  check("nothing on the slate: no row", rule([], true), null);
}

// ===========================================================================
// E. Windows, bySport, dates
{
  const w = keyWindow(games.basketball_nba, NOW, SLATE_START, SLATE_END)!;
  check("E. keyWindow: from 6 h before the earliest started game (DEN, -3 h) to 6 h after the latest (CHI, -0.1 h)", [w.lo, w.hi], [Math.max(SLATE_START.getTime(), T - 9 * H), Math.min(SLATE_END.getTime() - 1, T - 0.1 * H + 6 * H)]);
  check("...a feed with only scheduled games: null (nothing to read)", keyWindow([games.basketball_nba[4]], NOW, SLATE_START, SLATE_END), null);
  const delayed = game("g-d", "A", "B", T - 0.2 * H, "preview", null, null);
  check("...a scheduled game past its start (a delay) counts", keyWindow([delayed], NOW, SLATE_START, SLATE_END) !== null, true);
  check("...postponed only: null", keyWindow([games.basketball_nba[5]], NOW, SLATE_START, SLATE_END), null);

  check("bySport field order", BY_SPORT_FIELDS, ["netCents", "winning", "losing", "tied", "pending", "awaitingGrade", "graded"]);
  const snap = { netCents: -125, winning: 1, losing: 2, tied: 0, pending: 3, awaitingGrade: 1, graded: 4 };
  const enc = encodeBySport({ NBA: snap });
  check("encode: {v, s: {sport: array in field order}}", enc, { v: BY_SPORT_VERSION, s: { NBA: [-125, 1, 2, 0, 3, 1, 4] } });
  check("decode(encode(x)) == x", decodeBySport(enc), { NBA: snap });
  check("decode refuses another version, a short array, a non-integer", [decodeBySport({ v: 2, s: {} }), decodeBySport({ v: 1, s: { NBA: [1, 2] } }), decodeBySport({ v: 1, s: { NBA: [1.5, 0, 0, 0, 0, 0, 0] } }), decodeBySport(null)], [null, null, null, null]);

  const sixCT = new Date("2026-12-07T12:02:00Z");
  check("rollup steps 0..2: today-3, today-4, today-5 (today + 2 prior stay at 5 min)", [0, 1, 2].map((s) => rollupSlate(sixCT, s)), ["2026-12-04", "2026-12-03", "2026-12-02"]);
  check("cleanup: slates before today-30 go", cleanupCutoffDayKey(sixCT), "2026-11-07");
  check("6:02 CST (12:02Z, Dec): maintenance step 0", [chicagoHour(sixCT), maintenanceDue(sixCT), maintenanceStep(sixCT)], [6, true, 0]);
  const at = (m: string) => maintenanceStep(new Date(`2026-12-07T12:${m}:00Z`));
  check("6:07 / 6:12 / 6:17 CST: steps 1, 2, 3 (one step per run)", [at("07"), at("12"), at("17")], [1, 2, 3]);
  check("6:22 CST on: no more steps that hour", [cleanupDue(new Date("2026-12-07T12:22:00Z")), at("22"), at("57")], [true, null, null]);
  check("4 steps: 3 rollups + the cleanup", MAINTENANCE_STEPS, 4);
  check("6:02 CDT (11:02Z, July): maintenance runs", maintenanceDue(new Date("2026-07-01T11:02:00Z")), true);
  check("5:57 CST / 7:02 CST: not due", [maintenanceDue(new Date("2026-12-07T11:57:00Z")), maintenanceDue(new Date("2026-12-07T13:02:00Z"))], [false, false]);
  check("at the maintenance hour the default day has already rolled over (4 AM ET)", easternDefaultDayKey(sixCT), "2026-12-07");
}

// ===========================================================================
// F. Prod 2026-12-07: Avalanche at Islanders (2-1 shootout), eight picks. Final but ungraded, then graded.
{
  const COL = ["New York Islanders", "Colorado Avalanche"] as const;
  const nhl = (p: Partial<Fixture>) => pick({ ...at(COL, T - 3 * H), sport: "NHL", ...p });
  const ml = () => nhl({ pickedSide: "AWAY", odds: -148 });
  const eight: Fixture[] = [
    ml(), ml(), ml(), ml(),
    nhl({ betType: "SPREAD", betDetail: "Islanders +1.5", line: 1.5, odds: -198 }),
    nhl({ betType: "TOTAL", period: "FIRST_PERIOD", betDetail: "Over 1.5 1P", line: 1.5, pickedSide: null }),
    nhl({ betType: "PLAYER_PROP", betDetail: "Nazem Kadri over 2.5 total shots on goal", pickedSide: null }),
    nhl({ betType: "PLAYER_PROP", betDetail: "Artturi Lehkonen over 2.5 total shots on goal", pickedSide: null }),
  ];
  const finalGame = game("g-col", COL[0], COL[1], T - 3 * H, "final", 1, 2, { segments: [{ home: 0, away: 0 }, { home: 1, away: 1 }, { home: 0, away: 0 }] });
  const feed = { icehockey_nhl: toClientScores([finalGame]) };
  const ungraded = computeLivePortfolio(eight.map(clientRow), feed, NOW);
  check("F. final, ungraded: +2.21u (the two shot props can't settle from the score)", ungraded.netUnits, 2.21);
  check("...the tiles' winning / losing are the very results the number counts", [ungraded.awaiting, ungraded.counts.awaitingGrade], [{ won: 5, lost: 1, push: 0 }, 8]);
  const results: Status[] = ["WIN", "WIN", "WIN", "WIN", "WIN", "LOSS", "WIN", "LOSS"];
  const gradedRows = eight.map((f, i) => ({ ...f, status: results[i] }));
  const after = computeLivePortfolio(gradedRows.map(clientRow), feed, NOW);
  // /picks' settled net: unrounded per pick, rounded once.
  const picksNet = Math.round(gradedRows.reduce((s, f) => s + (f.status === "WIN" ? winUnits(f.units, f.odds) : -f.units), 0) * 100) / 100;
  check("graded: the Pulse total == /picks' net units (+2.12u, not the +2.14u of per-pick rounding)", [after.netUnits, picksNet], [2.12, 2.12]);
  check("...and the cron's row says the same", cronPath(gradedRows, NOW).mirror.netCents, 212);

  // A delayed or missing score is never 0-0 and never moves the number.
  const liveGame = game("g-col", COL[0], COL[1], T - 3 * H, "live", 1, 2, { period: 3 });
  const key = clientRow(eight[0]);
  const noScore = toClientScores([{ ...liveGame, scores: [{ name: COL[0], score: "0" }, { name: COL[1], score: "0" }], scoreMissing: true } as ScoreGame]);
  check("a score the feed didn't send reaches the valuation as no score", noScore[0].scores, null);
  check("...the key is unreadable (held), as is a league whose feed didn't arrive or has no game that day", [keyUnreadable(key, { icehockey_nhl: noScore }, NOW), keyUnreadable(key, {}, NOW), keyUnreadable(key, { icehockey_nhl: [] }, NOW), keyUnreadable(key, feed, NOW)], [true, true, true, false]);
  check("...the cron codes it H", valueKeys([keyColumns(eight[0])], KEY_OF_ID, { icehockey_nhl: noScore }, NOW), ["H"]);
  const held = holdScores({ icehockey_nhl: [liveGame] }, { icehockey_nhl: noScore });
  const winning = computeLivePortfolio([key], { icehockey_nhl: [liveGame] }, NOW).netUnits;
  check("a tab holds the last known score through it", computeLivePortfolio([key], held, NOW).netUnits, winning);
  const older = { ...liveGame, scores: null, status: "preview", fetchedAt: new Date(T - H).toISOString() } as ScoreGame;
  check("...through an older cached copy, a dropped game and a dropped league", [holdScores({ icehockey_nhl: [liveGame] }, { icehockey_nhl: [older] }), holdScores({ icehockey_nhl: [liveGame] }, { icehockey_nhl: [] }), holdScores({ icehockey_nhl: [liveGame] }, {})].map((s) => computeLivePortfolio([key], s, NOW).netUnits), [winning, winning, winning]);
}

check("GRADING_PICK_SELECT is main's 13 columns, unchanged (the due read is back on it)", Object.keys(GRADING_PICK_SELECT), ["id", "userId", "gameTime", "homeTeam", "awayTeam", "betDetail", "betType", "period", "line", "pickedSide", "gameNumber", "propMarket", "playerName"]);

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nALL CHECKS PASSED");
