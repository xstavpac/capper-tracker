// What My Parlays' tags, notice, header and the generator's summary say (the words), from exposure.ts's numbers.
// Pure, client-safe. Information only: nothing here filters or reorders a leg. The badges' colors live in
// components/parlay/exposure-tags.tsx (BADGE_TONE).
import { betKeyOfBet, computeExposure, exposureKeyOf, isHeavy, isWatch, labelList, legTags, ticketLegBet, ticketList, type Exposure, type ExposureBet, type LegTags } from "@/lib/parlay/exposure";
import { hybridTicketLeg, legStatusOf, type HybridMarket, type LegStatus, type StatusSource, type Ticket, type TicketState } from "@/lib/parlay/my-parlays";
import { easternDefaultDayKey } from "@/lib/dates";
import { combineOdds, formatAmericanOdds } from "@/lib/parlay/combine-odds";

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
// Today's parlays: what the generator's summary and its bar chart count. Every parlay sent on the current betting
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

// A leg's result across today's parlays: WIN / LOSS / PUSH once every leg with its key agrees on one; null while
// any is pending or not graded, or two lines of it went different ways.
export type KeyResult = "WIN" | "LOSS" | "PUSH";

export type TodayParlays = {
  // computeExposure over today's parlays: its openTickets is today's count, every count in it is of today's parlays.
  exposure: Exposure;
  total: number;
  open: number;
  results: Record<string, KeyResult | null>;
};

export function todayParlays(tickets: readonly Ticket[], open: readonly Ticket[], src: StatusSource, now: Date): TodayParlays {
  const today = todaysTickets(tickets, open, now);
  const openIds = new Set(open.map((t) => t.id));
  const seen: Record<string, LegStatus | "MIXED"> = {};
  for (const t of today) {
    for (const l of t.legs) {
      const key = exposureKeyOf(betKeyOfBet(ticketLegBet(l)));
      const raw = legStatusOf(l, src);
      const s: LegStatus = raw === "CANCELLED" ? "PUSH" : raw;
      seen[key] = seen[key] === undefined || seen[key] === s ? s : "MIXED";
    }
  }
  const results: Record<string, KeyResult | null> = {};
  for (const [key, s] of Object.entries(seen)) results[key] = s === "WIN" || s === "LOSS" || s === "PUSH" ? s : null;
  return { exposure: computeExposure(today), total: today.length, open: today.filter((t) => openIds.has(t.id)).length, results };
}

export const EMPTY_TODAY: TodayParlays = { exposure: computeExposure([]), total: 0, open: 0, results: {} };

// ---------------------------------------------------------------------------
// The generator's summary paragraph, over the legs list. Rule-written (no AI). Every count is of today's parlays and
// uses the one counting rule (perKeyCounts: line-agnostic keys) and its thresholds: Heavy = on more than half of
// them, Watch = 40% to half (both 2+ parlays). Every heavy leg is named, never only the top one. The hedge sentence
// is about the card's legs against the OPEN parlays (a settled parlay can't hedge anything any more).
// ---------------------------------------------------------------------------
// Shown only with this many of today's parlays or more.
export const SUMMARY_MIN_PARLAYS = 2;

export type SummaryPart = { text: string; bold?: true };
export type SummarySentence = SummaryPart[];

const t = (text: string): SummaryPart => ({ text });
const b = (text: string): SummaryPart => ({ text, bold: true });
const legsWord = (n: number) => `${n} leg${n === 1 ? "" : "s"}`;

// "A", "A and B", "A, B and C" as summary parts, each name bold.
function boldList(names: readonly string[]): SummaryPart[] {
  const out: SummaryPart[] = [];
  names.forEach((n, i) => {
    if (i > 0) out.push(t(i === names.length - 1 ? " and " : ", "));
    out.push(b(n));
  });
  return out;
}

