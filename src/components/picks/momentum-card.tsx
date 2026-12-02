"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Area, AreaChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { buildLiveMomentum, buildMomentum, clockLabel, evenlySpaced, momentumMatchesTile, type MomentumEvent, type MomentumPoint } from "@/lib/momentum";
import { TrendingUpIcon } from "@/components/dashboard/cappers-icons";
import { TINTS } from "@/components/dashboard/panel-shell";
import { buildDailyMomentum, MOMENTUM_RANGES, type DailyNet, type MomentumRange } from "@/lib/momentum-daily";
import { loadMomentumDailyAction } from "@/server/actions/momentum-daily";
import { LoadError } from "@/components/load-error";
import { useLivePortfolio, type LivePortfolioCtx } from "@/components/picks/live-portfolio";

const GREEN_LINE = "#22a55a";
const RED_LINE = "#dc2626";

const u2 = (v: number) => (v > 0.005 ? "+" : v < -0.005 ? "−" : "") + Math.abs(v).toFixed(2) + "u";
const tickU = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v) + "u";
const dotColor = (v: number) => (v >= 0 ? "#16a34a" : RED_LINE);

const PILL = {
  up: { label: "Trending Up", cls: "bg-[#dcf3e4] text-[#137a3a] dark:bg-emerald-500/15 dark:text-emerald-300", dot: "#16a34a" },
  down: { label: "Trending Down", cls: "bg-[#fde0e0] text-[#b91c1c] dark:bg-red-500/15 dark:text-red-300", dot: RED_LINE },
  flat: { label: "Holding Flat", cls: "bg-[#eef1f6] text-[#334155] dark:bg-white/10 dark:text-slate-300", dot: "#64748b" },
} as const;

const LIVE_PILL = "bg-[#fde0e0] text-[#b91c1c] dark:bg-red-500/15 dark:text-red-300";
const SEG = "pk-seg flex shrink-0 rounded-full border border-border bg-card/60 p-0.5 text-sm font-semibold";
const segBtn = (on: boolean) => "whitespace-nowrap rounded-full px-3 py-1 " + (on ? "bg-foreground text-background" : "text-foreground/70 hover:text-foreground");
const toneText = (v: number) => (v < -0.005 ? "text-[#a01523] dark:text-red-400" : v > 0.005 ? "text-[#137a3a] dark:text-emerald-400" : "text-foreground");

