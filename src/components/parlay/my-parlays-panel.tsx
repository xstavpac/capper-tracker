"use client";

// My Parlays panel (opened by my-parlays-button.tsx): a full-screen sheet on phones, a drawer on the right on wider
// screens (wide enough on desktop for The Big Picture's five tiles in one row). Open | Settled; The Big Picture (with
// Eligible picks unused), What's Going On (tap a line to highlight its parlays), Hedges (one entry per hedged game;
// a leg's "↔ Hedged on N" chip opens the panel on it) and Your Parlays. Information only.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TINTS } from "@/components/dashboard/panel-shell";
import { AlertTriangleIcon, BoltIcon, LayersIcon, ListChecksIcon, ShieldCheckIcon, TicketIcon } from "@/components/dashboard/cappers-icons";
import { readStoredGate } from "@/lib/parlay/gate";
import type { EligibleUnused } from "@/lib/parlay/eligible-unused";
import { getEligibleUnusedAction } from "@/server/actions/my-parlays";
import { useMyParlays } from "@/components/parlay/my-parlays-context";
import { ExposureTags } from "@/components/parlay/exposure-tags";
import { TeamLink } from "@/components/teams/team-link";
import { useParlayPool } from "@/components/parlay/parlay-pool-context";
import { betKeyOfBet, exposureKeyOf, labelAtLine, SUMMARY_KIND_LABEL, ticketLegBet, type Exposure, type HedgeGame, type SummaryKind, type SummaryLine } from "@/lib/parlay/exposure";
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

// A parlay. `dim`: another summary line is selected and this parlay isn't in it. `litKeys`: the exposure keys of the
// selected line - those legs are marked.
export function TicketCard({ ticket, dim = false, litKeys }: { ticket: Ticket; dim?: boolean; litKeys?: ReadonlySet<string> }) {
  const my = useMyParlays();
  const state = ticketState(ticket, my.data, my.now);
  const price = ticketPriceText(ticket.legs);
  const isOpen = !state.settled;
  return (
    <article
      data-ticket={ticket.number}
      data-ticket-id={ticket.id}
      className={
        "rounded-[14px] border border-[#E6E8EF] bg-white px-3.5 py-3 transition-opacity dark:border-border dark:bg-card " + (dim ? "opacity-35" : "")
      }
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-bold text-foreground">
            Parlay #{ticket.number}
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
          aria-label={`Delete parlay #${ticket.number}: didn't place it`}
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
                  {labelAtLine(bet) ?? l.betType}
                  <span className="ml-2 text-[11.5px] font-medium text-muted-foreground">
                    <TeamLink sportKey={l.leagueName} name={l.awayTeam} /> @ <TeamLink sportKey={l.leagueName} name={l.homeTeam} />
                  </span>
                </p>
                <p className="shrink-0 text-xs font-semibold tabular-nums text-foreground">{l.odds > 0 ? "+" + l.odds : l.odds}</p>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span data-leg-status={status} className={"text-[11.5px] font-semibold " + STATUS_TONE[status]}>
                  {LEG_STATUS_TEXT[status]}
                </span>
                {isOpen && <ExposureTags bet={bet} ownTicketId={ticket.id} siblings={ticket.legs.filter((o) => o.id !== l.id).map(ticketLegBet)} />}
              </div>
            </li>
          );
        })}
      </ul>
    </article>
  );
}

// The slot bar's colours, biggest leg first; the rest is light grey.
const SEGMENT_TONES = ["bg-orange-500", "bg-amber-400", "bg-violet-500", "bg-sky-500", "bg-emerald-500", "bg-rose-400", "bg-teal-500", "bg-indigo-400"];
const toneOf = (i: number) => SEGMENT_TONES[i % SEGMENT_TONES.length];
const REST_TONE = "bg-slate-300 dark:bg-slate-600";

const KIND_TONE: Record<SummaryKind, string> = {
  HEAVY: "bg-orange-100 text-orange-800 dark:bg-orange-500/15 dark:text-orange-300",
  STACKED: "bg-violet-100 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300",
  WATCH: "bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300",
  TEAM: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
};

