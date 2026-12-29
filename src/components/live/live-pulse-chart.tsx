"use client";

// Market Pulse on the Live tab: the card between the sport chips and the record-by-category panel, all sports
// (the chips do not filter it). Layout (Dec 2026 redesign, from Stav's approved mockup): a header with the
// Continuous / Overlay and Today / 3D toggles and the Live pill; a stat column (net profit card, then Win rate,
// Total picks, Winning, Losing) beside the Cumulative Performance chart with a Best run / Worst drawdown / Current
// strip; then a League Breakdown row of today's picks by league. Phones stack it all in one column.
//
// Data: only what the page's LivePortfolioProvider (components/live/live-pulse.tsx) already holds - today's
// valuation (portfolio, incl. its byLeague split), its score poll, and today's snapshot points (read on load and on
// tab-visible). This card adds ONE read, and only in two cases, never polled: the 3-day range
// (GET /api/live/snapshots?from&to) the first time 3D is chosen, or - with no game live and no line today -
// the same range once, for the last slate's line. Either way it is read at most once per page view. The strip is
// computed from the line the chart draws (lib/live-pulse-chart.ts runStats); the league logos are the Slate Bar's.
//
// States:
//   live     - a pick's game is in progress: today's line in green / red, the net card green / red, a Live pill.
//   inactive - nothing live: the most recent slate's curve (today's, or the last one logged) in grey, an
//              "Inactive" tag, and the subtitle "No games live · showing the last slate". Never an empty card.
//              Until one of today's games starts, the number is the last slate's final ("Sun Dec 6 final" under it).
// A delayed or missing score changes nothing here: the card stays in color and holds the last known value.
// Idle time is cut out of the axis like a stock chart's night (lib/live-pulse-chart.ts): one unbroken line, with
// no mark where a cut is. The big number matches the view: the 3-day running total on 3D Continuous (the line's
// end), today's net otherwise.
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type ComponentType, type ReactNode, type RefObject } from "react";
import { useLivePortfolio } from "@/components/picks/live-portfolio";
import { MARKET_PULSE_CAP_NOTE } from "@/lib/market-pulse-cap";
import {
  ArrowDownIcon,
  AwardIcon,
  ChartsIcon,
  CheckCircleIcon,
  ChevronRightIcon,
  CircleXIcon,
  LayersIcon,
  TargetIcon,
  TrendingDownIcon,
  TrendingUpIcon,
  TrophyIcon,
} from "@/components/dashboard/cappers-icons";
import { addDaysToDateKey } from "@/lib/dates";
import { SLATE_LEAGUES, leagueLogoForLight } from "@/lib/slate-counts";
import type { LeagueLive } from "@/lib/live-portfolio";
import type { LivePoint } from "@/lib/live-points";
import {
  areaPath,
  buildContinuousModel,
  buildOverlayModel,
  buildTodayModel,
  daysLoggedNote,
  lastSlateBefore,
  linePath,
  nearestPoint,
  netChip,
  pulseStatus,
  readoutTime,
  RANGE_SLATES,
  runStats,
  slateFinalLabel,
  slatesForRange,
  tileCounts,
  unitsLabel,
  type ChartModel,
  type NetChip,
  type SlateRows,
} from "@/lib/live-pulse-chart";

const GREEN = "#16a34a";
const RED_HEX = "#dc2626";
const GREY = "#94A3B8";
const NO_POINTS: LivePoint[] = [];

type View = "today" | "3d";
type Mode = "continuous" | "overlay";
type RangeStatus = "idle" | "loading" | "done" | "error";
type Tone = "up" | "down" | "neutral";

