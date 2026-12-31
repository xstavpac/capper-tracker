// The /picks live portfolio: "if every game ended at the current score", for
// today's slate of individual picks. Hard numbers only, no probabilities.
//
//   - A graded pick (WIN / LOSS / PUSH) counts at its official net units.
//   - A live pick counts provisionally (provisionalOutcome, lib/settle.ts):
//     WINNING = +winUnits(units, odds), LOSING = -units, TIED = 0.
//     An over/under in play is called once the number has passed the line
//     (liveOverUnderOutcome): Over WINNING, Under LOSING. Below the line, a
//     full-game total or team total goes by its pace (livePaceOutcome: current
//     number / fraction of regulation played, against the line) once 10-15% of
//     regulation is played, and stays Pending (0, not at risk) before that.
//     Period totals stay Pending until the line is passed.
//     A spread in play stays Pending until its slice's first segment is done
//     (liveSpreadReady: Q1 / P1 / 10 NCAAB minutes / three innings, or halfway
//     through a 1H / F5 / quarter / period slice).
//   - A game that is final but not graded yet counts provisionally on the final
//     score (settleOutcome), shown as "Final · awaiting grade".
//   - Everything else (game not started, no feed match, a slice that hasn't
//     started, a market settleOutcome doesn't settle) is 0 and reads Pending.
//
// ROI = netUnits / unitsAtRisk x 100, where unitsAtRisk is the units of graded
// W/L/P picks plus live / awaiting-grade picks that currently settle WIN / LOSS
// / PUSH (recordStatsFromTotals' convention: pushes stay in the denominator).
// Pending picks are not at risk yet.
//
// Pure and client-safe. The poll guards (which sports to poll, when to stop,
// when a final transition earns a refresh) and the staleness rule live here
// too, so they are tested without a browser.
import { LIVE_WINDOW_MS, matchFeedGame } from "@/lib/pick-display";
import { mirrorScoreGame } from "@/lib/score-orientation";
import { provisionalOutcome, segmentFromLinescore, settleOutcome, winUnits, type SegmentScore, type SettleSpec } from "@/lib/settle";
import { MAX_GAME_TIME_DRIFT_MS } from "@/lib/game-time-drift";
import { easternDateKey } from "@/lib/dates";
import type { ScoreGame } from "@/server/data/odds";

// One of today's picks, as the server sends it (server/data/live-portfolio-rows.ts).
export type LivePortfolioRow = {
  id: string;
  units: number;
  odds: number;
  betType: string;
  line: number | null;
  // LIVE_SPORTS key, or null for a league the score feed doesn't carry.
  sportKey: string | null;
  homeTeam: string;
  awayTeam: string;
  gameTimeIso: string;
  gameNumber: number | null;
  // Stored PickStatus: PENDING, WIN, LOSS or PUSH (cancelled picks aren't sent).
  status: string;
  // Official net units, graded picks only.
  netUnits: number | null;
  // liveSettleSpec (grading.ts), resolved on the server in the pick's own home/away.
  spec: SettleSpec | null;
};

export type LivePickState = "WINNING" | "LOSING" | "TIED" | "PENDING" | "AWAITING_GRADE" | "SETTLED";

export type LivePickView = { state: LivePickState; scoreLabel: string | null };

export type LivePortfolio = {
  netUnits: number;
  roiPct: number | null;
  unitsAtRisk: number;
  counts: { winning: number; losing: number; tied: number; pending: number; awaitingGrade: number; settled: number };
  // Picks whose game is in progress: started, inside the live window, ungraded, and not over by the feed (a pick with
  // no feed game yet counts by its start time, so a load does not read "finished" before the first poll lands).
  inPlay: number;
  // Played picks by result: graded WIN / LOSS, plus final-but-ungraded picks by their provisional outcome.
  record: { won: number; lost: number };
  // The final-but-ungraded picks by their provisional outcome (the same one netUnits counts). One that doesn't
  // settle from the score (a player prop) is in none of the three.
  awaiting: { won: number; lost: number; push: number };
  // Pending picks that can still change value (BetKeyValue.movable): the cron keeps writing while there is one.
  movable: number;
  perPick: Map<string, LivePickView>;
  // Today's picks by league (row.sportKey; null keys are left out), in LIVE order of first appearance: the Market
  // Pulse card's League Breakdown row. Same valuation as netUnits, from the same rows and scores (no extra read).
  byLeague: LeagueLive[];
  // Distinct games with a pick in play (the card's "N games live").
  gamesLive: number;
};

