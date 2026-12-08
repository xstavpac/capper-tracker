"use client";

// "Send to FanDuel" under a built parlay on /parlay. A tap asks the server
// (POST /api/parlay/fanduel-link) to find each leg at FanDuel, then lists what
// it found - FanDuel's current price beside the pick's own, FanDuel's line
// beside the pick's on a leg sent at another line (marked "Worse line" when
// the sent one is harder to win and two or more legs are sent), and any leg that couldn't be sent with why -
// with a link that opens FanDuel's betslip holding the legs that were found.
// Nothing is fetched until the button is tapped, and
// only the legs' pick ids are sent. When two or more legs are on one game and
// the link doesn't hold all of them, that is said outright, per game.
//
// Any leg in the list (sent or not) can be removed from THIS slip with its X: the link, "Open FanDuel", the
// same-game notice and the worse-line banner are worked out again from the legs left, here in the browser - no
// new request, no new generation, and the stored pick is untouched. Each removed leg can be put back (Undo).
//
// The "Open FanDuel" tap also saves the legs that went into the link as a ticket in My Parlays (once per set of
// legs: a second tap on the same link saves nothing). The save never blocks or changes the FanDuel tab.
import { useEffect, useRef, useState } from "react";
import { LABEL, PILL_OUTLINE, PILL_PRIMARY } from "@/components/parlay/parlay-controls";
import {
  buildFanDuelBetslipUrl,
  fanDuelSelectionText,
  notSentDisplay,
  type FanDuelLegResult,
  type FanDuelLinkResponse,
  type FanDuelSentLine,
} from "@/lib/parlay/fanduel-link";
import { incompleteSameGameGroups } from "@/lib/parlay/same-game-display";
import { standardTicketInput, type TicketGame } from "@/lib/parlay/my-parlays";
import { fanDuelLinkRequest } from "@/lib/parlay/market-leg";
import { saveSentParlayAction } from "@/server/actions/my-parlays";
import { useMyParlays } from "@/components/parlay/my-parlays-context";
import { SaveFooter } from "@/components/parlay/exposure-tags";

// gameId / gameLabel are what group legs by game for the same-game notice; a
// leg without them is simply in no group.
// ticket: the game the leg is shown under, for the My Parlays save; a leg without it is left out of the ticket.
// odds: the leg's price; read only for a MARKET leg (pick id "market:..."), which has no pick row - it is sent with
// its game (`ticket`) and price as a marketLegs entry, the way a Hybrid leg names its event / market / outcome / point.
export type SendLeg = { pickId: string; betDetail: string; odds?: number; gameId?: string; gameLabel?: string; ticket?: TicketGame };

const SEND_TIMEOUT_MS = 35_000;

const formatOdds =(odds: number) => (odds > 0 ? "+" : "") + odds;

// "Over 6.5" / "Under 3.5"; a spread's line carries its sign ("+7.5").
const formatLine = (line: number, side: FanDuelSentLine["side"]) => (side ? side + " " + line : (line > 0 ? "+" : "") + line);

// "5.0 higher" / "0.5 lower": how far the sent number is from the pick's, so a moved line can't be mistaken for the pick's own.
export const formatLineDistance = (delta: number) => Math.abs(delta).toFixed(1) + (delta > 0 ? " higher" : " lower");

const isSent = (leg: FanDuelLegResult) => leg.status === "matched" || leg.status === "adjusted";

// What the panel shows once some legs are removed from this slip: the legs left (in the order asked for), and the
// betslip link for the sent ones among them. The server's own link while nothing is removed; otherwise rebuilt
// from each sent leg's ids, in the same format (buildFanDuelBetslipUrl). A sent leg without ids (a response from
// before they were returned) can't be rebuilt around: no link then, rather than one silently missing a leg.
export function remainingSlip(result: FanDuelLinkResponse, removed: ReadonlySet<string>): { legs: FanDuelLegResult[]; url: string | null } {
  const legs = result.legs.filter((l) => !removed.has(l.pickId));
  if (!result.legs.some((l) => removed.has(l.pickId))) return { legs, url: result.url };
  const sent = legs.filter(isSent);
  if (sent.some((l) => !l.selection)) return { legs, url: null };
  return { legs, url: buildFanDuelBetslipUrl(sent.map((l) => l.selection!)) };
}

