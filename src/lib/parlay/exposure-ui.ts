// What My Parlays' tags, notice, header and the generator's summary say (the words), from exposure.ts's numbers.
// Pure, client-safe. Information only: nothing here filters or reorders a leg. The badges' colors live in
// components/parlay/exposure-tags.tsx (BADGE_TONE).
import { betKeyOfBet, boardBet, computeExposure, exposureKeyOf, isHeavy, labelList, sideOfBet, ticketList, type BoardBet, type Exposure, type ExposureBet, type LegTags } from "@/lib/parlay/exposure";
import { hybridTicketLeg, type HybridMarket, type LegStatus, type Ticket, type TicketState } from "@/lib/parlay/my-parlays";
import type { LegLogoPick } from "@/lib/parlay/leg-logos";
import { easternDefaultDayKey } from "@/lib/dates";
import { combineOdds, formatAmericanOdds } from "@/lib/parlay/combine-odds";
import { MAX_USAGE_COUNT, MAX_USAGE_ENTRIES, MAX_USAGE_KEY_LENGTH, parseTodayUsage, type TodayUsage } from "@/lib/parlay/selection";

// One badge each, in this order on a tile: the side count, Hedged, Partial coverage, Heavy on one side; New last.
export type TagKind = "SIDE" | "HEDGED" | "PARTIAL" | "ONE_SIDE" | "NEW";
// `hedge`: a Hedged / Partial coverage badge's target in My Parlays (the game's Hedges entry; the parlays it counts).
export type TagView = { kind: TagKind; text: string; title: string; hedge?: { gameId: string; ticketIds: string[] } };

const parlays = (n: number) => `${n} parlay${n === 1 ? "" : "s"}`;

// The legend's lines (and each badge's tooltip): the exact words, one per badge.
export const BADGE_LEGEND: Record<TagKind, string> = {
  SIDE: "Other parlays with a bet on this side, in any market",
  HEDGED: "The opposite side of this game is in other parlays, offsetting this leg",
  PARTIAL: "Other parlays cover some of the ways this leg loses, not all of them",
  ONE_SIDE: "Two bets on the same side of this game in this parlay (e.g., Cubs ML and Cubs −1.5), so they win or lose together",
  NEW: "You haven't used this pick yet",
};
// The sample badge each legend row shows.
export const LEGEND_SAMPLE: Record<TagKind, string> = { SIDE: "Pistons 4/9", HEDGED: "Hedged 3/9", PARTIAL: "Partial coverage 1/9", ONE_SIDE: "Heavy on one side", NEW: "New" };
export const LEGEND_ORDER: readonly TagKind[] = ["SIDE", "HEDGED", "PARTIAL", "ONE_SIDE", "NEW"];

// openTickets: how many parlays are open. With none, nothing compares against other parlays (not even "New"); Heavy on
// one side (`oneSide`: this parlay's own legs, sameSideInParlay) still shows. A count badge never reads 0: n and N
// (tags.others, the user's OTHER open parlays) are both at least 1.
export function tagViews(tags: LegTags, openTickets: number, oneSide = false): TagView[] {
  const out: TagView[] = [];
  const N = tags.others;
  if (openTickets > 0 && N > 0) {
    const s = tags.side;
    if (s && s.count > 0) out.push({ kind: "SIDE", text: `${s.short} ${s.count}/${N}`, title: `${s.name}: on ${ticketList(s.ticketNumbers)} — ${s.count} of your ${parlays(N)}, in any market` });
    // The lines and what each pair does are in My Parlays' Hedges section: the badge opens it.
    if (tags.hedgedOn > 0 && tags.hedgeGameId) {
      out.push({ kind: "HEDGED", text: `Hedged ${tags.hedgedOn}/${N}`, title: `${BADGE_LEGEND.HEDGED} (${tags.hedgedOn} of ${N}) — tap for the details in My Parlays`, hedge: { gameId: tags.hedgeGameId, ticketIds: [...tags.hedgeTicketIds] } });
    }
    if (tags.partialOn > 0 && tags.hedgeGameId) {
      out.push({ kind: "PARTIAL", text: `Partial coverage ${tags.partialOn}/${N}`, title: `${BADGE_LEGEND.PARTIAL} (${tags.partialOn} of ${N}) — tap for the details in My Parlays`, hedge: { gameId: tags.hedgeGameId, ticketIds: [...tags.partialTicketIds] } });
    }
  }
  if (oneSide) out.push({ kind: "ONE_SIDE", text: "Heavy on one side", title: BADGE_LEGEND.ONE_SIDE });
  if (openTickets > 0 && tags.isNew) out.push({ kind: "NEW", text: "New", title: "On none of your open parlays" });
  return out;
}

