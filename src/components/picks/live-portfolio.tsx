"use client";

// The /picks live portfolio: one score poll for today's started, ungraded picks,
// shared by the panel above the ledger and the ledger's per-row chips. The math
// is lib/live-portfolio.ts; this file is the poll, the clock and the layout.
//
// Network: one useSafePoll (25 s, paused while the tab is hidden) asking only
// for the sports that have a started, ungraded pick today. Before the first
// game starts nothing polls - a local timer wakes the page at the start time.
// The poll stops once every matched game is over. A game going final earns one
// debounced page refresh (FinalRefreshGate) so its official grade lands;
// an ordinary tick never refreshes the page.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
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
import { TINTS } from "@/components/dashboard/panel-shell";

type Ctx = {
  portfolio: LivePortfolio;
  visible: boolean;
  stale: boolean;
  points: LivePoint[];
  now: number;
};

const LivePortfolioContext = createContext<Ctx | null>(null);

// A ledger row's live chip, or null when the row isn't one of today's picks
// (or the page has no live portfolio).
export function useLivePickView(id: string): LivePickView | null {
  return useContext(LivePortfolioContext)?.portfolio.perPick.get(id) ?? null;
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
  children,
}: {
  rows: LivePortfolioRow[];
  userId: string;
  dayKey: string;
  filterKey: string;
  serverNowMs: number;
  children: ReactNode;
}) {
  const router = useRouter();
  const [now, setNow] = useState(serverNowMs);
  const [scores, setScores] = useState<ScoresBySport | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  const plan = useMemo(() => pollPlan(rows, new Date(now)), [rows, now]);
  const polling = plan.sportKeys.length > 0;

  // The clock: every 15 s while something is in play (window expiry, the stale
  // note); otherwise one timer to the next start. Timers only, no network.
  useEffect(() => {
    setNow(Date.now());
  }, []);
  useEffect(() => {
    if (polling) {
      const id = setInterval(() => setNow(Date.now()), ACTIVE_CLOCK_MS);
      return () => clearInterval(id);
    }
    if (plan.nextStartAt === null) return;
    const wait = Math.min(Math.max(plan.nextStartAt - Date.now() + 1_000, 1_000), MAX_TIMER_MS);
    const id = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(id);
  }, [polling, plan.nextStartAt]);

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
    const storage = safeLocalStorage();
    pruneLivePoints(storage, dayKey);
    setPoints(loadLivePoints(storage, storageKey));
    setLoadedKey(storageKey);
  }, [storageKey, dayKey]);
  const ready = loadedKey === storageKey && visible && (!polling || scores !== null);
  useEffect(() => {
    if (!ready) return;
    setPoints((prev) => {
      const next = appendLivePoint(prev, Date.now(), portfolio.netUnits);
      if (next !== prev) saveLivePoints(safeLocalStorage(), storageKey, next);
      return next;
    });
  }, [ready, portfolio.netUnits, storageKey]);

  const value = useMemo<Ctx>(() => ({ portfolio, visible, stale, points, now }), [portfolio, visible, stale, points, now]);

  return (
    <LivePortfolioContext.Provider value={value}>
      {polling && <ScorePoller key={plan.key} sportKeys={plan.sportKeys} rowsRef={rowsRef} onData={onData} />}
      {children}
    </LivePortfolioContext.Provider>
  );
}

const GREEN_LINE = "#16a34a";
const RED_LINE = "#dc2626";
const FLAT_LINE = "#64748b";

