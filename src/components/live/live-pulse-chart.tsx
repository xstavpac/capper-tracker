"use client";

// Market Pulse on the Live tab: the chart card between the sport chips and the record-by-category panel, all
// sports (the chips do not filter it). Same card on desktop and phones; phones get a shorter chart with the
// status panel stacked under it.
//
// Data: only what the page's LivePortfolioProvider (components/live/live-pulse.tsx) already holds - today's
// valuation (portfolio), its score poll, and today's snapshot points (read on load and on tab-visible).
// This card adds ONE read, and only in two cases, never polled: the 3-day range
// (GET /api/live/snapshots?from&to) the first time 3D is chosen, or - with no game live and no line today -
// the same range once, for the last slate's line. Either way it is read at most once per page view.
//
// States:
//   live     - a pick's game is in progress: today's line in green / red, the net in a green / red pill, a Live pill.
//   inactive - nothing live: the most recent slate's curve (today's, or the last one logged) in grey, an
//              "Inactive" tag, and the subtitle "No games live · showing the last slate". Never an empty card.
//              Until one of today's games starts, the number is the last slate's final ("Sun Dec 6 final" under it)
//              and the status panel reads "Today · N upcoming" with no split bar or "Of decided" line.
// A delayed or missing score changes nothing here: the card stays in color and holds the last known value.
// Idle time is cut out of the axis like a stock chart's night (lib/live-pulse-chart.ts): one unbroken line, a
// small tick on the time axis where each cut is. The big number matches the view: the 3-day running total on
// 3D Continuous (the line's end), today's net otherwise.
// Skin: frosted glass (live-skin.css .lv-pp-frost; inner panels .glass-card), every line solid.
import { useEffect, useId, useMemo, useRef, useState, type ComponentType, type ReactNode, type RefObject } from "react";
import { useLivePortfolio } from "@/components/picks/live-portfolio";
import { PanelShell, TINTS, RED } from "@/components/dashboard/panel-shell";
import { MUTED } from "@/components/dashboard/stat-card";
import {
  ActivityIcon,
  CheckCircleIcon,
  CircleXIcon,
  ClockIcon,
  EqualsIcon,
  HourglassIcon,
  TrendingDownIcon,
  TrendingUpIcon,
  TrophyIcon,
} from "@/components/dashboard/cappers-icons";
import { addDaysToDateKey } from "@/lib/dates";
import type { LivePoint } from "@/lib/live-points";
import {
  areaPath,
  buildContinuousModel,
  buildOverlayModel,
  buildTodayModel,
  daysLoggedNote,
  lastSlateBefore,
  linePath,
  pulseStatus,
  RANGE_SLATES,
  slateFinalLabel,
  slatesForRange,
  tileCounts,
  unitsLabel,
  type ChartModel,
  type PulseCounts,
  type SlateRows,
} from "@/lib/live-pulse-chart";

const GREEN = "#16a34a";
const RED_HEX = "#dc2626";
const GREY = "#94A3B8";
const NO_POINTS: LivePoint[] = [];

type View = "today" | "3d";
type Mode = "continuous" | "overlay";
type RangeStatus = "idle" | "loading" | "done" | "error";

