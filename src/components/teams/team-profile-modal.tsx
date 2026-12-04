"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { normalizeEspnLogoUrl } from "@/lib/team-logo";
import { buildTeamProfileView, pctText, toneOf, type BetRow, type SplitCard, type TeamProfileData, type TeamProfileView, type Tone } from "@/lib/team-profile-view";
import { GREEN, RED } from "@/components/dashboard/panel-shell";

// The team profile modal: one team's season at a glance - record, home/away split, betting records, team
// stats, recent form and a few rule-written insights - from ONE team_profile_snapshots row
// (GET /api/teams/profile). Light /cappers panel look: white cards on the page's soft grey.
// Desktop: a centred dialog. Phone: a full-screen sheet with the panels stacked.
//
// It is portalled to <body>, and every pointer/key event is stopped at its root: React bubbles events from a
// portal through its React parents, so without that a click inside the modal would also reach the card or
// row the team name sits in.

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
      className="fixed inset-0 z-[60] flex items-stretch justify-center bg-[#0F1420]/55 sm:items-center sm:p-4"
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
        className="relative flex h-full w-full flex-col overflow-hidden bg-[#F6F7FA] text-foreground shadow-[0_24px_60px_rgba(3,11,41,0.35)] outline-none sm:h-auto sm:max-h-[92vh] sm:max-w-[1000px] sm:rounded-[22px]"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close team profile"
          className="absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-full text-[#5B6275] transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <XIcon className="h-[18px] w-[18px] stroke-[2.2]" />
        </button>
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-4 sm:px-5 sm:pb-5 sm:pt-5">
          {state.kind === "loading" ? (
            <Skeleton />
          ) : state.kind === "ready" ? (
            <Profile view={state.view} profile={state.profile} />
          ) : (
            <p className={"flex min-h-[240px] items-center justify-center px-6 text-center text-sm font-medium " + (state.kind === "error" ? RED : "text-muted-foreground")}>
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

const CARD = "rounded-[18px] border border-[#E6E9F0] bg-white p-3.5 shadow-[0_1px_2px_rgba(15,20,32,0.04)]";
const BAR_FILL: Record<Tone, string> = { green: "bg-[#16A34A]", blue: "bg-brand-600", red: "bg-[#DC2626]" };
const PCT_TEXT: Record<Tone, string> = { green: GREEN, blue: "text-brand-600", red: RED };

function Bar({ pct, tone, className = "h-1.5" }: { pct: number | null; tone: Tone; className?: string }) {
  return (
    <span className={"block min-w-0 flex-1 overflow-hidden rounded-full bg-[#E3E8F5] " + className}>
      {pct !== null && <span className={"block h-full rounded-full " + BAR_FILL[tone]} style={{ width: Math.max(0, Math.min(100, pct)) + "%" }} />}
    </span>
  );
}

function PanelTitle({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <h3 className="mb-2.5 flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em] text-foreground">
      <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#E6ECFF] text-brand-600">{icon}</span>
      {children}
    </h3>
  );
}

function Logo({ url, abbr, size }: { url: string | null; abbr: string; size: string }) {
  const src = normalizeEspnLogoUrl(url);
  const [failed, setFailed] = useState(false);
  if (!src || failed)
    return <span className={"flex shrink-0 items-center justify-center rounded-full bg-[#E6ECFF] text-lg font-bold text-brand-600 " + size}>{abbr}</span>;
  // eslint-disable-next-line @next/next/no-img-element -- ESPN CDN logo, already sized (same as TeamMark)
  return <img src={src} alt="" aria-hidden className={"shrink-0 object-contain " + size} onError={() => setFailed(true)} />;
}

function HeaderStat({ pct, label, record, tone }: { pct: number | null; label: string; record: string; tone: Tone }) {
  return (
    <div className={CARD + " flex min-w-0 flex-col gap-1"}>
      <span className="text-[26px] font-bold leading-none tabular-nums tracking-[-0.02em]">{pctText(pct)}</span>
      <span className="truncate text-[13px] font-medium text-[#5B6275]">
        {label} <span className="tabular-nums">· {record}</span>
      </span>
      {/* In a row of its own: Bar is flex-1, which in this column card would collapse its height to 0. */}
      <span className="mt-1 flex">
        <Bar pct={pct} tone={tone} />
      </span>
    </div>
  );
}

function Profile({ view: v, profile: p }: { view: TeamProfileView; profile: TeamProfileData }) {
  return (
    <div className="flex flex-col gap-3">
      {/* Header */}
      <header className="flex flex-col gap-3 pr-8 md:flex-row md:items-center md:gap-5">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <Logo url={p.logoUrl} abbr={p.abbreviation} size="h-16 w-16 sm:h-20 sm:w-20" />
          <div className="min-w-0">
            <h2 className="truncate text-[22px] font-bold leading-tight tracking-[-0.02em] sm:text-[26px]">{p.displayName}</h2>
            <p className="truncate text-[13px] font-medium text-[#5B6275]">{v.subtitle}</p>
            <p className="mt-1 text-[28px] font-bold leading-none tabular-nums tracking-[-0.02em] sm:text-[32px]">{v.record}</p>
            <p className="mt-1 text-[13px] font-medium text-[#5B6275]">
              <span className={"font-semibold tabular-nums " + GREEN}>{pctText(v.winPct)}</span> Win Rate
            </p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 md:w-[400px] md:shrink-0">
          <HeaderStat pct={v.coverPct} label={v.spreadLong + " Cover"} record={v.coverRecord} tone={v.coverPct === null ? "blue" : toneOf(v.coverPct)} />
          <HeaderStat pct={v.overPct} label="Over Rate" record={v.overRecord} tone="blue" />
        </div>
      </header>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {/* Home vs Away */}
        <section className={CARD}>
          <PanelTitle icon={<HomeIcon className="h-[15px] w-[15px] stroke-[2.2]" />}>Home vs Away</PanelTitle>
          <div className="grid grid-cols-2 gap-2.5">
            <SplitBox side="Home" card={v.home} short={v.spreadShort} />
            <SplitBox side="Away" card={v.away} short={v.spreadShort} />
          </div>
        </section>

        {/* Betting Performance */}
        <section className={CARD}>
          <PanelTitle icon={<ChartIcon className="h-[15px] w-[15px] stroke-[2.2]" />}>Betting Performance</PanelTitle>
          <ul className="flex flex-col">
            {v.betting.map((r) => (
              <BetLine key={r.key} row={r} />
            ))}
          </ul>
        </section>

        {/* Team Stats */}
        <section className={CARD}>
          <PanelTitle icon={<BarsIcon className="h-[15px] w-[15px] stroke-[2.2]" />}>Team Stats</PanelTitle>
          {v.stats.length === 0 ? (
            <p className="py-4 text-center text-[13px] font-medium text-muted-foreground">No team stats yet.</p>
          ) : (
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
              {v.stats.map((s) => (
                <div key={s.key} className="flex flex-col items-center justify-center rounded-[12px] border border-[#EEF0F5] px-2 py-2.5 text-center">
                  <span className="text-[19px] font-bold leading-tight tabular-nums">{s.value}</span>
                  <span className="mt-0.5 text-[12px] font-medium text-[#5B6275]">{s.label}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Recent Performance */}
        <section className={CARD}>
          <PanelTitle icon={<CalendarIcon className="h-[15px] w-[15px] stroke-[2.2]" />}>Recent Performance</PanelTitle>
          <div className="flex flex-col gap-3 sm:flex-row sm:gap-4">
            <dl className="flex min-w-0 flex-1 flex-col gap-2 text-[13px]">
              <RecentRow label="Last 10 Games" value={v.recent.last10} />
              <RecentRow label={"Last 10 " + v.spreadShort} value={v.recent.last10Spread} />
              <RecentRow label="Last 10 Totals" value={v.recent.last10Totals} />
            </dl>
            <div className="flex min-w-0 flex-col gap-2 border-[#EEF0F5] sm:w-[186px] sm:shrink-0 sm:border-l sm:pl-4">
              <div className="flex items-center justify-between gap-2 text-[13px] font-medium text-[#5B6275]">
                Current Streak
                {v.recent.streak ? (
                  <span className={"rounded-full px-2 py-0.5 text-[12px] font-bold tabular-nums text-white " + (v.recent.streak.startsWith("W") ? "bg-[#16A34A]" : "bg-[#DC2626]")}>{v.recent.streak}</span>
                ) : (
                  <span className="text-foreground">—</span>
                )}
              </div>
              <span className="text-[12px] font-medium text-[#5B6275]">Most Recent 10:</span>
              {v.recent.results.length === 0 ? (
                <span className="text-[13px] text-muted-foreground">—</span>
              ) : (
                <ol className="flex flex-wrap gap-1" aria-label="Last 10 results, oldest first">
                  {v.recent.results.map((r, i) => (
                    <li key={i} title={RESULT_TITLE[r]} className={"flex h-[22px] w-[22px] items-center justify-center rounded-[6px] text-[11px] font-bold text-white " + CHIP[r]}>
                      {r}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Key Insights */}
      {v.insights.length > 0 && (
        <section className={CARD}>
          <PanelTitle icon={<BulbIcon className="h-[15px] w-[15px] stroke-[2.2]" />}>Key Insights</PanelTitle>
          <ul className="flex flex-col gap-1.5">
            {v.insights.map((t) => (
              <li key={t} className="flex items-start gap-2 text-[13px] font-medium text-[#3A4152]">
                <CheckIcon className="mt-px h-4 w-4 shrink-0 stroke-[2.6] text-[#16A34A]" />
                {t}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

const CHIP: Record<"W" | "L" | "O" | "T", string> = { W: "bg-[#16A34A]", L: "bg-[#DC2626]", O: "bg-[#D97706]", T: "bg-[#8A93A6]" };
const RESULT_TITLE: Record<"W" | "L" | "O" | "T", string> = { W: "Win", L: "Loss", O: "Overtime / shootout loss", T: "Tie" };

function SplitBox({ side, card, short }: { side: "Home" | "Away"; card: SplitCard; short: string }) {
  const home = side === "Home";
  return (
    <div className={"min-w-0 rounded-[14px] border p-3 " + (home ? "border-[#D6EFDF] bg-[#F4FBF7]" : "border-[#F6D9D9] bg-[#FFF7F7]")}>
      <p className={"flex items-center gap-1.5 text-[13px] font-semibold " + (home ? GREEN : RED)}>
        {home ? <HomeIcon className="h-[14px] w-[14px] stroke-[2.4]" /> : <PlaneIcon className="h-[14px] w-[14px] stroke-[2.2]" />}
        {side}
      </p>
      <p className="mt-1 text-[22px] font-bold leading-tight tabular-nums tracking-[-0.02em]">{card.record}</p>
      <p className="text-[13px] font-medium text-[#3A4152]">
        <span className="font-semibold tabular-nums text-foreground">{pctText(card.winPct)}</span> Win Rate
      </p>
      <div className="my-2 border-t border-[#0F1420]/[0.08]" />
      <p className="text-[13px] font-medium text-[#3A4152]">
        <span className="font-semibold tabular-nums text-foreground">{pctText(card.coverPct)}</span> {short} Cover
      </p>
      <p className="text-[13px] font-medium text-[#3A4152]">
        <span className="font-semibold tabular-nums text-foreground">{pctText(card.overPct)}</span> Over Rate
      </p>
    </div>
  );
}

function BetLine({ row }: { row: BetRow }) {
  const tone = row.pct === null ? "blue" : toneOf(row.pct);
  return (
    <li className="flex h-8 items-center gap-2.5 text-[13px]">
      <span className="w-[108px] shrink-0 truncate font-medium text-[#3A4152]">{row.label}</span>
      <span className="w-[58px] shrink-0 text-right font-semibold tabular-nums">{row.record}</span>
      <span className={"w-[38px] shrink-0 text-right font-semibold tabular-nums " + (row.pct === null ? "text-muted-foreground" : PCT_TEXT[tone])}>{pctText(row.pct)}</span>
      <Bar pct={row.pct} tone={tone} />
    </li>
  );
}

function RecentRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="font-medium text-[#5B6275]">{label}</dt>
      <dd className="font-semibold tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

function Skeleton() {
  const block = "animate-pulse rounded-[12px] bg-[#E6E9F0]";
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading team profile">
      <div className="flex flex-col gap-3 pr-8 md:flex-row md:items-center">
        <div className="flex flex-1 items-center gap-4">
          <div className={block + " h-16 w-16 rounded-full sm:h-20 sm:w-20"} />
          <div className="flex flex-col gap-2">
            <div className={block + " h-6 w-48"} />
            <div className={block + " h-3.5 w-36"} />
            <div className={block + " h-8 w-28"} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 md:w-[400px]">
          <div className={block + " h-[92px]"} />
          <div className={block + " h-[92px]"} />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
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
const CheckIcon = ({ className }: IconP) => (
  <svg {...svg(className)}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);
