"use client";

// My Parlays' badges on one leg (a generated leg, a Swap candidate, a Hybrid leg, a ticket's own leg): the side count
// ("Pistons 4/9"), Hedged n/N, Partial coverage n/N (both open My Parlays on that game's Hedges entry, where the lines
// and middles are spelled out), Heavy on one side, New. Plus the legs header's Legend and the generator's summary
// paragraph. Information only.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useMyParlays } from "@/components/parlay/my-parlays-context";
import { sameSideInParlay, type ExposureBet } from "@/lib/parlay/exposure";
import { BADGE_LEGEND, BAR_RESULT_TEXT, BAR_ROWS_SHOWN, LEGEND_ORDER, LEGEND_SAMPLE, exposureBars, heavyIfSent, parlaySummary, saveFooterText, summaryText, tagViews, viewsForTab, type BarTone, type KeyResult, type SummarySentence, type TagKind, type TagView, type TodayParlays } from "@/lib/parlay/exposure-ui";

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
// The generator's summary over the legs list: only with 2+ of today's parlays (sent this betting day, or still open);
// recomputed from the provider's today / open exposure (refreshed on every save and delete) and the card's legs (a
// swap changes them). Expand opens a bar per leg on 2+ of today's parlays, right here - a second way into My Parlays
// beside the banner button. Nothing is read to open it: the bars come from the tickets the page already holds.
// ---------------------------------------------------------------------------
const BAR_FILL: Record<BarTone, string> = {
  HEAVY: "bg-[#dc2626] dark:bg-red-500",
  WATCH: "bg-[#ea580c] dark:bg-orange-500",
  OTHER: "bg-[#93b4f5] dark:bg-[#5b7fd6]",
};
const RESULT_TONE: Record<KeyResult, string> = {
  LOSS: "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300",
  WIN: "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
  PUSH: "bg-[#eef0f5] text-[#475066] dark:bg-white/10 dark:text-white/75",
};

function SummaryText({ sentences }: { sentences: SummarySentence[] }) {
  return (
    <p className="mt-1 text-[14.5px] leading-[1.6] text-[#2a3550] dark:text-white/80">
      {sentences.map((s, i) => (
        <span key={i}>
          {i > 0 && " "}
          {s.map((p, j) =>
            p.bold ? (
              <strong key={j} className="font-bold text-[#0b1530] dark:text-white">
                {p.text}
              </strong>
            ) : (
              <span key={j}>{p.text}</span>
            )
          )}
        </span>
      ))}
    </p>
  );
}

export function ExposureBars({ today, onOpenPanel, id }: { today: TodayParlays; onOpenPanel: () => void; id?: string }) {
  const [all, setAll] = useState(false);
  const { bars, teamLines } = exposureBars(today);
  const shown = all ? bars : bars.slice(0, BAR_ROWS_SHOWN);
  return (
    <div id={id} data-exposure-bars className="mt-3 border-t border-[#e3e9f5] pt-3 dark:border-border">
      <p className="text-[13px] font-bold text-[#2a3550] dark:text-white/85">Most riding on, counting today&apos;s parlays</p>
      <p className="mt-0.5 text-[12px] text-[#5b6680] dark:text-white/60">Red: on more than half of today&apos;s parlays. Orange: on 40% to half.</p>
      {bars.length === 0 ? (
        <p className="mt-2 text-[13px] text-[#5b6680] dark:text-white/60">No leg is on more than one of today&apos;s parlays.</p>
      ) : (
        <ul className="mt-2.5 space-y-2.5">
          {shown.map((r) => (
            <li key={r.key} data-bar-tone={r.tone} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[14rem_minmax(0,1fr)_8.5rem]">
              <span className="truncate text-[13.5px] font-semibold text-[#0b1530] dark:text-white" title={r.label}>
                {r.label}
              </span>
              <span className="flex items-center justify-end gap-1.5 text-[12.5px] text-[#334155] dark:text-white/75 sm:order-3">
                <span>{r.text}</span>
                {r.result && <span className={"rounded-full px-2 py-px text-[11px] font-semibold " + RESULT_TONE[r.result]}>{BAR_RESULT_TEXT[r.result]}</span>}
              </span>
              <span aria-hidden="true" className="col-span-2 h-2.5 overflow-hidden rounded-full bg-[#e2e8f0] dark:bg-white/10 sm:order-2 sm:col-span-1">
                <span className={"block h-2.5 rounded-full " + BAR_FILL[r.tone]} style={{ width: r.pct + "%" }} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {bars.length > BAR_ROWS_SHOWN && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-2 min-h-[44px] text-[13px] font-semibold text-[#2563EB] hover:underline dark:text-[#8fb0ff] sm:min-h-0">
          {all ? "Show fewer" : `Show all ${bars.length} legs`}
        </button>
      )}
      {teamLines.length > 0 && (
        <ul className="mt-2.5 space-y-1 text-[13px] text-[#2a3550] dark:text-white/80">
          {teamLines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      <button type="button" data-open-my-parlays onClick={onOpenPanel} className="mt-2 min-h-[44px] text-[14px] font-bold text-[#2563EB] hover:underline dark:text-[#8fb0ff]">
        Open full My Parlays
      </button>
    </div>
  );
}

export function ParlaySummary({ legs, className = "" }: { legs: { bet: ExposureBet; label: string }[]; className?: string }) {
  const my = useMyParlays();
  const [expanded, setExpanded] = useState(false);
  const barsId = useId();
  if (!my.enabled) return null;
  const sentences = parlaySummary(my.today, my.exposure, legs);
  if (!sentences) return null;
  return (
    <section
      data-parlay-summary
      aria-label={"Parlay summary: " + summaryText(sentences)}
      className={className + " rounded-2xl border border-l-4 border-[#e3e9f5] border-l-[#2563EB] bg-white px-5 py-3.5 dark:border-border dark:border-l-[#2563EB] dark:bg-card"}
    >
      <div className="flex items-center gap-3">
        <p className="flex-1 text-[11px] font-bold uppercase tracking-[0.06em] text-[#2563EB] dark:text-[#8fb0ff]">Parlay summary</p>
        <button
          type="button"
          data-summary-expand
          aria-expanded={expanded}
          aria-controls={barsId}
          onClick={() => setExpanded((v) => !v)}
          className="min-h-[44px] rounded-full bg-[#2563EB] px-4 text-[13px] font-bold text-white hover:opacity-90 sm:min-h-[32px]"
        >
          {expanded ? "Collapse" : "Expand"}
        </button>
      </div>
      <SummaryText sentences={sentences} />
      {expanded && <ExposureBars id={barsId} today={my.today} onOpenPanel={() => my.setPanelOpen(true)} />}
    </section>
  );
}

// Over a parlay about to be sent: only when it would put a leg on more than half the open tickets.
export function HeavyIfSentNotice({ legs, className = "" }: { legs: { bet: ExposureBet; label: string }[]; className?: string }) {
  const my = useMyParlays();
  if (!my.enabled) return null;
  const text = heavyIfSent(my.exposure, legs);
  if (!text) return null;
  return (
    <p role="status" data-heavy-if-sent className={className + " rounded-[12px] border border-orange-200 bg-orange-50 px-3.5 py-2 text-[13px] font-semibold text-orange-800 dark:border-orange-500/30 dark:bg-orange-500/10 dark:text-orange-300"}>
      {text}
    </p>
  );
}

// Under Send to FanDuel.
export function SaveFooter() {
  const my = useMyParlays();
  if (!my.enabled) return null;
  return <p data-save-footer className="mt-2 text-xs font-medium text-muted-foreground">{saveFooterText(my.nextNumber)}</p>;
}
