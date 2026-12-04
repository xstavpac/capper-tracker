"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { normalizeEspnLogoUrl } from "@/lib/team-logo";
import { buildTeamProfileView, pctText, toneOf, type BetRow, type Insight, type SplitCard, type TeamProfileData, type TeamProfileView } from "@/lib/team-profile-view";
import { PanelShell, TINTS } from "@/components/dashboard/panel-shell";
import { GREEN, MUTED, RED, StatCard } from "@/components/dashboard/stat-card";
import { WinPctBar, WIN_PCT_TRACK } from "@/components/dashboard/win-pct-bar";
import { usePortalThemeClass } from "@/components/layout/theme-context";

// The team profile modal: one team's season at a glance - record, home/away split, betting records, team
// stats, recent form and a few rule-written insights - from ONE team_profile_snapshots row
// (GET /api/teams/profile). Built from the /cappers and capper-page pieces, not look-alikes: the
// ThemedPage backdrop and font, PanelShell with the neutral tint for every panel, StatCard for the stat
// tiles, the category tiles' WinPctBar for every bar. Data is green or red only (50% splits them), never blue.
// Desktop: a centred dialog. Phone: a full-screen sheet with the panels stacked.
//
// It is portalled to <body>, and every pointer/key event is stopped at its root: React bubbles events from a
// portal through its React parents, so without that a click inside the modal would also reach the card or
// row the team name sits in. <body> is outside ThemeProvider's `.dark` wrapper and the page's typeface, so the
// root carries both itself (usePortalThemeClass).

// One fetch per team per page load (the route also lets the browser keep it 5 minutes).
const profileCache = new Map<string, Promise<TeamProfileData | null>>();
function loadProfile(sportKey: string, team: string): Promise<TeamProfileData | null> {
  const key = sportKey + "|" + team;
  let p = profileCache.get(key);
  if (!p) {
    p = fetch("/api/teams/profile?sport=" + encodeURIComponent(sportKey) + "&team=" + encodeURIComponent(team)).then(async (res) => {
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(String(res.status));
      return ((await res.json()) as { profile: TeamProfileData }).profile;
    });
    p.catch(() => profileCache.delete(key)); // a failed load can be retried by opening again
    profileCache.set(key, p);
  }
  return p;
}

type State = { kind: "loading" } | { kind: "ready"; view: TeamProfileView; profile: TeamProfileData } | { kind: "missing" } | { kind: "error" };

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

