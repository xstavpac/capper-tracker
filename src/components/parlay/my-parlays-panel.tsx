"use client";

// My Parlays panel (opened by my-parlays-button.tsx): a full-screen sheet on phones, a drawer on the right on wider
// screens. Open | Settled; the big picture, what is going on (tap a line to highlight its tickets), the tickets, and
// slip picks on no ticket. Information only.
import { useEffect, useMemo, useRef, useState } from "react";
import { readStoredGate } from "@/lib/parlay/gate";
import type { EligibleUnused } from "@/lib/parlay/eligible-unused";
import { getEligibleUnusedAction } from "@/server/actions/my-parlays";
import { useMyParlays } from "@/components/parlay/my-parlays-context";
import { ExposureTags } from "@/components/parlay/exposure-tags";
import { useParlayPool } from "@/components/parlay/parlay-pool-context";
import { betKeyOfBet, exposureKeyOf, SUMMARY_KIND_LABEL, ticketLegBet, type Exposure, type SummaryKind, type SummaryLine } from "@/lib/parlay/exposure";
import { heavyOverlap, mostRidingOn, LEG_STATUS_TEXT, slotSegments, ticketPriceText, ticketStateText } from "@/lib/parlay/exposure-ui";
import { ticketState, type LegStatus, type Ticket } from "@/lib/parlay/my-parlays";

const STATUS_TONE: Record<LegStatus, string> = {
  WIN: "text-[#15803D] dark:text-[#4ADE80]",
  LOSS: "text-red-600 dark:text-red-400",
  PUSH: "text-muted-foreground",
  CANCELLED: "text-muted-foreground",
  PENDING: "text-muted-foreground",
  NOT_GRADED: "text-muted-foreground",
};

const sentText = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

// A ticket. `dim`: another summary line is selected and this ticket isn't in it. `litKeys`: the exposure keys of the
// selected line - those legs are marked.
export function TicketCard({ ticket, dim = false, litKeys }: { ticket: Ticket; dim?: boolean; litKeys?: ReadonlySet<string> }) {
  const my = useMyParlays();
  const state = ticketState(ticket, my.data, my.now);
  const price = ticketPriceText(ticket.legs);
  const isOpen = !state.settled;
  return (
    <article
      data-ticket={ticket.number}
      className={
        "rounded-[14px] border border-[#E6E8EF] bg-white px-3.5 py-3 transition-opacity dark:border-border dark:bg-card " + (dim ? "opacity-35" : "")
      }
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-bold text-foreground">
            Ticket #{ticket.number}
            <span className="ml-2 text-xs font-semibold text-muted-foreground">{ticketStateText(state)}</span>
          </p>
          <p className="text-xs font-medium text-muted-foreground">
            {sentText(ticket.sentAt)} · {ticket.legs.length} leg{ticket.legs.length === 1 ? "" : "s"}
            {price && <> · est. <span className="tabular-nums">{price}</span></>}
            {ticket.mode === "HYBRID" && " · Hybrid"}
          </p>
        </div>
        <button
          type="button"
          data-delete-ticket={ticket.number}
          onClick={() => void my.remove(ticket.id)}
          aria-label={`Delete ticket #${ticket.number}: didn't place it`}
          title="Didn't place it"
          className="flex h-11 shrink-0 items-center gap-1 rounded-full px-3 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground"
        >
          <span aria-hidden="true" className="text-base leading-none">×</span>
          Didn&apos;t place it
        </button>
      </div>
      <ul className="mt-2 divide-y divide-[#0F1420]/[0.06] dark:divide-white/10">
        {ticket.legs.map((l, i) => {
          const status = state.legStatuses[i];
          const bet = ticketLegBet(l);
          const lit = !!litKeys?.has(exposureKeyOf(betKeyOfBet(bet)));
          return (
            <li key={l.id} data-ticket-leg data-lit={lit || undefined} className={"py-2 " + (lit ? "-mx-2 rounded-lg bg-sky-50 px-2 ring-1 ring-sky-300 dark:bg-sky-500/10 dark:ring-sky-500/40" : "")}>
              <div className="flex items-baseline justify-between gap-3">
                <p className="min-w-0 text-sm font-semibold leading-snug text-foreground [overflow-wrap:anywhere]">
                  {l.betDetail ?? l.betType}
                  <span className="ml-2 text-[11.5px] font-medium text-muted-foreground">
                    {l.awayTeam} @ {l.homeTeam}
                  </span>
                </p>
                <p className="shrink-0 text-xs font-semibold tabular-nums text-foreground">{l.odds > 0 ? "+" + l.odds : l.odds}</p>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span data-leg-status={status} className={"text-[11.5px] font-semibold " + STATUS_TONE[status]}>
                  {LEG_STATUS_TEXT[status]}
                </span>
                {isOpen && <ExposureTags bet={bet} ownTicketId={ticket.id} />}
              </div>
            </li>
          );
        })}
      </ul>
    </article>
  );
}