// Site type scale (panel-shell.tsx, stat-card.tsx): labels 10.5px uppercase, titles 15px, stat values 22px.
// Light: deep navy ink and blue-grey secondary text, an icy blue-grey glass panel with a fine border, and white
// cards with blue-grey borders, over the site's swirl backdrop. Dark is unchanged.
const INK = "text-[#0F2352] dark:text-foreground";
const LABEL = "text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#4A5A78] dark:text-muted-foreground";
const MUTED = "text-[#55657F] dark:text-muted-foreground";
const PANEL = "rounded-[22px] border border-[#C9D7EB]/95 bg-[#F6F9FD]/80 shadow-[0_1px_2px_rgba(15,35,82,0.05),0_18px_40px_-18px_rgba(15,35,82,0.24)] backdrop-blur-[14px] dark:border-border dark:bg-card dark:shadow-none dark:backdrop-blur-none";
const CARD_EDGE = "border border-[#DCE5F0] shadow-[0_1px_2px_rgba(15,35,82,0.06),0_8px_18px_-10px_rgba(15,35,82,0.16)] dark:border-transparent dark:shadow-none";
const TILE = "rounded-2xl border border-[#DCE5F0] bg-white shadow-[0_1px_2px_rgba(15,35,82,0.06),0_8px_18px_-10px_rgba(15,35,82,0.16)] dark:border-border dark:bg-card dark:shadow-none";
const tonedText = (v: number) => (v > 0.005 ? "text-[#15803D] dark:text-emerald-400" : v < -0.005 ? "text-[#B91C1C] dark:text-red-400" : INK);

