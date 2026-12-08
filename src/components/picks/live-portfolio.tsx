"use client";

// The live portfolio: one score poll for today's started, ungraded picks. On /picks it feeds the
// ledger's per-row Winning / Losing chips; on the Live tab (components/live/live-pulse.tsx) it feeds
// the Picks Pulse chart (components/live/live-pulse-chart.tsx). The math is lib/live-portfolio.ts;
// this file is the poll and the clock.
//
// Network: on today's page only. One useSafePoll (25 s, paused while the tab is hidden) asking only for the
// sports that have a started, ungraded pick today. Before the first game starts
// nothing polls - a local timer wakes the page at the start time. The poll
// stops once every matched game is over, and leaving the page (unmount) aborts
// it. Past dates have no rows, so nothing polls. A game going final earns one debounced page refresh
// (FinalRefreshGate) so its official grade lands; an ordinary tick never
// refreshes the page.
//
// The Live line (lib/live-points.ts): the server's live_snapshots rows for today's
// slate plus this tab's own points at the cron's ticks. The rows are fetched once on
// load and again when the tab comes back into view (only rows newer than the
// newest held) - never polled. When they show more graded picks than the page holds,
// the page is refreshed once, so the number matches /picks. A delayed or missing score
// keeps the last known one (holdScores). The browser never writes a row: the
// live-snapshots cron (server/data/live-snapshot-cron.ts) writes every user's
// rows every 5 minutes. Only a page that draws the line (`chart`: the Live tab)
// reads the rows; /picks reads none.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ScoreGame } from "@/server/data/odds";
import { useSafePoll } from "@/lib/use-safe-poll";
import { fetchMultiSportLiveScores, LIVE_POLL_INTERVAL_MS } from "@/components/live/use-live-scores";
import {
  anyRowUnreadable,
  computeLivePortfolio,
  FinalRefreshGate,
  gameStatusesForRows,
  hasLiveOrSettled,
  holdScores,
  oldestLiveFetchedAt,
  pollPlan,
  scoresAreStale,
  shouldStopPoll,
  type LivePickView,
  type LivePortfolio,
  type LivePortfolioRow,
  type ScoresBySport,
} from "@/lib/live-portfolio";
import {
  mergeLivePoints,
  mergeServerAndLocal,
  newestT,
  pointsFromSnapshotRows,
  recordTick,
  type LivePoint,
  type SnapshotRow,
} from "@/lib/live-points";
import { busyWindows, type Busy } from "@/lib/live-pulse-chart";

// One sport's scores a page already polls itself (the Live tab's board poll). The provider reads them
// instead of requesting that sport again.
export type FeedScores = { sportKey: string; games: ScoreGame[] };

export type LivePortfolioCtx = {
  // The selected day is today (the ledger's live chips; the Live tab's Picks Pulse chart).
  available: boolean;
  // The slate day the rows and snapshot points belong to (YYYY-MM-DD, easternDefaultDayKey).
  dayKey: string;
  // The first read of today's snapshot rows has answered (rows or none, or failed); always true when no rows are read.
  snapshotsLoaded: boolean;
  portfolio: LivePortfolio;
  // At least one of today's picks has started or settled (else "No games in progress yet").
  visible: boolean;
  // The current net, or null while a started pick's score is delayed or missing (the line holds).
  current: number | null;
  points: LivePoint[];
  now: number;
  // When today's games were due to be on (lib/live-pulse-chart.ts: not idle time).
  busy: Busy;
  // Today's picks as rows (the Live banner's Picks Pulse card states): how many, and the earliest game time (epoch ms, null with no rows).
  slate: { total: number; firstStartMs: number | null };
};

const LivePortfolioContext = createContext<LivePortfolioCtx | null>(null);

// A ledger row's live chip, or null when the row isn't one
// of today's picks or the page has no live portfolio.
export function useLivePickView(id: string): LivePickView | null {
  return useContext(LivePortfolioContext)?.portfolio.perPick.get(id) ?? null;
}

export function useLivePortfolio(): LivePortfolioCtx | null {
  return useContext(LivePortfolioContext);
}

// Mounted only while there is something to poll, keyed by the set of active
// picks: a poll that stopped starts again when another game starts.
function ScorePoller({
  sportKeys,
  rowsRef,
  onData,
}: {
  sportKeys: string[];
  rowsRef: { current: LivePortfolioRow[] };
  onData: (data: ScoresBySport) => void;
}) {
  const { data } = useSafePoll<ScoresBySport>({
    fetcher: (signal) => fetchMultiSportLiveScores(sportKeys, signal),
    enabled: true,
    intervalMs: LIVE_POLL_INTERVAL_MS,
    stopWhen: (d) => shouldStopPoll(rowsRef.current, d, new Date()),
  });
  useEffect(() => {
    if (data) onData(data);
  }, [data, onData]);
  return null;
}