export type LeagueLive = {
  sportKey: string;
  // Today's picks in the league (graded, in play and not started alike).
  picks: number;
  // Picks in play now (inPlay, as above).
  live: number;
  // Net units the way netUnits counts them: graded results, finals by their provisional result, live picks as if the game ended now.
  net: number;
  // Decided picks: graded WIN / LOSS, finals by their provisional result, and live picks winning / losing now.
  won: number;
  lost: number;
};

export type ScoresBySport = Record<string, ScoreGame[]>;

// Scores older than this are delayed: the page takes no new point from them.
export const STALE_SCORES_MS = 2 * 60 * 1000;

const round2 = (n: number) => Math.round(n * 100) / 100;

function scoreOf(g: ScoreGame, team: string): number | null {
  const raw = g.scores?.find((s) => s.name === team)?.score;
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

// The feed game for a pick, in the pick's own home/away (mirrored when the feed
// lists the teams the other way round), or null.
export function feedGameForPick(row: LivePortfolioRow, scoresBySport: ScoresBySport): ScoreGame | null {
  if (!row.sportKey) return null;
  const games = scoresBySport[row.sportKey];
  if (!games || games.length === 0) return null;
  const match = matchFeedGame(
    games,
    { homeTeam: row.homeTeam, awayTeam: row.awayTeam, gameTime: new Date(row.gameTimeIso), gameNumber: row.gameNumber },
    MAX_GAME_TIME_DRIFT_MS,
    row.sportKey
  );
  if (!match) return null;
  return match.orientation === "reversed" ? mirrorScoreGame(match.game) : match.game;
}

function fullScore(g: ScoreGame): SegmentScore | null {
  const home = scoreOf(g, g.homeTeam);
  const away = scoreOf(g, g.awayTeam);
  return home !== null && away !== null ? { home, away } : null;
}

const ORD = /^(\d+)/;

// The feed's current period, 1-based in the sport's own unit: ESPN's
// status.period, or MLB's inning ordinal ("6th"), else the linescore's length.
export function currentPeriod(g: ScoreGame): number | null {
  if (typeof g.period === "number" && g.period > 0) return g.period;
  const m = g.inningOrdinal ? ORD.exec(g.inningOrdinal) : null;
  if (m) return Number(m[1]);
  return g.segments && g.segments.length > 0 ? g.segments.length : null;
}

// The slice score segmentFromLinescore reads for this pick, or null. NRFI reads
// the first inning, whatever its stored period.
function sliceScore(spec: SettleSpec, sportKey: string, g: ScoreGame, full: SegmentScore): SegmentScore | null {
  const segs = Array.isArray(g.segments) ? g.segments : null;
  if (spec.betType === "NRFI") {
    const first = segs?.[0];
    return first && typeof first.home === "number" && typeof first.away === "number" ? { home: first.home, away: first.away } : null;
  }
  return segmentFromLinescore(spec.period, sportKey, segs, full);
}

function nickname(team: string): string {
  const parts = team.trim().split(/\s+/);
  return parts[parts.length - 1] || team;
}

const QUARTER_SPORTS = new Set(["basketball_nba", "basketball_wnba", "americanfootball_nfl", "americanfootball_ncaaf"]);

// "Q3 4:32", "2H 11:05", "P2 8:10", "OT", "T6" / "B6" / "Mid 6" / "End 6", "Final".
export function progressLabel(g: ScoreGame, sportKey: string): string | null {
  if (g.status === "final") return "Final";
  if (g.status !== "live") return null;
  if (sportKey === "baseball_mlb") {
    const n = g.inningOrdinal ? ORD.exec(g.inningOrdinal)?.[1] : undefined;
    if (!n) return null;
    const half = (g.inningHalf ?? "").toLowerCase();
    if (half.startsWith("top")) return "T" + n;
    if (half.startsWith("bot")) return "B" + n;
    if (half.startsWith("mid")) return "Mid " + n;
    if (half.startsWith("end")) return "End " + n;
    return "Inn " + n;
  }
  const p = typeof g.period === "number" ? g.period : null;
  if (p === null) return null;
  const regulation = QUARTER_SPORTS.has(sportKey) ? 4 : sportKey === "basketball_ncaab" ? 2 : sportKey === "icehockey_nhl" ? 3 : null;
  if (regulation === null) return null;
  let label: string;
  if (p > regulation) {
    const ot = p - regulation;
    label = sportKey === "icehockey_nhl" && ot >= 2 ? "SO" : ot === 1 ? "OT" : ot + "OT";
  } else {
    label = (QUARTER_SPORTS.has(sportKey) ? "Q" : sportKey === "basketball_ncaab" ? "" : "P") + p + (sportKey === "basketball_ncaab" ? "H" : "");
  }
  const clock = g.clock && g.clock.trim() ? g.clock.trim() : null;
  return clock ? label + " " + clock : label;
}

// "Q3 4:32 · Lakers 82–74 Celtics" (away first, the way the ledger lists a matchup).
export function scoreLabel(g: ScoreGame, sportKey: string, full: SegmentScore | null): string | null {
  const progress = progressLabel(g, sportKey);
  const score = full ? nickname(g.awayTeam) + " " + full.away + "–" + full.home + " " + nickname(g.homeTeam) : null;
  if (progress && score) return progress + " · " + score;
  return progress ?? score;
}

const isFinalStatus = (s: ScoreGame["status"]) => s === "final";
const isOverStatus = (s: ScoreGame["status"]) => s === "final" || s === "postponed" || s === "cancelled";

// ---------------------------------------------------------------------------
// One bet key, valued once

// Everything a PENDING pick's live state depends on - not its id, stake or price, which only scale
// the result. Every pick of the same market (same game, bet type, period, line, side, detail) has
// the same key, so the live-snapshots cron (server/data/live-snapshot-cron.ts) values each market
// once for every user who holds it. A LivePortfolioRow is a BetKey.
export type BetKey = Pick<LivePortfolioRow, "sportKey" | "homeTeam" | "awayTeam" | "gameTimeIso" | "gameNumber" | "spec">;

export type BetKeyValue = {
  state: Exclude<LivePickState, "SETTLED">;
  // AWAITING_GRADE only: the outcome on the final score (settleOutcome), or null when it doesn't settle.
  settle: "WIN" | "LOSS" | "PUSH" | null;
  // The pick can still change value: a spec the score can settle (specSettles - not a player prop)
  // on a game in play, or not started yet (a scheduled feed game, or no feed game yet and a start
  // time still ahead). False for a final, postponed or cancelled game, no spec or an unsettleable
  // one, a started pick the feed can't match, and a league the feed doesn't carry.
  movable: boolean;
  // computeLivePortfolio's inPlay: active (isActiveRow) and not on a game that is over.
  inPlay: boolean;
  scoreLabel: string | null;
};

// The state of one PENDING pick with this key: exactly the per-row valuation computeLivePortfolio
// has always done (it calls this for every PENDING row).
export function valueBetKey(key: BetKey, scoresBySport: ScoresBySport, now: Date): BetKeyValue {
  const g = feedGameForPick(key as LivePortfolioRow, scoresBySport);
  const startMs = new Date(key.gameTimeIso).getTime();
  const active = key.sportKey !== null && now.getTime() - startMs >= 0 && now.getTime() - startMs <= LIVE_WINDOW_MS;
  const inPlay = active && !(g && isOverStatus(g.status));
  const full = g ? fullScore(g) : null;
  const scoreLabelText = g && key.sportKey ? scoreLabel(g, key.sportKey, full) : null;
  const out = (state: BetKeyValue["state"], movable: boolean, settle: BetKeyValue["settle"] = null): BetKeyValue => ({
    state,
    settle,
    movable,
    inPlay,
    scoreLabel: scoreLabelText,
  });

  // Only a spec the score can settle ever leaves Pending (a player prop never does).
  const valuable = key.spec !== null && specSettles(key.spec);
  if (!g || !key.sportKey) return out("PENDING", key.sportKey !== null && valuable && startMs > now.getTime());

  if (isFinalStatus(g.status)) {
    // Final, not graded yet: provisional on the final score.
    const slice = key.spec && full ? sliceScore(key.spec, key.sportKey, g, full) : null;
    return out("AWAITING_GRADE", false, key.spec && slice ? settleOutcome(key.spec, slice.home, slice.away) : null);
  }

  if (g.status !== "live" || !key.spec) return out("PENDING", g.status === "preview" && valuable);

  const segment = full ? sliceScore(key.spec, key.sportKey, g, full) : null;
  const state = provisionalOutcome(key.spec, segment, {
    status: g.status,
    sportKey: key.sportKey,
    currentPeriod: currentPeriod(g),
    score: full,
    clock: g.clock ?? null,
    inningHalf: g.inningHalf ?? null,
  });
  return out(state, valuable);
}

// Whether settleOutcome settles this spec at some score: its result depends on the spec alone
// being complete (a side, a line, a total side), never on which score, so one score pair answers.
function specSettles(spec: SettleSpec): boolean {
  return settleOutcome(spec, 1, 0) !== null;
}

// ---------------------------------------------------------------------------
// Delayed and missing scores: hold, never value as 0

// A started pick the score should settle but can't be read right now: its league's feed didn't arrive, holds
// no game at all on the pick's day (a failed date request reads as "no events"), or its game is live / final
// with no score. Such a pick has no current value - the cron writes no row and the page keeps its last one.
// A pick one game of a full feed doesn't match is not this: it never had a value.
export function keyUnreadable(key: BetKey, scoresBySport: ScoresBySport, now: Date): boolean {
  if (!key.sportKey || !key.spec || !specSettles(key.spec)) return false;
  const start = new Date(key.gameTimeIso);
  const since = now.getTime() - start.getTime();
  if (since < 0 || since > LIVE_WINDOW_MS) return false;
  const games = scoresBySport[key.sportKey];
  if (!games) return true;
  const g = feedGameForPick(key as LivePortfolioRow, scoresBySport);
  if (g) return (g.status === "live" || g.status === "final") && !fullScore(g);
  const day = easternDateKey(start);
  return !games.some((x) => easternDateKey(new Date(x.commenceTime)) === day);
}

export function anyRowUnreadable(rows: LivePortfolioRow[], scoresBySport: ScoresBySport, now: Date): boolean {
  return rows.some((r) => r.status === "PENDING" && keyUnreadable(r, scoresBySport, now));
}

const started = (s: ScoreGame["status"]) => s === "live" || s === "final";

// The scores a tab goes by: the new read, except where it would lose what the tab already knows - a league or a
// started game that dropped out, a score that went missing, a game back to "not started", or an older copy served
// after a newer one (the shared score cache hands out expired entries). Those keep the last known game.
export function holdScores(held: ScoresBySport, next: ScoresBySport): ScoresBySport {
  const out: ScoresBySport = { ...held };
  for (const [sport, games] of Object.entries(next)) {
    const before = new Map((held[sport] ?? []).map((g) => [g.id, g]));
    const merged = games.map((g) => {
      const p = before.get(g.id);
      before.delete(g.id);
      if (!p) return g;
      const older = !!g.fetchedAt && !!p.fetchedAt && Date.parse(g.fetchedAt) < Date.parse(p.fetchedAt);
      const lostScore = started(p.status) && started(g.status) && !!p.scores && !g.scores;
      const unstarted = started(p.status) && g.status === "preview";
      return older || lostScore || unstarted ? p : g;
    });
    for (const p of Array.from(before.values())) if (started(p.status)) merged.push(p);
    out[sport] = merged;
  }
  return out;
}

// The feed's own status, not the clock, decides winning / losing (a delayed start reads Pending, not
// Winning); `now` only decides inPlay for a started pick the feed has not matched yet.
// The live-snapshots cron values the same keys with valueBetKey and does this sum in SQL
// (server/data/live-snapshot-cron.ts, writeSnapshots).
export function computeLivePortfolio(rows: LivePortfolioRow[], scoresBySport: ScoresBySport, now: Date): LivePortfolio {
  let net = 0;
  let risk = 0;
  const counts = { winning: 0, losing: 0, tied: 0, pending: 0, awaitingGrade: 0, settled: 0 };
  const perPick = new Map<string, LivePickView>();
  let inPlay = 0;
  const record = { won: 0, lost: 0 };
  const awaiting = { won: 0, lost: 0, push: 0 };
  let movable = 0;
  const leagues = new Map<string, LeagueLive>();
  const gamesInPlay = new Set<string>();
  // The league's running totals for one row (sportKey null: not in the breakdown).
  const lg = (row: LivePortfolioRow): LeagueLive => {
    const k = row.sportKey ?? "";
    let l = leagues.get(k);
    if (!l) leagues.set(k, (l = { sportKey: k, picks: 0, live: 0, net: 0, won: 0, lost: 0 }));
    return l;
  };

  for (const row of rows) {
    const league = lg(row);
    const netBefore = net;
    const wonBefore = record.won;
    const lostBefore = record.lost;
    const liveBefore = counts.winning;
    const losingBefore = counts.losing;
    const playBefore = inPlay;
    tally(row);
    league.picks++;
    league.net += net - netBefore;
    league.won += record.won - wonBefore + (counts.winning - liveBefore);
    league.lost += record.lost - lostBefore + (counts.losing - losingBefore);
    if (inPlay > playBefore) {
      league.live++;
      gamesInPlay.add((row.sportKey ?? "") + "|" + row.homeTeam + "|" + row.awayTeam + "|" + (row.gameNumber ?? 1));
    }
  }

  function tally(row: LivePortfolioRow) {
    if (row.status === "WIN") record.won++;
    else if (row.status === "LOSS") record.lost++;
    if (row.status === "WIN" || row.status === "LOSS" || row.status === "PUSH") {
      net += row.netUnits ?? (row.status === "WIN" ? winUnits(row.units, row.odds) : row.status === "LOSS" ? -row.units : 0);
      risk += row.units;
      counts.settled++;
      perPick.set(row.id, { state: "SETTLED", scoreLabel: null });
      return;
    }
    if (row.status !== "PENDING") return;

    const { state, settle, movable: moving, inPlay: playing, scoreLabel: label } = valueBetKey(row, scoresBySport, now);
    if (playing) inPlay++;
    // The cron's rule: an MLP never keeps a user's line moving.
    if (moving && row.betType !== "MLP") movable++;
    if (state === "PENDING") {
      counts.pending++;
      perPick.set(row.id, { state: "PENDING", scoreLabel: label });
      return;
    }

    if (state === "AWAITING_GRADE") {
      // Final, not graded yet: provisional on the final score.
      counts.awaitingGrade++;
      perPick.set(row.id, { state: "AWAITING_GRADE", scoreLabel: label });
      if (settle === "WIN") {
        net += winUnits(row.units, row.odds);
        record.won++;
        awaiting.won++;
      } else if (settle === "LOSS") {
        net -= row.units;
        record.lost++;
        awaiting.lost++;
      } else if (settle === "PUSH") {
        awaiting.push++;
      }
      if (settle) risk += row.units;
      return;
    }

    if (state === "WINNING") {
      counts.winning++;
      net += winUnits(row.units, row.odds);
    } else if (state === "LOSING") {
      counts.losing++;
      net -= row.units;
    } else {
      counts.tied++;
    }
    risk += row.units;
    perPick.set(row.id, { state, scoreLabel: label });
  }

  const netUnits = round2(net);
  const unitsAtRisk = round2(risk);
  return {
    netUnits,
    unitsAtRisk,
    roiPct: unitsAtRisk > 0 ? Math.round((net / risk) * 1000) / 10 : null,
    counts,
    inPlay,
    record,
    awaiting,
    movable,
    perPick,
    byLeague: Array.from(leagues.values())
      .filter((l) => l.sportKey !== "")
      .map((l) => ({ ...l, net: round2(l.net) })),
    gamesLive: gamesInPlay.size,
  };
}

// ---------------------------------------------------------------------------
// Poll guards

// An ungraded pick whose game has started and is still inside the live window:
// the only picks the poll exists for.
export function isActiveRow(row: LivePortfolioRow, now: Date): boolean {
  if (row.status !== "PENDING" || !row.sportKey) return false;
  const since = now.getTime() - new Date(row.gameTimeIso).getTime();
  return since >= 0 && since <= LIVE_WINDOW_MS;
}

export type PollPlan = {
  // Sports to request, sorted; empty = no poll at all.
  sportKeys: string[];
  // Changes whenever the set of active picks changes, so a poll that stopped
  // (everything final) starts again when another game starts.
  key: string;
  // Epoch ms of the next start among picks not started yet (a local timer
  // wakes the page then - no network before it), or null.
  nextStartAt: number | null;
};

export function pollPlan(rows: LivePortfolioRow[], now: Date): PollPlan {
  const active = rows.filter((r) => isActiveRow(r, now));
  const sportKeys = Array.from(new Set(active.map((r) => r.sportKey as string))).sort();
  let nextStartAt: number | null = null;
  for (const r of rows) {
    if (r.status !== "PENDING" || !r.sportKey) continue;
    const t = new Date(r.gameTimeIso).getTime();
    if (t > now.getTime() && (nextStartAt === null || t < nextStartAt)) nextStartAt = t;
  }
  return { sportKeys, key: active.map((r) => r.id).sort().join(","), nextStartAt };
}

// Stop when every active pick that matched a feed game is on a game that is
// over (final, postponed or cancelled): the feed has nothing left to change,
// and the final transition's one refresh brings in the grade. With no active
// picks at all there is nothing to poll for either.
export function shouldStopPoll(rows: LivePortfolioRow[], scoresBySport: ScoresBySport, now: Date): boolean {
  const active = rows.filter((r) => isActiveRow(r, now));
  if (active.length === 0) return true;
  let matched = 0;
  for (const r of active) {
    const g = feedGameForPick(r, scoresBySport);
    if (!g) continue;
    matched++;
    if (!isOverStatus(g.status)) return false;
  }
  return matched > 0;
}

// Feed game ids (per sport) of today's ungraded picks, with the status each
// was last seen in.
export function gameStatusesForRows(rows: LivePortfolioRow[], scoresBySport: ScoresBySport): Map<string, ScoreGame["status"]> {
  const out = new Map<string, ScoreGame["status"]>();
  for (const r of rows) {
    if (r.status !== "PENDING") continue;
    const g = feedGameForPick(r, scoresBySport);
    if (g) out.set(r.sportKey + ":" + g.id, g.status);
  }
  return out;
}

// One debounced router.refresh() per game that goes final while the page
// watches it - never on an ordinary tick. A game first seen already final is
// not a transition: GradeDuePicks grades those after paint.
//
// The default timer functions are wrappers, never the bare setTimeout / clearTimeout: the gate calls them as
// this.schedule(...) / this.cancel(...), and a browser's native setTimeout called with the gate as `this` throws
// "TypeError: Illegal invocation" (Node's does not, so only a real browser showed it). That throw, inside the
// score-tick effect on the first game going final, took down /live and /picks while games were live
// (lib/live-portfolio-strict-this-acceptance-test.ts).
const defaultSchedule = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => setTimeout(fn, ms);
const defaultCancel = (t: ReturnType<typeof setTimeout>): void => clearTimeout(t);

export class FinalRefreshGate {
  private last = new Map<string, ScoreGame["status"]>();
  private refreshed = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly refresh: () => void,
    private readonly debounceMs = 3_000,
    private readonly schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = defaultSchedule,
    private readonly cancel: (t: ReturnType<typeof setTimeout>) => void = defaultCancel
  ) {}

  // Feed one poll's statuses; returns the games that just went final.
  observe(statuses: Map<string, ScoreGame["status"]>): string[] {
    const fresh: string[] = [];
    for (const [id, status] of Array.from(statuses.entries())) {
      const prev = this.last.get(id);
      this.last.set(id, status);
      if (status !== "final" || prev === undefined || prev === "final" || this.refreshed.has(id)) continue;
      this.refreshed.add(id);
      fresh.push(id);
    }
    if (fresh.length > 0) {
      if (this.timer !== null) this.cancel(this.timer);
      this.timer = this.schedule(() => {
        this.timer = null;
        this.refresh();
      }, this.debounceMs);
    }
    return fresh;
  }

  dispose() {
    if (this.timer !== null) this.cancel(this.timer);
    this.timer = null;
  }
}

// ---------------------------------------------------------------------------
// Staleness

// The oldest fetchedAt among the feed games of picks still in play (live, not
// final), in epoch ms, or null when none carries one.
export function oldestLiveFetchedAt(rows: LivePortfolioRow[], scoresBySport: ScoresBySport): number | null {
  let oldest: number | null = null;
  for (const r of rows) {
    if (r.status !== "PENDING") continue;
    const g = feedGameForPick(r, scoresBySport);
    if (!g || g.status !== "live" || !g.fetchedAt) continue;
    const t = Date.parse(g.fetchedAt);
    if (Number.isFinite(t) && (oldest === null || t < oldest)) oldest = t;
  }
  return oldest;
}

export function scoresAreStale(fetchedAtMs: number | null, nowMs: number, thresholdMs = STALE_SCORES_MS): boolean {
  return fetchedAtMs !== null && nowMs - fetchedAtMs > thresholdMs;
}

// Whether the panel shows at all: today has a pick whose game has started, or
// a graded pick.
export function hasLiveOrSettled(rows: LivePortfolioRow[], now: Date): boolean {
  return rows.some((r) => r.status !== "PENDING" || new Date(r.gameTimeIso).getTime() <= now.getTime());
}