// `legs`: the parlay on the card (its bets and names, as shown). `open`: the open parlays' exposure (the hedge
// sentence). null under SUMMARY_MIN_PARLAYS of today's parlays.
export function parlaySummary(today: TodayParlays, open: Exposure, legs: readonly { bet: ExposureBet; label: string }[]): SummarySentence[] | null {
  const N = today.total;
  if (N < SUMMARY_MIN_PARLAYS) return null;
  const still = today.open === N ? [t(" today, all still open.")] : today.open === 0 ? [t(" today, none still open.")] : [t(" today, "), b(String(today.open)), t(" still open.")];
  const out: SummarySentence[] = [[t("You have "), b(parlays(N)), ...still]];

  // 2. Every heavy leg, most parlays first (`ranked`), then how many more are worth watching.
  const ranked = today.exposure.ranked;
  const heavy = ranked.filter((k) => isHeavy(k.count, N));
  const watch = ranked.filter((k) => isWatch(k.count, N));
  if (heavy.length > 0) out.push([t("Heavy on "), ...boldList(heavy.map((k) => `${k.label} (${k.count} of ${N})`)), t(".")]);
  if (watch.length > 0) out.push(heavy.length > 0 ? [b(`${watch.length} more`), t(" to watch.")] : [b(legsWord(watch.length)), t(" to watch.")]);

  // 3. The card's legs with a Hedged badge, and with a Partial coverage badge (the badges' own counts: open parlays).
  const tagged = legs.map((l) => ({ l, tags: legTags(open, l.bet), side: legTags(today.exposure, l.bet).side }));
  const H = tagged.filter((x) => x.tags.hedgedOn > 0).length;
  const P = tagged.filter((x) => x.tags.partialOn > 0).length;
  if (H > 0 && P > 0) out.push([b(legsWord(H)), t(` ${H === 1 ? "is" : "are"} hedged and `), b(String(P)), t(` ${P === 1 ? "has" : "have"} partial coverage.`)]);
  else if (H > 0) out.push([b(legsWord(H)), t(` ${H === 1 ? "is" : "are"} hedged.`)]);
  else if (P > 0) out.push([b(legsWord(P)), t(` ${P === 1 ? "has" : "have"} partial coverage.`)]);

  // 4. Every card leg on a side (a team in any market, or one total's Over / Under) that is Heavy or Watch across
  // today's parlays, with no hedge of either kind: the heaviest first.
  const bare = tagged
    .filter((x) => x.side && x.side.kind !== "PROP" && (isHeavy(x.side.count, N) || isWatch(x.side.count, N)) && x.tags.hedgedOn === 0 && x.tags.partialOn === 0)
    .sort((x, y) => y.side!.count - x.side!.count);
  const names = Array.from(new Set(bare.map((x) => x.l.label)));
  if (names.length > 0) out.push([t("Heavy with no hedge: "), ...boldList(names), t(".")]);
  return out;
}

// ---------------------------------------------------------------------------
// The summary's Expand: one bar per leg on 2+ of today's parlays, most parlays first (`ranked`), sized by its share
// of today's parlays. Heavy and Watch are the summary's own thresholds. Team lines (one team's ML + spread together)
// from the engine's summaryLines, under the bars.
// ---------------------------------------------------------------------------
export type BarTone = "HEAVY" | "WATCH" | "OTHER";
export type ExposureBar = { key: string; label: string; count: number; of: number; pct: number; tone: BarTone; text: string; result: KeyResult | null };
export const BAR_RESULT_TEXT: Record<KeyResult, string> = { WIN: "Won", LOSS: "Lost", PUSH: "Push" };
// Shown before "Show all".
export const BAR_ROWS_SHOWN = 10;

export function exposureBars(today: TodayParlays): { bars: ExposureBar[]; teamLines: string[] } {
  const N = today.total;
  const bars = today.exposure.ranked
    .filter((k) => k.count >= 2)
    .map((k) => ({
      key: k.key,
      label: k.label,
      count: k.count,
      of: N,
      pct: N > 0 ? Math.round((k.count / N) * 100) : 0,
      tone: (isHeavy(k.count, N) ? "HEAVY" : isWatch(k.count, N) ? "WATCH" : "OTHER") as BarTone,
      text: `${k.count} of ${N}`,
      result: today.results[k.key] ?? null,
    }));
  const teamLines = today.exposure.summaryLines.filter((l) => l.kind === "TEAM").map((l) => l.text);
  return { bars, teamLines };
}

// The paragraph as plain text (tests, a screen reader's label).
export const summaryText = (s: readonly SummarySentence[]) => s.map((x) => x.map((p) => p.text).join("")).join(" ");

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
