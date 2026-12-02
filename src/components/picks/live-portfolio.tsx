"use client";

// The /picks live portfolio: one score poll for today's started, ungraded picks,
// shared by the Momentum card's Live mode (momentum-card.tsx) and the ledger's
// per-row chips. The math is lib/live-portfolio.ts; this file is the poll and
// the clock.
//
// Network: on today's page only, in both of the card's modes (Settled | Live
// only changes what the card draws; switching never starts or stops a poll).
// One useSafePoll (25 s, paused while the tab is hidden) asking only for the
// sports that have a started, ungraded pick today. Before the first game starts
// nothing polls - a local timer wakes the page at the start time. The poll
// stops once every matched game is over, and leaving the page (unmount) aborts
// it. Past dates have no rows, so nothing polls. A game going final earns one debounced page refresh
// (FinalRefreshGate) so its official grade lands; an ordinary tick never
// refreshes the page.
//
// The Live line (lib/live-points.ts): the server's live_snapshots rows for today's
// slate plus the points this tab draws in memory. The rows are fetched once on
// load and again when the tab comes back into view (only rows newer than the
// newest held) - never polled. An unfiltered tab also writes rows: one when a
// game it watches goes final, and one on a score tick when nothing was saved in
// the last 5 minutes (the server's insert enforces both gaps). A filtered view
// has its own net, so it neither reads nor writes rows: its line starts at load.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ScoreGame } from "@/server/data/odds";
import { useSafePoll } from "@/lib/use-safe-poll";
import { fetchMultiSportLiveScores, LIVE_POLL_INTERVAL_MS } from "@/components/live/use-live-scores";
import {
  computeLivePortfolio,
  FinalRefreshGate,
  gameStatusesForRows,
  hasLiveOrSettled,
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
  appendLivePoint,
  mergeLivePoints,
  mergeServerAndLocal,
  newestT,
  pointsFromSnapshotRows,
  SNAPSHOT_SOURCE,
  timedSnapshotDue,
  type LivePoint,
} from "@/lib/live-points";
import { liveWindowCutoff } from "@/lib/live-chart-window";

// One sport's scores a page already polls itself (the Live tab's board poll). The provider reads them
// instead of requesting that sport again.
export type FeedScores = { sportKey: string; games: ScoreGame[] };

export type LivePortfolioCtx = {
  // The selected day is today, so the Momentum card offers its Live mode.
  available: boolean;
  // The card shows its Live view. Display only: polling and chart points don't depend on it.
  live: boolean;
  setLive: (on: boolean) => void;
  portfolio: LivePortfolio;
  // At least one of today's picks has started or settled (else "No games in progress yet").
  visible: boolean;
  stale: boolean;
  points: LivePoint[];
  now: number;
  // Where the Live line starts (lib/live-chart-window.ts): the game time by which a quarter of these
  // rows' picks have started, or null with no rows.
  chartFrom: number | null;
  // Today's picks as rows (the Live banner's Picks Pulse card states): how many, and the earliest game time (epoch ms, null with no rows).
  slate: { total: number; firstStartMs: number | null };
};

const LivePortfolioContext = createContext<LivePortfolioCtx | null>(null);

// A ledger row's live chip (either card mode), or null when the row isn't one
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

// Today's rows newer than `since` (all when null), as [ts ms, netCents].
async function fetchSnapshotRows(dayKey: string, since: number | null, signal: AbortSignal): Promise<[number, number][]> {
  const q = "day=" + encodeURIComponent(dayKey) + (since === null ? "" : "&since=" + since);
  const res = await fetch("/api/live/snapshots?" + q, { cache: "no-store", signal });
  if (!res.ok) throw new Error("live snapshots " + res.status);
  const data = await res.json();
  return Array.isArray(data?.rows) ? data.rows : [];
}

