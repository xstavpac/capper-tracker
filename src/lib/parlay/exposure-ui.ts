// What My Parlays' tags, notice and header say (the words and colors), from exposure.ts's numbers. Pure, client-safe.
// Information only: nothing here filters or reorders a leg.
import { betKeyOfBet, exposureKeyOf, type Exposure, type ExposureBet, type LegTags } from "@/lib/parlay/exposure";
import { hybridTicketLeg, type HybridMarket, type LegStatus, type TicketState } from "@/lib/parlay/my-parlays";
import { combineOdds, formatAmericanOdds } from "@/lib/parlay/combine-odds";

export type TagTone = "grey" | "amber" | "orange" | "blue" | "purple" | "green";
export type TagView = { kind: "COUNT" | "HEDGE" | "STACKED" | "NEW"; text: string; title: string; tone: TagTone };

// ×N: on N open tickets. Grey 1-2, amber 3, orange 4+.
export const countTone = (n: number): TagTone => (n >= 4 ? "orange" : n === 3 ? "amber" : "grey");

// openTickets: how many tickets are open. With none, nothing is tagged (not even "New").
export function tagViews(tags: LegTags, openTickets: number): TagView[] {
  if (openTickets === 0) return [];
  const out: TagView[] = [];
  if (tags.count > 0) {
    const list = tags.ticketNumbers.map((n) => "#" + n).join(", ");
    out.push({ kind: "COUNT", text: "×" + tags.count, title: `On ${tags.count} of your ${openTickets} open ticket${openTickets === 1 ? "" : "s"} (${list})`, tone: countTone(tags.count) });
  }
  for (const h of tags.hedges) {
    const text = `↔ #${h.number} ${h.label}` + (h.middle ? ` · ${h.middle}` : "");
    out.push({ kind: "HEDGE", text, title: `Opposite side of ticket #${h.number}'s ${h.label}` + (h.middle ? ` — ${h.middle}` : ""), tone: "blue" });
  }
  if (tags.stacked) out.push({ kind: "STACKED", text: "Stacked", title: "The same bet is on an open ticket at another line", tone: "purple" });
  if (tags.isNew) out.push({ kind: "NEW", text: "New", title: "On none of your open tickets", tone: "green" });
  return out;
}

// The notice over a parlay about to be sent: only when sending it would put a leg on MORE than half the open tickets
// (counting this one), and that leg is already on at least one. The leg that would be on the most is named.
export function heavyIfSent(exposure: Exposure, legs: readonly { bet: ExposureBet; label: string }[]): string | null {
  const after = exposure.openTickets + 1;
  let best: { label: string; count: number } | null = null;
  const seen = new Set<string>();
  for (const l of legs) {
    const key = exposureKeyOf(betKeyOfBet(l.bet));
    if (seen.has(key)) continue;
    seen.add(key);
    const now = exposure.perKeyCounts[key]?.count ?? 0;
    if (now === 0) continue;
    const count = now + 1;
    if (count * 2 > after && (!best || count > best.count)) best = { label: l.label, count };
  }
  return best ? `If you send this, ${best.label} would be on ${best.count} of ${after} tickets.` : null;
}

// The header's "Heavy on <leg>": a leg on more than half of the open tickets (and on 2+). The one on the most.
export function heavyOn(exposure: Exposure): string | null {
  const r = exposure.biggestRisk;
  return r && r.count >= 2 && r.count * 2 > exposure.openTickets ? r.label : null;
}

export const saveFooterText = (nextNumber: number) => `Sending saves this as ticket #${nextNumber} in My Parlays.`;

// A Hybrid leg (HybridLeg's fields read here) as the bet its ticket leg would store - the same identity a saved
// Hybrid leg gets (my-parlays.ts hybridTicketLeg), so its tags match what sending it would save.
export function hybridBet(l: { eventId: string; sport: string; homeTeam: string; awayTeam: string; commenceTime: string; marketKey: HybridMarket; outcomeName: string; point: number | null; price: number }): ExposureBet {
  const t = hybridTicketLeg({ kind: "HYBRID", eventId: l.eventId, leagueName: l.sport, homeTeam: l.homeTeam, awayTeam: l.awayTeam, gameTime: l.commenceTime, marketKey: l.marketKey, outcomeName: l.outcomeName, point: l.point, odds: l.price });
  return { eventId: t.eventId, leagueName: t.leagueName, homeTeam: t.homeTeam, awayTeam: t.awayTeam, gameTime: t.gameTime, betType: t.betType, period: t.period, betDetail: t.betDetail, line: t.line };
}

// A ticket's estimated price: its legs' saved prices combined (combine-odds.ts). null when one can't be read.
export function ticketPriceText(legs: readonly { odds: number }[]): string | null {
  const c = combineOdds(legs.map((l) => ({ odds: l.odds })));
  return c.status === "AVAILABLE" ? formatAmericanOdds(c.american) : null;
}

export const LEG_STATUS_TEXT: Record<LegStatus, string> = { PENDING: "Pending", WIN: "Won", LOSS: "Lost", PUSH: "Push", CANCELLED: "Void", NOT_GRADED: "Not graded yet" };

// A ticket's state in words: "Open", "Won", "Lost", "Push", or "Settled · some legs not graded".
export function ticketStateText(s: TicketState): string {
  if (s.result === "WIN") return "Won";
  if (s.result === "LOSS") return "Lost";
  if (s.result === "PUSH" || s.result === "CANCELLED") return "Push";
  return s.settled ? "Settled · some legs not graded" : "Open";
}

// ---------------------------------------------------------------------------
// The panel's hero: tiles and the slot bar.
// ---------------------------------------------------------------------------
// "Heavy overlap" under Unique legs: fewer than 60% of the leg slots are distinct bets.
export const HEAVY_OVERLAP_RATIO = 0.6;
export const heavyOverlap = (e: Pick<Exposure, "uniqueLegs" | "totalLegs">) => e.totalLegs > 0 && e.uniqueLegs / e.totalLegs < HEAVY_OVERLAP_RATIO;

// "Bears ML — loses → 5 of 6 tickets die".
export function biggestRiskText(e: Exposure): string | null {
  const r = e.biggestRisk;
  return r ? `${r.label} — loses → ${r.count} of ${r.of} ticket${r.of === 1 ? "" : "s"} die${r.count === 1 ? "s" : ""}` : null;
}

// Where the leg slots go: each leg on 2+ tickets (the top MAX_BAR_LEGS, most tickets first) its own segment, sized by
// its tickets; the rest one grey segment ("7 legs on 1 ticket each", or "9 other leg slots" when some of them are on
// more than one).
export const MAX_BAR_LEGS = 5;
export type SlotSegment = { key: string | null; label: string; slots: number };

export function slotSegments(e: Exposure): SlotSegment[] {
  const keys = Object.values(e.perKeyCounts).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const top = keys.filter((k) => k.count >= 2).slice(0, MAX_BAR_LEGS);
  const topKeys = new Set(top.map((k) => k.key));
  const rest = keys.filter((k) => !topKeys.has(k.key));
  const out: SlotSegment[] = top.map((k) => ({ key: k.key, label: `${k.label} · ${k.count}`, slots: k.count }));
  const restSlots = rest.reduce((s, k) => s + k.count, 0);
  if (restSlots > 0) {
    const allSingles = rest.every((k) => k.count === 1);
    out.push({ key: null, label: allSingles ? `${rest.length} leg${rest.length === 1 ? "" : "s"} on 1 ticket each` : `${restSlots} other leg slots`, slots: restSlots });
  }
  return out;
}
