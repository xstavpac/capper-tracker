"use client";

// Live's slip control, on the /live league row, left of the Feed / Grid toggle (Feed view, and Grid when no game card
// shows; Grid's game card has ParlaySlipNavButton below). Off: "Parlay slip · N" turns slip
// mode on (the checkboxes on every pick card and "Target game" on every game
// card). On: the slip-mode bar - "N picks · M games targeted", Exit, and
// "Send to generator →", which turns slip mode off and opens /parlay. The
// checkboxes write straight into the slip, so there is nothing to confirm or
// discard; leaving slip mode keeps the slip. A pick refused at the leg cap says
// "60 picks max" here.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParlayPool } from "@/components/parlay/parlay-pool-context";
import { ClipboardIcon, TicketIcon } from "@/components/dashboard/cappers-icons";
import { LIVE_PILL, LIVE_PILL_ON } from "@/components/live/live-pill-styles";
import { MAX_POOL_PICKS_MESSAGE } from "@/lib/parlay/leg-cap";
import { canSendSlip } from "@/lib/parlay/slip-state";

// The /live banner's pills (40px, as in design/page-banners-reference.html).
const BANNER_PILL = "flex h-10 items-center rounded-full border text-[13px] transition ";
const BANNER_BUTTON = BANNER_PILL + "flex-none px-3.5 ";
// The filled "slip on" chip: one style for phone and desktop (only the element and the breakpoint differ).
// Colors come from LIVE_PILL_ON, not the --bv-* variables: those are defined under .pbanner only, and since
// #496 the slip sits in the league row, outside the banner, where they resolve to nothing.
const SLIP_ON_CHIP = LIVE_PILL + LIVE_PILL_ON + "!h-11 ";
// The action bar's Exit button (its own white card, phone and desktop).
const BANNER_IDLE = "border-[color:var(--bv-pill-border)] bg-[var(--bv-pill-bg)] font-semibold text-[color:var(--bv-btn-text)]";

export function ParlaySlipButton() {
  const { slipSize, targetedGames, slipMode, enterSlipMode, exitSlipMode } = useParlayPool();
  const games = targetedGames.length;

  if (!slipMode) {
    return (
      <div className="flex h-11 items-center">
        <button type="button" onClick={enterSlipMode} className={LIVE_PILL + "live-seg live-seg-off !h-11"}>
          <TicketIcon className="h-[18px] w-[18px] flex-none" />
          {"Parlay slip" + (slipSize > 0 ? " · " + slipSize : "")}
        </button>
      </div>
    );
  }

  const summary = slipSize + " pick" + (slipSize === 1 ? "" : "s") + " · " + games + " game" + (games === 1 ? "" : "s") + " targeted";
  // Phone only (below 768px): the chip is the filled "on" pill and a tap on it leaves slip mode. Exit and Send are in
  // the action bar (ParlaySlipActionBar), which desktop uses too; on desktop nothing renders here, so every league chip stays tappable.
  return (
    <div role="toolbar" aria-label="Slip mode" className="flex min-w-0 max-w-full items-center md:hidden">
      <button type="button" aria-pressed="true" aria-label={"Slip mode on, " + summary + ". Tap to exit."} onClick={exitSlipMode} className={SLIP_ON_CHIP}>
        <ClipboardIcon className="h-[18px] w-[18px] flex-none" />
        {summary}
      </button>
    </div>
  );
}

// Grid Live's slip control, in the game card's pinned Prev / Next row beside Next game (the row stays at the top of
// the screen while the picks scroll, so slip mode is always one tap away). It replaces the league-row button on Grid.
// Off: a navy pill - blue ticket disc, "Parlay slip", and a blue badge with the slip's pick count when it has any.
// On: a blue pill - pulsing green dot, "Adding picks", the count in a white badge and an ✕; a tap leaves slip mode.
// Below 640px the words drop and the pill is icon (or dot) + count, so the row still fits Prev, the counter and Next.
// Exit / Send to generator stay in ParlaySlipActionBar, unchanged.
const NAV_SLIP =
  "inline-flex min-h-11 flex-none items-center gap-2 whitespace-nowrap rounded-full text-[13.5px] font-semibold leading-none text-white transition motion-safe:hover:-translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2 ";
const NAV_SLIP_OFF =
  "py-1.5 pl-1.5 pr-2 bg-[linear-gradient(180deg,#1b2f5e,#0b1838)] shadow-[0_6px_16px_rgba(11,24,56,.28),inset_0_1px_0_rgba(255,255,255,.18)] dark:bg-[linear-gradient(180deg,#2a4377,#1b2f5e)] dark:shadow-[0_6px_16px_rgba(0,0,0,.35),inset_0_1px_0_rgba(255,255,255,.18)] ";
const NAV_SLIP_ON =
  "px-3 bg-[linear-gradient(180deg,#3b82f6,#1d4ed8)] shadow-[0_6px_16px_rgba(37,99,235,.3),inset_0_1px_0_rgba(255,255,255,.35)] sm:px-3.5 ";
const NAV_BADGE = "inline-flex h-6 min-w-6 items-center justify-center rounded-full px-[7px] text-xs font-bold leading-none ";

