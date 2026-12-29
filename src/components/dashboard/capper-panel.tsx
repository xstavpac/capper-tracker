"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_PANEL_WINDOW,
  PANEL_WINDOWS,
  PANEL_WINDOW_LABELS,
  FALLING_EMPTY,
  FALLING_REQUIREMENT,
  FALLING_SUBLABEL,
  TODAYS_WINNERS_NO_GRADED,
  consistencyScore,
  consistencyTier,
  pctLabel,
  ratePct,
  rateShift,
  trendSeries,
  bundleOffsets,
  type ActiveEntry,
  type ConsistencyTier,
  type ConsistentEntry,
  type FormPanelKey,
  type PanelKey,
  type PanelRows,
  type PanelWindow,
  type FallingEntry,
  type StreakEntry,
  type WinnerEntry,
} from "@/lib/cappers-panels";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CrownIcon,
  FlameFilledIcon,
  FlameIcon,
  LightbulbIcon,
  ListIcon,
  ShieldCheckIcon,
  SnowflakeIcon,
  TargetIcon,
  TrendingDownIcon,
  TrendingUpIcon,
  TrophyFilledIcon,
  UsersIcon,
} from "@/components/dashboard/cappers-icons";
import { CONTROL, FOOTER_LINK, FOOTER_TEXT, FooterLine, GREEN, Message, Name, PanelShell, RED, ROW, Rank, RankChip, TINTS, type PanelTheme } from "@/components/dashboard/panel-shell";

type AnyPanel = PanelKey | FormPanelKey;

// What each window reads in a sentence ("... this week").
const WINDOW_PHRASE: Record<PanelWindow, string> = { today: "today", yesterday: "yesterday", week: "this week", "30d": "in the last 30 days" };
// Yesterday is over: nothing is "yet" to come, and its streaks are the ones standing when it ended.
const EMPTY: Record<PanelKey, (w: PanelWindow) => string> = {
  active: (w) => "No picks logged " + WINDOW_PHRASE[w] + (w === "yesterday" ? "." : " yet."),
  hottest: (w) => (w === "yesterday" ? "No cappers were on a 3+ game win streak as of yesterday." : "No cappers on a 3+ game win streak " + WINDOW_PHRASE[w] + "."),
  winners: (w) => "No cappers in the green " + WINDOW_PHRASE[w] + ".",
  coldest: (w) => (w === "yesterday" ? "No cappers were on a 3+ game losing streak as of yesterday." : "No cappers on a 3+ game losing streak " + WINDOW_PHRASE[w] + "."),
};
// An empty window whose day had no graded pick at all (the dropdown fetch says so: Yesterday, and
// Biggest Winners' Today).
const noGradedMessage = (w: PanelWindow) => (w === "today" ? TODAYS_WINNERS_NO_GRADED : "No graded picks yesterday.");
const FORM_EMPTY: Record<FormPanelKey, string> = {
  falling: FALLING_EMPTY,
  consistent: "No capper has 50 decided picks with a steady 50%+ record yet.",
};
// Windowless panels say what they read where the others have their window dropdown.
const FORM_SUBLABEL: Record<FormPanelKey, string> = { falling: FALLING_SUBLABEL, consistent: "Last 50 picks" };

// Each panel's hue (TINTS, panel-shell.tsx) with its own title, subtitle and header icon.
const ICON = "h-[17px] w-[17px]";
const THEME: Record<AnyPanel, PanelTheme> = {
  active: { ...TINTS.blue, title: "Most Active", subtitle: "Who's putting in the work", icon: <UsersIcon className={ICON + " stroke-[1.8]"} /> },
  // Purple box and icon chip; the footer keeps its rose link color.
  falling: { ...TINTS.violet, accent: TINTS.rose.accent, title: "Falling off", subtitle: "Fading form · " + FALLING_REQUIREMENT.toLowerCase(), icon: <TrendingDownIcon className={ICON + " stroke-[2.4]"} /> },
  hottest: { ...TINTS.orange, title: "Hot Hand", subtitle: "Current win streaks lighting up", icon: <FlameFilledIcon className={ICON} /> },
  consistent: { ...TINTS.violet, title: "Most Consistent", subtitle: "Confidence score · last 50 picks", icon: <TargetIcon className={ICON + " stroke-[2.2]"} /> },
  winners: { ...TINTS.green, title: "Biggest Winners", subtitle: "Top profit (units won)", icon: <TrophyFilledIcon className={ICON} /> },
  coldest: { ...TINTS.red, title: "Coldest", subtitle: "Who's on a cold streak", icon: <SnowflakeIcon className={ICON} /> },
};

const units = (n: number) => (n < 0 ? "−" : "+") + Math.abs(n).toFixed(1) + "u";
const capperHref = (id: string) => "/cappers/" + id;
// Where a footer's "View all" goes: the leaderboard on this page, unless the panel sits on another one.
const LEADERBOARD_HREF = "#leaderboard";

// ---------------------------------------------------------------------------
// Windowed panels (Most Active, Hot Hand, Biggest Winners, Coldest)
// ---------------------------------------------------------------------------