const signed = (v: number) => (v > 0.005 ? "+" : v < -0.005 ? "−" : "") + Math.abs(v).toFixed(2) + "u";
const tone = (v: number) => (v > 0.005 ? "text-[#15803D] dark:text-emerald-400" : v < -0.005 ? "text-[#B91C1C] dark:text-red-400" : "text-foreground");
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function LivePortfolioPanel() {
  const ctx = useContext(LivePortfolioContext);
  if (!ctx || !ctx.visible) return null;
  const { portfolio: p, stale, points } = ctx;
  const net = p.netUnits;
  const tint = net > 0.005 ? TINTS.green.card : net < -0.005 ? TINTS.red.card : TINTS.blue.card;
  const c = p.counts;
  const countItems: [string, number, string][] = [
    ["Winning", c.winning, "bg-[#16a34a]"],
    ["Losing", c.losing, "bg-[#dc2626]"],
    ["Tied", c.tied, "bg-[#94a3b8]"],
    ["Pending", c.pending, "bg-[#cbd5e1] dark:bg-slate-600"],
    ["Awaiting grade", c.awaitingGrade, "bg-[#a78bfa]"],
  ];

  return (
    <section aria-label="Live portfolio" className={"rounded-[18px] border px-5 pb-3 pt-4 sm:px-6 " + tint}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.08em] text-[#5B6275] dark:text-muted-foreground">
          <span className={"h-1.5 w-1.5 rounded-full " + (stale ? "bg-slate-400" : "animate-pulse bg-[#dc2626]")} aria-hidden="true" />
          Live portfolio · today
        </h2>
        <p className="text-[11.5px] font-medium text-[#5B6275] dark:text-muted-foreground">
          If every game ended at the current score{stale && <span className="ml-2 font-semibold text-amber-700 dark:text-amber-400">· Scores delayed</span>}
        </p>
      </div>

      <div className={"mt-3 flex flex-wrap gap-x-8 gap-y-4 transition-opacity " + (stale ? "opacity-50 grayscale" : "")}>
        <div className="flex min-w-[220px] flex-[1_1_220px] flex-col gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5B6275] dark:text-muted-foreground">Net units</p>
            <p className={"text-[34px] font-semibold leading-none tracking-[-0.02em] tabular-nums " + tone(net)}>{signed(net)}</p>
          </div>
          <div className="flex gap-6">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5B6275] dark:text-muted-foreground">ROI</p>
              <p className={"text-[17px] font-semibold tabular-nums " + tone(p.roiPct ?? 0)}>
                {p.roiPct === null ? "—" : (p.roiPct > 0 ? "+" : p.roiPct < 0 ? "−" : "") + Math.abs(p.roiPct).toFixed(1) + "%"}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5B6275] dark:text-muted-foreground">At risk</p>
              <p className="text-[17px] font-semibold tabular-nums text-foreground">{p.unitsAtRisk.toFixed(2)}u</p>
            </div>
          </div>
          <ul className="flex flex-wrap gap-x-3.5 gap-y-1 text-[12px] font-medium text-[#3A4152] dark:text-foreground/80">
            {countItems.map(([label, n, dot]) => (
              <li key={label} className={"flex items-center gap-1.5 tabular-nums " + (n === 0 ? "opacity-55" : "")}>
                <span className={"h-[7px] w-[7px] rounded-full " + dot} aria-hidden="true" />
                {n} {label.toLowerCase()}
              </li>
            ))}
            {c.settled > 0 && (
              <li className="flex items-center gap-1.5 tabular-nums">
                <span className="h-[7px] w-[7px] rounded-full bg-[#3A4152] dark:bg-slate-300" aria-hidden="true" />
                {c.settled} graded
              </li>
            )}
          </ul>
        </div>
        <div className="h-[150px] min-w-0 flex-[999_1_320px] text-slate-500 dark:text-slate-400">
          <LiveChart points={points} />
        </div>
      </div>
    </section>
  );
}

function LiveChart({ points }: { points: LivePoint[] }) {
  if (points.length === 0) {
    return <p className="flex h-full items-center justify-center text-[12px] font-medium text-muted-foreground">The curve starts with the first score</p>;
  }
  // One point draws as a dot; give the line a second, flat point so it reads.
  const data = points.length === 1 ? [points[0], { t: points[0].t + 60_000, v: points[0].v }] : points;
  const last = data[data.length - 1].v;
  const color = last > 0.005 ? GREEN_LINE : last < -0.005 ? RED_LINE : FLAT_LINE;
  const lo = Math.min(0, ...data.map((d) => d.v));
  const hi = Math.max(0, ...data.map((d) => d.v));
  const pad = Math.max((hi - lo) * 0.12, 0.25);
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <XAxis
          type="number"
          dataKey="t"
          domain={["dataMin", "dataMax"]}
          tickFormatter={clock}
          tick={{ fill: "currentColor", fontSize: 10.5 }}
          tickLine={false}
          axisLine={false}
          minTickGap={48}
          scale="time"
        />
        <YAxis
          type="number"
          domain={[Math.floor((lo - pad) * 4) / 4, Math.ceil((hi + pad) * 4) / 4]}
          tickFormatter={(v: number) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v) + "u"}
          tick={{ fill: "currentColor", fontSize: 10.5 }}
          tickLine={false}
          axisLine={false}
          width={40}
          tickCount={4}
        />
        <ReferenceLine y={0} stroke="#a8b3c4" strokeWidth={1} strokeDasharray="4 4" />
        <Tooltip cursor={{ stroke: "#94a3b8", strokeDasharray: "3 3" }} content={<LiveTip />} isAnimationActive={false} />
        <Line
          type="linear"
          dataKey="v"
          stroke={color}
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          dot={false}
          activeDot={{ r: 3.5, fill: color, stroke: "#ffffff", strokeWidth: 1.5 }}
          isAnimationActive
          animationDuration={700}
          animationEasing="ease-in-out"
        />
      </LineChart>
    </ResponsiveContainer>
  );
}

function LiveTip({ active, payload }: { active?: boolean; payload?: { payload: LivePoint }[] }) {
  const p = active && payload && payload.length > 0 ? payload[0].payload : null;
  if (!p) return null;
  return (
    <div className="rounded-lg border border-border bg-card/95 px-2.5 py-1.5 shadow-md backdrop-blur">
      <p className="text-[10.5px] font-medium text-muted-foreground">{clock(p.t)}</p>
      <p className={"text-[13px] font-semibold tabular-nums " + tone(p.v)}>{signed(p.v)}</p>
    </div>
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