// Today's Momentum: running net units across the day's graded picks, one point per grading minute.
// `events` are {gradedAt ms, units change} computed on the server from rows /picks already loaded
// (momentumEvents); the viewer's time zone is only known here, so the series is built after mount.
// On today's page the card also has a Live mode (Settled | Live, Settled on every load): the live
// portfolio's net "if every game ended at the current score" and its line, from the page's
// LivePortfolioProvider (live-portfolio.tsx), which polls scores on today's page in either mode.
export function MomentumCard({
  events,
  unstamped,
  uniqueEvents,
  uniqueUnstamped,
  tileNet,
  isToday,
  dayEnd,
  todayKey,
  rangeFilters,
}: {
  events: MomentumEvent[];
  unstamped: number;
  // The same series with each distinct bet counted once (uniqueMomentumEvents).
  uniqueEvents: MomentumEvent[];
  uniqueUnstamped: number;
  // The Net Units tile's number; the card's last point must equal it (dev-only warning otherwise).
  tileNet: number;
  isToday: boolean;
  // Epoch ms of the selected Eastern day's end (exclusive); late grades fold into the last in-day point.
  dayEnd?: number;
  // The 7D / 30D toggle shows only when both are given (today's view, bet-type chip off). todayKey ends the
  // window; rangeFilters are the page's capper / sport / result chips, which the daily query honours too.
  todayKey?: string;
  rangeFilters?: { capperId?: string; sportId?: string; status?: string };
}) {
  const uid = useId().replace(/:/g, "");
  const lp = useLivePortfolio();
  const canLive = isToday && !!lp?.available;
  const liveMode = canLive && !!lp?.live;
  const [tz, setTz] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    setNow(Date.now());
  }, []);

  const [mode, setMode] = useState<"all" | "unique">("all");
  const unique = mode === "unique";
  const canRange = isToday && !!todayKey && !!rangeFilters;
  const [range, setRange] = useState<"today" | MomentumRange>("today");
  const activeRange: "today" | MomentumRange = canRange ? range : "today";
  const ranged = activeRange !== "today";
  const filterKey = JSON.stringify(rangeFilters ?? {}) + "|" + (todayKey ?? "");
  // Daily rows per range and mode, fetched on first tap only (one grouped query, <= 30 rows) and kept for the page's life.
  const [daily, setDaily] = useState<Record<string, DailyNet[]>>({});
  const [failed, setFailed] = useState<string | null>(null);
  // Bumped by Retry: the failed range is asked for again.
  const [attempt, setAttempt] = useState(0);
  const dailyKey = activeRange + "|" + filterKey + (unique ? "|unique" : "");
  const dailyRows = ranged ? daily[dailyKey] : undefined;
  useEffect(() => {
    if (!ranged || daily[dailyKey]) return;
    let live = true;
    setFailed(null);
    loadMomentumDailyAction(activeRange, rangeFilters ?? {}, unique).then(
      (r) => {
        if (!live) return;
        // r is empty when the action was answered with an error page.
        if (r?.success) setDaily((d) => ({ ...d, [dailyKey]: r.rows }));
        else setFailed(dailyKey);
      },
      () => {
        if (live) setFailed(dailyKey);
      }
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ranged, dailyKey, attempt]);

  const m = useMemo(() => {
    if (ranged) return dailyRows && todayKey ? buildDailyMomentum(dailyRows, activeRange as MomentumRange, todayKey) : null;
    // Settled (one day): grading events evenly spaced on x (evenlySpaced), times labelled under a few of them.
    return tz ? evenlySpaced(buildMomentum(unique ? uniqueEvents : events, unique ? uniqueUnstamped : unstamped, { now, isToday, tz, dayEnd }), tz) : null;
  }, [ranged, dailyRows, activeRange, todayKey, events, unstamped, uniqueEvents, uniqueUnstamped, unique, now, isToday, tz, dayEnd]);

  useEffect(() => {
    // The Net Units tile is the all-picks total; the unique line is expected to differ from it.
    if (m && !ranged && !unique && process.env.NODE_ENV !== "production" && !momentumMatchesTile(m.net, tileNet)) {
      console.warn("[momentum] last point " + m.net + "u differs from the Net Units tile " + tileNet + "u");
    }
  }, [m, tileNet, unique, ranged]);

  // After a failed load the card keeps showing the last view it drew (same filters), headline and all,
  // so the numbers always match the chart; the toggles stay on what was asked for.
  const loadFailed = ranged && !dailyRows && failed === dailyKey;
  const lastDrawn = useRef<{ m: NonNullable<typeof m>; range: typeof activeRange; unique: boolean; filterKey: string } | null>(null);
  if (m) lastDrawn.current = { m, range: activeRange, unique, filterKey };
  const kept = loadFailed && lastDrawn.current?.filterKey === filterKey ? lastDrawn.current : null;
  const shown = kept ?? { m, range: activeRange, unique };
  const shownRanged = shown.range !== "today";
  const shownDays = shown.range === "7D" ? "7" : "30";

  // Live mode has no unique dedup (the live portfolio counts every pick), so it is always all picks.
  const liveM = useMemo(() => (liveMode && lp && tz ? buildLiveMomentum(lp.points, { now: lp.now, tz, current: lp.portfolio.netUnits, from: lp.chartFrom }) : null), [liveMode, lp, tz]);
  const net = liveMode && lp ? lp.portfolio.netUnits : shown.m ? shown.m.net : shownRanged || shown.unique ? 0 : tileNet;
  const down = net < 0;
  const pill = PILL[shown.m ? shown.m.trend : "flat"];

  // /picks?momentum=live (the Live banner's Picks Pulse link): the provider opened the card on Live; bring it into view once.
  const cardRef = useRef<HTMLElement>(null);
  const scrolledRef = useRef(false);
  useEffect(() => {
    if (scrolledRef.current || !canLive) return;
    if (new URLSearchParams(window.location.search).get("momentum") !== "live") return;
    scrolledRef.current = true;
    cardRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [canLive]);

  return (
    <section
      ref={cardRef}
      aria-label="Today's Momentum"
      className={
        // The /cappers panel container (panel-shell.tsx TINTS): green while up, red while down.
        "flex flex-wrap gap-x-7 gap-y-2 rounded-[18px] border px-5 pb-3 pt-5 sm:px-6 " + (down ? TINTS.red.card : TINTS.green.card)
      }
    >
      <div
        className={
          "flex min-w-[200px] flex-1 flex-col gap-6 sm:flex-none sm:basis-[256px] sm:gap-9 sm:border-r sm:pr-6 " +
          (down ? "border-[#f3d3d6] dark:border-red-500/25" : "border-[#d3ebdb] dark:border-emerald-500/25")
        }
      >
        <div className="flex items-center gap-2.5">
          <TrendingUpIcon className="h-[22px] w-[22px]" />
          <h2 className="min-w-0 whitespace-nowrap text-[18px] font-bold sm:text-[19px]">{shownRanged ? shownDays + "-Day Momentum" : isToday ? "Today's Momentum" : "Day's Momentum"}</h2>
        </div>
        <div>
          <p
            className={
              "text-[44px] font-bold leading-[1.05] tracking-[-0.02em] tabular-nums sm:text-[50px] " +
              (down ? "text-[#a01523] dark:text-red-400" : "text-[#137a3a] dark:text-emerald-400")
            }
          >
            {(net > 0 ? "+" : "") + net.toFixed(2) + "u"}
          </p>
          <p className="mt-1.5 text-base text-foreground/80">
            {liveMode ? "Live Net Units" : shownRanged ? "Net Units, last " + shownDays + " days" + (shown.unique ? " (unique)" : "") : shown.unique ? "Current Net Units (unique)" : "Current Net Units"}
          </p>
          {liveMode && lp && <LiveStats lp={lp} />}
        </div>
      </div>

      <div className="flex min-w-0 flex-[999_1_340px] flex-col">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          {/* One line of pill groups; on a narrow screen it scrolls sideways instead of wrapping. The
              vertical padding keeps the pills' shadows inside the scroll box. */}
          <div className="-my-2 flex min-w-0 max-w-full flex-nowrap items-center gap-2 overflow-x-auto py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {canLive && lp && (
              <div role="group" aria-label="Momentum source" className={SEG}>
                {(["settled", "live"] as const).map((k) => (
                  <button key={k} type="button" aria-pressed={(k === "live") === liveMode} onClick={() => lp.setLive(k === "live")} className={segBtn((k === "live") === liveMode)}>
                    {k === "settled" ? "Settled" : "Live"}
                  </button>
                ))}
              </div>
            )}
            {canRange && !liveMode && (
              <div role="group" aria-label="Momentum range" className={SEG}>
                {(["today", ...MOMENTUM_RANGES] as const).map((k) => (
                  <button key={k} type="button" aria-pressed={activeRange === k} onClick={() => setRange(k)} className={segBtn(activeRange === k)}>
                    {k === "today" ? "Today" : k}
                  </button>
                ))}
              </div>
            )}
            {!liveMode && (
              <div role="group" aria-label="Momentum picks" className={SEG}>
                {(["all", "unique"] as const).map((k) => (
                  <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)} className={segBtn(mode === k)}>
                    {k === "all" ? "All Picks" : "Unique Picks"}
                  </button>
                ))}
              </div>
            )}
          </div>
          {liveMode && lp ? (
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1">
              <p className="text-xs font-medium text-muted-foreground">
                If every game ended at the current score{lp.stale && <span className="ml-1.5 font-semibold text-amber-700 dark:text-amber-400">· Scores delayed</span>}
              </p>
              <span className={"pk-trend flex shrink-0 items-center gap-2 rounded-full px-3 py-[5px] text-sm font-semibold " + LIVE_PILL}>
                <span className={"h-[8px] w-[8px] rounded-full " + (lp.stale ? "bg-slate-400" : "animate-pulse bg-[#dc2626]")} aria-hidden="true" />
                Live
              </span>
            </div>
          ) : (
            <span className={"pk-trend ml-auto flex shrink-0 items-center gap-2 rounded-full px-3.5 py-[7px] text-sm font-semibold " + pill.cls}>
              <span className="h-[9px] w-[9px] rounded-full" style={{ background: pill.dot }} />
              {pill.label}
            </span>
          )}
        </div>
        <div className="relative -mt-2 h-[230px] w-full text-slate-600 dark:text-slate-300">
          {liveMode && lp ? (
            !lp.visible ? (
              <p className="flex h-full items-center justify-center text-sm font-medium text-muted-foreground">No games in progress yet</p>
            ) : liveM ? (
              <div className={"relative h-full transition-opacity " + (lp.stale ? "opacity-60 grayscale" : "")}>
                <Chart m={liveM} tz={tz ?? "UTC"} uid={uid} isToday down={down} ranged={false} curve="linear" />
                {liveM.earlier != null && (
                  // The quiet early part of the day is folded (lib/live-chart-window.ts): the net when the line starts.
                  <p className="pointer-events-none absolute left-[52px] top-3 text-[11px] font-medium tabular-nums text-muted-foreground">
                    {"Earlier: " + (liveM.earlier > 0 ? "+" : "") + liveM.earlier.toFixed(2) + "u"}
                  </p>
                )}
              </div>
            ) : (
              <p className="flex h-full items-center justify-center text-sm font-medium text-muted-foreground">Waiting for the first score…</p>
            )
          ) : shown.m ? (
            <Chart m={shown.m} tz={tz ?? "UTC"} uid={uid} isToday={isToday} down={down} ranged={shownRanged} />
          ) : ranged && !loadFailed ? (
            <p className="flex h-full items-center justify-center text-sm font-medium text-muted-foreground">Loading…</p>
          ) : null}
          {loadFailed && !liveMode && (
            // Over the kept chart's top edge; centred when there is no chart to keep.
            <div className={"absolute inset-x-0 z-10 " + (kept ? "top-3" : "top-1/2 -translate-y-1/2")}>
              <LoadError message={"Couldn't load " + activeRange} onRetry={() => setAttempt((a) => a + 1)} />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

// Live mode's left column under the number: ROI, at risk and where today's picks stand.
function LiveStats({ lp }: { lp: LivePortfolioCtx }) {
  const p = lp.portfolio;
  const c = p.counts;
  const counts: [string, number, string][] = [
    ["winning", c.winning, "bg-[#16a34a]"],
    ["losing", c.losing, "bg-[#dc2626]"],
    ["tied", c.tied, "bg-[#94a3b8]"],
    ["pending", c.pending, "bg-[#cbd5e1] dark:bg-slate-500"],
    ["awaiting grade", c.awaitingGrade, "bg-[#a78bfa]"],
    ["graded", c.settled, "bg-[#334155] dark:bg-slate-300"],
  ];
  const roi = p.roiPct;
  return (
    <div className="mt-4 flex flex-col gap-3">
      <div className="flex gap-7">
        <div>
          <p className="text-sm text-foreground/70">ROI</p>
          <p className={"text-xl font-bold tabular-nums " + toneText(roi ?? 0)}>{roi === null ? "—" : (roi > 0 ? "+" : roi < 0 ? "−" : "") + Math.abs(roi).toFixed(1) + "%"}</p>
        </div>
        <div>
          <p className="text-sm text-foreground/70">At Risk</p>
          <p className="text-xl font-bold tabular-nums">{p.unitsAtRisk.toFixed(2) + "u"}</p>
        </div>
      </div>
      <ul className="flex flex-wrap gap-x-3.5 gap-y-1 text-sm text-foreground/80">
        {counts.map(([label, n, dot]) => (
          <li key={label} className={"flex items-center gap-1.5 tabular-nums " + (n === 0 ? "opacity-55" : "")}>
            <span className={"h-[8px] w-[8px] rounded-full " + dot} aria-hidden="true" />
            {n + " " + label}
          </li>
        ))}
      </ul>
    </div>
  );
}

// `curve`: Live draws straight segments between snapshots (a smoothed curve would invent values between
// them); Settled / 7D / 30D keep the monotone curve.
function Chart({
  m,
  tz,
  uid,
  isToday,
  down,
  ranged,
  curve = "monotone",
}: {
  m: NonNullable<ReturnType<typeof buildMomentum>>;
  tz: string;
  uid: string;
  isToday: boolean;
  down: boolean;
  ranged: boolean;
  curve?: "monotone" | "linear";
}) {
  const tickLabel = new Map(m.xTicks.map((t) => [t.t, t.label]));
  const last = m.points[m.points.length - 1];
  const grid = down ? "#f2dfe1" : "#dcefe2";
  const lineId = "ml" + uid;
  const areaId = "ma" + uid;
  const stop = (share: number) => Math.round(share * 1000) / 10;

  return (
    <div className="relative h-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={m.points} margin={{ top: 12, right: 18, bottom: 0, left: 0 }}>
          <defs>
            {/* objectBoundingBox: the gradient spans the drawn shape, so the split sits on the 0u line */}
            <linearGradient id={lineId} x1="0" y1="0" x2="0" y2="1">
              <stop offset={stop(m.lineGreen) + "%"} stopColor={GREEN_LINE} />
              <stop offset={stop(m.lineGreen) + "%"} stopColor={RED_LINE} />
            </linearGradient>
            <linearGradient id={areaId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={m.areaGreen === 0 ? RED_LINE : GREEN_LINE} stopOpacity={m.areaGreen === 0 ? 0.05 : 0.26} />
              <stop offset={stop(m.areaGreen) + "%"} stopColor={m.areaGreen === 0 ? RED_LINE : GREEN_LINE} stopOpacity={0.05} />
              <stop offset={stop(m.areaGreen) + "%"} stopColor={RED_LINE} stopOpacity={0.06} />
              <stop offset="100%" stopColor={RED_LINE} stopOpacity={m.areaGreen === 1 ? 0.06 : 0.24} />
            </linearGradient>
          </defs>
          {m.xTicks.map((t) => (
            <ReferenceLine key={t.t} className="pk-grid" x={t.t} stroke={grid} strokeWidth={t.dayStart ? 2 : 1} ifOverflow="visible" />
          ))}
          <XAxis
            type="number"
            dataKey={m.even ? "x" : "t"}
            domain={[m.xStart, m.xEnd]}
            ticks={m.xTicks.map((t) => t.t)}
            tickFormatter={(v: number) => tickLabel.get(v) ?? ""}
            tick={{ fill: "currentColor", fontSize: 12.5 }}
            tickLine={false}
            axisLine={false}
            interval={0}
            allowDataOverflow
          />
          <YAxis
            type="number"
            domain={m.yDomain}
            ticks={m.yTicks}
            tickFormatter={tickU}
            tick={{ fill: "currentColor", fontSize: 12.5 }}
            tickLine={false}
            axisLine={false}
            width={44}
          />
          <ReferenceLine y={0} stroke="#a8b3c4" strokeWidth={1.25} strokeDasharray="5 5" />
          {m.tail && last && (
            // Live only: the last point is over 2 minutes old, so a dotted segment carries the line to the current value.
            <ReferenceLine
              className="pk-live-tail"
              segment={[{ x: last.t, y: last.v }, { x: m.tail.t, y: m.tail.v }]}
              stroke={dotColor(m.tail.v)}
              strokeWidth={2.5}
              strokeDasharray="2 6"
              strokeLinecap="round"
              ifOverflow="visible"
            />
          )}
          {!m.empty && (
            <Tooltip
              cursor={{ stroke: "#64748b", strokeDasharray: "3 3" }}
              content={<MomentumTip tz={tz} />}
              isAnimationActive={false}
            />
          )}
          <Area
            type={curve}
            dataKey="v"
            baseValue={0}
            // One colour needs no gradient (and a zero-height flat line has no bounding box to paint one on).
            stroke={m.lineGreen === 1 ? GREEN_LINE : m.lineGreen === 0 ? RED_LINE : "url(#" + lineId + ")"}
            strokeWidth={3}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill={"url(#" + areaId + ")"}
            isAnimationActive={false}
            dot={m.empty ? false : <Dot lastT={last.t} />}
            activeDot={<ActiveDot />}
          />
        </AreaChart>
      </ResponsiveContainer>
      {m.empty && (
        <p className="pointer-events-none absolute inset-0 flex items-center justify-center pb-6 text-sm font-medium text-muted-foreground">
          {ranged ? "No picks graded in this range" : isToday ? "No picks graded yet today" : "No picks graded this day"}
        </p>
      )}
    </div>
  );
}

type DotProps = { cx?: number; cy?: number; payload?: MomentumPoint; lastT?: number };

// Small dots on the points; the last one is bigger with a soft glow.
function Dot({ cx, cy, payload, lastT }: DotProps) {
  if (cx === undefined || cy === undefined || !payload) return <g />;
  const c = dotColor(payload.v);
  if (payload.t === lastT) {
    return (
      <g>
        <circle cx={cx} cy={cy} r={11} fill={c} fillOpacity={0.2} />
        <circle cx={cx} cy={cy} r={6} fill={c} stroke="#ffffff" strokeWidth={2} />
      </g>
    );
  }
  return <circle cx={cx} cy={cy} r={3.2} fill={c} />;
}

function ActiveDot({ cx, cy, payload }: DotProps) {
  if (cx === undefined || cy === undefined || !payload) return <g />;
  return <circle cx={cx} cy={cy} r={6} fill={dotColor(payload.v)} stroke="#ffffff" strokeWidth={2} />;
}

function MomentumTip({ active, payload, tz }: { active?: boolean; payload?: { payload: MomentumPoint }[]; tz: string }) {
  const p = active && payload && payload.length > 0 ? payload[0].payload : null;
  if (!p) return null;
  return (
    <div className="rounded-xl border border-border bg-card px-3 py-2 shadow-lg">
      <p className="text-xs font-semibold text-muted-foreground">{p.label ?? clockLabel(p.t, tz)}</p>
      <p className="mt-0.5 text-lg font-extrabold tabular-nums" style={{ color: dotColor(p.v) }}>
        {u2(p.v) + " net"}
      </p>
      <p className="mt-0.5 text-xs text-foreground/80 tabular-nums">
        {p.label !== undefined ? u2(p.change) + " that day" : p.prevT === null ? "Start" : u2(p.change) + " since " + clockLabel(p.prevT, tz)}
      </p>
    </div>
  );
}