// It renders the server-fetched "This week" rows first; changing its window dropdown fetches ONLY this
// panel (GET /api/cappers/panel), never the whole page. Fetched windows are kept in memory so flipping
// back is free. `weekPct` (Most Active only): picks this week against last week, in percent.
// `leaderboardHref`: the footer's "View all" target, for a panel shown away from /cappers.
// One window's rows as the dropdown fetch returns them. `graded` (an empty Yesterday only): whether
// that day had any graded pick.
type Fetched = { rows: PanelRows; graded?: boolean };

export function CapperPanel({ panel, initial, weekPct, leaderboardHref = LEADERBOARD_HREF }: { panel: PanelKey; initial: PanelRows; weekPct?: number | null; leaderboardHref?: string }) {
  const [win, setWin] = useState<PanelWindow>(DEFAULT_PANEL_WINDOW);
  const [rows, setRows] = useState<PanelRows>(initial);
  // The window the rows on screen belong to. It trails `win` while a fetch is in flight, so the
  // footer and the empty message never describe the new window with the old window's rows.
  const [shown, setShown] = useState<PanelWindow>(DEFAULT_PANEL_WINDOW);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  // The shown window had no graded pick at all (only ever reported for an empty Yesterday or Today).
  const [noGraded, setNoGraded] = useState(false);
  const cache = useRef(new Map<PanelWindow, Fetched>([[DEFAULT_PANEL_WINDOW, { rows: initial }]]));
  const abort = useRef<AbortController | null>(null);
  const show = (w: PanelWindow, f: Fetched) => {
    setRows(f.rows);
    setNoGraded(f.graded === false);
    setShown(w);
    setState("idle");
  };

  // A new server render (time tab, filter or navigation) hands down fresh "This week" rows.
  useEffect(() => {
    cache.current = new Map([[DEFAULT_PANEL_WINDOW, { rows: initial }]]);
    setRows(initial);
    setNoGraded(false);
    setShown(DEFAULT_PANEL_WINDOW);
    setWin(DEFAULT_PANEL_WINDOW);
    setState("idle");
  }, [initial]);

  useEffect(() => () => abort.current?.abort(), []);

  async function change(next: PanelWindow) {
    setWin(next);
    abort.current?.abort();
    const hit = cache.current.get(next);
    if (hit) {
      show(next, hit);
      return;
    }
    const ctl = new AbortController();
    abort.current = ctl;
    setState("loading");
    try {
      const res = await fetch("/api/cappers/panel?panel=" + panel + "&window=" + next, { signal: ctl.signal });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as Fetched;
      cache.current.set(next, body);
      show(next, body);
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setState("error");
    }
  }

  const selectId = "panel-window-" + panel;
  const ready = state !== "error" && rows.length > 0;
  return (
    <PanelShell
      theme={THEME[panel]}
      busy={state === "loading"}
      control={
        <div className="relative shrink-0">
          <label htmlFor={selectId} className="sr-only">
            {THEME[panel].title + " time window"}
          </label>
          <select
            id={selectId}
            value={win}
            onChange={(e) => change(e.target.value as PanelWindow)}
            className={CONTROL + " cursor-pointer appearance-none py-[5px] pl-2.5 pr-7 " + THEME[panel].control}
          >
            {PANEL_WINDOWS.map((w) => (
              <option key={w} value={w}>
                {PANEL_WINDOW_LABELS[w]}
              </option>
            ))}
          </select>
          <ChevronDownIcon className="pointer-events-none absolute right-2.5 top-1/2 h-[11px] w-[11px] -translate-y-1/2 stroke-[2.6] text-foreground" />
        </div>
      }
      footer={
        !ready ? undefined : panel === "active" ? (
          <ActiveFooter rows={rows as ActiveEntry[]} win={shown} weekPct={weekPct ?? null} href={leaderboardHref} />
        ) : panel === "hottest" ? (
          <HottestFooter rows={rows as StreakEntry[]} href={leaderboardHref} />
        ) : panel === "winners" ? (
          <WinnersFooter rows={rows as WinnerEntry[]} href={leaderboardHref} />
        ) : (
          <ColdestFooter rows={rows as StreakEntry[]} href={leaderboardHref} />
        )
      }
    >
      <div className={"flex flex-1 flex-col transition-opacity " + (state === "loading" ? "opacity-60" : "")} aria-busy={state === "loading"}>
        {state === "error" ? (
          <Message error>Couldn&apos;t load this panel. Try another window or refresh.</Message>
        ) : rows.length === 0 ? (
          <Message>{noGraded ? noGradedMessage(shown) : EMPTY[panel](shown)}</Message>
        ) : panel === "active" ? (
          <ActiveRows rows={rows as ActiveEntry[]} />
        ) : panel === "hottest" ? (
          <HottestRows rows={rows as StreakEntry[]} past={shown === "yesterday"} />
        ) : panel === "winners" ? (
          <WinnerRows rows={rows as WinnerEntry[]} />
        ) : (
          <ColdestRows rows={rows as StreakEntry[]} />
        )}
      </div>
    </PanelShell>
  );
}