// A Swap row in the Hedge or Partial coverage tab: the tab already says how the row relates to the leg, so the badge
// of the other kind (about the user's other parlays) is left off - a Hedge-tab row never says "Partial coverage".
export function viewsForTab(views: TagView[], tab?: "HEDGED" | "PARTIAL"): TagView[] {
  return tab ? views.filter((v) => (v.kind !== "HEDGED" && v.kind !== "PARTIAL") || v.kind === tab) : views;
}

// ---------------------------------------------------------------------------
// Today's parlays: what the generator's Parlay Summary counts. Every parlay sent on the current betting
// day (ET, rolling over at 4 AM like /picks' default day) plus every parlay still open from an earlier day - so a
// parlay that already lost keeps counting for the rest of the day, and the leverage it carried never drops out.
// Worked out from the tickets the page already holds (open and settled ones, settled kept 24 h): no extra read.
// ---------------------------------------------------------------------------
export const TODAY_ROLLOVER_HOUR = 4;

export function todaysTickets(tickets: readonly Ticket[], open: readonly Ticket[], now: Date): Ticket[] {
  const day = easternDefaultDayKey(now, TODAY_ROLLOVER_HOUR);
  const openIds = new Set(open.map((t) => t.id));
  return tickets.filter((t) => openIds.has(t.id) || easternDefaultDayKey(new Date(t.sentAt), TODAY_ROLLOVER_HOUR) === day);
}

export type TodayParlays = {
  // computeExposure over today's parlays: its openTickets is today's count, every count in it is of today's parlays.
  exposure: Exposure;
  total: number;
  open: number;
};

export function todayParlays(tickets: readonly Ticket[], open: readonly Ticket[], now: Date): TodayParlays {
  const today = todaysTickets(tickets, open, now);
  const openIds = new Set(open.map((t) => t.id));
  return { exposure: computeExposure(today), total: today.length, open: today.filter((t) => openIds.has(t.id)).length };
}

export const EMPTY_TODAY: TodayParlays = { exposure: computeExposure([]), total: 0, open: 0 };

// The Parlay Generator's memory of today (selection.ts TodayUsage): each leg's count of today's parlays, by the
// same line-agnostic key the Parlay Summary counts by (perKeyCounts). Only sent parlays are tickets, so only a
// parlay sent to FanDuel moves it. Bounded the way the server reads it (parseTodayUsage): the legs on the most
// parlays first, MAX_USAGE_ENTRIES of them, each count at most MAX_USAGE_COUNT - so the browser and the server
// build on the same map.
export function todayUsageOf(today: TodayParlays): TodayUsage {
  const out: Record<string, number> = {};
  let n = 0;
  for (const k of today.exposure.ranked) {
    if (n >= MAX_USAGE_ENTRIES) break;
    if (k.count < 1 || k.key.length === 0 || k.key.length > MAX_USAGE_KEY_LENGTH) continue;
    out[k.key] = Math.min(MAX_USAGE_COUNT, k.count);
    n++;
  }
  return parseTodayUsage(out);
}

// ---------------------------------------------------------------------------
// The Parlay Summary on the generator: three tiles (Parlays today, Still open, Eligible picks used), the three most
// used legs as chips, and Expand into a bar per leg on 2+ of today's parlays. Every count is of today's parlays and
// uses the one counting rule (perKeyCounts: line-agnostic keys), ordered by `ranked`.
// ---------------------------------------------------------------------------
// Shown with at least this many of today's parlays.
export const SUMMARY_MIN_PARLAYS = 1;
// Chips under "Most used today", and bars shown before "Show all".
export const MOST_USED_SHOWN = 3;
export const BAR_ROWS_SHOWN = 10;

// Which logo(s) a leg's chip shows - the leg tiles' own rule (leg-logos.ts): a team's side, both teams for a total.
export function logoPickOf(b: ExposureBet): LegLogoPick {
  const base = { leagueName: b.leagueName, homeTeam: b.homeTeam, awayTeam: b.awayTeam };
  const side = sideOfBet(b);
  if (side?.kind === "TOTAL" || (!side && b.betType === "TOTAL")) return { ...base, teamGroup: "TOTALS" };
  if (side?.kind === "TEAM") return { ...base, teamGroup: side.name === b.homeTeam ? "HOME" : side.name === b.awayTeam ? "AWAY" : "OTHER" };
  return { ...base, teamGroup: "OTHER" };
}

export type UsedLeg = { key: string; label: string; count: number; of: number; heavy: boolean; logo: LegLogoPick };