// A segmented toggle: the active segment is a filled blue pill.
function Seg<K extends string>({ label, value, options, onChange }: { label: string; value: K; options: [K, string][]; onChange: (k: K) => void }) {
  return (
    <div role="group" aria-label={label} className="flex h-8 flex-none items-center gap-[2px] rounded-full border border-[#D8E2EF] bg-[#E8EEF7] p-[2px] dark:border-border dark:bg-white/5">
      {options.map(([k, text]) => (
        <button
          key={k}
          type="button"
          aria-pressed={value === k}
          onClick={() => onChange(k)}
          className={
            "inline-flex h-7 items-center whitespace-nowrap rounded-full px-3 text-[12.5px] font-semibold leading-none transition " +
            (value === k ? "bg-[#1654E4] text-white shadow-[0_2px_6px_rgba(22,84,228,0.25)]" : "text-[#2A3D63] hover:text-[#0F2352] dark:text-foreground/75 dark:hover:text-foreground")
          }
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
  // Nothing of today's has started (or settled) yet.
  const upcoming = !lp.visible;
  const tone: Tone = live && shownNet > 0.005 ? "up" : live && shownNet < -0.005 ? "down" : "neutral";
  const subtitle =
    rangeTotal !== null
      ? "Running total, last " + slates!.length + (slates!.length === 1 ? " day" : " days") + " · All sports"
      : view === "3d" && mode === "overlay"
        ? "Each day by time of day · All sports"
        : !live && view === "today"
          ? "No games live · showing the last slate"
          : "If every game ended at the current score · All sports";

  let model: ChartModel | null = null;
  let body: ReactNode;
  let note: string | null = null;
  if (!tz) body = <PlotMessage text="Loading…" />;
  else if (view === "today") {
    model = todayModel ?? fallbackModel;
    if (model) body = <Plot model={model} live={live} tz={tz} withDay={false} />;
    else if (live) body = <PlotMessage text="Waiting for the first score…" />;
    else if (needFallback && rangeStatus === "error") body = <PlotMessage text="Couldn't load the last slate" onRetry={retry} />;
    else if (!lp.snapshotsLoaded || (needFallback && rangeStatus !== "done")) body = <PlotMessage text="Loading…" />;
    else body = <PlotMessage text="No slates logged yet" flat />;
  } else {
    model = rangeStatus === "done" ? (mode === "continuous" ? continuous : overlay) : null;
    if (rangeStatus === "error") body = <PlotMessage text="Couldn't load the last 3 days" onRetry={retry} />;
    else if (rangeStatus !== "done") body = <PlotMessage text="Loading…" />;
    else if (!model) body = <PlotMessage text="No slates logged in the last 3 days" flat />;
    else body = <Plot model={model} live={live} tz={tz} withDay />;
    if (slates && rangeStatus === "done") note = daysLoggedNote(slates.length);
  }
  const stats = runStats(model);

  // Until one of today's games starts, the tiles hold nothing yet (as the old status panel did).
  const tiled = tileCounts(lp.portfolio.counts, lp.portfolio.awaiting);
  const counts = upcoming ? { ...tiled, winning: 0, losing: 0, tied: 0, pending: 0 } : tiled;
  const status = pulseStatus(counts);
  const decided = counts.winning + counts.losing;
  const headline = live
    ? "Live performance · " + lp.portfolio.gamesLive + (lp.portfolio.gamesLive === 1 ? " game live" : " games live")
    : upcoming
      ? "Today · " + lp.slate.total + " upcoming"
      : "No games live";
  // The chip under the number: today's ROI, or on 3D Continuous today against the slate before it. None while the
  // number is the last slate's result or nothing of today's has started.
  const chip = showingLastSlate || upcoming ? null : netChip({ view, mode, roiPct: lp.portfolio.roiPct, slates: rangeStatus === "done" ? slates : null, todayKey: dayKey });

  return (
    <div data-pulse-card="" data-state={live ? "live" : "inactive"} data-view={view} data-mode={view === "3d" ? mode : undefined} data-tone={tone} className="mb-4 space-y-4">
      <section className={PANEL + " p-4 sm:p-5"}>
        <header className="flex flex-wrap items-center gap-3">
          <BarsLogo />
          <div className="min-w-0">
            <h2 className={"flex items-center whitespace-nowrap text-[15px] font-semibold leading-tight tracking-[-0.01em] " + INK}>
              Market Pulse
              {!live && (
                <span data-inactive="" className="ml-2 inline-flex h-[18px] items-center rounded-full border border-[#DCE4EE] bg-[#E9EEF5] px-2 text-[10.5px] font-semibold leading-none text-[#55657F] dark:border-transparent dark:bg-white/10 dark:text-muted-foreground">
                  Inactive
                </span>
              )}
            </h2>
            <p data-headline="" className={"mt-0.5 flex items-center gap-1.5 text-xs font-medium leading-4 " + MUTED}>
              {live && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#16a34a]" aria-hidden="true" />}
              {headline}
            </p>
          </div>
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
              <span data-live-pill="" className="inline-flex h-[26px] flex-none items-center gap-1.5 rounded-full border border-[#D3F0DE] bg-[#E6F8ED] px-2.5 text-[11.5px] font-semibold leading-none text-[#15803D] dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-400">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#16a34a]" aria-hidden="true" />
                Live
              </span>
            )}
          </div>
        </header>

        <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(300px,27fr)_minmax(0,73fr)]">
          <div data-status="" className="flex min-w-0 flex-col gap-3">
            <NetCard value={shownNet} tone={tone} chip={chip} caption={showingLastSlate && rangeTotal === null ? slateFinalLabel(fallback!.day) : null} />
            <div className="grid grid-cols-2 gap-3">
              <Tile label="Win rate" icon={TrophyIcon} iconClass="text-[#F59E0B]" value={status.winPct === null ? "—" : status.winPct + "%"} sub={decided > 0 ? counts.winning + " / " + decided : "None decided yet"} />
              <Tile label="Total picks" icon={TargetIcon} iconClass="text-[#2563EB]" value={status.live + " / " + lp.slate.total} sub={upcoming ? "None started yet" : "Live of today's picks"} />
              <Tile label="Winning" icon={CheckCircleIcon} iconClass="text-[#16A34A]" value={String(counts.winning)} valueClass="text-[#15803D] dark:text-emerald-400" />
              <Tile label="Losing" icon={CircleXIcon} iconClass="text-[#DC2626]" value={String(counts.losing)} valueClass="text-[#B91C1C] dark:text-red-400" />
            </div>
          </div>

          <div data-chart-panel="" className={"flex min-w-0 flex-col rounded-[18px] bg-white p-4 dark:bg-white/[0.03] " + CARD_EDGE}>
            <div className="flex items-start gap-3">
              <TrendingUpIcon className="mt-0.5 h-5 w-5 shrink-0 stroke-[2.4] text-[#2A72F6]" />
              <div className="min-w-0">
                <h3 className={"whitespace-nowrap text-[15px] font-semibold leading-tight tracking-[-0.01em] " + INK}>Cumulative Performance</h3>
                <p data-subtitle="" className={"mt-0.5 text-xs font-medium leading-4 " + MUTED}>
                  {subtitle}
                </p>
              </div>
              <span
                data-chart-pill=""
                className={
                  "ml-auto inline-flex h-[30px] flex-none items-center rounded-full px-3 text-[15px] font-semibold tabular-nums tracking-[-0.01em] " +
                  (tone === "up"
                    ? "bg-[#DCF7E6] text-[#15803D] dark:bg-emerald-500/15 dark:text-emerald-400"
                    : tone === "down"
                      ? "bg-[#FFE0E0] text-[#B91C1C] dark:bg-red-500/15 dark:text-red-400"
                      : "bg-[#EEF2F8] text-[#2A3D63] dark:bg-white/10 dark:text-muted-foreground")
                }
              >
                {unitsLabel(shownNet)}
              </span>
            </div>
            <div className="relative mt-3 h-[200px] md:h-[250px]">{body}</div>
            <div className={"flex items-center justify-between gap-3 px-1 pt-1 text-[11px] font-medium " + MUTED}>
              <span data-cap-note="">{MARKET_PULSE_CAP_NOTE}</span>
              {note && <span data-days-note="">{note}</span>}
            </div>
            <div data-strip="" className="mt-3 grid grid-cols-3 rounded-[14px] border border-[#E1E8F2] bg-[#F2F6FB] py-3 dark:border-transparent dark:bg-white/5">
              <StripStat label="Best run" icon={<AwardIcon className="h-[18px] w-[18px] shrink-0 text-[#16A34A]" />} value={stats ? unitsLabel(stats.best) : "—"} cls={stats ? tonedText(stats.best) : MUTED} k="best" />
              <StripStat label="Worst drawdown" icon={<ArrowDownIcon className="h-[18px] w-[18px] shrink-0 text-[#DC2626]" />} value={stats ? unitsLabel(stats.worst) : "—"} cls={stats ? tonedText(stats.worst) : MUTED} k="worst" divider />
              <StripStat label="Current" icon={<ChartsIcon className="h-[18px] w-[18px] shrink-0 text-[#3A5C9E]" />} value={stats ? unitsLabel(stats.current) : "—"} cls={stats ? tonedText(stats.current) : MUTED} k="current" divider />
            </div>
          </div>
        </div>
      </section>

      <LeagueBreakdown leagues={lp.portfolio.byLeague} />
    </div>
  );
}

function BarsLogo() {
  return (
    <svg viewBox="0 0 56 57" className="h-8 w-8 shrink-0" aria-hidden="true">
      <rect x="0" y="32" width="13" height="25" rx="3.5" fill="#2F7CF6" />
      <rect x="21.5" y="15" width="13" height="42" rx="3.5" fill="#2F7CF6" />
      <rect x="43" y="0" width="13" height="57" rx="3.5" fill="#2F7CF6" />
    </svg>
  );
}

// The net profit card: green while live and up, red while live and down, slate grey otherwise.
// The dot wave behind the net number: a field of dots in a band that climbs left to right (sinks on a losing
// net), brightest where it ends. Worked out once per shape at module load, not per render.
type WaveDot = { x: number; y: number; r: number; o: number };
function waveDots(down: boolean): WaveDot[][] {
  const groups: WaveDot[][] = [[], [], []];
  const cols = 70, rows = 26, W = 300, H = 150;
  for (let c = 0; c < cols; c++) {
    const t = c / (cols - 1);
    const x = 20 + t * (W - 20);
    const mid = down ? 28 + t * 78 + 14 * Math.sin(t * 5.4 + 0.6) : 122 - t * 78 + 14 * Math.sin(t * 5.4 + 0.6);
    for (let r = 0; r < rows; r++) {
      const y = (r / (rows - 1)) * H;
      const k = Math.exp(-((y - mid) ** 2) / (2 * 17 * 17)) * (0.2 + 0.8 * t);
      if (k < 0.06) continue;
      groups[(c + r) % 3].push({
        x: Math.round(x * 10) / 10,
        y: Math.round((y + 1.5 * Math.sin(c * 0.35 + r * 0.8)) * 10) / 10,
        r: Math.round((0.45 + 1.35 * k) * 100) / 100,
        o: Math.round(Math.min(1, 0.12 + k) * 100) / 100,
      });
    }
  }
  return groups;
}
const WAVE_UP = waveDots(false);
const WAVE_DOWN = waveDots(true);

const NET_THEME: Record<Tone, { hi: string; rim: string; bg1: string; bg2: string; chip: string; chipText: string }> = {
  up: { hi: "#4ADE80", rim: "rgba(74,222,128,0.55)", bg1: "#03200F", bg2: "#063D1D", chip: "rgba(74,222,128,0.13)", chipText: "#BFF5D1" },
  down: { hi: "#FF5A6A", rim: "rgba(255,90,106,0.55)", bg1: "#22060A", bg2: "#47101A", chip: "rgba(255,90,106,0.14)", chipText: "#FFD0D5" },
  neutral: { hi: "#94A3B8", rim: "rgba(148,163,184,0.35)", bg1: "#0F172A", bg2: "#1E293B", chip: "rgba(148,163,184,0.14)", chipText: "#CBD5E1" },
};

function NetCard({ value, tone, chip, caption }: { value: number; tone: Tone; chip: NetChip | null; caption: string | null }) {
  const down = value < -0.005;
  const Icon = down ? TrendingDownIcon : TrendingUpIcon;
  const th = NET_THEME[tone];
  const wave = down ? WAVE_DOWN : WAVE_UP;
  // Glows and breathes only while games are live (globals.css, np-* classes; off with reduced motion).
  const live = tone !== "neutral";
  return (
    <div
      data-net-pill={tone}
      className={"relative isolate flex min-h-[132px] flex-col justify-center overflow-hidden rounded-[18px] border-[1.5px] px-6 py-5 text-white " + (live ? "np-breathe" : "")}
      style={{
        borderColor: th.rim,
        background: "radial-gradient(120% 140% at 85% 20%, " + th.bg2 + " 0%, " + th.bg1 + " 62%)",
        boxShadow: live ? "0 0 18px -2px " + th.rim + ", 0 0 42px -10px " + th.hi : undefined,
        ["--np-rim" as string]: th.rim,
        ["--np-hi" as string]: th.hi,
      }}
    >
      <svg aria-hidden="true" viewBox="0 0 300 150" preserveAspectRatio="xMaxYMid slice" className={"pointer-events-none absolute inset-y-0 -right-[14px] -z-10 h-full w-[calc(78%+14px)] " + (live ? "np-wave" : "")}>
        {wave.map((g, i) => (
          <g key={i} fill={th.hi} className={live ? "np-wg np-wg" + i : undefined}>
            {g.map((d, j) => (
              <circle key={j} cx={d.x} cy={d.y} r={d.r} opacity={d.o} />
            ))}
          </g>
        ))}
      </svg>
      <span aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10" style={{ background: "linear-gradient(90deg, " + th.bg1 + " 18%, transparent 52%)" }} />
      <div className="flex items-center gap-2.5 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/80">
        <span className={"shrink-0 " + (live ? "np-icon" : "")} style={{ color: th.hi }}>
          <Icon className="h-5 w-5 stroke-[2.4]" />
        </span>
        <span aria-hidden="true" className="h-3.5 w-px bg-white/40" />
        Net profit
      </div>
      <p data-net="" className="mt-2 text-[28px] font-bold leading-[1.15] tracking-[-0.02em] tabular-nums">
        {unitsLabel(value)}
      </p>
      {caption && (
        <p data-net-caption="" className="mt-1.5 text-[11.5px] font-medium text-white/85">
          {caption}
        </p>
      )}
      {chip && (
        <p
          data-net-chip={chip.dir}
          className="mt-2 inline-flex h-6 items-center gap-1.5 self-start whitespace-nowrap rounded-full border px-2.5 text-[11.5px] font-medium tabular-nums"
          style={{ background: th.chip, borderColor: th.rim, color: th.chipText }}
        >
          {chip.dir !== "flat" && (
            <span aria-hidden="true" className="text-[9px]" style={{ color: th.hi }}>
              {chip.dir === "up" ? "▲" : "▼"}
            </span>
          )}
          <span className="sr-only">{chip.dir === "up" ? "Up " : chip.dir === "down" ? "Down " : ""}</span>
          {chip.text}
        </p>
      )}
    </div>
  );
}

function Tile({ label, icon: Icon, iconClass, value, valueClass, sub }: { label: string; icon: ComponentType<{ className?: string }>; iconClass: string; value: string; valueClass?: string; sub?: string }) {
  return (
    <div data-tile={label} className={TILE + " flex min-h-[104px] min-w-0 flex-col justify-center px-4 py-3.5"}>
      <div className="flex min-w-0 items-center gap-2">
        <Icon className={"h-4 w-4 shrink-0 " + iconClass} />
        <span className={LABEL + " truncate"}>{label}</span>
      </div>
      <p data-tile-value="" className={"mt-1.5 whitespace-nowrap text-[22px] font-semibold leading-[1.15] tracking-[-0.02em] tabular-nums " + (valueClass ?? INK)}>
        {value}
      </p>
      {sub && <p className={"mt-0.5 truncate text-[11.5px] font-medium tabular-nums " + MUTED}>{sub}</p>}
    </div>
  );
}

function StripStat({ label, icon, value, cls, k, divider }: { label: string; icon: ReactNode; value: string; cls: string; k: string; divider?: boolean }) {
  return (
    <div data-run-stat={k} className={"flex min-w-0 items-center justify-center gap-2.5 px-2 " + (divider ? "border-l border-[#D6E0EC] dark:border-white/10" : "")}>
      {icon}
      <div className="min-w-0">
        <p className={LABEL + " truncate"}>{label}</p>
        <p className={"text-lg font-semibold leading-[1.3] tracking-[-0.02em] tabular-nums " + cls}>{value}</p>
      </div>
    </div>
  );
}

// Today's picks by league, one card each (five to a row on desktop), from the same valuation as the net.
function LeagueBreakdown({ leagues }: { leagues: LeagueLive[] }) {
  const meta = (key: string) => SLATE_LEAGUES.find((l) => l.key === key);
  return (
    <section data-leagues="" className={PANEL + " p-4 sm:p-5"}>
      <div className="flex items-center gap-2.5">
        <LayersIcon className="h-5 w-5 shrink-0 text-[#2F74EE]" />
        <h3 className={"whitespace-nowrap text-[15px] font-semibold leading-tight tracking-[-0.01em] " + INK}>League Breakdown</h3>
        <span className={LABEL + " ml-auto"}>Today&apos;s picks</span>
      </div>
      {leagues.length === 0 ? (
        <p className={"mt-3 text-[13px] font-medium " + MUTED}>No picks today yet.</p>
      ) : (
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {leagues.map((l) => {
            const m = meta(l.sportKey);
            const decided = l.won + l.lost;
            const rate = decided > 0 ? Math.round((l.won / decided) * 100) : null;
            const neg = l.net < -0.005;
            return (
              <article
                key={l.sportKey}
                data-league={l.sportKey}
                className={"flex min-w-0 flex-col rounded-[16px] border-x border-b border-t-4 border-x-[#DCE5F0] border-b-[#DCE5F0] bg-white px-4 pb-3.5 pt-3 shadow-[0_1px_2px_rgba(15,35,82,0.06),0_8px_18px_-10px_rgba(15,35,82,0.16)] dark:border-x-transparent dark:border-b-transparent dark:bg-white/[0.03] dark:shadow-none " + (neg ? "border-t-[#DC2626]" : "border-t-[#16A34A]")}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  {m ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={leagueLogoForLight(m.logo)} alt="" width={32} height={32} loading="lazy" className="h-8 w-8 shrink-0 object-contain" />
                  ) : (
                    <span className="h-8 w-8 shrink-0 rounded-full bg-[#EEF0F4] dark:bg-white/10" aria-hidden="true" />
                  )}
                  <div className="min-w-0">
                    <p className={"truncate text-sm font-semibold leading-tight " + INK}>{m?.label ?? l.sportKey}</p>
                    <p className={"truncate text-xs font-medium leading-4 tabular-nums " + MUTED}>{l.picks + (l.picks === 1 ? " pick" : " picks") + (l.live > 0 ? " · " + l.live + " live" : "")}</p>
                  </div>
                </div>
                <p data-league-net="" className={"mt-3 text-[22px] font-semibold leading-[1.15] tracking-[-0.02em] tabular-nums " + tonedText(l.net)}>
                  {unitsLabel(l.net)}
                </p>
                <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-[#E2E8F3] dark:bg-white/10" aria-hidden="true">
                  <span className={"block h-full rounded-full " + (neg ? "bg-[#DC2626]" : "bg-[#16A34A]")} style={{ width: (rate ?? 0) + "%" }} />
                </div>
                <div className="mt-2.5 flex min-w-0 items-center gap-2">
                  <p data-league-record="" className="min-w-0 flex-1 truncate text-xs font-medium tabular-nums text-[#3A4A66] dark:text-foreground/75">
                    <span className={"font-semibold " + INK}>{l.won + "–" + l.lost}</span>
                    {" · " + (rate === null ? "none decided" : rate + "% win rate")}
                  </p>
                  <Link href={"/live?sport=" + l.sportKey} aria-label={"Open " + (m?.label ?? l.sportKey) + " games"} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#EEF2FB] text-[#0F2352] hover:bg-[#E2E8F6] dark:bg-white/10 dark:text-foreground">
                    <ChevronRightIcon className="h-3.5 w-3.5 stroke-[2.6]" />
                  </Link>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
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
function useBoxSize<T extends HTMLElement>(): [RefObject<T>, { w: number; h: number }] {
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
// however far apart; the area under it is filled only when the line is wide enough not to be a sliver. The main
// line ends in a dot with its value in a small pill above it. Pointing at the chart (mouse, or a tap / drag on a
// phone) shows where the line stood at that moment: a guide, a dot and the units with the time, from the points the
// chart already draws.
function Plot({ model: m, live, tz, withDay }: { model: ChartModel; live: boolean; tz: string; withDay: boolean }) {
  const uid = useId().replace(/:/g, "");
  const [ref, { w, h }] = useBoxSize<HTMLDivElement>();
  const [hoverX, setHoverX] = useState<number | null>(null);
  const hasLabels = m.lines.some((l) => l.endLabel);
  const L = 40;
  const R = hasLabels ? 64 : 14;
  const T = m.dayLabels.length > 0 ? 30 : 26;
  const B = 20;
  const pw = Math.max(1, w - L - R);
  const ph = Math.max(1, h - T - B);
  const sx = (x: number) => L + ((x - m.xMin) / Math.max(1e-9, m.xMax - m.xMin)) * pw;
  const sy = (v: number) => T + ((m.yMax - v) / Math.max(1e-9, m.yMax - m.yMin)) * ph;
  const y0 = sy(0);
  const split = Math.min(1, Math.max(0, (y0 - T) / ph));
  const grad = "pg" + uid;
  const fill = "pf" + uid;
  const above = "pa" + uid;
  const below = "pb" + uid;
  const last = m.lines[m.lines.length - 1]?.pts.slice(-1)[0];
  // Plot x under the pointer -> the nearest point on the followed line.
  const point = (clientX: number, el: Element) => {
    const px = clientX - el.getBoundingClientRect().left;
    setHoverX(m.xMin + ((Math.min(Math.max(px, L), L + pw) - L) / pw) * (m.xMax - m.xMin));
  };
  const hit = hoverX === null ? null : nearestPoint(m, hoverX);
  const hx = hit ? sx(hit.x) : 0;
  const hy = hit ? sy(hit.v) : 0;
  const hoverColor = !hit ? GREY : m.lines.some((l) => l.dot && l.tone === "grey") ? GREY : hit.v < 0 ? RED_HEX : GREEN;

  return (
    <div ref={ref} className="absolute inset-0">
      <svg width={w} height={h} className="block overflow-visible" role="img" aria-label={"Market Pulse chart" + (last ? ", now " + unitsLabel(last.v) : "")}>
        <defs>
          <linearGradient id={grad} gradientUnits="userSpaceOnUse" x1="0" y1={T} x2="0" y2={T + ph}>
            <stop offset={split} stopColor={GREEN} />
            <stop offset={split} stopColor={RED_HEX} />
          </linearGradient>
          <linearGradient id={fill} gradientUnits="userSpaceOnUse" x1="0" y1={T} x2="0" y2={y0}>
            <stop offset={0} stopColor="#1FBF78" stopOpacity={0.3} />
            <stop offset={1} stopColor="#1FBF78" stopOpacity={0.06} />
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
            {v !== 0 && <line x1={L} x2={L + pw} y1={sy(v)} y2={sy(v)} stroke="#E6ECF5" strokeWidth={1} className="dark:stroke-white/10" />}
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
          <g key={k.x}>
            <line x1={sx(k.x)} x2={sx(k.x)} y1={T} y2={T + ph} stroke="#EEF2F8" strokeWidth={1} className="dark:stroke-white/5" />
            <text x={sx(k.x)} y={T + ph + 15} textAnchor="middle" fontSize={11} fill="currentColor" className="text-slate-500 dark:text-slate-400">
              {k.label}
            </text>
          </g>
        ))}
        {/* The zero line. */}
        <line x1={L} x2={L + pw} y1={y0} y2={y0} stroke="#7F95BD" strokeWidth={1.25} strokeDasharray="5 4" className="dark:stroke-slate-500" />
        {m.lines.map((line) => {
          const ghost = line.tone === "ghost";
          const grey = line.tone === "grey";
          const stroke = ghost || grey ? GREY : "url(#" + grad + ")";
          const end = line.pts[line.pts.length - 1];
          const px = line.pts.map((p) => ({ x: sx(p.x), y: sy(p.v) }));
          const d = linePath(px);
          const area = ghost ? null : areaPath(px, d, y0);
          const ex = end ? sx(end.x) : 0;
          const ey = end ? sy(end.v) : 0;
          const pillW = end ? unitsLabel(end.v).length * 6.6 + 14 : 0;
          return (
            <g key={line.key} data-line={line.tone} opacity={ghost ? 0.85 : 1}>
              {area && grey && <path data-area="" d={area} fill="#E9EDF3" fillOpacity={0.8} className="dark:fill-white/10" />}
              {area && !grey && (
                <>
                  <path data-area="" d={area} fill={"url(#" + fill + ")"} clipPath={"url(#" + above + ")"} />
                  <path data-area="" d={area} fill={RED_HEX} fillOpacity={0.14} clipPath={"url(#" + below + ")"} />
                </>
              )}
              <path data-run="" d={d} fill="none" stroke={stroke} strokeWidth={ghost ? 1.25 : 2.5} strokeLinecap="round" strokeLinejoin="round" />
              {/* A segment of one point has no line to draw. */}
              {!line.dot && px.length === 1 && <circle cx={px[0].x} cy={px[0].y} r={1.5} fill={ghost || grey ? GREY : end.v < 0 ? RED_HEX : GREEN} />}
              {line.dot && end && (
                <>
                  <g data-end-pill="">
                    <rect x={Math.max(L, ex - pillW + 4)} y={ey - 30} width={pillW} height={20} rx={10} fill={grey ? GREY : end.v < 0 ? RED_HEX : GREEN} />
                    <text x={Math.max(L, ex - pillW + 4) + pillW / 2} y={ey - 20} dy="0.34em" textAnchor="middle" fontSize={11} fontWeight={600} fill="#fff">
                      {unitsLabel(end.v)}
                    </text>
                  </g>
                  <circle data-dot="" cx={ex} cy={ey} r={4.5} fill={grey ? GREY : end.v < 0 ? RED_HEX : GREEN} stroke="#fff" strokeWidth={2} className={live && !grey ? undefined : "dark:stroke-transparent"} />
                </>
              )}
              {line.endLabel && end && (
                <text x={ex + 5} y={ey} dy="0.32em" fontSize={10.5} fontWeight={600} fill="currentColor" className="text-slate-500 dark:text-slate-400">
                  {line.endLabel}
                </text>
              )}
            </g>
          );
        })}
        {hit && (
          <g data-hover="" pointerEvents="none">
            <line x1={hx} x2={hx} y1={T} y2={T + ph} stroke="#94A3B8" strokeWidth={1} className="dark:stroke-slate-500" />
            <circle cx={hx} cy={hy} r={5} fill={hoverColor} stroke="#fff" strokeWidth={2} />
          </g>
        )}
        {/* The pointer surface over the plot: mouse moves, taps and horizontal drags (vertical drags still scroll). */}
        <rect
          data-hover-surface=""
          x={L}
          y={T}
          width={pw}
          height={ph}
          fill="transparent"
          style={{ touchAction: "pan-y", cursor: "crosshair" }}
          onPointerMove={(e) => point(e.clientX, e.currentTarget)}
          onPointerDown={(e) => point(e.clientX, e.currentTarget)}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse") setHoverX(null);
          }}
          onPointerCancel={() => setHoverX(null)}
        />
      </svg>
      {hit && (
        <div
          data-readout=""
          role="status"
          className="pointer-events-none absolute z-10 -translate-x-1/2 whitespace-nowrap rounded-[10px] border border-[#E6E8EF] bg-white px-2.5 py-1.5 text-center shadow-[0_4px_14px_rgba(15,20,32,0.12)] dark:border-border dark:bg-card"
          style={{ left: Math.min(Math.max(hx, L + 44), L + pw - 44), top: Math.max(0, hy - 52) }}
        >
          <p className={"text-[13px] font-semibold leading-tight tabular-nums " + (hoverColor === GREY ? "text-foreground" : hit.v < -0.005 ? "text-[#B91C1C] dark:text-red-400" : "text-[#15803D] dark:text-emerald-400")}>{unitsLabel(hit.v)}</p>
          <p className={"text-[11px] font-medium leading-tight " + MUTED}>{readoutTime(hit.t, tz, withDay)}</p>
        </div>
      )}
    </div>
  );
}