function ActiveRows({ rows }: { rows: ActiveEntry[] }) {
  const max = rows[0]?.pickCount ?? 0;
  return (
    <ol className="flex flex-col gap-0.5">
      {rows.map((e, i) => (
        <li key={e.capperId}>
          <Link href={capperHref(e.capperId)} className={ROW}>
            <Rank n={i + 1} />
            <span className="w-[132px] shrink-0 min-[400px]:w-[172px] min-[1700px]:w-52">
              <Name>{e.name}</Name>
            </span>
            <span className="h-1 min-w-0 flex-1 overflow-hidden rounded-md bg-[#E3E8F5] dark:bg-white/10">
              <span className="block h-full rounded-md bg-brand-600" style={{ width: (max > 0 ? (e.pickCount / max) * 100 : 0) + "%" }} />
            </span>
            <span className="min-w-[26px] shrink-0 text-right text-sm font-semibold tabular-nums text-foreground">
              {e.pickCount}
              <span className="sr-only">{e.pickCount === 1 ? " pick" : " picks"}</span>
            </span>
          </Link>
        </li>
      ))}
    </ol>
  );
}

const TOTAL_LABEL: Record<PanelWindow, string> = { today: "Total picks today", yesterday: "Total picks yesterday", week: "Total picks this week", "30d": "Total picks, last 30 days" };
// The window's picks across the whole roster. The change against the week before exists only for
// "This week" (the page's overview number), so the other windows show the total alone.
function ActiveFooter({ rows, win, weekPct, href }: { rows: ActiveEntry[]; win: PanelWindow; weekPct: number | null; href: string }) {
  const pct = win === "week" ? weekPct : null;
  return (
    <>
      <ListIcon className={"h-4 w-4 shrink-0 stroke-[2.2] " + THEME.active.accent} />
      <p className={FOOTER_TEXT}>
        {TOTAL_LABEL[win]}
        <span className="ml-1.5 font-semibold tabular-nums text-foreground">{(rows[0]?.totalPicks ?? 0).toLocaleString("en-US")}</span>
        {pct !== null && pct !== 0 && <span className={"ml-1.5 whitespace-nowrap font-semibold tabular-nums " + (pct < 0 ? RED : GREEN)}>{(pct < 0 ? "↓ " : "↑ ") + Math.abs(pct) + "%"}</span>}
      </p>
      <a href={href} className={FOOTER_LINK + " " + THEME.active.accent}>
        View all →
      </a>
    </>
  );
}