// The leg's X: a 44px target on a phone, smaller beside the text on a wider screen.
function RemoveLeg({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <button
      type="button"
      onClick={onRemove}
      aria-label={"Remove " + label + " from this slip"}
      title="Remove from this slip"
      className="-my-1.5 -mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground transition hover:bg-[#0F1420]/[0.06] hover:text-foreground sm:h-8 sm:w-8 dark:hover:bg-white/10"
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="M4 4l8 8M12 4l-8 8" />
      </svg>
    </button>
  );
}

// A red flag when FanDuel's runner is not the pick's team. The server never sends such a leg; this makes one
// impossible to miss if it ever reached the panel.
function SideMismatch({ leg }: { leg: FanDuelLegResult }) {
  if (!leg.sideCheck || leg.sideCheck.ok) return null;
  return (
    <p role="alert" className="mt-0.5 text-xs font-semibold text-red-700 dark:text-red-300">
      <span className="mr-1.5 whitespace-nowrap rounded-full bg-red-100 px-1.5 py-0.5 dark:bg-red-500/15">Wrong side</span>
      FanDuel's selection is {leg.sideCheck.runner}, not {leg.sideCheck.pickTeam}
    </p>
  );
}

// The Worse line chip, its "harder to win" suffix and the banner are for a link carrying two or more legs. They
// count the legs actually sent, not the slip's: a 2-leg slip that sends one is a one-leg bet and gets none.
export const warnsWorseLine = (sentCount: number) => sentCount > 1;

export function LegLine({
  leg,
  betDetail,
  onRemove,
  warnWorse = true,
}: {
  leg: FanDuelLegResult;
  betDetail: string;
  onRemove: () => void;
  warnWorse?: boolean;
}) {
  const worse = leg.sentLine?.quality === "worse" && warnWorse;
  if (leg.status === "matched" || leg.status === "adjusted") {
    const moved = leg.fanDuelOdds !== null && leg.pickOdds !== null && leg.fanDuelOdds !== leg.pickOdds;
    const line = leg.sentLine;
    // FanDuel's own runner and market - what is going into the betslip - with the pick's label under it.
    const selection = leg.fanDuelSelection ? fanDuelSelectionText(leg.fanDuelSelection) : null;
    return (
      <li className="flex items-baseline justify-between gap-3 py-1.5">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-foreground [overflow-wrap:anywhere]">{selection ?? betDetail}</p>
          {selection && <p className="text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]">Your pick: {betDetail}</p>}
          <SideMismatch leg={leg} />
          {line && (
            <p className="mt-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">
              {worse && (
                <span className="mr-1.5 whitespace-nowrap rounded-full bg-red-100 px-1.5 py-0.5 font-semibold text-red-700 dark:bg-red-500/15 dark:text-red-300">
                  Worse line
                </span>
              )}
              {line.quality === "better" && (
                <span className="mr-1.5 whitespace-nowrap rounded-full bg-emerald-100 px-1.5 py-0.5 font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                  Better line
                </span>
              )}
              <span className="font-semibold">
                Sent as {formatLine(line.fanDuel, line.side)}, {formatLineDistance(line.delta)}
              </span>{" "}
              · pick {formatLine(line.pick, line.side)}
              {worse && <span className="text-red-700 dark:text-red-300"> · harder to win than your pick</span>}
              {line.quality === "better" && <span className="text-emerald-700 dark:text-emerald-300"> · easier to win than your pick</span>}
            </p>
          )}
          {leg.warning && <p className="mt-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">{leg.warning}</p>}
        </div>
        <div className="flex shrink-0 items-start gap-1">
          <p className="text-right text-[13px] font-semibold tabular-nums text-foreground">
            {leg.fanDuelOdds !== null && formatOdds(leg.fanDuelOdds)}
            {moved && <span className="ml-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">pick {formatOdds(leg.pickOdds!)}</span>}
          </p>
          <RemoveLeg label={betDetail} onRemove={onRemove} />
        </div>
      </li>
    );
  }
  const notSent = notSentDisplay(leg);
  return (
    <li className="flex items-start justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-muted-foreground [overflow-wrap:anywhere]">{betDetail}</p>
        <p className="text-xs font-medium text-muted-foreground">
          <span className="rounded-full bg-muted px-1.5 py-0.5 font-semibold">{notSent.label}</span> {notSent.reason}
        </p>
        <SideMismatch leg={leg} />
      </div>
      <RemoveLeg label={betDetail} onRemove={onRemove} />
    </li>
  );
}