// The Feed | Grid toggle's frosted container (globals.css .live-seg*), at the card header's size; the active
// segment is a filled blue pill (live-skin.css .lv-pp-seg).
function Seg<K extends string>({ label, value, options, onChange }: { label: string; value: K; options: [K, string][]; onChange: (k: K) => void }) {
  return (
    <div role="group" aria-label={label} className="live-seg lv-pp-seg flex h-[34px] flex-none items-center gap-[2px] rounded-full border p-[2px]">
      {options.map(([k, text]) => (
        <button
          key={k}
          type="button"
          aria-pressed={value === k}
          onClick={() => onChange(k)}
          className={"inline-flex h-7 items-center whitespace-nowrap rounded-full px-3 text-[12.5px] font-semibold leading-none transition " + (value === k ? "live-seg-on" : "live-seg-off")}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

// The 3-day range, read once per page view when first needed (3D, or the inactive fallback).
async function fetchRange(dayKey: string): Promise<SlateRows[]> {
  const from = addDaysToDateKey(dayKey, -(RANGE_SLATES - 1));
  const res = await fetch("/api/live/snapshots?from=" + from + "&to=" + dayKey, { cache: "no-store" });
  if (!res.ok) throw new Error("live snapshots range " + res.status);
  const data = await res.json();
  return Array.isArray(data?.slates) ? data.slates : [];
}

export function LivePulseCard() {
  const lp = useLivePortfolio();
  const [tz, setTz] = useState<string | null>(null);
  useEffect(() => setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"), []);
  const [view, setView] = useState<View>("today");
  const [mode, setMode] = useState<Mode>("continuous");
  const [range, setRange] = useState<SlateRows[] | null>(null);
  const [rangeStatus, setRangeStatus] = useState<RangeStatus>("idle");
  const requested = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const live = !!lp && lp.portfolio.inPlay > 0;
  const todayPoints = lp?.points ?? NO_POINTS;
  // Nothing live and no line today (once today's read has answered): show the last slate logged.
  const needFallback = !!lp && !live && lp.snapshotsLoaded && todayPoints.length === 0;
  const wantRange = view === "3d" || needFallback;
  const dayKey = lp?.dayKey ?? "";
  useEffect(() => {
    if (!wantRange || requested.current || !dayKey) return;
    requested.current = true;
    setRangeStatus("loading");
    fetchRange(dayKey).then(
      (slates) => {
        if (!mounted.current) return;
        setRange(slates);
        setRangeStatus("done");
      },
      () => {
        if (mounted.current) setRangeStatus("error");
      }
    );
  }, [wantRange, dayKey]);
  const retry = () => {
    requested.current = false;
    setRangeStatus("idle");
  };

  // The current net; while a score is delayed or missing it is null and the line's last value stands.
  const current = lp?.current ?? null;
  const net = current ?? todayPoints[todayPoints.length - 1]?.v ?? lp?.portfolio.netUnits ?? 0;
  const now = lp?.now ?? 0;
  const busy = lp?.busy;
  const todayModel = useMemo(
    () => (tz ? buildTodayModel({ points: todayPoints, now, current, busy, live, tz }) : null),
    [todayPoints, tz, now, current, busy, live]
  );
  const fallback = useMemo(() => (needFallback && range ? lastSlateBefore(range, dayKey) : null), [needFallback, range, dayKey]);
  const fallbackModel = useMemo(
    () => (fallback && tz ? buildTodayModel({ points: fallback.points, now, current: null, live: false, tz }) : null),
    [fallback, tz, now]
  );
  const slates = useMemo(() => (range ? slatesForRange(range, dayKey, todayPoints, todayPoints.length > 0 ? net : null) : null), [range, dayKey, todayPoints, net]);
  const continuous = useMemo(() => (slates && tz ? buildContinuousModel({ slates, todayKey: dayKey, now, current, busy, live, tz }) : null), [slates, tz, dayKey, now, current, busy, live]);
  const overlay = useMemo(() => (slates && tz ? buildOverlayModel({ slates, todayKey: dayKey, now, current, busy, live, tz }) : null), [slates, tz, dayKey, now, current, busy, live]);

  if (!lp) return null;

  // The header number: the live net; with no play today and the last slate shown, that slate's result.
  const showingLastSlate = !lp.visible && !!fallback;
  // 3D Continuous: the running total the line ends on.
  const rangeTotal = view === "3d" && mode === "continuous" && continuous ? continuous.total : null;
  const shownNet = rangeTotal ?? (showingLastSlate ? fallback!.settled : net);
  // Nothing of today's has started (or settled) yet: the status panel counts upcoming picks, not live ones.
  const upcoming = !lp.visible;
  const tone = live && shownNet > 0.005 ? "up" : live && shownNet < -0.005 ? "down" : "neutral";
  const subtitle =
    rangeTotal !== null
      ? "Running total, last " + slates!.length + (slates!.length === 1 ? " day" : " days") + " · All sports"
      : view === "3d" && mode === "overlay"
        ? "Each day by time of day · All sports"
        : !live && view === "today"
          ? "No games live · showing the last slate"
          : "If every game ended at the current score · All sports";

  let body: ReactNode;
  let note: string | null = null;
  if (!tz) body = <PlotMessage text="Loading…" />;
  else if (view === "today") {
    const model = todayModel ?? fallbackModel;
    if (model) body = <Plot model={model} live={live} />;
    else if (live) body = <PlotMessage text="Waiting for the first score…" />;
    else if (needFallback && rangeStatus === "error") body = <PlotMessage text="Couldn't load the last slate" onRetry={retry} />;
    else if (!lp.snapshotsLoaded || (needFallback && rangeStatus !== "done")) body = <PlotMessage text="Loading…" />;
    else body = <PlotMessage text="No slates logged yet" flat />;
  } else {
    const model = mode === "continuous" ? continuous : overlay;
    if (rangeStatus === "error") body = <PlotMessage text="Couldn't load the last 3 days" onRetry={retry} />;
    else if (rangeStatus !== "done") body = <PlotMessage text="Loading…" />;
    else if (!model) body = <PlotMessage text="No slates logged in the last 3 days" flat />;
    else body = <Plot model={model} live={live} />;
    if (slates && rangeStatus === "done") note = daysLoggedNote(slates.length);
  }

  const controls = (
    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
      {view === "3d" && (
        <Seg
          label="3-day layout"
          value={mode}
          options={[
            ["continuous", "Continuous"],
            ["overlay", "Overlay"],
          ]}
          onChange={setMode}
        />
      )}
      <Seg
        label="Chart range"
        value={view}
        options={[
          ["today", "Today"],
          ["3d", "3D"],
        ]}
        onChange={setView}
      />
      {live && (
        <span className="lv-live inline-flex h-[26px] flex-none items-center gap-1.5 rounded-full bg-red-100 px-2.5 text-[11.5px] font-semibold leading-none text-red-700 dark:bg-red-500/15 dark:text-red-400">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#dc2626]" aria-hidden="true" />
          Live
        </span>
      )}
    </div>
  );

  return (
    <div data-pulse-card="" data-state={live ? "live" : "inactive"} data-view={view} data-mode={view === "3d" ? mode : undefined} data-tone={tone}>
      <PanelShell
        theme={{
          ...TINTS.neutral,
          card: "live-panel lv-gpanel lv-pp-frost",
          iconWrap: TINTS.neutral.iconWrap + " lv-ico",
          title: "Market Pulse",
          subtitle,
          icon: <ActivityIcon className="h-[17px] w-[17px] stroke-[2.2]" />,
        }}
        titleBadge={
          !live ? (
            <span data-inactive="" className="ml-2 inline-flex h-[18px] items-center rounded-full bg-[#EEF0F4] px-2 align-middle text-[10.5px] font-semibold leading-none text-[#64748B] dark:bg-white/10 dark:text-muted-foreground">
              Inactive
            </span>
          ) : undefined
        }
        control={controls}
        footer={null}
        wrapSubtitle
        wrapControl
      >
        <div className="pl-[38px]">
          <NetPill value={shownNet} tone={tone} />
          {showingLastSlate && rangeTotal === null && (
            <p data-net-caption="" className={"mt-1 pl-1 text-xs font-medium " + MUTED}>
              {slateFinalLabel(fallback!.day)}
            </p>
          )}
        </div>
        <div className="mt-2.5 grid gap-3 md:grid-cols-[minmax(0,250px)_minmax(0,1fr)]">
          <div data-chart-panel="" className="glass-card order-1 min-w-0 rounded-[14px] px-2 pb-1.5 pt-2 md:order-2">
            <div className="flex items-center justify-between gap-3 px-1 pb-1">
              <span className="text-[12px] font-semibold text-foreground">Performance</span>
              <span data-legend="" className={"inline-flex items-center gap-1.5 text-[11px] font-medium " + MUTED}>
                <span aria-hidden="true" className={"h-[2.5px] w-3.5 rounded-full " + (!live ? "bg-[#94A3B8]" : shownNet < -0.005 ? "bg-[#dc2626]" : "bg-[#16a34a]")} />
                Cumulative units
              </span>
            </div>
            <div className="relative h-[170px] md:h-[220px]">{body}</div>
            {note && (
              <div className="flex justify-end px-1 pt-1 text-[11px] font-medium text-muted-foreground">
                <span data-days-note="">{note}</span>
              </div>
            )}
          </div>
          <div className="order-2 min-w-0 md:order-1">
            <StatusPanel counts={tileCounts(lp.portfolio.counts, lp.portfolio.awaiting)} upcoming={upcoming ? lp.slate.total : null} />
          </div>
        </div>
      </PanelShell>
    </div>
  );
}

function PlotMessage({ text, onRetry, flat }: { text: string; onRetry?: () => void; flat?: boolean }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center">
      {flat && <span className="absolute inset-x-[40px] top-1/2 border-t-[1.5px] border-[#CBD5E1] dark:border-white/20" aria-hidden="true" />}
      <span className="relative flex items-center gap-2 rounded-full bg-white/80 px-2.5 text-[13px] font-medium text-muted-foreground dark:bg-card">
        {text}
        {onRetry && (
          <button type="button" onClick={onRetry} className="rounded-[9px] border border-[#E6E8EF] bg-white px-2.5 py-1 text-xs font-semibold text-foreground hover:bg-[#F4F6FA] dark:border-border dark:bg-card">
            Retry
          </button>
        )}
      </span>
    </div>
  );
}

// The box's size in CSS px (ResizeObserver); a fixed fallback where there is none (tests).
function useBoxSize<T extends HTMLElement>(): [RefObject<T>,{ w: number; h: number }] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 600, h: 200 });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

const tickU = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v) + "u";

// The chart itself: an SVG in CSS px. One solid line of straight segments per line through all its snapshots,
// however far apart; the area under it is filled only when the line is wide enough not to be a sliver.
function Plot({ model: m, live }: { model: ChartModel; live: boolean }) {
  const uid = useId().replace(/:/g, "");
  const [ref, { w, h }] = useBoxSize<HTMLDivElement>();
  const hasLabels = m.lines.some((l) => l.endLabel);
  const L = 40;
  const R = hasLabels ? 64 : 14;
  const T = m.dayLabels.length > 0 ? 18 : 10;
  const B = 20;
  const pw = Math.max(1, w - L - R);
  const ph = Math.max(1, h - T - B);
  const sx = (x: number) => L + ((x - m.xMin) / Math.max(1e-9, m.xMax - m.xMin)) * pw;
  const sy = (v: number) => T + ((m.yMax - v) / Math.max(1e-9, m.yMax - m.yMin)) * ph;
  const y0 = sy(0);
  const split = Math.min(1, Math.max(0, (y0 - T) / ph));
  const grad = "pg" + uid;
  const above = "pa" + uid;
  const below = "pb" + uid;
  const last = m.lines[m.lines.length - 1]?.pts.slice(-1)[0];

  return (
    <div ref={ref} className="absolute inset-0">
      <svg width={w} height={h} className="block overflow-visible" role="img" aria-label={"Market Pulse chart" + (last ? ", now " + unitsLabel(last.v) : "")}>
        <defs>
          <linearGradient id={grad} gradientUnits="userSpaceOnUse" x1="0" y1={T} x2="0" y2={T + ph}>
            <stop offset={split} stopColor={GREEN} />
            <stop offset={split} stopColor={RED_HEX} />
          </linearGradient>
          <clipPath id={above}>
            <rect x={0} y={0} width={w} height={Math.max(0, y0)} />
          </clipPath>
          <clipPath id={below}>
            <rect x={0} y={y0} width={w} height={Math.max(0, h - y0)} />
          </clipPath>
        </defs>
        {m.yTicks.map((v) => (
          <g key={v}>
            {v !== 0 && <line x1={L} x2={L + pw} y1={sy(v)} y2={sy(v)} stroke="#E8EDF4" strokeWidth={1} className="dark:stroke-white/10" />}
            <text x={L - 6} y={sy(v)} dy="0.32em" textAnchor="end" fontSize={11} fill="currentColor" className="text-slate-500 dark:text-slate-400">
              {tickU(v)}
            </text>
          </g>
        ))}
        {/* Between two days: a short dashed mark in the date-label row only, never across the line. */}
        {m.dividers.map((x) => (
          <line key={x} data-divider="" x1={sx(x)} x2={sx(x)} y1={T - 15} y2={T - 3} stroke="#B8C3D3" strokeWidth={1} strokeDasharray="3 3" />
        ))}
        {m.dayLabels.map((d) => (
          <text key={d.label} x={sx(d.x)} y={T - 6} textAnchor="middle" fontSize={11} fontWeight={600} fill="currentColor" className="text-slate-500 dark:text-slate-400">
            {d.label}
          </text>
        ))}
        {m.xTicks.map((k) => (
          <text key={k.x} x={sx(k.x)} y={T + ph + 15} textAnchor="middle" fontSize={11} fill="currentColor" className="text-slate-500 dark:text-slate-400">
            {k.label}
          </text>
        ))}
        {/* The zero line, emphasized. */}
        <line x1={L} x2={L + pw} y1={y0} y2={y0} stroke="#94A3B8" strokeWidth={1.5} />
        {/* Idle time cut out of the axis: a small tick on the time axis, nothing across the plot. */}
        {m.breaks.map((b) => (
          <line key={b.x} data-break="" x1={sx(b.x)} x2={sx(b.x)} y1={T + ph - 3} y2={T + ph + 3} stroke="#94A3B8" strokeWidth={1.5} strokeLinecap="round" className="dark:stroke-white/30" />
        ))}
        {m.lines.map((line) => {
          const ghost = line.tone === "ghost";
          const grey = line.tone === "grey";
          const stroke = ghost || grey ? GREY : "url(#" + grad + ")";
          const end = line.pts[line.pts.length - 1];
          const px = line.pts.map((p) => ({ x: sx(p.x), y: sy(p.v) }));
          const d = linePath(px);
          const area = ghost ? null : areaPath(px, d, y0);
          return (
            <g key={line.key} data-line={line.tone} opacity={ghost ? 0.85 : 1}>
              {area && grey && <path data-area="" d={area} fill="#E9EDF3" fillOpacity={0.8} className="dark:fill-white/10" />}
              {area && !grey && (
                <>
                  <path data-area="" d={area} fill={GREEN} fillOpacity={0.14} clipPath={"url(#" + above + ")"} />
                  <path data-area="" d={area} fill={RED_HEX} fillOpacity={0.12} clipPath={"url(#" + below + ")"} />
                </>
              )}
              <path data-run="" d={d} fill="none" stroke={stroke} strokeWidth={ghost ? 1.25 : 2.5} strokeLinecap="round" strokeLinejoin="round" />
              {/* A segment of one point has no line to draw. */}
              {!line.dot && px.length === 1 && <circle cx={px[0].x} cy={px[0].y} r={1.5} fill={ghost || grey ? GREY : end.v < 0 ? RED_HEX : GREEN} />}
              {line.dot && end && (
                <circle data-dot="" cx={sx(end.x)} cy={sy(end.v)} r={4.5} fill={grey ? GREY : end.v < 0 ? RED_HEX : GREEN} stroke="#fff" strokeWidth={2} className={live && !grey ? undefined : "dark:stroke-transparent"} />
              )}
              {line.endLabel && end && (
                <text x={sx(end.x) + 5} y={sy(end.v)} dy="0.32em" fontSize={10.5} fontWeight={600} fill="currentColor" className="text-slate-500 dark:text-slate-400">
                  {line.endLabel}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// The big net-units figure in a pill: green with a rising trend while live and up, red with a falling one while
// live and down, neutral grey otherwise (inactive: the trend icon still follows the number's sign).
function NetPill({ value, tone }: { value: number; tone: "up" | "down" | "neutral" }) {
  const Icon = value > 0.005 ? TrendingUpIcon : value < -0.005 ? TrendingDownIcon : null;
  const cls =
    tone === "up"
      ? "bg-[#DCF7E6] text-[#15803D] dark:bg-emerald-500/15 dark:text-emerald-400"
      : tone === "down"
        ? "bg-[#FFE0E0] text-[#B91C1C] dark:bg-red-500/15 dark:text-red-400"
        : "bg-[#EEF0F4] text-[#64748B] dark:bg-white/10 dark:text-muted-foreground";
  return (
    <span data-net-pill={tone} className={"inline-flex items-center gap-2 rounded-full py-1 pl-3 pr-4 shadow-[0_1px_2px_rgba(17,26,46,0.06),inset_0_1px_0_rgba(255,255,255,0.6)] dark:shadow-none " + cls}>
      {Icon && <Icon className="h-[22px] w-[22px] shrink-0 stroke-[2.4]" />}
      <span data-net="" className="text-[28px] font-bold leading-[1.15] tracking-[-0.02em] tabular-nums">
        {unitsLabel(value)}
      </span>
    </span>
  );
}

// Left of the chart (under it on phones). No ROI, no At Risk. `upcoming`: none of today's picks has started yet,
// so it is how many there are (all upcoming); the heading counts them and the split bar and "Of decided" line wait
// until one starts. null once any has started or settled.
function StatusPanel({ counts: c, upcoming }: { counts: PulseCounts; upcoming: number | null }) {
  const s = pulseStatus(c);
  const tiles: [string, number, string, string, ComponentType<{ className?: string }>][] = [
    ["Winning", c.winning, "lv-g ct-g", "text-[#14773A] dark:text-emerald-400", TrophyIcon],
    ["Losing", c.losing, "lv-r ct-r", RED, CircleXIcon],
    ["Pending", c.pending, "lv-pp-n", MUTED, ClockIcon],
    ["Awaiting grade", c.awaitingGrade, "lv-pp-b", "text-brand-700 dark:text-brand-300", HourglassIcon],
  ];
  const head = "text-[10.5px] font-semibold uppercase tracking-[0.07em] " + MUTED;
  return (
    <div data-status="" className="flex h-full flex-col gap-2.5">
      <div className="glass-card rounded-[14px] px-3.5 py-3">
        {upcoming !== null ? (
          <p data-upcoming="" className={"text-[10.5px] font-semibold " + MUTED}>
            <span className="uppercase tracking-[0.07em]">Today</span>
            <span className="tabular-nums">{" · " + upcoming + " upcoming"}</span>
          </p>
        ) : (
          <>
            <div className="flex items-baseline justify-between gap-2">
              <span className={head}>Live picks</span>
              <span data-live-count="" className="text-lg font-semibold leading-none tabular-nums text-foreground">
                {s.live}
              </span>
            </div>
            <div className="mt-2.5 flex h-2 overflow-hidden rounded-full bg-[#EEF0F4] dark:bg-white/10" aria-hidden="true">
              <span data-bar="winning" className="h-full bg-[#16a34a]" style={{ width: s.bar.winning + "%" }} />
              <span data-bar="losing" className="h-full bg-[#dc2626]" style={{ width: s.bar.losing + "%" }} />
              <span data-bar="pending" className="h-full bg-[#CBD5E1] dark:bg-slate-500" style={{ width: s.bar.pending + "%" }} />
            </div>
            <p data-decided="" className={"mt-2 text-xs font-medium tabular-nums " + MUTED}>
              {s.winPct === null ? "Of decided: none yet" : "Of decided: " + s.winPct + "% winning · " + s.losePct + "% losing"}
            </p>
          </>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        {tiles.map(([label, n, cls, toneCls, Icon]) => (
          <div key={label} className="lv-cell">
            <div data-tile={label} className={"lv-tile lv-static flex items-center gap-2.5 rounded-2xl border px-3.5 py-2.5 " + cls}>
              <Icon className={"h-4 w-4 shrink-0 " + toneCls} />
              <div className="min-w-0">
                <p className={"lv-lab truncate text-[10.5px] font-semibold uppercase tracking-[0.07em] " + toneCls}>{label}</p>
                <p className="lv-rec text-lg font-semibold leading-[1.3] tracking-[-0.02em] tabular-nums text-foreground">{n}</p>
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className={"flex items-center justify-between gap-2 px-0.5 text-xs font-medium tabular-nums " + MUTED}>
        <span data-tied="" className="inline-flex items-center gap-1.5">
          <EqualsIcon className="h-3.5 w-3.5 shrink-0" />
          {"+ " + c.tied + " tied"}
        </span>
        <span data-graded="" className="inline-flex items-center gap-1.5">
          <CheckCircleIcon className="h-3.5 w-3.5 shrink-0" />
          {c.settled + " graded today"}
        </span>
      </div>
    </div>
  );
}