export function TeamProfileModal({ sportKey, team, name, onClose }: { sportKey: string; team: string; name?: string; onClose: () => void }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const dialogRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);
  const themeClass = usePortalThemeClass();

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    let live = true;
    setState({ kind: "loading" });
    loadProfile(sportKey, team).then(
      (p) => live && setState(p ? { kind: "ready", profile: p, view: buildTeamProfileView(p) } : { kind: "missing" }),
      () => live && setState({ kind: "error" })
    );
    return () => {
      live = false;
    };
  }, [sportKey, team]);

  // Escape closes; the page behind doesn't scroll; focus moves in and goes back where it was on close.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!mounted) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.focus();
    // On window, capture phase: Escape closes only this modal, never also a panel under it (My Parlays listens on
    // document for its own Escape).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = prevOverflow;
      prevFocus?.focus?.();
    };
  }, [mounted]);

  if (!mounted) return null;
  const title = state.kind === "ready" ? state.profile.displayName : (name ?? "Team");

  return createPortal(
    <div
      data-team-profile-backdrop
      className={themeClass + " fixed inset-0 z-[60] flex items-stretch justify-center bg-[#0F1420]/55 text-foreground sm:items-center sm:p-4"}
      onClick={(e) => {
        stop(e);
        if (e.target === e.currentTarget) onClose();
      }}
      onMouseDown={stop}
      onPointerDown={stop}
      onKeyDown={stop}
      onTouchStart={stop}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title + " team profile"}
        data-team-profile
        // The ThemedPage backdrop (#F5F6FA; the /live page background in dark), the panels' 18px radius, no shadow.
        className="themed-bg relative flex h-full w-full flex-col overflow-hidden bg-[#F5F6FA] text-foreground outline-none sm:h-auto sm:max-h-[92vh] sm:max-w-[1000px] sm:rounded-[18px]"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close team profile"
          className={"absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-full transition-colors hover:bg-foreground/[0.06] hover:text-foreground " + MUTED}
        >
          <XIcon className="h-[18px] w-[18px] stroke-[2.2]" />
        </button>
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-4 sm:px-5 sm:pb-5 sm:pt-5">
          {state.kind === "loading" ? (
            <Skeleton />
          ) : state.kind === "ready" ? (
            <Profile view={state.view} profile={state.profile} />
          ) : (
            <p className={"flex min-h-[240px] items-center justify-center px-6 text-center text-sm font-medium " + (state.kind === "error" ? RED : MUTED)}>
              {state.kind === "error" ? "Couldn't load this team. Close and try again." : `No profile for ${name ?? "this team"} yet.`}
            </p>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

// The panels' header icon, sized as on /cappers and the capper page (PANEL_ICON there).
const PANEL_ICON = "h-[17px] w-[17px] stroke-[2.2]";
// A tile inside a panel: the stat card's surface with the category tiles' hairline border, so a white tile
// on a white panel still reads as a tile (the same border CategoryCard gives its neutral tiles).
const TILE_BORDER = "border border-[#E6E8EF] dark:border-border";
// The StatCell (capper hero) label and value, on the page's surface instead of the navy banner.
const HERO_LABEL = "text-[11px] font-medium uppercase tracking-[0.08em] " + MUTED;
const HERO_VALUE = "mt-0.5 text-xl font-semibold leading-tight tabular-nums text-foreground";
// The stat card's label.
const TILE_LABEL = "truncate text-[10.5px] font-semibold uppercase tracking-[0.07em] " + MUTED;
// Body text on a panel (the panels' footer text color).
const BODY = "text-[#3A4152] dark:text-foreground/75";

// A rate's color: green at 50% and up, red below, muted while the sample is too small to show one.
const pctTone = (p: number | null) => (p === null ? MUTED : toneOf(p) === "green" ? GREEN : RED);

// The muted green / red soft fills of the panel tints (panel-shell.tsx TINTS green / red iconWrap), for the
// streak badge and the result chips; the text is the app's GREEN / RED.
const SOFT_GREEN = "bg-[#DCF7E6] dark:bg-emerald-500/15 " + GREEN;
const SOFT_RED = "bg-[#FFE0E0] dark:bg-red-500/15 " + RED;
const SOFT_NEUTRAL = "bg-foreground/[0.06] " + MUTED;

function Logo({ url, abbr, size }: { url: string | null; abbr: string; size: string }) {
  const src = normalizeEspnLogoUrl(url);
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <span className={"flex shrink-0 items-center justify-center rounded-full bg-foreground/[0.06] text-lg font-bold text-foreground " + size}>{abbr}</span>;
  // eslint-disable-next-line @next/next/no-img-element -- ESPN CDN logo, already sized (same as TeamMark)
  return <img src={src} alt="" aria-hidden className={"shrink-0 object-contain " + size} onError={() => setFailed(true)} />;
}

function Panel({ title, subtitle, icon, children }: { title: string; subtitle: string; icon: ReactNode; children: ReactNode }) {
  return (
    <PanelShell theme={{ ...TINTS.neutral, title, subtitle, icon }} footer={null}>
      {children}
    </PanelShell>
  );
}

// A header stat tile: the /cappers StatCard (no icon, no sparkline) with the category tiles' bar under it.
function RateCard({ label, pct, record }: { label: string; pct: number | null; record: string }) {
  return (
    <StatCard
      label={label}
      value={pctText(pct)}
      valueClass={pctTone(pct)}
      sub={record}
      bar={<WinPctBar winPct={pct ?? 0} decided={pct !== null} className={WIN_PCT_TRACK} />}
      className="min-w-0"
    />
  );
}

function Profile({ view: v, profile: p }: { view: TeamProfileView; profile: TeamProfileData }) {
  return (
    <div className="flex flex-col gap-3.5">
      {/* Header: the capper hero's type scale - 24px bold name, 13px meta line, StatCell label + value. */}
      {/* Only the name block keeps clear of the close button (top right); the tiles under it on a phone run full width. */}
      <header className="flex flex-col gap-3.5 md:flex-row md:items-center md:gap-5 md:pr-10">
        <div className="flex min-w-0 flex-1 items-center gap-4 pr-10 md:pr-0">
          <Logo url={p.logoUrl} abbr={p.abbreviation} size="h-16 w-16" />
          <div className="flex min-w-0 flex-col gap-1">
            <h2 className="truncate text-2xl font-bold leading-tight tracking-[-0.01em] text-foreground">{p.displayName}</h2>
            <p className={"truncate text-[13px] tabular-nums " + MUTED}>{v.subtitle}</p>
            <dl className="mt-0.5 flex gap-6">
              <div className="min-w-0">
                <dt className={HERO_LABEL}>Record</dt>
                <dd className={HERO_VALUE}>{v.record}</dd>
              </div>
              <div className="min-w-0">
                <dt className={HERO_LABEL}>Win rate</dt>
                <dd className={HERO_VALUE}>{pctText(v.winPct)}</dd>
              </div>
            </dl>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3.5 md:w-[400px] md:shrink-0">
          <RateCard label={v.spreadLong + " Cover"} pct={v.coverPct} record={v.coverRecord} />
          <RateCard label="Over Rate" pct={v.overPct} record={v.overRecord + " O/U"} />
        </div>
      </header>

      <div className="grid grid-cols-1 items-stretch gap-3.5 md:grid-cols-2">
        <Panel title="Home vs Away" subtitle="Straight up, spread and totals by venue" icon={<HomeIcon className={PANEL_ICON} />}>
          <div className="grid grid-cols-2 gap-2.5">
            <SplitBox side="Home" card={v.home} short={v.spreadShort} />
            <SplitBox side="Away" card={v.away} short={v.spreadShort} />
          </div>
        </Panel>

        <Panel title="Betting Performance" subtitle="Season records by market" icon={<ChartIcon className={PANEL_ICON} />}>
          <ul className="flex flex-col">
            {v.betting.map((r) => (
              <BetLine key={r.key} row={r} />
            ))}
          </ul>
        </Panel>

        <Panel title="Team Stats" subtitle="Season averages" icon={<BarsIcon className={PANEL_ICON} />}>
          {v.stats.length === 0 ? (
            <p className={"flex flex-1 items-center justify-center py-6 text-center text-[13px] font-medium " + MUTED}>No team stats yet.</p>
          ) : (
            <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3">
              {v.stats.map((s) => (
                <StatCard key={s.key} label={s.label} value={s.value} className={"min-w-0 " + TILE_BORDER} />
              ))}
            </div>
          )}
        </Panel>

        <Panel title="Recent Performance" subtitle="Last 10 completed games" icon={<CalendarIcon className={PANEL_ICON} />}>
          {/* Top: the last-10 records, and the current streak on its own on the right. */}
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-5">
            <dl className="flex min-w-0 flex-col gap-2 text-[13px]">
              <RecentRow label="Last 10 Games" value={v.recent.last10} />
              <RecentRow label={"Last 10 " + v.spreadShort} value={v.recent.last10Spread} />
              <RecentRow label="Last 10 Totals" value={v.recent.last10Totals} />
            </dl>
            <div className="flex flex-col items-end gap-1.5">
              <span className={"whitespace-nowrap text-[13px] font-medium " + MUTED}>Current Streak</span>
              {v.recent.streak ? (
                <span className={"rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums " + (v.recent.streak.startsWith("W") ? SOFT_GREEN : v.recent.streak.startsWith("L") ? SOFT_RED : SOFT_NEUTRAL)}>{v.recent.streak}</span>
              ) : (
                <span className="text-[13px] font-semibold text-foreground">—</span>
              )}
            </div>
          </div>
          {/* Below: the last ten results across the whole card, oldest to newest left to right (so the last chips
              are the current streak). Always ten columns, so they never wrap: each chip is a tenth of the row,
              square, and the row stops growing at 30px chips. Fewer than ten games: only those, from the left. */}
          <div className="mt-3 border-t border-[#0F1420]/[0.08] pt-3 dark:border-white/10">
            <p className={TILE_LABEL}>Most Recent 10</p>
            {v.recent.results.length === 0 ? (
              <p className={"mt-1.5 text-[13px] " + MUTED}>—</p>
            ) : (
              <ol className="mt-2 grid max-w-[336px] grid-cols-10 gap-1" aria-label="Last 10 results, oldest first">
                {v.recent.results.map((r, i) => (
                  <li key={i} title={RESULT_TITLE[r]} className={"flex aspect-square w-full min-w-0 items-center justify-center rounded-md text-[11px] font-semibold " + CHIP[r]}>
                    {r}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </Panel>
      </div>

      {v.insights.length > 0 && (
        <Panel title="Key Insights" subtitle="From this season's records" icon={<BulbIcon className={PANEL_ICON} />}>
          <ul className="flex flex-col gap-1.5">
            {v.insights.map((t) => (
              <InsightLine key={t.text} insight={t} />
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

// An overtime / shootout loss is a loss: red, still lettered O. A tie is neither.
const CHIP: Record<"W" | "L" | "O" | "T", string> = { W: SOFT_GREEN, L: SOFT_RED, O: SOFT_RED, T: SOFT_NEUTRAL };
const RESULT_TITLE: Record<"W" | "L" | "O" | "T", string> = { W: "Win", L: "Loss", O: "Overtime / shootout loss", T: "Tie" };

// A neutral sub-card (the tile surface, no green / red wash): only the numbers carry the color.
function SplitBox({ side, card, short }: { side: "Home" | "Away"; card: SplitCard; short: string }) {
  return (
    <div className={"min-w-0 rounded-2xl bg-white px-4 py-[13px] dark:bg-card " + TILE_BORDER}>
      <p className={"flex items-center gap-1.5 " + TILE_LABEL}>
        {side === "Home" ? <HomeIcon className="h-3.5 w-3.5 shrink-0 stroke-[2.2]" /> : <PlaneIcon className="h-3.5 w-3.5 shrink-0 stroke-[2.2]" />}
        {side}
      </p>
      {/* The category tile's record row: the record, and the win % beside it in its color. */}
      <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2">
        <p className="whitespace-nowrap text-lg font-semibold leading-[1.3] tracking-[-0.02em] tabular-nums text-foreground">{card.record}</p>
        <p className={"text-sm font-semibold tabular-nums " + pctTone(card.winPct)}>{pctText(card.winPct)}</p>
      </div>
      <div className="my-2 border-t border-[#0F1420]/[0.08] dark:border-white/10" />
      <p className={"text-xs font-medium " + BODY}>
        <span className={"font-semibold tabular-nums " + pctTone(card.coverPct)}>{pctText(card.coverPct)}</span> {short} Cover
      </p>
      <p className={"mt-0.5 text-xs font-medium " + BODY}>
        <span className={"font-semibold tabular-nums " + pctTone(card.overPct)}>{pctText(card.overPct)}</span> Over Rate
      </p>
    </div>
  );
}

function BetLine({ row }: { row: BetRow }) {
  return (
    <li className="flex h-9 items-center gap-2.5 text-[13px]">
      <span className={"w-[108px] shrink-0 truncate font-medium " + BODY}>{row.label}</span>
      <span className="w-[58px] shrink-0 text-right font-semibold tabular-nums text-foreground">{row.record}</span>
      <span className={"w-[38px] shrink-0 text-right font-semibold tabular-nums " + pctTone(row.pct)}>{pctText(row.pct)}</span>
      <WinPctBar winPct={row.pct ?? 0} decided={row.pct !== null} className={"min-w-0 flex-1 " + WIN_PCT_TRACK} />
    </li>
  );
}

function RecentRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={"min-w-0 font-medium " + MUTED}>{label}</dt>
      <dd className="shrink-0 whitespace-nowrap font-semibold tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

// A bullet colored by what the sentence means for the team: green good, red bad, grey a plain lean.
function InsightLine({ insight }: { insight: Insight }) {
  const dot = insight.tone === "up" ? GREEN : insight.tone === "down" ? RED : MUTED;
  return (
    <li className={"flex items-start gap-2.5 text-[13px] font-medium " + BODY}>
      <span aria-hidden className={"mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-current " + dot} />
      <span className="sr-only">{insight.tone === "up" ? "Positive: " : insight.tone === "down" ? "Negative: " : ""}</span>
      {insight.text}
    </li>
  );
}

function Skeleton() {
  const block = "animate-pulse rounded-2xl bg-[#E6E9F0] dark:bg-white/[0.06]";
  return (
    <div className="flex flex-col gap-3.5" aria-busy="true" aria-label="Loading team profile">
      <div className="flex flex-col gap-3.5 pr-10 md:flex-row md:items-center">
        <div className="flex flex-1 items-center gap-4">
          <div className={block + " h-16 w-16 rounded-full"} />
          <div className="flex flex-col gap-2">
            <div className={block + " h-6 w-48"} />
            <div className={block + " h-3.5 w-36"} />
            <div className={block + " h-8 w-28"} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3.5 md:w-[400px]">
          <div className={block + " h-[92px]"} />
          <div className={block + " h-[92px]"} />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={block + " h-[210px] rounded-[18px]"} />
        ))}
      </div>
      <div className={block + " h-[110px] rounded-[18px]"} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Icons (inline, decorative - same convention as dashboard/cappers-icons.tsx)
// ---------------------------------------------------------------------------

type IconP = { className?: string };
const svg = (className?: string) => ({
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  className,
  "aria-hidden": true,
});
const XIcon = ({ className }: IconP) => (
  <svg {...svg(className)}>
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);
const HomeIcon = ({ className }: IconP) => (
  <svg {...svg(className)}>
    <path d="M3 10.5 12 3l9 7.5" />
    <path d="M5 9.5V20h5v-6h4v6h5V9.5" />
  </svg>
);
const PlaneIcon = ({ className }: IconP) => (
  <svg {...svg(className)}>
    <path d="M10.5 13.5 3 11l1.5-1.5 7.5 1 4-4.5a2 2 0 0 1 3 3l-4.5 4 1 7.5L14 22l-2.5-7.5" />
  </svg>
);
const ChartIcon = ({ className }: IconP) => (
  <svg {...svg(className)}>
    <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
  </svg>
);
const BarsIcon = ({ className }: IconP) => (
  <svg {...svg(className)}>
    <path d="M3 17l6-6 4 4 8-8" />
    <path d="M15 7h6v6" />
  </svg>
);
const CalendarIcon = ({ className }: IconP) => (
  <svg {...svg(className)}>
    <rect x="3" y="5" width="18" height="16" rx="2" />
    <path d="M16 3v4M8 3v4M3 11h18" />
  </svg>
);
const BulbIcon = ({ className }: IconP) => (
  <svg {...svg(className)}>
    <path d="M9 18h6M10 21h4" />
    <path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3Z" />
  </svg>
);