function postSnapshot(dayKey: string, source: 2 | 3, p: LivePortfolio): void {
  const c = p.counts;
  const body = {
    day: dayKey,
    source,
    netCents: Math.round(p.netUnits * 100),
    counts: { winning: c.winning, losing: c.losing, tied: c.tied, pending: c.pending, awaitingGrade: c.awaitingGrade, graded: c.settled },
  };
  // Best effort: a failed write only means one fewer point on the server's line.
  fetch("/api/live/snapshots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => {});
}

const ACTIVE_CLOCK_MS = 15_000;
const MAX_TIMER_MS = 30 * 60 * 1000;

export function LivePortfolioProvider({
  rows,
  dayKey,
  unfiltered,
  serverNowMs,
  available,
  feed = null,
  refreshOnFinal = true,
  initialLive = false,
  children,
}: {
  rows: LivePortfolioRow[];
  dayKey: string;
  // No capper / sport / result / bet-type chip: the view whose net is the user's whole slate.
  unfiltered: boolean;
  serverNowMs: number;
  available: boolean;
  // The Live tab: the board's own score poll covers this sport, so this provider never requests it.
  feed?: FeedScores | null;
  // false on the Live tab: a final is still noted (its snapshot write), but the page is not refreshed.
  refreshOnFinal?: boolean;
  // /picks?momentum=live: the Momentum card opens on its Live view.
  initialLive?: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  // Not persisted: every load, and every move off today, starts on Settled.
  const [liveOn, setLiveOn] = useState(initialLive);
  useEffect(() => {
    if (!available) setLiveOn(false);
  }, [available]);
  const live = liveOn && available;
  const [now, setNow] = useState(serverNowMs);
  const [polled, setScores] = useState<ScoresBySport | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const feedKey = feed?.sportKey ?? null;
  // The polled sports plus the feed's own sport, as one score set.
  const scores = useMemo<ScoresBySport | null>(() => (feed ? { ...(polled ?? {}), [feed.sportKey]: feed.games } : polled), [polled, feed]);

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

  // Server rows are read and written only for today's slate, unfiltered.
  const snapshots = available && unfiltered;
  const snapshotsRef = useRef(snapshots);
  snapshotsRef.current = snapshots;
  // The newest snapshot this tab knows of (loaded, or written by it), for the 5-minute gap.
  const lastSavedRef = useRef<number | null>(null);
  const [writeReq, setWriteReq] = useState<{ source: 2 | 3; seq: number } | null>(null);
  const seqRef = useRef(0);

  // One score set seen (a poll tick, or the feed's own tick): a final earns its snapshot write, and
  // a timed one is due when nothing was saved in the last 5 minutes.
  const observe = useCallback((data: ScoresBySport) => {
    const finals = gateRef.current?.observe(gameStatusesForRows(rowsRef.current, data)) ?? [];
    if (!snapshotsRef.current) return;
    const t = Date.now();
    if (finals.length > 0) {
      lastSavedRef.current = t;
      setWriteReq({ source: SNAPSHOT_SOURCE.clientFinal, seq: ++seqRef.current });
    } else if (timedSnapshotDue(lastSavedRef.current, t)) {
      lastSavedRef.current = t;
      setWriteReq({ source: SNAPSHOT_SOURCE.clientTimed, seq: ++seqRef.current });
    }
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
  const stale = scores !== null && scoresAreStale(oldestLiveFetchedAt(rows, scores), now);

  // This tab's points, in memory only, recorded whenever today's page is open
  // (either card mode, so the Live line has no gap for time spent on Settled): a
  // point whenever the net moves. Held back until the first scores land while
  // games are in play, so a load doesn't plot a false drop to the settled-only net.
  const [localPoints, setLocalPoints] = useState<LivePoint[]>([]);
  const ready = available && visible && (!polling || polled !== null);
  useEffect(() => {
    if (!ready) return;
    setLocalPoints((prev) => appendLivePoint(prev, Date.now(), portfolio.netUnits));
  }, [ready, portfolio.netUnits]);

  // The server's rows: on load, then only newer ones each time the tab is shown again.
  const [serverPoints, setServerPoints] = useState<LivePoint[]>([]);
  const serverRef = useRef<LivePoint[]>([]);
  useEffect(() => {
    if (!snapshots) return;
    let ctrl: AbortController | null = null;
    const load = () => {
      ctrl?.abort();
      const mine = new AbortController();
      ctrl = mine;
      fetchSnapshotRows(dayKey, newestT(serverRef.current), mine.signal).then(
        (rows) => {
          if (mine.signal.aborted || rows.length === 0) return;
          serverRef.current = mergeLivePoints(serverRef.current, pointsFromSnapshotRows(rows));
          setServerPoints(serverRef.current);
          const newest = newestT(serverRef.current);
          if (newest !== null && (lastSavedRef.current === null || newest > lastSavedRef.current)) lastSavedRef.current = newest;
        },
        () => {}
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
  }, [snapshots, dayKey]);

  // A write asked for by a score tick, sent with the portfolio that tick produced.
  const portfolioRef = useRef(portfolio);
  portfolioRef.current = portfolio;
  useEffect(() => {
    if (!writeReq || !ready || !snapshotsRef.current) return;
    postSnapshot(dayKey, writeReq.source, portfolioRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [writeReq]);

  // Local points near a server row are dropped (device vs server clock): mergeServerAndLocal.
  const points = useMemo(() => mergeServerAndLocal(serverPoints, localPoints), [serverPoints, localPoints]);
  const chartFrom = useMemo(() => liveWindowCutoff(rows.map((r) => Date.parse(r.gameTimeIso))), [rows]);
  const slate = useMemo(() => {
    const times = rows.map((r) => Date.parse(r.gameTimeIso)).filter((t) => Number.isFinite(t));
    return { total: rows.length, firstStartMs: times.length > 0 ? Math.min(...times) : null };
  }, [rows]);

  const value = useMemo<LivePortfolioCtx>(
    () => ({ available, live, setLive: setLiveOn, portfolio, visible, stale, points, now, chartFrom, slate }),
    [available, live, portfolio, visible, stale, points, now, chartFrom, slate]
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