// Today's rows newer than `since` (all when null).
async function fetchSnapshotRows(dayKey: string, since: number | null, signal: AbortSignal): Promise<SnapshotRow[]> {
  const q = "day=" + encodeURIComponent(dayKey) + (since === null ? "" : "&since=" + since);
  const res = await fetch("/api/live/snapshots?" + q, { cache: "no-store", signal });
  if (!res.ok) throw new Error("live snapshots " + res.status);
  const data = await res.json();
  return Array.isArray(data?.rows) ? data.rows : [];
}

const ACTIVE_CLOCK_MS = 15_000;
const MAX_TIMER_MS = 30 * 60 * 1000;

export function LivePortfolioProvider({
  rows,
  dayKey,
  chart = false,
  serverNowMs,
  available,
  feed = null,
  refreshOnFinal = true,
  children,
}: {
  rows: LivePortfolioRow[];
  dayKey: string;
  // The page draws the live line (the Live tab's Picks Pulse chart, the user's whole slate): read today's
  // snapshot rows and keep this tab's own points. /picks only shows the ledger chips, so it reads none.
  chart?: boolean;
  serverNowMs: number;
  available: boolean;
  // The Live tab: the board's own score poll covers this sport, so this provider never requests it.
  feed?: FeedScores | null;
  // false on the Live tab: a final is still noted, but the page is not refreshed.
  refreshOnFinal?: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const [now, setNow] = useState(serverNowMs);
  const [polled, setScores] = useState<ScoresBySport | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const feedKey = feed?.sportKey ?? null;
  // The polled sports plus the feed's own sport, as one score set, holding the last known score of a game
  // whose newer read lost it.
  const heldRef = useRef<ScoresBySport>({});
  const scores = useMemo<ScoresBySport | null>(() => {
    const read = feed ? { ...(polled ?? {}), [feed.sportKey]: feed.games } : polled;
    if (!read) return null;
    heldRef.current = holdScores(heldRef.current, read);
    return heldRef.current;
  }, [polled, feed]);

  const plan = useMemo(() => pollPlan(rows, new Date(now)), [rows, now]);
  // Something is in play (clock, window expiry), and the part of it this provider has to request itself.
  const inPlay = available && plan.sportKeys.length > 0;
  const pollKeys = useMemo(() => plan.sportKeys.filter((k) => k !== feedKey), [plan.sportKeys, feedKey]);
  const polling = available && pollKeys.length > 0;

  // The clock, today only: every 15 s while something is in play (window
  // expiry, the stale note); otherwise one timer to the next start. Timers
  // only, no network.
  useEffect(() => {
    if (available) setNow(Date.now());
  }, [available]);
  useEffect(() => {
    if (!available) return;
    if (inPlay) {
      const id = setInterval(() => setNow(Date.now()), ACTIVE_CLOCK_MS);
      return () => clearInterval(id);
    }
    if (plan.nextStartAt === null) return;
    const wait = Math.min(Math.max(plan.nextStartAt - Date.now() + 1_000, 1_000), MAX_TIMER_MS);
    const id = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(id);
  }, [available, inPlay, plan.nextStartAt]);

  const gateRef = useRef<FinalRefreshGate | null>(null);
  if (gateRef.current === null) gateRef.current = new FinalRefreshGate(() => {
      if (refreshOnFinal) router.refresh();
    });
  useEffect(() => () => gateRef.current?.dispose(), []);

  // Server rows are read only for today's slate, on a page that draws the line (never written here).
  const snapshots = available && chart;

  // One score set seen (a poll tick, or the feed's own tick): a game going final earns its one refresh.
  const observe = useCallback((data: ScoresBySport) => {
    gateRef.current?.observe(gameStatusesForRows(rowsRef.current, data));
  }, []);
  const feedRef = useRef(feed);
  feedRef.current = feed;
  const polledRef = useRef(polled);
  polledRef.current = polled;
  const onData = useCallback(
    (data: ScoresBySport) => {
      setScores(data);
      setNow(Date.now());
      observe(feedRef.current ? { ...data, [feedRef.current.sportKey]: feedRef.current.games } : data);
    },
    [observe]
  );
  // The feed's own ticks (the board's poll): same bookkeeping, no request of ours.
  useEffect(() => {
    if (!feed || !available || plan.sportKeys.length === 0) return;
    setNow(Date.now());
    observe({ ...(polledRef.current ?? {}), [feed.sportKey]: feed.games });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed]);

  const portfolio = useMemo(() => computeLivePortfolio(rows, scores ?? {}, new Date(now)), [rows, scores, now]);
  const visible = hasLiveOrSettled(rows, new Date(now));
  // Nothing to value a started pick with (no scores yet, a league or a score missing): no current number.
  const known = useMemo(() => !anyRowUnreadable(rows, scores ?? {}, new Date(now)), [rows, scores, now]);
  const current = known ? portfolio.netUnits : null;

  // The server's rows: on load, then only newer ones each time the tab is shown again.
  const [serverPoints, setServerPoints] = useState<LivePoint[]>([]);
  const serverRef = useRef<LivePoint[]>([]);
  const [snapshotsAnswered, setSnapshotsAnswered] = useState(false);
  // Grading seen in the server rows that the page's own picks don't have yet: one refresh per new count.
  const settledRef = useRef(portfolio.counts.settled);
  settledRef.current = portfolio.counts.settled;
  const refreshedForRef = useRef(0);
  useEffect(() => {
    if (!snapshots) return;
    let ctrl: AbortController | null = null;
    const load = () => {
      ctrl?.abort();
      const mine = new AbortController();
      ctrl = mine;
      fetchSnapshotRows(dayKey, newestT(serverRef.current), mine.signal).then(
        (rows) => {
          if (mine.signal.aborted) return;
          setSnapshotsAnswered(true);
          if (rows.length === 0) return;
          serverRef.current = mergeLivePoints(serverRef.current, pointsFromSnapshotRows(rows));
          setServerPoints(serverRef.current);
          const graded = serverRef.current[serverRef.current.length - 1]?.g ?? 0;
          if (graded > settledRef.current && graded > refreshedForRef.current) {
            refreshedForRef.current = graded;
            router.refresh();
          }
        },
        () => {
          if (!mine.signal.aborted) setSnapshotsAnswered(true);
        }
      );
    };
    load();
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      ctrl?.abort();
    };
  }, [snapshots, dayKey, router]);

  // This tab's points, in memory only, taken at the cron's ticks under its write rule (recordTick), and only
  // from a current, readable score: a delayed one holds the line.
  const [localPoints, setLocalPoints] = useState<LivePoint[]>([]);
  // A tick's server row replaces this tab's point for it: mergeServerAndLocal.
  const points = useMemo(() => mergeServerAndLocal(serverPoints, localPoints), [serverPoints, localPoints]);
  const pointsRef = useRef(points);
  pointsRef.current = points;
  const watchingSinceRef = useRef(0);
  useEffect(() => {
    watchingSinceRef.current = Date.now();
  }, []);
  const ready = snapshots && snapshotsAnswered && visible && current !== null;
  useEffect(() => {
    if (!ready || current === null || document.visibilityState === "hidden") return;
    const at = Date.now();
    if (scores && scoresAreStale(oldestLiveFetchedAt(rows, scores), at)) return;
    const { winning, losing, tied } = portfolio.counts;
    const last = pointsRef.current[pointsRef.current.length - 1];
    setLocalPoints((prev) =>
      recordTick(prev, at, current, { movable: portfolio.movable > 0, on: winning + losing + tied > 0, since: watchingSinceRef.current, lastV: last?.v ?? null })
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, current, now]);

  const busy = useMemo(() => busyWindows(rows, now), [rows, now]);
  const slate = useMemo(() => {
    const times = rows.map((r) => Date.parse(r.gameTimeIso)).filter((t) => Number.isFinite(t));
    return { total: rows.length, firstStartMs: times.length > 0 ? Math.min(...times) : null };
  }, [rows]);

  const value = useMemo<LivePortfolioCtx>(
    () => ({ available, dayKey, snapshotsLoaded: !snapshots || snapshotsAnswered, portfolio, visible, current, points, now, busy, slate }),
    [available, dayKey, snapshots, snapshotsAnswered, portfolio, visible, current, points, now, busy, slate]
  );

  return (
    <LivePortfolioContext.Provider value={value}>
      {polling && <ScorePoller key={plan.key + "|" + feedKey} sportKeys={pollKeys} rowsRef={rowsRef} onData={onData} />}
      {children}
    </LivePortfolioContext.Provider>
  );
}

// The ledger row's chip for one of today's picks, replacing its Live / Pending /
// Grading pill. Score context sits on a small line under it.
export function LivePickChip({ view, fallbackScore }: { view: LivePickView; fallbackScore: string | null }) {
  const base = "inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold";
  const cls: Record<Exclude<LivePickView["state"], "SETTLED">, [string, string]> = {
    WINNING: ["Winning", "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400"],
    LOSING: ["Losing", "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-400"],
    TIED: ["Tied", "bg-[#E6E8EF] text-[#3A4152] dark:bg-white/10 dark:text-foreground"],
    PENDING: ["Pending", "pk-st bg-[#EEF0F4] text-[#5B6275] dark:bg-muted dark:text-muted-foreground"],
    AWAITING_GRADE: ["Final · awaiting grade", "bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300"],
  };
  if (view.state === "SETTLED") return null;
  const [label, tint] = cls[view.state];
  const context = view.scoreLabel ?? fallbackScore;
  return (
    <>
      <span className={base + " " + tint}>{label}</span>
      {context && <span className="max-w-[220px] truncate text-[10.5px] font-medium tabular-nums text-[#5B6275] dark:text-muted-foreground">{context}</span>}
    </>
  );
}
