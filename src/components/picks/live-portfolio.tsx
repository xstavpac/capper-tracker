"use client";

// The /picks live portfolio: one score poll for today's started, ungraded picks,
// shared by the Momentum card's Live mode (momentum-card.tsx) and the ledger's
// per-row chips. The math is lib/live-portfolio.ts; this file is the poll and
// the clock.
//
// Network: nothing at all until the Momentum card is switched to Live (the mode
// isn't saved; every page load starts on Settled). While Live: one useSafePoll
// (25 s, paused while the tab is hidden) asking only for the sports that have a
// started, ungraded pick today. Before the first game starts nothing polls - a
// local timer wakes the page at the start time. The poll stops once every
// matched game is over, on switching back to Settled, and on leaving the page
// (unmount aborts it). A game going final earns one debounced page refresh
// (FinalRefreshGate) so its official grade lands; an ordinary tick never
// refreshes the page.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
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
import { appendLivePoint, livePointsKey, loadLivePoints, pruneLivePoints, safeLocalStorage, saveLivePoints, type LivePoint } from "@/lib/live-portfolio-store";

export type LivePortfolioCtx = {
  // The selected day is today, so the Momentum card offers its Live mode.
  available: boolean;
  // Live mode is on: the only time anything here polls, ticks or records points.
  live: boolean;
  setLive: (on: boolean) => void;
  portfolio: LivePortfolio;
  // At least one of today's picks has started or settled (else "No games in progress yet").
  visible: boolean;
  stale: boolean;
  points: LivePoint[];
  now: number;
};

const LivePortfolioContext = createContext<LivePortfolioCtx | null>(null);

// A ledger row's live chip, or null when the row isn't one of today's picks,
// the page has no live portfolio, or the Momentum card is on Settled (no scores
// are fetched then, so the row keeps its ordinary pill).
export function useLivePickView(id: string): LivePickView | null {
  const ctx = useContext(LivePortfolioContext);
  return ctx?.live ? (ctx.portfolio.perPick.get(id) ?? null) : null;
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

const ACTIVE_CLOCK_MS = 15_000;
const MAX_TIMER_MS = 30 * 60 * 1000;

export function LivePortfolioProvider({
  rows,
  userId,
  dayKey,
  filterKey,
  serverNowMs,
  available,
  children,
}: {
  rows: LivePortfolioRow[];
  userId: string;
  dayKey: string;
  filterKey: string;
  serverNowMs: number;
  available: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  // Not persisted: every load, and every move off today, starts on Settled.
  const [liveOn, setLiveOn] = useState(false);
  useEffect(() => {
    if (!available) setLiveOn(false);
  }, [available]);
  const live = liveOn && available;
  const [now, setNow] = useState(serverNowMs);
  const [scores, setScores] = useState<ScoresBySport | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  const plan = useMemo(() => pollPlan(rows, new Date(now)), [rows, now]);
  const polling = live && plan.sportKeys.length > 0;

  // The clock, only while Live: every 15 s while something is in play (window
  // expiry, the stale note); otherwise one timer to the next start. Timers
  // only, no network.
  // Leaving Live drops the last scores, so coming back waits for fresh ones
  // instead of plotting a point from the old poll.
  useEffect(() => {
    if (live) setNow(Date.now());
    else setScores(null);
  }, [live]);
  useEffect(() => {
    if (!live) return;
    if (polling) {
      const id = setInterval(() => setNow(Date.now()), ACTIVE_CLOCK_MS);
      return () => clearInterval(id);
    }
    if (plan.nextStartAt === null) return;
    const wait = Math.min(Math.max(plan.nextStartAt - Date.now() + 1_000, 1_000), MAX_TIMER_MS);
    const id = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(id);
  }, [live, polling, plan.nextStartAt]);

  const gateRef = useRef<FinalRefreshGate | null>(null);
  if (gateRef.current === null) gateRef.current = new FinalRefreshGate(() => router.refresh());
  useEffect(() => () => gateRef.current?.dispose(), []);

  const onData = useCallback((data: ScoresBySport) => {
    setScores(data);
    setNow(Date.now());
    gateRef.current?.observe(gameStatusesForRows(rowsRef.current, data));
  }, []);

  const portfolio = useMemo(() => computeLivePortfolio(rows, scores ?? {}, new Date(now)), [rows, scores, now]);
  const visible = hasLiveOrSettled(rows, new Date(now));
  const stale = scores !== null && scoresAreStale(oldestLiveFetchedAt(rows, scores), now);

  // Chart points: the saved day, then a point whenever the net moves. Held back
  // until the first scores land while games are in play, so a reload doesn't
  // plot a false drop to the settled-only net.
  const storageKey = livePointsKey(userId, dayKey, filterKey);
  const [points, setPoints] = useState<LivePoint[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  useEffect(() => {
    if (!live) return;
    const storage = safeLocalStorage();
    pruneLivePoints(storage, dayKey);
    setPoints(loadLivePoints(storage, storageKey));
    setLoadedKey(storageKey);
  }, [live, storageKey, dayKey]);
  const ready = live && loadedKey === storageKey && visible && (!polling || scores !== null);
  useEffect(() => {
    if (!ready) return;
    setPoints((prev) => {
      const next = appendLivePoint(prev, Date.now(), portfolio.netUnits);
      if (next !== prev) saveLivePoints(safeLocalStorage(), storageKey, next);
      return next;
    });
  }, [ready, portfolio.netUnits, storageKey]);

  const value = useMemo<LivePortfolioCtx>(
    () => ({ available, live, setLive: setLiveOn, portfolio, visible, stale, points, now }),
    [available, live, portfolio, visible, stale, points, now]
  );

  return (
    <LivePortfolioContext.Provider value={value}>
      {polling && <ScorePoller key={plan.key} sportKeys={plan.sportKeys} rowsRef={rowsRef} onData={onData} />}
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