// `keepWhenEmpty` shows the button, disabled, when there are no legs;
// otherwise nothing is shown for none. `onOpened` runs when the user opens
// FanDuel's betslip - the generator clears the slip then.
// `className` replaces the wrapper's top rule and padding (for a caller whose own box frames it).
export function SendToFanDuel({
  legs,
  keepWhenEmpty,
  onOpened,
  onSaved,
  ticketMode,
  className,
}: {
  legs: SendLeg[];
  keepWhenEmpty?: boolean;
  onOpened?: () => void;
  // After the tap's ticket is saved (My Parlays refreshes from it).
  onSaved?: () => void;
  // Set: the tap saves a ticket in My Parlays in this mode. Absent: nothing is saved.
  ticketMode?: "STANDARD" | "YOUR_PICKS";
  className?: string;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FanDuelLinkResponse | null>(null);
  // Legs taken out of this slip, in the order they were removed (Undo puts any one back).
  const [removed, setRemoved] = useState<string[]>([]);
  // The links already saved as a ticket (a second tap on the same link saves nothing).
  const savedLinks = useRef(new Set<string>());
  const my = useMyParlays();

  // An answer for different legs no longer describes this parlay.
  const legsKey = legs.map((l) => l.pickId).join(",");
  useEffect(() => {
    setResult(null);
    setError(null);
    setRemoved([]);
  }, [legsKey]);

  async function send() {
    setLoading(true);
    setError(null);
    // The server ends a send by 25 s (route maxDuration 30); this makes the button resolve even if that never
    // answers. The abort covers the body read too.
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), SEND_TIMEOUT_MS);
    try {
      const res = await fetch("/api/parlay/fanduel-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fanDuelLinkRequest(legs)),
        signal: ac.signal,
      });
      if (!res.ok) throw new Error("request failed");
      setResult((await res.json()) as FanDuelLinkResponse);
    } catch {
      setResult(null);
      setError(ac.signal.aborted ? "FanDuel took too long to answer - try again." : "Couldn't check FanDuel right now - try again.");
    } finally {
      clearTimeout(timer);
      setLoading(false);
    }
  }

  if (legs.length === 0 && !keepWhenEmpty) return null;
  const betDetailById = new Map(legs.map((l) => [l.pickId, l.betDetail]));
  const removedSet = new Set(removed);
  const remaining = result ? remainingSlip(result, removedSet) : null;
  const sent = remaining?.legs.filter(isSent) ?? [];
  const notSent = remaining?.legs.filter((l) => !isSent(l)) ?? [];
  const warnWorse = warnsWorseLine(sent.length);
  const worseLines = warnWorse ? sent.filter((l) => l.sentLine?.quality === "worse").length : 0;
  const brokenGroups = result ? incompleteSameGameGroups(legs.filter((l) => !removedSet.has(l.pickId)), new Set(sent.map((l) => l.pickId))) : [];
  const removedLegs = result ? removed.filter((id) => result.legs.some((l) => l.pickId === id)) : [];
  const allRemoved = remaining !== null && result!.legs.length > 0 && remaining.legs.length === 0;
  const remove = (pickId: string) => setRemoved((r) => (r.includes(pickId) ? r : [...r, pickId]));
  const undo = (pickId: string) => setRemoved((r) => r.filter((id) => id !== pickId));
  const open = () => {
    const url = remaining?.url;
    if (ticketMode && url && !savedLinks.current.has(url)) {
      const games = new Map(legs.flatMap((l) => (l.ticket ? [[l.pickId, l.ticket] as const] : [])));
      const input = standardTicketInput(ticketMode, sent, games);
      if (input) {
        savedLinks.current.add(url);
        void saveSentParlayAction(input).then((r) => {
          if (r.ok) {
            onSaved?.();
            void my.refresh();
          } else savedLinks.current.delete(url);
        }, () => savedLinks.current.delete(url));
      }
    }
    onOpened?.();
  };

  return (
    <div className={className ?? "border-t border-[#0F1420]/[0.08] py-3 dark:border-white/10"}>
      <button type="button" onClick={send} disabled={loading || legs.length === 0} className={PILL_OUTLINE}>
        {loading ? "Checking FanDuel…" : result ? "Check FanDuel again" : "Send to FanDuel"}
      </button>
      {ticketMode && <SaveFooter />}
      {error && <p className="mt-2 text-xs font-medium text-red-600 dark:text-red-400">{error}</p>}

      {result && (
        <div className="mt-2.5 rounded-[12px] border border-[#E6E8EF] bg-white px-3.5 py-2.5 dark:border-border dark:bg-card">
          {sent.length > 0 && (
            <>
              <p className={LABEL}>
                On FanDuel · {sent.length} of {remaining!.legs.length} leg{remaining!.legs.length === 1 ? "" : "s"}
              </p>
              <ul className="divide-y divide-[#0F1420]/[0.06] dark:divide-white/10">
                {sent.map((leg) => (
                  <LegLine
                    key={leg.pickId}
                    leg={leg}
                    betDetail={betDetailById.get(leg.pickId) ?? ""}
                    onRemove={() => remove(leg.pickId)}
                    warnWorse={warnWorse}
                  />
                ))}
              </ul>
            </>
          )}
          {notSent.length > 0 && (
            <>
              <p className={LABEL + (sent.length > 0 ? " mt-2" : "")}>{sent.length > 0 ? "Not sent" : "No legs could be sent"}</p>
              <ul className="divide-y divide-[#0F1420]/[0.06] dark:divide-white/10">
                {notSent.map((leg) => (
                  <LegLine key={leg.pickId} leg={leg} betDetail={betDetailById.get(leg.pickId) ?? ""} onRemove={() => remove(leg.pickId)} />
                ))}
              </ul>
            </>
          )}
          {removedLegs.length > 0 && (
            <div className="mt-2">
              <p className={LABEL}>Removed from this slip · {removedLegs.length}</p>
              <ul className="divide-y divide-[#0F1420]/[0.06] dark:divide-white/10">
                {removedLegs.map((id) => (
                  <li key={id} className="flex items-center justify-between gap-3 py-0.5">
                    <p className="min-w-0 text-[13px] font-medium text-muted-foreground line-through [overflow-wrap:anywhere]">{betDetailById.get(id) ?? ""}</p>
                    <button
                      type="button"
                      onClick={() => undo(id)}
                      aria-label={"Undo removing " + (betDetailById.get(id) ?? "this leg")}
                      className="inline-flex h-11 shrink-0 items-center rounded-full px-3 text-xs font-semibold text-foreground underline-offset-2 hover:underline sm:h-8"
                    >
                      Undo
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {brokenGroups.length > 0 && (
            <div role="alert" className="mt-2 rounded-[10px] border border-amber-300 bg-amber-50/60 px-3 py-2 dark:border-amber-800 dark:bg-amber-500/10">
              <p className="text-xs font-semibold text-foreground">Same-game legs not fully sent</p>
              <ul className="mt-0.5 text-xs font-medium text-muted-foreground">
                {brokenGroups.map((g) => (
                  <li key={g.gameId}>
                    {g.gameLabel || "One game"}: {g.sent} of {g.total} legs {g.sent === 1 ? "is" : "are"} in the FanDuel link.
                  </li>
                ))}
              </ul>
            </div>
          )}
          {worseLines > 0 && (
            <p role="alert" className="mt-2 rounded-[10px] border border-red-300 bg-red-50/60 px-3 py-2 text-xs font-semibold text-red-700 dark:border-red-800 dark:bg-red-500/10 dark:text-red-300">
              {worseLines} leg{worseLines === 1 ? " is" : "s are"} going at a line that is harder to win than your pick.
            </p>
          )}
          {allRemoved ? (
            <>
              <button type="button" disabled className={PILL_PRIMARY + " mt-2.5 cursor-not-allowed opacity-45"}>
                Open FanDuel
              </button>
              <p className="mt-1.5 text-xs font-medium text-muted-foreground">Every leg is removed — undo one to open FanDuel.</p>
            </>
          ) : (
            remaining!.url && (
              <a href={remaining!.url} target="_blank" rel="noopener noreferrer" onClick={open} className={PILL_PRIMARY + " mt-2.5"}>
                Open FanDuel
              </a>
            )
          )}
          <p className="mt-2 text-xs font-medium text-muted-foreground">Review your betslip on FanDuel before placing.</p>
        </div>
      )}
    </div>
  );
}