// The tiles' pastel icon circles (the generator's YOUR PICKS / TARGETING / LEGS tiles: panel-shell.tsx TINTS).
const ICON_TONE = {
  blue: TINTS.blue.iconWrap,
  green: TINTS.green.iconWrap,
  orange: "rounded-full bg-[#FFE3CC] text-[#EA580C] dark:bg-orange-500/15 dark:text-orange-400",
  purple: TINTS.violet.iconWrap,
  teal: "rounded-full bg-[#CCFBF1] text-[#0D9488] dark:bg-teal-500/15 dark:text-teal-400",
} as const;
const ICON = "h-[17px] w-[17px] stroke-[2.2]";
const ORANGE_TEXT = "text-[#C2410C] dark:text-orange-400";
// The white inner cards: white with a light blue border; the site's card token in dark (never a black card).
const WHITE_CARD = "rounded-2xl border border-[#D6E4FA] bg-white dark:border-border dark:bg-card";

function Tile({
  attr,
  label,
  icon,
  tone,
  value,
  sub,
  subClass = "text-muted-foreground",
  border = "border-[#D6E4FA]",
  valueClass = "text-[22px] font-medium tabular-nums",
  title,
  onClick,
  expanded,
}: {
  attr: string;
  label: string;
  icon: ReactNode;
  tone: keyof typeof ICON_TONE;
  value: string;
  sub: string | null;
  subClass?: string;
  border?: string;
  valueClass?: string;
  title?: string;
  onClick?: () => void;
  expanded?: boolean;
}) {
  const body = (
    <>
      <span aria-hidden="true" className={"flex h-10 w-10 shrink-0 items-center justify-center max-sm:h-8 max-sm:w-8 max-sm:[&>svg]:h-4 max-sm:[&>svg]:w-4 " + ICON_TONE[tone]}>
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[10.5px] font-semibold uppercase leading-tight tracking-[0.07em] text-[#5B6275] dark:text-muted-foreground">{label}</span>
        <span data-tile-value title={title} className={"mt-0.5 line-clamp-2 leading-[1.15] tracking-[-0.01em] text-foreground [overflow-wrap:anywhere] " + valueClass}>
          {value}
        </span>
        {sub && <span className={"mt-0.5 block text-[11.5px] font-medium leading-tight " + subClass}>{sub}</span>}
      </span>
    </>
  );
  const cls = "flex min-h-[44px] min-w-0 items-center gap-3 rounded-2xl border bg-white px-3.5 py-3 text-left max-sm:gap-2 max-sm:px-2.5 dark:border-border dark:bg-card " + border;
  return onClick ? (
    <button type="button" data-hero-tile={attr} aria-expanded={expanded} onClick={onClick} className={cls + " transition hover:brightness-[0.98] dark:hover:brightness-110"}>
      {body}
    </button>
  ) : (
    <div data-hero-tile={attr} className={cls}>
      {body}
    </div>
  );
}

const ELIGIBLE_SHOWN = 6;

// Eligible picks unused, opened from its tile: each with its capper and the generator's record line, and Add to
// slip (the Parlay slip's own togglePick). Information only: adding a pick to the slip is the user's choice.
export function EligibleList({ eligible }: { eligible: EligibleUnused }) {
  const { isInPool, togglePick } = useParlayPool();
  const [all, setAll] = useState(false);
  const items = all ? eligible.items : eligible.items.slice(0, ELIGIBLE_SHOWN);
  return (
    <section aria-label="Eligible Picks Unused" data-eligible-list className={WHITE_CARD + " mt-3 px-3.5 py-3"}>
      <h4 className="text-[14px] font-bold text-foreground">Eligible Picks Unused</h4>
      <p className="text-xs font-medium text-muted-foreground">Pending today · pass your {eligible.minWinPct}% win rate · on none of your parlays</p>
      {eligible.items.length === 0 ? (
        <p className="mt-2 text-sm font-medium text-muted-foreground">None right now.</p>
      ) : (
        <ul className="mt-1.5 divide-y divide-[#0F1420]/[0.06] dark:divide-white/10">
          {items.map((it) => {
            const inSlip = isInPool(it.pickId);
            return (
              <li key={it.pickId} data-eligible-pick={it.pickId} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold leading-snug text-foreground [overflow-wrap:anywhere]">
                    {it.label}
                    <span className="ml-2 text-[11.5px] font-medium text-muted-foreground">{it.gameLabel}</span>
                  </p>
                  <p className="text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]">
                    {it.capperName} · {it.recordLine}
                  </p>
                </div>
                <button
                  type="button"
                  data-add-to-slip={it.pickId}
                  disabled={inSlip}
                  onClick={() => !inSlip && togglePick(it.pick)}
                  className={
                    "min-h-[44px] shrink-0 whitespace-nowrap rounded-full px-3.5 text-xs font-semibold transition " +
                    (inSlip ? "border border-[#D6E4FA] text-muted-foreground dark:border-border" : "pill-active")
                  }
                >
                  {inSlip ? "In slip" : "Add to slip"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!all && eligible.items.length > ELIGIBLE_SHOWN && (
        <button type="button" data-eligible-show-all onClick={() => setAll(true)} className="mt-1 min-h-[44px] text-sm font-semibold text-brand-600 hover:underline dark:text-brand-400">
          Show all {eligible.items.length}
        </button>
      )}
    </section>
  );
}

// (1) The Big Picture, in the Parlay Generator page's look (globals.css .parlay-glass: the soft blue gradient, 28px
// corners) with the generator's tiles. Dark mode uses the site's tokens (.parlay-glass and the cards), never black.
export function BigPicture({ exposure, eligible }: { exposure: Exposure; eligible: EligibleUnused | null }) {
  const e = exposure;
  const risk = mostRidingOn(e);
  const segments = slotSegments(e);
  const hedges = e.hedgePairs.length;
  const [listOpen, setListOpen] = useState(false);
  return (
    <section aria-label="The Big Picture" data-big-picture className="parlay-glass border border-[#C9D9F8] p-3.5 dark:border-border sm:p-4">
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white text-brand-600 shadow-[0_2px_8px_rgba(20,40,80,0.10)] dark:bg-card dark:text-brand-400 dark:shadow-none">
          <BoltIcon className={ICON} />
        </span>
        <div className="min-w-0">
          <h3 className="text-[17px] font-bold leading-tight text-foreground">The Big Picture</h3>
          <p className="text-[12.5px] font-medium text-muted-foreground">How your open parlays overlap</p>
        </div>
      </div>
      <div data-hero-tiles className="mt-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-[repeat(auto-fit,minmax(190px,1fr))]">
        <Tile attr="open" label="Open parlays" icon={<TicketIcon className={ICON} />} tone="blue" value={String(e.openTickets)} sub="sent to FanDuel" />
        <Tile
          attr="unique"
          label="Unique legs"
          icon={<LayersIcon className={ICON} />}
          tone="green"
          value={`${e.uniqueLegs} of ${e.totalLegs}`}
          sub={heavyOverlap(e) ? "Heavy overlap" : "distinct bets"}
          subClass={heavyOverlap(e) ? ORANGE_TEXT + " font-semibold" : undefined}
        />
        <Tile
          attr="risk"
          label="Most riding on"
          icon={<AlertTriangleIcon className={ICON} />}
          tone="orange"
          border="border-[#FBD5B5]"
          value={risk ? risk.name : "None yet"}
          valueClass="text-[20px] font-semibold"
          title={risk?.title}
          sub={risk?.sub ?? null}
          subClass={ORANGE_TEXT + " font-semibold"}
        />
        <Tile attr="hedges" label="Hedges" icon={<ShieldCheckIcon className={ICON} />} tone="purple" value={`${hedges} pair${hedges === 1 ? "" : "s"}`} sub="opposite sides covered" />
        <Tile
          attr="unused"
          label="Eligible picks unused"
          icon={<ListChecksIcon className={ICON} />}
          tone="teal"
          value={eligible === null ? "…" : String(eligible.count)}
          sub={eligible === null ? "loading" : listOpen ? "tap to hide" : "tap to view"}
          onClick={eligible === null ? undefined : () => setListOpen((o) => !o)}
          expanded={listOpen}
        />
      </div>
      {listOpen && eligible && <EligibleList eligible={eligible} />}
      {e.totalLegs > 0 && (
        <div data-slot-card className={WHITE_CARD + " mt-3 px-3.5 py-3"}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#5B6275] dark:text-muted-foreground">Where your {e.totalLegs} leg slots go</p>
            <p className="text-[11.5px] font-medium text-muted-foreground">wider = on more parlays</p>
          </div>
          <div data-slot-bar className="mt-2 flex h-3 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-muted" role="img" aria-label={segments.map((g) => g.label).join(", ")}>
            {segments.map((g, i) => (
              <span key={g.key ?? "rest"} className={"h-full " + (g.key ? toneOf(i) : REST_TONE) + (i > 0 ? " border-l-2 border-white dark:border-card" : "")} style={{ width: `${(g.slots / e.totalLegs) * 100}%` }} />
            ))}
          </div>
          <ul data-slot-legend className="mt-2 flex flex-wrap gap-x-3.5 gap-y-1 text-xs font-medium text-foreground/80">
            {segments.map((g, i) => (
              <li key={g.key ?? "rest"} className="flex min-w-0 max-w-full items-center gap-1.5">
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

const sectionTitle = "text-[15px] font-bold text-foreground";

type Selection = { kind: "LINE"; i: number } | { kind: "GAME"; id: string } | { kind: "TICKETS"; ids: string[] } | null;

const numbers = (ns: readonly number[]) => ns.map((n) => "#" + n).join(" ");

// One hedged game in the Hedges section: each of the user's bets on one side, with every opposing line under it -
// its parlays and what the pair does (opposition.ts outcomeText). Tap to light its parlays.
export function HedgeEntry({ game, lit, onToggle }: { game: HedgeGame; lit: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      data-hedge-entry={game.gameId}
      data-lit={lit || undefined}
      aria-pressed={lit}
      onClick={onToggle}
      className={
        "min-h-[44px] w-full rounded-xl border px-3 py-2.5 text-left transition " +
        (lit ? "border-sky-400 bg-sky-50 ring-1 ring-sky-300 dark:border-sky-500/60 dark:bg-sky-500/10 dark:ring-sky-500/40" : "border-[#E6E8EF] bg-white hover:bg-muted/60 dark:border-border dark:bg-card")
      }
    >
      <span className="block text-[11.5px] font-medium text-muted-foreground">{game.game}</span>
      {game.groups.map((g) => (
        <span key={g.anchor.betKey} data-hedge-group className="mt-1 block">
          <span data-hedge-anchor className="block text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
            {g.anchor.label} <span className="font-medium text-muted-foreground">({numbers(g.anchor.ticketNumbers)})</span>
          </span>
          {g.rows.map((r) => (
            <span key={r.betKey} data-hedge-row={r.kind} className="block pl-3 text-[13px] font-medium text-foreground/85 [overflow-wrap:anywhere]">
              {r.label} · {numbers(r.ticketNumbers)} · {r.text}
            </span>
          ))}
        </span>
      ))}
    </button>
  );
}
// No parlays at all (a new user, or right after Start fresh).
const EMPTY_TEXT = "No parlays yet — parlays you send to FanDuel show up here.";

// leagues: every league the generator offers (the page's list); the card's league switches narrow it.
export function MyParlaysPanel({ leagues = [] }: { leagues?: string[] }) {
  const my = useMyParlays();
  const { userId, isLeagueInScope } = useParlayPool();
  const [eligible, setEligible] = useState<EligibleUnused | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const open = my.panelOpen;
  const [view, setView] = useState<"OPEN" | "SETTLED">("OPEN");
  // What lights parlays: a What's Going On line, a Hedges entry, or (a leg's hedge chip whose game has no entry - a
  // leg not yet sent) the parlays holding the other side.
  const [sel, setSel] = useState<Selection>(null);
  // "Start fresh": the confirm step (null = closed), and whether the delete is in flight.
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const confirmRef = useRef(false);
  confirmRef.current = confirmClear;
  useEffect(() => {
    if (!open) return;
    dialogRef.current?.focus();
    // Escape closes the confirm first, then the panel.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (confirmRef.current) setConfirmClear(false);
      else my.setPanelOpen(false);
    };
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

  // A leg's hedge chip: show Open, select that game's Hedges entry (or the parlays on the other side), scroll to it.
  const focus = my.hedgeFocus;
  // Closing the panel clears what was lit.
  useEffect(() => {
    if (!open) setSel(null);
  }, [open]);
  useEffect(() => {
    if (!open || !focus) return;
    setView("OPEN");
    const hasEntry = my.exposure.hedgeGames.some((g) => g.gameId === focus.gameId);
    setSel(hasEntry ? { kind: "GAME", id: focus.gameId } : { kind: "TICKETS", ids: focus.ticketIds });
    // After the render that shows the entry.
    const timer = setTimeout(() => {
      const root = dialogRef.current;
      const find = (attr: string, ids: string[]) => Array.from(root?.querySelectorAll(`[${attr}]`) ?? []).find((el) => ids.includes(el.getAttribute(attr) ?? ""));
      const target = hasEntry ? find("data-hedge-entry", [focus.gameId]) : find("data-ticket-id", focus.ticketIds);
      target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per chip tap
  }, [open, focus]);

  const openIds = useMemo(() => new Set(my.open.map((t) => t.id)), [my.open]);
  const lines = my.exposure.summaryLines;
  const hedgeGames = my.exposure.hedgeGames;
  // A line or entry that no longer exists (a parlay deleted or settled) clears the selection.
  const line: SummaryLine | null = sel?.kind === "LINE" && sel.i < lines.length ? lines[sel.i] : null;
  const game: HedgeGame | null = sel?.kind === "GAME" ? (hedgeGames.find((g) => g.gameId === sel.id) ?? null) : null;
  if (!my.enabled || !open) return null;

  const openTickets = my.data.tickets.filter((t) => openIds.has(t.id));
  const settledTickets = my.data.tickets.filter((t) => !openIds.has(t.id));
  const litIds = line ? line.ticketIds : game ? game.ticketIds : sel?.kind === "TICKETS" ? sel.ids.filter((id) => openIds.has(id)) : [];
  const litTickets = litIds.length > 0 ? new Set(litIds) : null;
  const litKeys = line
    ? new Set(line.keys)
    : game
      ? new Set(game.groups.flatMap((g) => [g.anchor.betKey, ...g.rows.map((r) => r.betKey)]).map(exposureKeyOf))
      : undefined;
  const showAll = (
    <button type="button" data-show-all onClick={() => setSel(null)} className="min-h-[44px] text-sm font-semibold text-sky-700 hover:underline dark:text-sky-400">
      Show all parlays
    </button>
  );
  const total = my.data.tickets.length;
  const clearAll = async () => {
    setClearing(true);
    await my.clearAll();
    setClearing(false);
    setConfirmClear(false);
    setSel(null);
  };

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
        className="relative flex h-full w-full flex-col overflow-hidden bg-[#F6F7FA] pb-[env(safe-area-inset-bottom)] shadow-[0_24px_60px_rgba(3,11,41,0.35)] outline-none dark:bg-background sm:max-w-[640px] lg:max-w-[1080px]"
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-[#0F1420]/[0.07] bg-white px-4 py-2 dark:border-white/10 dark:bg-card">
          <h2 id="my-parlays-title" className="min-w-0 flex-1 truncate text-[17px] font-bold text-foreground">
            My Parlays
          </h2>
          <div role="group" aria-label="Show" className="flex shrink-0 rounded-full max-sm:order-last max-sm:w-full border border-[#D6E4FA] bg-white p-0.5 text-sm font-semibold dark:border-border dark:bg-card">
            {(["OPEN", "SETTLED"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                data-view={v}
                onClick={() => setView(v)}
                className={"min-h-[40px] whitespace-nowrap rounded-full px-3 max-sm:flex-1 " + (view === v ? "pill-active" : "text-foreground/70 hover:text-foreground")}
              >
                {v === "OPEN" ? `Open (${openTickets.length})` : `Settled (${settledTickets.length})`}
              </button>
            ))}
          </div>
          {view === "OPEN" && total > 0 && (
            <button
              type="button"
              data-start-fresh
              onClick={() => setConfirmClear(true)}
              className="min-h-[40px] shrink-0 whitespace-nowrap rounded-full px-3 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground"
            >
              Start fresh
            </button>
          )}
          <button type="button" onClick={() => my.setPanelOpen(false)} aria-label="Close" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-2xl leading-none text-muted-foreground transition hover:bg-muted hover:text-foreground">
            ×
          </button>
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto overflow-x-hidden px-3 py-4 sm:px-4">
          {view === "SETTLED" ? (
            settledTickets.length === 0 ? (
              <p className="text-sm font-medium text-muted-foreground">
                {total === 0 ? EMPTY_TEXT : "No settled parlays. A settled parlay clears from here 24 hours after it settles."}
              </p>
            ) : (
              <div className="space-y-2.5">
                {settledTickets.map((t) => (
                  <TicketCard key={t.id} ticket={t} />
                ))}
              </div>
            )
          ) : (
            <>
              <BigPicture exposure={my.exposure} eligible={eligible} />

              {lines.length > 0 && (
                <section aria-label="What's Going On" data-whats-going-on>
                  <div className="flex min-h-[44px] items-center justify-between gap-3">
                    <h3 className={sectionTitle}>What&apos;s Going On</h3>
                    {line && showAll}
                  </div>
                  <ul className="space-y-1.5">
                    {lines.map((l, i) => (
                      <li key={i}>
                        <button
                          type="button"
                          data-summary-line={l.kind}
                          aria-pressed={line === l}
                          onClick={() => setSel(line === l ? null : { kind: "LINE", i })}
                          className={
                            "flex min-h-[44px] w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left text-sm font-medium text-foreground transition " +
                            (line === l ? "border-sky-400 bg-sky-50 dark:border-sky-500/60 dark:bg-sky-500/10" : "border-[#E6E8EF] bg-white hover:bg-muted/60 dark:border-border dark:bg-card")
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

              {hedgeGames.length > 0 && (
                <section aria-label="Hedges" data-hedges>
                  <div className="flex min-h-[44px] items-center justify-between gap-3">
                    <h3 className={sectionTitle}>Hedges</h3>
                    {game && showAll}
                  </div>
                  <ul className="space-y-1.5">
                    {hedgeGames.map((g) => (
                      <li key={g.gameId}>
                        <HedgeEntry game={g} lit={game?.gameId === g.gameId} onToggle={() => setSel(game?.gameId === g.gameId ? null : { kind: "GAME", id: g.gameId })} />
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section aria-label="Your Parlays">
                <div className="flex min-h-[44px] items-center justify-between gap-3">
                  <h3 className={sectionTitle}>Your Parlays</h3>
                  {sel?.kind === "TICKETS" && litTickets && showAll}
                </div>
                {openTickets.length === 0 ? (
                  <p data-empty className="mt-1.5 text-sm font-medium text-muted-foreground">
                    {total === 0 ? EMPTY_TEXT : "No open parlays. A parlay you open on FanDuel from the generator is saved here."}
                  </p>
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
        {confirmClear && (
          <div data-clear-confirm-backdrop className="absolute inset-0 z-10 flex items-center justify-center bg-[#0F1420]/45 p-4">
            <div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="clear-confirm-title"
              aria-describedby="clear-confirm-text"
              data-clear-confirm
              className="w-full max-w-[400px] rounded-2xl bg-white p-5 shadow-[0_24px_60px_rgba(3,11,41,0.35)] dark:bg-card"
            >
              <h3 id="clear-confirm-title" className="text-[17px] font-bold text-foreground">
                Clear all {total} parlay{total === 1 ? "" : "s"}?
              </h3>
              <p id="clear-confirm-text" className="mt-1.5 text-sm font-medium text-muted-foreground">
                This removes every open and settled parlay from My Parlays and can&apos;t be undone. Your picks, slip and FanDuel bets aren&apos;t touched.
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  data-clear-cancel
                  autoFocus
                  onClick={() => setConfirmClear(false)}
                  className="min-h-[44px] rounded-full border border-[#D6E4FA] px-4 text-sm font-semibold text-foreground transition hover:bg-muted dark:border-border"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-clear-all
                  disabled={clearing}
                  onClick={() => void clearAll()}
                  className="min-h-[44px] rounded-full bg-red-600 px-4 text-sm font-semibold text-white transition hover:bg-red-700 disabled:opacity-60"
                >
                  Clear all
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