// The slot bar's colours, biggest leg first; the rest is grey.
const SEGMENT_TONES = ["bg-orange-500", "bg-amber-400", "bg-violet-500", "bg-sky-500", "bg-emerald-500", "bg-rose-400", "bg-teal-500", "bg-indigo-400"];
const toneOf = (i: number) => SEGMENT_TONES[i % SEGMENT_TONES.length];
const REST_TONE = "bg-white/25";

const KIND_TONE: Record<SummaryKind, string> = {
  HEAVY: "bg-orange-100 text-orange-800 dark:bg-orange-500/15 dark:text-orange-300",
  HEDGED: "bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300",
  STACKED: "bg-violet-100 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300",
  WATCH: "bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300",
};

function Tile({ label, value, sub, attr }: { label: string; value: string; sub?: string | null; attr: string }) {
  return (
    <div data-hero-tile={attr} className="min-w-0 rounded-xl bg-white/[0.06] px-3 py-2.5">
      <p className="text-[11.5px] font-medium uppercase tracking-wide text-white/60">{label}</p>
      <p className="mt-0.5 text-[17px] font-bold leading-snug tabular-nums [overflow-wrap:anywhere]">{value}</p>
      {sub && <p className="text-xs font-semibold text-orange-300">{sub}</p>}
    </div>
  );
}

