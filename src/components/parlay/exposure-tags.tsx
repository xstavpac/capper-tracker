"use client";

// My Parlays' badges on one leg (a generated leg, a Swap candidate, a Hybrid leg, a ticket's own leg): the side count
// ("Pistons 4/9"), Hedged n/N, Partial coverage n/N (both open My Parlays on that game's Hedges entry, where the lines
// and middles are spelled out), Heavy on one side, New. Plus the legs header's Legend and the generator's summary
// paragraph. Information only.
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useMyParlays } from "@/components/parlay/my-parlays-context";
import { sameSideInParlay, type BoardBet, type ExposureBet } from "@/lib/parlay/exposure";
import { LegLogoChip } from "@/components/parlay/leg-logo";
import { BADGE_LEGEND, BAR_ROWS_SHOWN, LEGEND_ORDER, LEGEND_SAMPLE, MOST_USED_SHOWN, SUMMARY_MIN_PARLAYS, eligibleUse, heatFill, heavyIfSent, saveFooterText, tagViews, usedLegs, viewsForTab, type TagKind, type TagView, type UsedLeg } from "@/lib/parlay/exposure-ui";

// The badges' colors: the one place they are set (no theme tokens exist for chips). Light values are the spec's;
// dark follows the site's dark: pattern for chips (a translucent tint, a light text).
export const BADGE_TONE: Record<TagKind, string> = {
  SIDE: "border-transparent bg-[#eef0f5] text-[#475066] dark:bg-white/10 dark:text-white/75",
  HEDGED: "border-[#9fdcbd] bg-[#e3f6ec] text-[#0f7a43] dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300",
  PARTIAL: "border-[#9bd5e2] bg-[#e0f4f8] text-[#0b6b82] dark:border-cyan-500/40 dark:bg-cyan-500/15 dark:text-cyan-300",
  ONE_SIDE: "border-[#cfbdf5] bg-[#efe8fd] text-[#6d3fd1] dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300",
  NEW: "bg-[#fde7f2] text-[#b4236b] dark:bg-pink-500/15 dark:text-pink-300",
};
// The primary button blue (brand-600), and the Legend's open state.
export const PRIMARY_BLUE = "#2563EB";

// The four new badges: a pill, 12px semibold, 4px 11px 4px 9px, a 14px icon 6px from the text.
const BADGE = "inline-flex max-w-full items-center gap-1.5 rounded-full border py-1 pl-[9px] pr-[11px] text-[12px] font-semibold leading-4 [overflow-wrap:anywhere]";
// New keeps its old chip's size; only its colors changed.
const NEW_CHIP = "inline-flex max-w-full items-center rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 [overflow-wrap:anywhere]";

const ICON_PATHS: Record<Exclude<TagKind, "NEW">, string[]> = {
  SIDE: ["M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"],
  HEDGED: ["M12 3l7 3v5c0 5-3.5 8-7 10-3.5-2-7-5-7-10V6z", "M9 12l2 2 4-4"],
  PARTIAL: ["M12 3l7 3v5c0 5-3.5 8-7 10-3.5-2-7-5-7-10V6z", "M12 3v18"],
  ONE_SIDE: ["M12 3l9 5-9 5-9-5z", "M3 13l9 5 9-5"],
};

