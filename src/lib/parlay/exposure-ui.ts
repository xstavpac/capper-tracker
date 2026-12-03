// What My Parlays' tags, notice and header say (the words and colors), from exposure.ts's numbers. Pure, client-safe.
// Information only: nothing here filters or reorders a leg.
import { betKeyOfBet, exposureKeyOf, labelList, type Exposure, type ExposureBet, type LegTags } from "@/lib/parlay/exposure";
import { hybridTicketLeg, type HybridMarket, type LegStatus, type TicketState } from "@/lib/parlay/my-parlays";
import { combineOdds, formatAmericanOdds } from "@/lib/parlay/combine-odds";

export type TagTone = "grey" | "amber" | "orange" | "blue" | "purple" | "green" | "muted";
// `hedge`: the HEDGE chip's target in My Parlays (the game's Hedges entry; the parlays on the other side).
export type TagView = { kind: "COUNT" | "HEDGE" | "STACKED" | "NEW"; text: string; title: string; tone: TagTone; hedge?: { gameId: string; ticketIds: string[] } };

// ×N: on N open tickets. Grey 1-2, amber 3, orange 4+.
export const countTone = (n: number): TagTone => (n >= 4 ? "orange" : n === 3 ? "amber" : "grey");

// openTickets: how many tickets are open. With none, nothing is tagged (not even "New").
export function tagViews(tags: LegTags, openTickets: number): TagView[] {
  if (openTickets === 0) return [];
  const out: TagView[] = [];
  if (tags.count > 0) {
    const list = tags.ticketNumbers.map((n) => "#" + n).join(", ");
    out.push({ kind: "COUNT", text: "×" + tags.count, title: `On parlay${tags.count === 1 ? "" : "s"} ${list} (${tags.count} of your ${openTickets} open)`, tone: countTone(tags.count) });
  }
  // One small chip however many opposing bets: the lines and what they do are in My Parlays' Hedges section.
  if (tags.hedgedOn > 0 && tags.hedgeGameId) {
    const n = tags.hedgedOn;
    out.push({
      kind: "HEDGE",
      text: `↔ Hedged on ${n}`,
      title: `The other side of this game is on ${n} open parlay${n === 1 ? "" : "s"} — tap for the details in My Parlays`,
      tone: "muted",
      hedge: { gameId: tags.hedgeGameId, ticketIds: [...tags.hedgeTicketIds] },
    });
  }
  if (tags.stacked) out.push({ kind: "STACKED", text: "Stacked", title: "The same bet is on an open parlay at another line", tone: "purple" });
  if (tags.isNew) out.push({ kind: "NEW", text: "New", title: "On none of your open parlays", tone: "green" });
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
  return best ? `If you send this, ${best.label} would be on ${best.count} of ${after} parlays.` : null;
}

// The header's "Heavy on <leg>": a leg on more than half of the open tickets (and on 2+). The one on the most; a tie
// on the most is "3 legs", never one picked from it.
export function heavyOn(exposure: Exposure): string | null {
  const r = exposure.biggestRisk;
  if (!r || r.count < 2 || r.count * 2 <= exposure.openTickets) return null;
  return r.kind === "TIE" ? `${r.legs.length} legs` : r.label;
}

export const saveFooterText = (nextNumber: number) => `Sending saves this as parlay #${nextNumber} in My Parlays.`;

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

// The Most riding on tile. One leg: its name, "5 of 6 parlays would lose". A tie: "6 legs tied", "each on 2 of 3
// parlays", and every tied leg (`tied`, for the tooltip and the summary line). `title`: the full text for a tooltip.
export type MostRidingOn = { name: string; title: string; sub: string; tied: string[] };

export function mostRidingOn(e: Exposure): MostRidingOn | null {
  const r = e.biggestRisk;
  if (!r) return null;
  const parlays = (n: number) => `${n} parlay${n === 1 ? "" : "s"}`;
  if (r.kind === "TIE") {
    const tied = r.legs.map((l) => l.label);
    return { name: `${tied.length} legs tied`, title: labelList(tied), sub: `each on ${r.count} of ${parlays(r.of)}`, tied };
  }
  return { name: r.label, title: r.label, sub: `${r.count} of ${parlays(r.of)} would lose`, tied: [] };
}

// Where the leg slots go: each leg on 2+ tickets its own segment - the top MAX_BAR_LEGS in `ranked` order, and always
// every leg tied for the most (so Most riding on is always in the bar) - sized by its leg slots; the rest one grey
// segment ("7 legs on 1 parlay each", or "9 other leg slots" when some of them are on more than one). The slots sum
// to totalLegs.
export const MAX_BAR_LEGS = 5;
export type SlotSegment = { key: string | null; label: string; slots: number };

export function slotSegments(e: Exposure): SlotSegment[] {
  const most = e.ranked[0]?.count ?? 0;
  const top = e.ranked.filter((k, i) => k.count >= 2 && (i < MAX_BAR_LEGS || k.count === most));
  const topKeys = new Set(top.map((k) => k.key));
  const rest = e.ranked.filter((k) => !topKeys.has(k.key));
  const out: SlotSegment[] = top.map((k) => ({ key: k.key, label: `${k.label} · ${k.count}`, slots: k.legs }));
  const restSlots = rest.reduce((s, k) => s + k.legs, 0);
  if (restSlots > 0) {
    const allSingles = rest.every((k) => k.legs === 1);
    out.push({ key: null, label: allSingles ? `${rest.length} leg${rest.length === 1 ? "" : "s"} on 1 parlay each` : `${restSlots} other leg slots`, slots: restSlots });
  }
  return out;
}