// (1) The big picture: a dark card in the /picks Momentum card's family (rounded 18px, tiles, a dot legend).
export function BigPicture({ exposure, eligibleCount }: { exposure: Exposure; eligibleCount: number | null }) {
  const e = exposure;
  const risk = mostRidingOn(e);
  const segments = slotSegments(e);
  const hedges = e.hedgePairs.length;
  return (
    <section aria-label="The big picture" data-big-picture className="rounded-[18px] border border-[#1E2638] bg-[#0F1420] px-4 pb-4 pt-4 text-white shadow-[0_10px_30px_rgba(3,11,41,0.18)] dark:border-white/10 dark:bg-[#0B0F19]">
      <h3 className="text-[15px] font-bold">The big picture</h3>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Tile attr="open" label="Open tickets" value={String(e.openTickets)} />
        <Tile attr="unique" label="Unique legs" value={`${e.uniqueLegs} of ${e.totalLegs}`} sub={heavyOverlap(e) ? "Heavy overlap" : null} />
        <Tile attr="risk" label="Most riding on" value={risk ? risk.name : "None yet"} sub={risk?.sub} />
        <Tile attr="hedges" label="Hedges" value={`${hedges} pair${hedges === 1 ? "" : "s"}`} />
        <Tile attr="unused" label="Eligible picks unused" value={eligibleCount === null ? "…" : String(eligibleCount)} />
      </div>
      {e.totalLegs > 0 && (
        <div className="mt-3.5">
          <p className="text-[11.5px] font-medium text-white/60">Where your {e.totalLegs} leg slots go</p>
          <div data-slot-bar className="mt-1.5 flex h-3 w-full overflow-hidden rounded-full bg-white/10" role="img" aria-label={segments.map((g) => g.label).join(", ")}>
            {segments.map((g, i) => (
              <span key={g.key ?? "rest"} className={"h-full " + (g.key ? toneOf(i) : REST_TONE) + (i > 0 ? " border-l border-[#0F1420]" : "")} style={{ width: `${(g.slots / e.totalLegs) * 100}%` }} />
            ))}
          </div>
          <ul className="mt-2 flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-white/80">
            {segments.map((g, i) => (
              <li key={g.key ?? "rest"} className="flex min-w-0 items-center gap-1.5">
                <span aria-hidden="true" className={"h-2 w-2 flex-none rounded-full " + (g.key ? toneOf(i) : REST_TONE)} />
                <span className="truncate">{g.label}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

const sectionTitle = "text-[13px] font-bold uppercase tracking-wide text-muted-foreground";

// leagues: every league the generator offers (the page's list); the card's league switches narrow it.
export function MyParlaysPanel({ leagues = [] }: { leagues?: string[] }) {
  const my = useMyParlays();
  const { userId, isLeagueInScope } = useParlayPool();
  const [eligible, setEligible] = useState<EligibleUnused | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const open = my.panelOpen;
  const [view, setView] = useState<"OPEN" | "SETTLED">("OPEN");
  const [selected, setSelected] = useState<number | null>(null);
  useEffect(() => {
    if (!open) return;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && my.setPanelOpen(false);
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per open
  }, [open]);
  // Eligible picks unused: read once per open (the server caches it per user for a few minutes), never polled.
  useEffect(() => {
    if (!open || !my.enabled) return;
    let live = true;
    setEligible(null);
    void getEligibleUnusedAction(readStoredGate(userId), leagues.filter(isLeagueInScope))
      .then((r) => live && setEligible(r))
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per open
  }, [open]);

  const openIds = useMemo(() => new Set(my.open.map((t) => t.id)), [my.open]);
  const lines = my.exposure.summaryLines;
  // A line that no longer exists (a ticket deleted or settled) clears the selection.
  const line: SummaryLine | null = selected !== null && selected < lines.length ? lines[selected] : null;
  if (!my.enabled || !open) return null;

  const openTickets = my.data.tickets.filter((t) => openIds.has(t.id));
  const settledTickets = my.data.tickets.filter((t) => !openIds.has(t.id));
  const litTickets = line && line.ticketIds.length > 0 ? new Set(line.ticketIds) : null;
  const litKeys = line ? new Set(line.keys) : undefined;

  return (
    <div
      data-my-parlays-backdrop
      className="fixed inset-0 z-50 flex justify-end bg-[#0F1420]/55"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) my.setPanelOpen(false);
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="my-parlays-title"
        data-my-parlays-panel
        className="flex h-full w-full flex-col overflow-hidden bg-[#F6F7FA] pb-[env(safe-area-inset-bottom)] shadow-[0_24px_60px_rgba(3,11,41,0.35)] outline-none dark:bg-background sm:max-w-[600px]"
      >
        <div className="flex items-center gap-2 border-b border-[#0F1420]/[0.07] bg-white px-4 py-2 dark:border-white/10 dark:bg-card">
          <h2 id="my-parlays-title" className="flex-1 text-[17px] font-bold text-foreground">
            My Parlays
          </h2>
          <div role="group" aria-label="Show" className="flex shrink-0 rounded-full border border-border bg-card/60 p-0.5 text-sm font-semibold">
            {(["OPEN", "SETTLED"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                data-view={v}
                onClick={() => setView(v)}
                className={"min-h-[40px] whitespace-nowrap rounded-full px-3 " + (view === v ? "bg-foreground text-background" : "text-foreground/70 hover:text-foreground")}
              >
                {v === "OPEN" ? `Open (${openTickets.length})` : `Settled (${settledTickets.length})`}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => my.setPanelOpen(false)} aria-label="Close" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-2xl leading-none text-muted-foreground transition hover:bg-muted hover:text-foreground">
            ×
          </button>
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
          {view === "SETTLED" ? (
            settledTickets.length === 0 ? (
              <p className="text-sm font-medium text-muted-foreground">No settled tickets in the last 30 days.</p>
            ) : (
              <div className="space-y-2.5">
                {settledTickets.map((t) => (
                  <TicketCard key={t.id} ticket={t} />
                ))}
              </div>
            )
          ) : (
            <>
              <BigPicture exposure={my.exposure} eligibleCount={eligible ? eligible.count : null} />

              {lines.length > 0 && (
                <section aria-label="What's going on" data-whats-going-on>
                  <div className="flex min-h-[44px] items-center justify-between gap-3">
                    <h3 className={sectionTitle}>What&apos;s going on</h3>
                    {line && (
                      <button type="button" data-show-all onClick={() => setSelected(null)} className="min-h-[44px] text-sm font-semibold text-sky-700 hover:underline dark:text-sky-400">
                        Show all tickets
                      </button>
                    )}
                  </div>
                  <ul className="space-y-1.5">
                    {lines.map((l, i) => (
                      <li key={i}>
                        <button
                          type="button"
                          data-summary-line={l.kind}
                          aria-pressed={selected === i}
                          onClick={() => setSelected(selected === i ? null : i)}
                          className={
                            "flex min-h-[44px] w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left text-sm font-medium text-foreground transition " +
                            (selected === i ? "border-sky-400 bg-sky-50 dark:border-sky-500/60 dark:bg-sky-500/10" : "border-[#E6E8EF] bg-white hover:bg-muted/60 dark:border-border dark:bg-card")
                          }
                        >
                          <span className={"mt-px shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold " + KIND_TONE[l.kind]}>{SUMMARY_KIND_LABEL[l.kind]}</span>
                          <span className="min-w-0 [overflow-wrap:anywhere]">{l.text}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section aria-label="Your tickets">
                <h3 className={sectionTitle}>Your tickets</h3>
                {openTickets.length === 0 ? (
                  <p className="mt-1.5 text-sm font-medium text-muted-foreground">No open tickets. A parlay you open on FanDuel from the generator is saved here.</p>
                ) : (
                  <div className="mt-1.5 space-y-2.5">
                    {openTickets.map((t) => (
                      <TicketCard key={t.id} ticket={t} dim={!!litTickets && !litTickets.has(t.id)} litKeys={litKeys} />
                    ))}
                  </div>
                )}
              </section>

            </>
          )}
        </div>
      </div>
    </div>
  );
}