const STREAK_DOTS = 10;
// Smaller on a phone and in the three-column range where the sidebar leaves each panel at its narrowest.
const DOT = "h-2 w-2 rounded-full max-[399px]:h-1.5 max-[399px]:w-1.5 min-[1500px]:max-[1699px]:h-1.5 min-[1500px]:max-[1699px]:w-1.5";
const DOT_GAP = "gap-[3px] max-[399px]:gap-0.5 min-[1500px]:max-[1699px]:gap-0.5";
// A #1 streak this long turns the featured row into the black-and-gold "generational run" strip.
const GENERATIONAL_STREAK = 10;
// The featured row's two looks: white with orange accents (an orange wash in the dark theme), and
// the black-and-gold strip for a generational run, which is the same in both themes.
const LEAD_LOOK = {
  hot: {
    strip:
      "border-[#FBE1CF] bg-white shadow-[0_1px_3px_rgba(194,65,12,0.08)] hover:bg-[#FFFAF6] " +
      "dark:border-[rgba(234,88,12,0.35)] dark:bg-[rgba(234,88,12,0.10)] dark:shadow-none dark:hover:bg-[rgba(234,88,12,0.10)] dark:hover:brightness-110",
    chip: "border-[#EA580C] bg-[#EA580C] text-white",
    crown: "border-[#FFEDD5] bg-[#FFEDD5] text-[#EA580C] dark:border-transparent dark:bg-[rgba(234,88,12,0.18)] dark:text-[#FB923C]",
    name: "text-[#0F172A] dark:text-[#F8FAFC]",
    wins: "text-[#C2410C] dark:text-[#FB923C]",
    label: "text-[#9A3412] dark:text-[#FDBA74]",
  },
  generational: {
    strip: "border-[#4A3A1E] bg-[#1C1917] hover:brightness-110",
    chip: "border-[#E8A33A] bg-[#3A2A12] text-[#FFC65C]",
    crown: "border-[#8A6A2E] bg-[#2A2013] text-[#FFC65C]",
    name: "text-white",
    wins: "text-[#F5B301]",
    label: "text-[#FCD34D]",
  },
};
// #1 is a featured row; the rest are rows with a dot trail. A dot per win up to STREAK_DOTS, then "+N"
// for the wins beyond it, so a longer run always draws a longer strip. `past`: the runs are the ones
// standing when a closed window (Yesterday) ended, not the current ones.
function HottestRows({ rows, past }: { rows: StreakEntry[]; past: boolean }) {
  const [lead, ...rest] = rows;
  const lit = Math.min(lead.streak, STREAK_DOTS);
  const generational = lead.streak >= GENERATIONAL_STREAK;
  const look = generational ? LEAD_LOOK.generational : LEAD_LOOK.hot;
  // The "+N" slot is kept on every row once any row needs it, so the strips stay aligned.
  const overflow = rest.some((e) => e.streak > STREAK_DOTS);
  return (
    <>
      <Link href={capperHref(lead.capperId)} className={"flex items-center gap-2.5 rounded-[14px] border px-3 py-2 transition " + look.strip}>
        <span className={"rounded-[9px] border px-2 py-1.5 text-[13px] font-semibold leading-none tabular-nums " + look.chip}>#1</span>
        <span aria-hidden className={"flex h-8 w-8 shrink-0 items-center justify-center rounded-full border " + look.crown}>
          <CrownIcon className="h-[18px] w-[18px]" />
        </span>
        <span className="min-w-0 flex-1">
          <span className={"block truncate text-sm font-semibold leading-tight tracking-[0.02em] " + look.name}>{lead.name}</span>
          {/* The pill wraps under "N WINS" where the row is too narrow for both. It never shrinks: on
              a phone it is wider than this column and runs on under the streak dots, which sit at the
              top of the row to leave it that line. */}
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <span className={"whitespace-nowrap text-sm font-semibold leading-tight tabular-nums " + look.wins}>{lead.streak} WINS</span>
            {generational && (
              <span className="relative inline-flex shrink-0 items-center gap-[3px] overflow-hidden whitespace-nowrap rounded-full border border-[#FDE68A] bg-[linear-gradient(90deg,#F59E0B_0%,#FDE68A_50%,#F59E0B_100%)] px-1.5 py-[3px] text-[9.5px] font-extrabold uppercase leading-none tracking-[0.08em] text-[#1C1917] shadow-[0_0_10px_rgba(253,224,71,0.55),0_0_2px_rgba(253,224,71,0.9)]">
                <FlameIcon className="h-[9px] w-[9px] shrink-0 stroke-[2.6]" />
                Generational run
                <span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-1/2 animate-pill-shimmer bg-[linear-gradient(100deg,transparent_0%,rgba(255,255,255,0.75)_50%,transparent_100%)] motion-reduce:hidden" />
              </span>
            )}
          </span>
        </span>
        <span className={"flex shrink-0 flex-col items-end gap-1 " + (generational ? "self-start" : "")}>
          <span className={"flex items-center gap-1 text-[10px] font-medium leading-none " + look.label}>
            {past ? "As of yesterday" : "Current streak"}
            <FlameFilledIcon className="h-[11px] w-[11px]" />
          </span>
          <span aria-hidden className={"flex items-center " + DOT_GAP}>
            {Array.from({ length: lit - 1 }, (_, i) => (
              <span key={i} className={DOT + " bg-[#22C55E]"} />
            ))}
            <span className="flex h-[15px] w-[15px] items-center justify-center rounded-full border-2 border-[#22C55E]">
              <span className="h-[7px] w-[7px] rounded-full bg-[#FFC65C]" />
            </span>
            {lead.streak > STREAK_DOTS && <span className="ml-0.5 text-xs font-semibold leading-none tabular-nums text-[#FFC65C]">{"+" + (lead.streak - STREAK_DOTS)}</span>}
          </span>
        </span>
      </Link>
      {rest.length > 0 && (
        <ol start={2} className="mt-1.5 flex flex-col gap-0.5">
          {rest.map((e, i) => (
            <li key={e.capperId}>
              <Link href={capperHref(e.capperId)} className={ROW}>
                <Rank n={i + 2} />
                <span className="min-w-0 flex-1">
                  <Name>{e.name}</Name>
                </span>
                <span className="shrink-0 whitespace-nowrap text-right text-xs font-semibold tabular-nums text-foreground">{e.streak} WINS</span>
                <span aria-hidden className={"flex shrink-0 items-center " + DOT_GAP}>
                  {Array.from({ length: STREAK_DOTS }, (_, k) => (
                    <span key={k} className={DOT + " " + (k < Math.min(e.streak, STREAK_DOTS) ? "bg-[#22C55E]" : "bg-[#E7D9CB] dark:bg-white/15")} />
                  ))}
                  {overflow && <span className={"w-5 min-[1500px]:max-[1699px]:w-4 text-xs font-semibold leading-none tabular-nums " + GREEN}>{e.streak > STREAK_DOTS ? "+" + (e.streak - STREAK_DOTS) : ""}</span>}
                </span>
                <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 stroke-[2.4] text-[#8A6A4E] dark:text-muted-foreground min-[1500px]:max-[1699px]:hidden" />
              </Link>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

function HottestFooter({ rows, href }: { rows: StreakEntry[]; href: string }) {
  return (
    <>
      <FlameFilledIcon className="h-[18px] w-[18px] shrink-0" />
      <FooterLine name={rows[0].name}>
        is on the longest run <span className={"font-semibold tabular-nums " + THEME.hottest.accent}>({rows[0].streak} wins)</span>
      </FooterLine>
      <a href={href} className={FOOTER_LINK + " " + THEME.hottest.accent}>
        View all →
      </a>
    </>
  );
}

// Record column: "12-3 80%" on one line where the panel is wide enough, win % under the W-L where it
// is not (a phone, and the narrow three-column range).
const RECORD_COL = "w-[74px] max-[479px]:w-10 min-[1500px]:max-[1699px]:w-10";
const RECORD_PART = "max-[479px]:block min-[1500px]:max-[1699px]:block";
const RECORD_PCT = "max-[479px]:ml-0 min-[1500px]:max-[1699px]:ml-0";
const UNITS_COL = "w-[60px] min-[1500px]:max-[1699px]:w-14";
const VIEW_COL = "w-11 min-[1500px]:max-[1699px]:w-10";
function WinnerRows({ rows }: { rows: WinnerEntry[] }) {
  return (
    <>
      <div aria-hidden className="flex items-center gap-2.5 min-[1500px]:max-[1699px]:gap-1.5 border-b border-[#0F1420]/[0.08] px-1.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.07em] text-[#5B6275] dark:border-white/10 dark:text-muted-foreground">
        <span className="w-5">#</span>
        <span className="flex-1">Capper</span>
        <span className={RECORD_COL}>Record</span>
        <span className={UNITS_COL + " text-right"}>Units</span>
        <span className={"hidden min-[400px]:block " + VIEW_COL} />
      </div>
      <ol className="mt-1 flex flex-col gap-0.5">
        {rows.map((e, i) => {
          const decided = e.wins + e.losses;
          return (
            <li key={e.capperId} className={ROW + " " + (i === 0 ? "bg-[#E9F7EE] dark:bg-emerald-500/10" : "")}>
              <RankChip n={i + 1} />
              <Link href={capperHref(e.capperId)} className="min-w-0 flex-1 hover:underline">
                <Name>{e.name}</Name>
              </Link>
              <span className={RECORD_COL + " shrink-0 whitespace-nowrap text-xs font-medium leading-tight tabular-nums text-foreground"}>
                <span className={RECORD_PART}>{e.wins + "–" + e.losses}</span>
                {decided > 0 && <span className={RECORD_PART + " ml-1 font-semibold text-[#5B6275] dark:text-muted-foreground " + RECORD_PCT}>{Math.round((e.wins / decided) * 100) + "%"}</span>}
              </span>
              <span className={UNITS_COL + " shrink-0 text-right text-sm font-semibold tracking-[-0.01em] tabular-nums " + GREEN}>{units(e.netUnits)}</span>
              <Link
                href={capperHref(e.capperId)}
                aria-label={"View " + e.name}
                className={"hidden shrink-0 rounded-lg bg-[#E3F8EA] py-1 text-center text-xs font-semibold text-[#15803D] hover:brightness-95 dark:bg-emerald-500/15 dark:text-emerald-400 min-[400px]:block " + VIEW_COL}
              >
                View
              </Link>
            </li>
          );
        })}
      </ol>
    </>
  );
}

function WinnersFooter({ rows, href }: { rows: WinnerEntry[]; href: string }) {
  const total = rows.reduce((sum, e) => sum + e.netUnits, 0);
  return (
    <>
      <TrendingUpIcon className={"h-[18px] w-[18px] shrink-0 stroke-[2.4] " + GREEN} />
      <span className={"text-[15px] font-semibold leading-none tabular-nums " + GREEN}>{units(total)}</span>
      <p className={FOOTER_TEXT}>{rows.length >= 5 ? "total profit from top 5" : "total profit from the top " + rows.length}</p>
      <a href={href} className={FOOTER_LINK + " " + GREEN}>
        View all →
      </a>
    </>
  );
}

const SKID_DASHES = 5;
function ColdestRows({ rows }: { rows: StreakEntry[] }) {
  return (
    <ol className="flex flex-col gap-0.5">
      {rows.map((e, i) => (
        <li key={e.capperId}>
          <Link
            href={capperHref(e.capperId)}
            className={
              "flex h-9 items-center gap-2.5 rounded-xl border px-[5px] transition-colors min-[1500px]:max-[1699px]:gap-1.5 " +
              (i === 0 ? "border-[#F3B4B4] bg-white dark:border-red-500/40 dark:bg-card" : "border-transparent hover:bg-foreground/[0.035]")
            }
          >
            <Rank n={i + 1} />
            <span className="min-w-0 flex-1">
              <Name>{e.name}</Name>
            </span>
            <span aria-hidden className="flex shrink-0 gap-1">
              {Array.from({ length: SKID_DASHES }, (_, k) => (
                <span key={k} className={"h-1 w-[9px] rounded-full " + (k < Math.min(e.streak, SKID_DASHES) ? "bg-[#EF4444]" : "bg-[#F6D4D4] dark:bg-white/15")} />
              ))}
            </span>
            <span className="min-w-[44px] shrink-0 rounded-lg bg-[#FDE4E4] px-2 py-0.5 text-center text-xs font-semibold tabular-nums text-[#B42318] dark:bg-red-500/15 dark:text-red-400">{e.streak}L</span>
          </Link>
        </li>
      ))}
    </ol>
  );
}

// "(5L, −5.0u)": the run and the units lost across it. A comma, not "·": at this size the dot before the
// minus sign read as a second minus.
function ColdestFooter({ rows, href }: { rows: StreakEntry[]; href: string }) {
  const lead = rows[0];
  return (
    <>
      <AlertTriangleIcon className={"h-[18px] w-[18px] shrink-0 stroke-[2.2] " + RED} />
      <FooterLine name={lead.name}>
        has the longest skid <span className={"font-semibold tabular-nums " + RED}>{"(" + lead.streak + "L" + (lead.units === undefined ? "" : ", " + units(lead.units)) + ")"}</span>
      </FooterLine>
      <a href={href} className={FOOTER_LINK + " " + RED}>
        View all →
      </a>
    </>
  );
}

// ---------------------------------------------------------------------------
// Windowless panels (Falling off, Most Consistent)
// ---------------------------------------------------------------------------

// No dropdown and no fetch: the server renders the rows once.
export function FormPanel({ panel, rows, leaderboardHref = LEADERBOARD_HREF }: { panel: FormPanelKey; rows: FallingEntry[] | ConsistentEntry[]; leaderboardHref?: string }) {
  const ready = rows.length > 0;
  // Falling off: the capper a legend row picked to highlight. #1 (the biggest drop) until one is, and
  // again when a new render no longer lists the pick. The chart and the footer both follow it.
  const [picked, setPicked] = useState<string | null>(null);
  const lead = Math.max(0, rows.findIndex((r) => r.capperId === picked));
  return (
    <PanelShell
      theme={THEME[panel]}
      control={<span className={CONTROL + " shrink-0 whitespace-nowrap px-2.5 py-[5px] " + THEME[panel].control}>{FORM_SUBLABEL[panel]}</span>}
      footerClass={ready && panel === "falling" ? FALLING_FOOTER : undefined}
      footer={!ready ? undefined : panel === "consistent" ? <ConsistentFooter rows={rows as ConsistentEntry[]} href={leaderboardHref} /> : <FallingFooter row={(rows as FallingEntry[])[lead]} />}
    >
      {!ready ? (
        <Message>{FORM_EMPTY[panel]}</Message>
      ) : panel === "consistent" ? (
        <ConsistentRows rows={rows as ConsistentEntry[]} />
      ) : (
        <FallingChart rows={rows as FallingEntry[]} lead={lead} onPick={setPicked} />
      )}
    </PanelShell>
  );
}

const AXIS_TEXT = "text-[11px] font-medium leading-none tabular-nums text-[#5B6275] dark:text-muted-foreground";
// Each capper's own color, by rank: line, dots, legend dot and card tint all share it. The highlighted
// capper keeps their own color; they stand out by a thicker line drawn on top and a stronger card.
const LINE_COLORS = ["#DC2626", "#2563EB", "#F59E0B", "#7C3AED", "#10B981"];
const signedPct = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(Math.round(v)) + "%";
// The chart's red: the drops on the legend cards and in the footer sentence.
const TREND = { colors: LINE_COLORS, pts: "text-[#DC2626] dark:text-red-400" };
// The axis for the lines' range. It bottoms out at the lowest point rounded down to a 10 and tops out at
// the highest rounded up to a gridline; gridlines are the smallest round step that gives at most five
// bands, drawn at its multiples (0 always among them). A dip of under half a percent past a 10 (a win
// and two losses against a 50.5% norm reach -10.2) does not buy a whole extra band: it is under a pixel.
function ptsAxis(values: number[]): { lo: number; hi: number; ticks: number[] } {
  const lo = Math.floor((Math.min(0, ...values) + 0.5) / 10) * 10;
  const max = Math.max(0, ...values);
  const step = [10, 20, 50, 100].find((st) => (Math.max(st, Math.ceil(max / st) * st) - lo) / st <= 5) ?? 100;
  const hi = Math.max(step, Math.ceil(max / step) * step);
  const ticks: number[] = [];
  for (let t = hi; t >= lo; t -= step) ticks.push(t);
  // The bottom of the axis gets its own label when it falls between gridlines with room to spare.
  if (ticks[ticks.length - 1] - lo >= step / 2) ticks.push(lo);
  return { lo, hi, ticks };
}

// "Win% against their norm" for the top fallers: each line starts at 0% and, pick by pick over the last 10
// decided picks, adds what the result beat the capper's own baseline win rate by, as a percentage of
// that baseline (trendSeries). A faller's line sinks, and ends on the (negative) percentage on their
// card. 0% is the norm, at the top: the axis is ptsAxis's upside down. A dot marks every pick.
// `lead`: the capper whose line is highlighted (thicker, larger dots, drawn on top of the rest, its card
// tinted stronger). A legend card is a button that makes its capper the highlighted one (`onPick`).
function FallingChart({ rows, lead, onPick }: { rows: FallingEntry[]; lead: number; onPick: (capperId: string) => void }) {
  const lines = rows.map((r) => trendSeries(r.results, r.baseline));
  const n = Math.max(2, ...lines.map((l) => l.length));
  const up = ptsAxis(lines.flat().map((v) => -v));
  const { lo, hi, ticks } = { lo: -up.hi, hi: -up.lo, ticks: up.ticks.map((t) => -t) };
  // The plot's height in pixels, for the side-by-side offset (0 until measured: lines drawn true).
  const plot = useRef<HTMLDivElement>(null);
  const [plotH, setPlotH] = useState(0);
  useEffect(() => {
    const el = plot.current;
    if (!el) return;
    const read = () => setPlotH(el.clientHeight);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const x = (j: number) => (j / (n - 1)) * 100;
  const y = (v: number) => ((hi - v) / (hi - lo)) * 100;
  // Line `i`'s point `j`, in percent of the plot: the true height plus its side-by-side offset, if any.
  const offsets = bundleOffsets(lines);
  const yAt = (i: number, j: number, v: number) => y(v) + (plotH > 0 ? (offsets[i][j] / plotH) * 100 : 0);
  const points = (i: number) => lines[i].map((v, j) => x(j).toFixed(2) + "," + yAt(i, j, v).toFixed(2)).join(" ");
  // Drawn last-to-first, then the highlighted line, so it sits on top.
  const ranked = rows.map((r, i) => ({ r, i })).reverse();
  const drawn = [...ranked.filter(({ i }) => i !== lead), ...ranked.filter(({ i }) => i === lead)];
  const color = (i: number) => LINE_COLORS[i % LINE_COLORS.length];
  const label =
    "Win rate against their norm across the last " +
    (n - 1) +
    " decided picks, as a percentage of that norm: each line starts at 0% and ends on the capper's decline. " +
    rows.map((r) => r.name + " down " + Math.abs(r.pct) + "% (" + rateShift(r.results, r.baseline) + ")").join("; ") +
    ".";
  return (
    <div className="flex flex-1 flex-col gap-3 min-[400px]:flex-row">
      {/* At least ~190px tall, and as tall as the panel's row makes it. */}
      <div role="img" aria-label={label} className="relative min-h-[190px] w-full min-w-0 flex-1">
        <div ref={plot} className="absolute bottom-6 left-[44px] right-2 top-2 rounded-[3px] bg-white/70 dark:bg-white/[0.02]">
          {ticks.map((t) => (
            <span key={t} aria-hidden className={"absolute right-full mr-2 -translate-y-1/2 text-right " + AXIS_TEXT} style={{ top: y(t) + "%" }}>
              {signedPct(t)}
            </span>
          ))}
          {/* The grid: a line per axis label, a column every other pick, and the frame. */}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden className="absolute inset-0 h-full w-full overflow-visible">
            {ticks.map((t) => (
              <line key={"h" + t} x1={0} x2={100} y1={y(t)} y2={y(t)} vectorEffect="non-scaling-stroke" className="stroke-[#0F1420]/[0.08] dark:stroke-white/10" />
            ))}
            {Array.from({ length: n }, (_, j) => j)
              .filter((j) => j % 2 === 0 || j === n - 1)
              .map((j) => (
                <line key={"v" + j} x1={x(j)} x2={x(j)} y1={0} y2={100} vectorEffect="non-scaling-stroke" className="stroke-[#0F1420]/[0.08] dark:stroke-white/10" />
              ))}
            <polyline points="0,0 0,100 100,100" fill="none" strokeWidth={1.25} vectorEffect="non-scaling-stroke" className="stroke-[#0F1420]/25 dark:stroke-white/25" />
          </svg>
          {drawn.map(({ r, i }) => {
            const on = i === lead;
            const size = on ? 8 : 6;
            return (
              <div key={r.capperId} aria-hidden className="absolute inset-0">
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
                  <polyline
                    data-series={r.capperId}
                    points={points(i)}
                    fill="none"
                    stroke={color(i)}
                    strokeWidth={on ? 3 : 2}
                    strokeOpacity={on ? 1 : 0.85}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
                {lines[i].map((v, j) =>
                  j === 0 ? null : (
                    <span
                      key={j}
                      data-dot
                      data-end-dot={on && j === lines[i].length - 1 ? r.capperId : undefined}
                      className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-white dark:border-card"
                      style={{ left: x(j) + "%", top: yAt(i, j, v) + "%", width: size, height: size, backgroundColor: color(i) }}
                    />
                  )
                )}
              </div>
            );
          })}
          {/* Every line's shared start, in the highlighted capper's color. */}
          <span aria-hidden data-start-dot className="absolute h-[11px] w-[11px] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white dark:border-card" style={{ left: "0%", top: y(0) + "%", backgroundColor: color(lead) }} />
        </div>
        {/* Picks back from the newest: the lines start before the first of them, at 0%. */}
        <span aria-hidden className={"absolute bottom-0 left-[44px] " + AXIS_TEXT}>
          {n - 1 + " picks ago"}
        </span>
        <span aria-hidden className="absolute bottom-0 right-2 text-[11px] font-semibold leading-none text-foreground">
          Latest
        </span>
      </div>
      {/* Under the chart on a phone. A card is at least a 44px tap target. */}
      <ol className="flex w-full shrink-0 flex-col justify-center gap-1.5 min-[400px]:w-[178px] min-[1700px]:w-[210px]">
        {rows.map((r, i) => {
          const on = i === lead;
          const c = color(i);
          return (
            <li key={r.capperId}>
              <button
                type="button"
                aria-pressed={on}
                onClick={() => onPick(r.capperId)}
                title={r.name}
                className="flex min-h-11 w-full items-start gap-2 rounded-[10px] border border-l-[3px] px-2 py-1.5 text-left transition hover:brightness-[0.98]"
                style={{ backgroundColor: c + (on ? "26" : "12"), borderTopColor: c + (on ? "73" : "33"), borderRightColor: c + (on ? "73" : "33"), borderBottomColor: c + (on ? "73" : "33"), borderLeftColor: c, boxShadow: on ? "0 1px 4px " + c + "33" : undefined }}
              >
                <span aria-hidden className="mt-[5px] h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: c }} />
                <span className="line-clamp-2 min-w-0 flex-1 break-words text-[13px] font-semibold leading-[1.2] text-foreground">{r.name}</span>
                {/* The decline, and under it the two win rates it is made of: their norm, then the last 10. */}
                <span className="flex shrink-0 flex-col items-end gap-1 whitespace-nowrap tabular-nums">
                  <span className={"text-[15px] font-bold leading-none tracking-[-0.01em] " + TREND.pts}>{pctLabel(r.pct)}</span>
                  <span className="text-[10px] font-medium leading-none text-[#5B6275] dark:text-muted-foreground">{rateShift(r.results, r.baseline)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// The tinted bar under Falling off's chart (in place of the ruled footer strip).
const FALLING_FOOTER = "mt-3 flex min-h-11 items-center gap-2.5 rounded-xl border border-[#E7DDFA] bg-[#F3EEFF] px-2 py-1.5 dark:border-white/10 dark:bg-violet-500/10";
// `row`: the highlighted capper.
function FallingFooter({ row }: { row: FallingEntry }) {
  return (
    <>
      <span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#E4D7FF] text-[#6D28D9] dark:bg-violet-500/20 dark:text-violet-300">
        <LightbulbIcon className="h-4 w-4 stroke-[2.2]" />
      </span>
      <FooterLine name={row.name}>
        {/* One string: split text nodes are not kerned across the join. */}
        {"is down "}
        <span className={"font-semibold tabular-nums " + TREND.pts}>{Math.abs(row.pct) + "%"}</span>
        {" from their normal " + ratePct(row.baseline)}
      </FooterLine>
      <Link href={capperHref(row.capperId)} className="shrink-0 whitespace-nowrap rounded-lg bg-[#6D28D9] px-3 py-1.5 text-xs font-semibold text-white hover:brightness-110">
        View trend →
      </Link>
    </>
  );
}

const TIER_CLASS: Record<ConsistencyTier, string> = {
  Elite: "bg-[#7C3AED] text-white",
  "Rock Solid": "bg-[#E4D6FF] text-[#5B21B6] dark:bg-violet-500/25 dark:text-violet-200",
  Steady: "bg-[#EFE9FA] text-[#4C3A75] dark:bg-white/10 dark:text-violet-200",
};
const RING = 30;
const RING_R = 12;
const RING_C = 2 * Math.PI * RING_R;
// The block sparkline's fixed band (win %): the same scale on every row, so a steady capper reads flat.
const BAND: [number, number] = [40, 70];

function ConsistentRows({ rows }: { rows: ConsistentEntry[] }) {
  return (
    <ol className="flex flex-col gap-0.5">
      {rows.map((e, i) => {
        const score = consistencyScore(e.sd);
        const tier = consistencyTier(score);
        const pts = e.blocks
          .map((v, k) => ((k * 70) / Math.max(1, e.blocks.length - 1)).toFixed(1) + "," + (26 - ((Math.min(BAND[1], Math.max(BAND[0], v)) - BAND[0]) / (BAND[1] - BAND[0])) * 22 - 2).toFixed(1))
          .join(" ");
        return (
          <li key={e.capperId}>
            <Link href={capperHref(e.capperId)} className={ROW}>
              <Rank n={i + 1} />
              <span className="min-w-0 flex-1">
                <Name>{e.name}</Name>
              </span>
              <span className={"shrink-0 whitespace-nowrap rounded-[5px] px-1.5 min-[1500px]:max-[1699px]:px-1 py-0.5 text-[9.5px] font-semibold uppercase leading-tight tracking-[0.06em] " + TIER_CLASS[tier]}>{tier}</span>
              <svg width={70} height={26} viewBox="0 0 70 26" role="img" aria-label={"Win rate per 10-pick block: " + e.blocks.map((v) => Math.round(v) + "%").join(", ")} className="shrink-0 max-[400px]:w-12 min-[1500px]:max-[1699px]:w-9">
                <line x1={0} x2={70} y1={13} y2={13} strokeDasharray="2 3" className="stroke-[#E2D4FB] dark:stroke-violet-500/30" />
                <polyline points={pts} fill="none" stroke="#22A55B" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="relative shrink-0" style={{ width: RING, height: RING }} role="img" aria-label={"Confidence score " + score + " of 100"}>
                <svg width={RING} height={RING} viewBox={"0 0 " + RING + " " + RING} aria-hidden>
                  <circle cx={RING / 2} cy={RING / 2} r={RING_R} fill="none" strokeWidth={3} className="stroke-[#ECE4FA] dark:stroke-violet-500/20" />
                  <circle cx={RING / 2} cy={RING / 2} r={RING_R} fill="none" stroke="#7C3AED" strokeWidth={3} strokeLinecap="round" strokeDasharray={((RING_C * score) / 100).toFixed(1) + " " + RING_C.toFixed(1)} transform={"rotate(-90 " + RING / 2 + " " + RING / 2 + ")"} />
                </svg>
                <span aria-hidden className="absolute inset-0 flex items-center justify-center text-[11px] font-semibold tabular-nums text-[#3B1D7A] dark:text-violet-200">
                  {score}
                </span>
              </span>
              <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 stroke-[2.4] text-[#8B7AAE] dark:text-muted-foreground min-[1500px]:max-[1699px]:hidden" />
            </Link>
          </li>
        );
      })}
    </ol>
  );
}

function ConsistentFooter({ rows, href }: { rows: ConsistentEntry[]; href: string }) {
  const score = consistencyScore(rows[0].sd);
  return (
    <>
      <ShieldCheckIcon className={"h-[18px] w-[18px] shrink-0 stroke-[2.2] " + THEME.consistent.accent} />
      <FooterLine name={rows[0].name}>
        is the most reliable <span className={"font-semibold tabular-nums " + THEME.consistent.accent}>{"(" + score + " · " + consistencyTier(score) + ")"}</span>
      </FooterLine>
      <a href={href} className={FOOTER_LINK + " " + THEME.consistent.accent}>
        View all →
      </a>
    </>
  );
}