function BadgeIcon({ kind }: { kind: Exclude<TagKind, "NEW"> }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-3.5 w-3.5 shrink-0">
      {ICON_PATHS[kind].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

function badgeBody(kind: TagKind, text: string): ReactNode {
  return kind === "NEW" ? text : (
    <>
      <BadgeIcon kind={kind} />
      {text}
    </>
  );
}

export const badgeClass = (kind: TagKind) => (kind === "NEW" ? NEW_CHIP : BADGE) + " " + BADGE_TONE[kind];

// `siblings`: the other legs of the parlay this leg is in (or would be in: a Swap option's parlay without the leg it
// replaces), for Heavy on one side. Absent: that badge is never shown. `tab`: the Swap tab the row is in (viewsForTab).
export function ExposureTags({ bet, ownTicketId, siblings, tab, className = "" }: { bet: ExposureBet | null; ownTicketId?: string; siblings?: readonly ExposureBet[]; tab?: "HEDGED" | "PARTIAL"; className?: string }) {
  const my = useMyParlays();
  if (!my.enabled || !bet) return null;
  const views = viewsForTab(tagViews(my.tagsFor(bet, ownTicketId), my.exposure.openTickets, siblings ? sameSideInParlay(bet, siblings) : false), tab);
  if (views.length === 0) return null;
  return (
    <span data-exposure-tags className={"flex flex-wrap gap-2 " + className}>
      {views.map((v) => (
        <TagBadge key={v.kind} view={v} onHedge={my.openHedges} />
      ))}
    </span>
  );
}

function TagBadge({ view: v, onHedge }: { view: TagView; onHedge: (h: { gameId: string; ticketIds: string[] }) => void }) {
  const hedge = v.hedge;
  if (!hedge) {
    return (
      <span data-exposure-tag={v.kind} title={v.title} className={badgeClass(v.kind)}>
        {badgeBody(v.kind, v.text)}
      </span>
    );
  }
  return (
    <button
      type="button"
      data-exposure-tag={v.kind}
      data-hedge-game={hedge.gameId}
      title={v.title}
      aria-label={`${v.text}: ${v.title}`}
      onClick={(e) => {
        // Inside a Swap option's <label>: never select the option.
        e.preventDefault();
        e.stopPropagation();
        onHedge(hedge);
      }}
      // An invisible 44px-tall hit area around the 26px badge for a thumb.
      className={badgeClass(v.kind) + " relative transition hover:brightness-[0.97] before:absolute before:-inset-x-1 before:-inset-y-[9px] before:content-['']"}
    >
      {badgeBody(v.kind, v.text)}
    </button>
  );
}

// ---------------------------------------------------------------------------
// The legs header's Legend: opens on a click or tap (never on hover), closes on the next click or tap anywhere, or
// Escape. Its panel drops below the header row (the nearest positioned ancestor), the caret under the button.
// ---------------------------------------------------------------------------
export function BadgeLegend() {
  const my = useMyParlays();
  const [open, setOpen] = useState(false);
  const [caret, setCaret] = useState(24);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      // The button's own tap toggles it.
      if (button.current?.contains(e.target as Node)) return;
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
  if (!my.enabled) return null;
  const toggle = () => {
    const b = button.current;
    if (b) setCaret(b.offsetLeft + b.offsetWidth / 2);
    setOpen((o) => !o);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        data-badge-legend
        aria-expanded={open}
        aria-controls="badge-legend-panel"
        onClick={toggle}
        className={
          "inline-flex items-center gap-1 rounded-full border border-[#2563EB] px-[11px] py-[5px] text-[12px] font-semibold leading-4 transition " +
          (open ? "bg-[#e8efff] text-[#2563EB] dark:bg-[#2563EB]/20 dark:text-[#8fb0ff]" : "bg-[#2563EB] text-white hover:bg-[#1D4ED8]")
        }
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-3.5 w-3.5">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5M12 8h.01" />
        </svg>
        Legend
      </button>
      {open && (
        <div
          id="badge-legend-panel"
          role="dialog"
          aria-label="Badge legend"
          data-badge-legend-panel
          className="absolute left-0 top-full z-30 mt-2.5 w-[min(470px,100%)] rounded-2xl border border-[#e3e9f5] bg-white p-4 text-left shadow-[0_12px_32px_rgba(11,21,48,0.2)] dark:border-border dark:bg-card"
        >
          <span aria-hidden="true" style={{ left: caret - 6 }} className="absolute -top-[7px] h-3 w-3 rotate-45 border-l border-t border-[#e3e9f5] bg-white dark:border-border dark:bg-card" />
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-sm font-bold text-foreground">Badge legend</p>
            <p className="text-[11.5px] font-medium text-muted-foreground">Tap anywhere to close</p>
          </div>
          <ul className="mt-3 space-y-2.5">
            {LEGEND_ORDER.map((k) => (
              <li key={k} data-legend-row={k} className="grid grid-cols-[172px_1fr] items-center gap-3">
                <span>
                  <span className={badgeClass(k)}>{badgeBody(k, LEGEND_SAMPLE[k])}</span>
                </span>
                <span className="text-[12.5px] font-medium leading-snug text-[#2a3550] dark:text-white/80">{BADGE_LEGEND[k]}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// The generator's Parlay Summary, over the legs list: three tiles (Parlays today, Still open, Eligible picks used),
// "Most used today" - the three legs on the most of today's parlays as chips with the leg tiles' own logos - and
// Expand, which opens a bar per leg on 2+ of today's parlays, coloured green to red by how many it is on. Today's
// parlays: sent this betting day, or still open (exposure-ui.ts todaysTickets). Everything comes from the tickets
// the page already holds and the generator's snapshot: no request, nothing polled.
// ---------------------------------------------------------------------------
const TILE = "flex items-center justify-between gap-2 rounded-[14px] bg-[#eef4fd] px-3 py-2 sm:px-3.5 sm:py-2.5 dark:bg-white/[0.06]";
const TILE_ICON = "hidden h-[42px] w-[42px] flex-none place-items-center rounded-xl sm:grid";
const SUMMARY_ICONS = {
  parlays: ["M12 3l9 5-9 5-9-5 9-5z", "M3 13l9 5 9-5"],
  open: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 7v5l3 2"],
  eligible: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z", "M12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z"],
  flame: ["M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-3 2-4 2-6 1 1 2 2 2 3 0-3 1-5 1-7z"],
} as const;

function SummaryIcon({ paths, className }: { paths: readonly string[]; className: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

function SummaryTile({ value, of, label, icon, tone }: { value: string; of?: string; label: string; icon: readonly string[]; tone: "blue" | "green" }) {
  return (
    <div className={TILE}>
      <div className="min-w-0">
        <strong className="block text-[20px] font-extrabold leading-[1.05] tabular-nums text-[#0b1735] sm:text-[26px] dark:text-white">
          {value}
          {of && <small className="text-[13px] font-bold text-[#5d6b86] sm:text-[15px] dark:text-white/60">{of}</small>}
        </strong>
        <span className="text-[12px] leading-tight text-[#5d6b86] sm:text-[13px] dark:text-white/65">{label}</span>
      </div>
      <span className={TILE_ICON + (tone === "blue" ? " bg-[#dbe8fd] text-[#2563EB] dark:bg-[#2563EB]/20 dark:text-[#8fb0ff]" : " bg-[#dcf3e4] text-[#15803d] dark:bg-emerald-500/15 dark:text-emerald-300")}>
        <SummaryIcon paths={icon} className="h-[26px] w-[26px]" />
      </span>
    </div>
  );
}

const COUNT_TONE = {
  heavy: "bg-[#fdecec] text-[#dc2626] dark:bg-red-500/15 dark:text-red-300",
  watch: "bg-[#fff4e0] text-[#d97706] dark:bg-amber-500/15 dark:text-amber-300",
};

// `marked`: the pre-send notice's legs (key -> the parlays it would be on, of `markedOf`), shown with that count;
// with any marked, every row shows.
export function ExposureBars({ legs, onOpenPanel, id, marked = null, markedOf = 0 }: { legs: UsedLeg[]; onOpenPanel: () => void; id?: string; marked?: ReadonlyMap<string, number> | null; markedOf?: number }) {
  const [all, setAll] = useState(false);
  const showAll = all || (marked !== null && marked.size > 0);
  const shown = showAll ? legs : legs.slice(0, BAR_ROWS_SHOWN);
  return (
    <div id={id} data-exposure-bars className="mt-3.5 border-t border-[#e2e9f4] pt-4 dark:border-border">
      <p className="mb-2.5 text-[12px] font-bold uppercase tracking-[0.08em] text-[#5d6b86] dark:text-white/60">Every leg on 2 or more parlays</p>
      {legs.length === 0 ? (
        <p className="text-[13px] text-[#5d6b86] dark:text-white/60">No leg is on more than one of today&apos;s parlays.</p>
      ) : (
        <ul>
          {shown.map((r) => {
            const after = marked?.get(r.key);
            return (
            <li
              key={r.key}
              data-bar-row
              {...(after !== undefined ? { "data-bar-marked": "" } : {})}
              className={"grid grid-cols-[minmax(0,1fr)_4em] items-center gap-x-3.5 gap-y-1 py-[7px] sm:grid-cols-[minmax(0,16em)_minmax(0,1fr)_4em]" + (after !== undefined ? " -mx-2 rounded-lg bg-orange-50 px-2 ring-1 ring-orange-200 dark:bg-orange-500/10 dark:ring-orange-500/30" : "")}
            >
              <span className="truncate text-[15px] font-semibold text-[#0b1735] dark:text-white" title={r.label}>
                {r.label}
              </span>
              <span aria-hidden="true" className="col-span-2 row-start-2 h-2.5 overflow-hidden rounded-md bg-[#e4eaf3] sm:col-span-1 sm:col-start-2 sm:row-start-1 dark:bg-white/10">
                <span className="block h-full rounded-md" style={{ width: Math.round((r.count / r.of) * 100) + "%", background: heatFill(r.count, r.of) }} />
              </span>
              <span className="text-right text-[14px] tabular-nums text-[#5d6b86] sm:col-start-3 sm:row-start-1 dark:text-white/65">
                {r.count} of {r.of}
              </span>
              {after !== undefined && (
                <span className="col-span-2 text-[12.5px] font-semibold text-orange-800 sm:col-span-3 dark:text-orange-300">
                  If you send this parlay: {after} of {markedOf}
                </span>
              )}
            </li>
            );
          })}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap gap-x-[22px] gap-y-1">
        {legs.length > BAR_ROWS_SHOWN && !(marked && marked.size > 0) && (
          <button type="button" onClick={() => setAll((v) => !v)} className="min-h-[44px] text-[14px] font-semibold text-[#2563EB] hover:underline sm:min-h-0 dark:text-[#8fb0ff]">
            {all ? "Show fewer" : `Show all ${legs.length} legs`}
          </button>
        )}
        <button type="button" data-open-my-parlays onClick={onOpenPanel} className="min-h-[44px] text-[14px] font-semibold text-[#2563EB] hover:underline sm:min-h-0 dark:text-[#8fb0ff]">
          Open My Parlays
        </button>
      </div>
    </div>
  );
}

// `eligible`: the card's eligible picks under its current settings (generator.ts eligiblePicks); null: not known.
export function ParlaySummary({ eligible = null, className = "" }: { eligible?: readonly BoardBet[] | null; className?: string }) {
  const my = useMyParlays();
  const [expanded, setExpanded] = useState(false);
  const barsId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const today = my.today;
  const focus = my.summaryFocus;
  const marked = useMemo(() => (focus ? new Map(focus.legs.map((l) => [l.key, l.after])) : null), [focus]);
  const legs = useMemo(() => usedLegs(today, marked ? new Set(marked.keys()) : undefined), [today, marked]);
  // The pre-send notice was tapped: open the bars on its legs and bring the summary into view.
  useEffect(() => {
    if (!focus) return;
    setExpanded(true);
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    sectionRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, [focus]);
  const use = useMemo(() => eligibleUse(today, eligible), [today, eligible]);
  if (!my.enabled || today.total < SUMMARY_MIN_PARLAYS) return null;
  const top = legs.slice(0, MOST_USED_SHOWN);
  const label =
    `Parlay summary: ${today.total} parlay${today.total === 1 ? "" : "s"} today, ${today.open} still open` +
    (use ? `, ${use.used} of ${use.eligible} eligible picks used` : "") +
    (top.length ? `. Most used today: ${top.map((l) => `${l.label}, ${l.count} of ${l.of}`).join("; ")}.` : ".");
  return (
    <section
      ref={sectionRef}
      data-parlay-summary
      aria-label={label}
      className={className + " rounded-[18px] border border-l-4 border-[#e2e9f4] border-l-[#2563EB] bg-gradient-to-b from-white to-[#f7faff] px-4 py-4 shadow-[0_8px_24px_rgba(37,99,235,0.07)] sm:px-[18px] dark:border-border dark:border-l-[#2563EB] dark:from-card dark:to-card"}
    >
      <div className="mb-3 flex items-center gap-2.5">
        <span aria-hidden="true" className="flex h-[22px] items-end gap-[3px]">
          {[9, 15, 21].map((h) => (
            <i key={h} className="block w-1.5 rounded-sm bg-gradient-to-b from-[#60a5fa] to-[#2563EB]" style={{ height: h }} />
          ))}
        </span>
        <h2 className="text-[18px] font-extrabold text-[#0b1735] sm:text-[20px] dark:text-white">Parlay Summary</h2>
      </div>
      <div className="mb-3.5 grid grid-cols-3 gap-1.5 sm:gap-2.5">
        <SummaryTile value={String(today.total)} label="Parlays today" icon={SUMMARY_ICONS.parlays} tone="blue" />
        <SummaryTile value={String(today.open)} label="Still open" icon={SUMMARY_ICONS.open} tone="blue" />
        <SummaryTile value={use ? String(use.used) : "–"} of={use ? "/" + use.eligible : undefined} label="Eligible picks used" icon={SUMMARY_ICONS.eligible} tone="green" />
      </div>
      <div className="mb-2 flex items-center gap-1.5 text-[15px]">
        <SummaryIcon paths={SUMMARY_ICONS.flame} className="h-5 w-5 text-[#dc2626] dark:text-red-400" />
        <b className="text-[#0b1735] dark:text-white">Most used today</b>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {top.length === 0 && <span className="text-[13px] text-[#5d6b86] dark:text-white/60">No leg is on more than one of today&apos;s parlays yet.</span>}
        {top.map((l) => (
          <span key={l.key} data-used-chip className="flex max-w-full items-center gap-2 rounded-full border border-[#e2e9f4] bg-white py-1 pl-1 pr-1.5 text-[14px] font-bold text-[#0b1735] shadow-[0_1px_3px_rgba(11,26,69,0.05)] dark:border-border dark:bg-card dark:text-white">
            <LegLogoChip pick={l.logo} />
            <span className="truncate">{l.label}</span>
            <span className={"ml-1 flex-none rounded-full px-2.5 py-0.5 text-[13px] font-bold " + (l.heavy ? COUNT_TONE.heavy : COUNT_TONE.watch)}>
              {l.count} of {l.of}
            </span>
          </span>
        ))}
        <button
          type="button"
          data-summary-expand
          aria-expanded={expanded}
          aria-controls={barsId}
          onClick={() => {
            if (expanded && focus) my.focusSummary(null);
            setExpanded((v) => !v);
          }}
          className="flex min-h-[36px] items-center gap-2 rounded-full bg-[#2563EB] px-3.5 text-[14px] font-semibold text-white hover:opacity-90 focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[#93c5fd]"
        >
          {expanded ? "Collapse" : "Expand"}
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} aria-hidden="true" className={"h-3 w-3 transition-transform motion-reduce:transition-none " + (expanded ? "rotate-180" : "")}>
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </div>
      {expanded && <ExposureBars id={barsId} legs={legs} marked={marked} markedOf={focus?.of ?? 0} onOpenPanel={() => my.setPanelOpen(true)} />}
    </section>
  );
}

// Over a parlay about to be sent: only when it would put legs on more than half of today's parlays - how many legs,
// never one named. `tappable` (the Standard generator, where the Parlay Summary sits under it): a tap opens the
// summary's bars with those legs marked.
const NOTICE = "rounded-[12px] border border-orange-200 bg-orange-50 px-3.5 py-2 text-[13px] font-semibold text-orange-800 dark:border-orange-500/30 dark:bg-orange-500/10 dark:text-orange-300";

export function HeavyIfSentNotice({ legs, className = "", tappable = false }: { legs: { bet: ExposureBet; label: string }[]; className?: string; tappable?: boolean }) {
  const my = useMyParlays();
  const notice = my.enabled ? heavyIfSent(my.today.exposure, legs) : null;
  const signature = notice ? notice.of + ":" + notice.legs.map((l) => l.key + "=" + l.after).join(",") : "";
  const { summaryFocus, focusSummary } = my;
  // The card's legs changed (a swap, a removal): marks from an earlier tap no longer describe it.
  useEffect(() => {
    if (!summaryFocus) return;
    const was = summaryFocus.of + ":" + summaryFocus.legs.map((l) => l.key + "=" + l.after).join(",");
    if (was !== signature) focusSummary(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on the notice's legs changing only
  }, [signature]);
  if (!notice) return null;
  if (!tappable) {
    return (
      <p role="status" data-heavy-if-sent className={className + " " + NOTICE}>
        {notice.text}
      </p>
    );
  }
  return (
    <div role="status" className={className}>
      <button
        type="button"
        data-heavy-if-sent
        onClick={() => focusSummary({ legs: notice.legs, of: notice.of, at: Date.now() })}
        className={NOTICE + " flex min-h-[44px] w-full items-center justify-between gap-3 text-left hover:bg-orange-100 sm:min-h-0 dark:hover:bg-orange-500/15"}
      >
        <span>{notice.text}</span>
        <span className="flex-none text-[12.5px] underline underline-offset-2">See which</span>
      </button>
    </div>
  );
}

// Under Send to FanDuel.
export function SaveFooter() {
  const my = useMyParlays();
  if (!my.enabled) return null;
  return <p data-save-footer className="mt-2 text-xs font-medium text-muted-foreground">{saveFooterText(my.nextNumber)}</p>;
}