// Every leg on 2+ of today's parlays, most parlays first: the bars. The first MOST_USED_SHOWN are the chips.
// `alsoKeys`: legs to keep though on only one parlay (the pre-send notice's marked legs).
export function usedLegs(today: TodayParlays, alsoKeys?: ReadonlySet<string>): UsedLeg[] {
  const N = today.total;
  const betOf = new Map<string, ExposureBet>();
  for (const e of today.exposure.entries) if (!betOf.has(e.key)) betOf.set(e.key, e.bet);
  return today.exposure.ranked
    .filter((k) => k.count >= 2 || alsoKeys?.has(k.key))
    .map((k) => ({ key: k.key, label: k.label, count: k.count, of: N, heavy: isHeavy(k.count, N), logo: logoPickOf(betOf.get(k.key)!) }));
}

// "X/Y Eligible picks used": Y = distinct legs (exposure keys) among the eligible picks (generator.ts eligiblePicks:
// today's picks that clear the card's current settings); X = how many of those are on at least one of today's
// parlays. Counted by leg, so two cappers' copies of one bet are one. null when the card holds no eligible list.
export function eligibleUse(today: TodayParlays, eligible: readonly BoardBet[] | null): { used: number; eligible: number } | null {
  if (!eligible) return null;
  const keys = new Set(eligible.map((p) => exposureKeyOf(betKeyOfBet(boardBet(p)))));
  let used = 0;
  for (const k of keys) if (today.exposure.perKeyCounts[k]) used++;
  return { used, eligible: keys.size };
}

// The bars' colour: green to yellow to red, redder the more of today's parlays a leg is on. 2 parlays is 0, all of
// them is 1 (with 2 parlays, a leg on both is 1).
export function heatRatio(count: number, of: number): number {
  if (of <= 2) return count >= of ? 1 : 0;
  return Math.max(0, Math.min(1, (count - 2) / (of - 2)));
}

type Rgb = readonly [number, number, number];
const LIGHT: Rgb = [0xbb, 0xf7, 0xd0];
const GREEN: Rgb = [0x22, 0xc5, 0x5e];
const YELLOW: Rgb = [0xfa, 0xcc, 0x15];
const RED: Rgb = [0xdc, 0x26, 0x26];
const hex = (c: readonly number[]) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const mix = (a: Rgb, b: Rgb, p: number) => hex(a.map((v, i) => v + (b[i] - v) * p));

// The bar's fill: light green at its start, green for most of a light leg's length, then yellow and red as it gets
// heavier - the bar's end is green (2 parlays) through yellow to red (all of them).
export function heatFill(count: number, of: number): string {
  const r = heatRatio(count, of);
  const end = r < 0.5 ? mix(GREEN, YELLOW, r * 2) : mix(YELLOW, RED, r * 2 - 1);
  const stops = [`${hex(LIGHT)} 0%`, `${hex(GREEN)} ${Math.round(100 - 85 * r)}%`];
  if (r > 0.4) stops.push(`${hex(YELLOW)} ${Math.round(100 - 45 * r)}%`);
  stops.push(`${end} 100%`);
  return `linear-gradient(90deg, ${stops.join(", ")})`;
}

// The notice over a parlay about to be sent: when sending it would put one or more legs on MORE than half of the
// parlays (counting this one), each already on at least one. `exposure`: today's parlays (todayParlays), the counts
// the Parlay Summary shows. Counted, never one leg named: "If you send this, 5 legs would be on 4 of 5 parlays."
// A card leg at another line of a leg already on a parlay (Western Carolina +1 against +1.5) is that leg (the one
// counting rule). `legs`: each leg's key and the parlays it would be on, most first - what a tap marks.
export type HeavyIfSent = { text: string; of: number; legs: { key: string; after: number }[] };

export function heavyIfSent(exposure: Exposure, legs: readonly { bet: ExposureBet; label: string }[]): HeavyIfSent | null {
  const of = exposure.openTickets + 1;
  const out: { key: string; after: number }[] = [];
  const seen = new Set<string>();
  for (const l of legs) {
    const key = exposureKeyOf(betKeyOfBet(l.bet));
    if (seen.has(key)) continue;
    seen.add(key);
    const now = exposure.perKeyCounts[key]?.count ?? 0;
    if (now === 0) continue;
    if ((now + 1) * 2 > of) out.push({ key, after: now + 1 });
  }
  if (out.length === 0) return null;
  out.sort((x, y) => y.after - x.after);
  const n = out.length;
  const who = n === 1 ? "1 leg" : `${n} legs`;
  const top = out[0].after;
  const text = out.every((l) => l.after === top)
    ? `If you send this, ${who} would be on ${top} of ${of} parlays.`
    : `If you send this, ${who} would be on more than half of ${of} parlays, up to ${top} of ${of}.`;
  return { text, of, legs: out };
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
