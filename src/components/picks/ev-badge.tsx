"use client";

// The +EV badge: one component for every pick card that shows a full-game ML / spread / total (Live cards, the game
// page, /picks, the capper page). Inline, right after the pick text.
//   - never wraps (whitespace-nowrap) and never adds height: 14px tall (12px line + border), shorter than any text line it sits in,
//     and the details open as an absolutely positioned popover, outside the flow
//   - below 500px the word "EV" is dropped ("+4.0%"), and a flipped badge shows only its current number ("−1.2%"): the
//     struck-through import number squeezed the pick text at phone widths, so it moves into the popover
//     ("Was +4.0% at import"). 500px and up is unchanged.
//   - positive: light green outline, trending-up icon. confirmed: solid green, check icon. flipped: gray, the import
//     number struck through, then the current one
//   - details on hover (desktop) or tap (mobile): fair probability, source, last checked, and for flipped where the
//     market moved
// The card's own highlight / border is untouched: the badge carries the EV signal by itself.
import { useEffect, useId, useRef, useState } from "react";
import { evBadgeView, type EvBadgeData } from "@/lib/ev-badge";
import { LocalGameTime } from "@/components/local-game-time";

const PILL =
  "inline-flex shrink-0 items-center gap-[3px] whitespace-nowrap rounded-full border px-1.5 align-middle text-[10px] font-semibold leading-[12px] tabular-nums";
const STATE_CLASS = {
  positive: "border-emerald-500 bg-transparent text-emerald-700 dark:border-emerald-400/70 dark:text-emerald-300",
  confirmed: "border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500 dark:text-emerald-950",
  flipped: "border-border-subtle bg-muted text-muted-foreground",
} as const;

function TrendingUp() {
  return (
    <svg viewBox="0 0 24 24" className="h-[10px] w-[10px] shrink-0" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 17l6-6 4 4 8-8" />
      <path d="M15 7h6v6" />
    </svg>
  );
}

function Check() {
  return (
    <svg viewBox="0 0 24 24" className="h-[10px] w-[10px] shrink-0" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

function TrendingDown() {
  return (
    <svg viewBox="0 0 24 24" className="h-[10px] w-[10px] shrink-0" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 7l6 6 4-4 8 8" />
      <path d="M15 17h6v-6" />
    </svg>
  );
}

// The "Checked" time goes through LocalGameTime: Eastern on the server and on the first client pass, the viewer's own
// zone after mount, written by formatInZone. A plain toLocaleString here wrote the server's zone (UTC on Vercel) and
// the browser's own date-time joiner ("Dec 22 at 5:57 PM" on iPhone Safari), so the text didn't match the server's
// and React threw away the card (errors #425/#422 on /live, Dec 23).
const CHECKED_OPTIONS: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };

function checkedIso(iso: string | null): string | null {
  if (!iso) return null;
  return Number.isNaN(new Date(iso).getTime()) ? null : iso;
}

// iconOnlyBelow400: below 400px the badge is its icon alone (trending-up / check / a muted trending-down for flipped) and
// the number moves into the popover's first line. Only for a row with almost no room for the pick text (the capper
// page's recent picks); every other caller keeps the full badge.
export function EvBadge({ ev, className = "", iconOnlyBelow400 = false }: { ev: EvBadgeData | null | undefined; className?: string; iconOnlyBelow400?: boolean }) {
  const view = evBadgeView(ev);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const tipId = useId();

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!view) return null;
  const checked = checkedIso(ev?.checkedAt ?? null);
  const before = [view.fairText, view.sourceText].filter((l): l is string => Boolean(l));
  const after = [view.movedText].filter((l): l is string => Boolean(l));
  // Hidden below 400px in icon-only mode.
  const wide = iconOnlyBelow400 ? "max-[399px]:hidden " : "";

  return (
    <span ref={ref} className={"group/ev relative inline-flex h-[14px] shrink-0 align-text-bottom " + className} data-ev-badge={view.status}>
      <button
        type="button"
        className={PILL + " " + STATE_CLASS[view.status] + " cursor-help focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"}
        aria-label={view.ariaLabel}
        aria-expanded={open}
        aria-describedby={tipId}
        onClick={(e) => {
          // Cards and rows around it are links / expanders: the tap is the badge's alone.
          e.stopPropagation();
          e.preventDefault();
          setOpen((o) => !o);
        }}
      >
        {view.status === "positive" && <TrendingUp />}
        {view.status === "confirmed" && <Check />}
        {view.status === "flipped" && iconOnlyBelow400 && (
          <span className="min-[400px]:hidden">
            <TrendingDown />
          </span>
        )}
        {/* Phones (below 500px): the current number alone; the import number is in the popover. */}
        {view.struck && <s className={wide + "opacity-70 max-[499px]:hidden"}>{view.struck}</s>}
        <span className={wide}>{view.text}</span>
        <span className="hidden min-[500px]:inline">EV</span>
      </button>
      <span
        id={tipId}
        role="tooltip"
        className={
          "pointer-events-none absolute left-0 top-full z-40 mt-1 w-max max-w-[220px] whitespace-normal rounded-md border border-border-subtle bg-card px-2 py-1.5 text-left text-[11px] font-normal leading-snug text-foreground shadow-lg " +
          (open ? "block" : "hidden [@media(hover:hover)]:group-hover/ev:block")
        }
      >
        {iconOnlyBelow400 && (
          // The number the icon-only badge does not show.
          <span className="block font-semibold min-[400px]:hidden">
            {view.text} EV
          </span>
        )}
        {view.struck && (
          // Below 500px the badge leaves the import number out: it is here instead.
          <span className="block min-[500px]:hidden">Was {view.struck} at import</span>
        )}
        {before.map((l) => (
          <span key={l} className="block">
            {l}
          </span>
        ))}
        {checked && (
          <span className="block">
            Checked <LocalGameTime date={checked} options={CHECKED_OPTIONS} />
          </span>
        )}
        {after.map((l) => (
          <span key={l} className="block">
            {l}
          </span>
        ))}
      </span>
    </span>
  );
}