export function ParlaySlipNavButton() {
  const { slipSize, slipMode, enterSlipMode, exitSlipMode } = useParlayPool();
  const picks = slipSize + " pick" + (slipSize === 1 ? "" : "s");

  if (!slipMode) {
    return (
      <button type="button" onClick={enterSlipMode} aria-label={"Parlay slip" + (slipSize > 0 ? ", " + picks : "") + ". Turn on slip mode"} className={NAV_SLIP + NAV_SLIP_OFF}>
        <span aria-hidden="true" className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-[linear-gradient(180deg,#3b82f6,#1d4ed8)] shadow-[inset_0_1px_0_rgba(255,255,255,.35)]">
          <TicketIcon className="h-[15px] w-[15px] stroke-[2.2]" />
        </span>
        <span aria-hidden="true" className="max-sm:hidden">Parlay slip</span>
        {slipSize > 0 && <span aria-hidden="true" className={NAV_BADGE + "bg-[#3b82f6] text-white"}>{slipSize}</span>}
      </button>
    );
  }

  return (
    <button type="button" onClick={exitSlipMode} aria-pressed="true" aria-label={"Slip mode on, " + picks + ". Tap to turn off"} className={NAV_SLIP + NAV_SLIP_ON}>
      <span aria-hidden="true" className="h-2 w-2 flex-none rounded-full bg-[#4ade80] shadow-[0_0_0_3px_rgba(74,222,128,.3)] motion-safe:animate-pulse" />
      <span aria-hidden="true" className="max-sm:hidden">Adding picks</span>
      <span aria-hidden="true" className={NAV_BADGE + "bg-white text-[#1d4ed8]"}>{slipSize}</span>
      <span aria-hidden="true" className="text-xs opacity-70">✕</span>
    </button>
  );
}

const SEND_STYLE = "border-transparent bg-[#2563EB] font-semibold text-white hover:bg-[#1D4ED8] dark:border-white dark:bg-white dark:text-banner dark:hover:bg-[#D3DEFA]";

// "Send to generator →" for both the banner and the phone action bar, so the two can't drift: a link
// when canSendSlip (a pick or a targeted game), otherwise a dimmed, non-link span.
function SendToGenerator({ canSend, onSend, className }: { canSend: boolean; onSend: () => void; className: string }) {
  if (!canSend) {
    return (
      <span aria-disabled="true" className={className + "cursor-not-allowed border-transparent bg-[#2563EB] font-semibold text-white opacity-50 dark:bg-white dark:text-banner"}>
        Send to generator →
      </span>
    );
  }
  return (
    <Link href="/parlay" onClick={onSend} className={className + SEND_STYLE}>
      Send to generator →
    </Link>
  );
}

// While slip mode is on: a floating card (phone: just above the bottom tab bar; desktop: bottom of the viewport,
// centered, at most the page column wide) with the live summary, Exit and Send to generator - the same handlers as the inline buttons. It slides up and
// fades in on enter and back out on exit (no motion under prefers-reduced-motion). While it is up, <body>
// carries data-slip-bar so the page gets bottom padding (globals.css) and the last tiles clear it.
const BAR_EXIT_MS = 200;
export function ParlaySlipActionBar() {
  const { slipSize, targetedGames, slipMode, exitSlipMode, sendToGenerator, overCapBy, dismissOverCap } = useParlayPool();
  const [mounted, setMounted] = useState(false);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (slipMode) {
      setMounted(true);
      const id = requestAnimationFrame(() => setShown(true));
      return () => cancelAnimationFrame(id);
    }
    setShown(false);
    const id = setTimeout(() => setMounted(false), BAR_EXIT_MS);
    return () => clearTimeout(id);
  }, [slipMode]);
  useEffect(() => {
    if (!mounted) return;
    document.body.setAttribute("data-slip-bar", "");
    return () => document.body.removeAttribute("data-slip-bar");
  }, [mounted]);
  if (!mounted) return null;

  const games = targetedGames.length;
  return (
    <div
      role="toolbar"
      aria-label="Slip actions"
      className={
        "fixed inset-x-3 bottom-[calc(56px+env(safe-area-inset-bottom)+8px)] z-40 md:inset-x-6 md:bottom-4 md:mx-auto md:max-w-[1232px] flex flex-col gap-2 rounded-2xl border border-[#E3E8F0] bg-white p-3 shadow-[0_8px_28px_rgba(5,11,28,.18)] transition duration-200 ease-out motion-reduce:transition-none dark:border-border dark:bg-card " +
        (shown && slipMode ? "translate-y-0 opacity-100" : "translate-y-4 opacity-0 motion-reduce:translate-y-0")
      }
    >
      {overCapBy !== null && (
        <div role="alert" className="flex items-center justify-between gap-2 text-[13px] font-semibold text-[color:var(--bv-h1)]">
          <span>{MAX_POOL_PICKS_MESSAGE}</span>
          <button type="button" onClick={dismissOverCap} className="rounded-full px-2 py-1 text-xs font-medium">
            OK
          </button>
        </div>
      )}
      <div className="flex items-center gap-2">
        <span aria-live="polite" className="min-w-0 flex-1 text-[14px] font-semibold leading-tight text-[#0b1838] dark:text-card-foreground">
          {slipSize} pick{slipSize === 1 ? "" : "s"} · {games} game{games === 1 ? "" : "s"}
        </span>
        <button type="button" onClick={exitSlipMode} className={BANNER_BUTTON + BANNER_IDLE + " gap-1.5 !px-3"}>
          <span aria-hidden="true">✕</span>
          Exit
        </button>
        <SendToGenerator canSend={canSendSlip(slipSize, games)} onSend={sendToGenerator} className={BANNER_BUTTON} />
      </div>
    </div>
  );
}
