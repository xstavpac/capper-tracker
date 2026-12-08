// Multi-leg bet slips in a catalog paste ("2 leg parlay" and one leg per line under it - the shape a sportsbook
// receipt has, and what the screenshot reader writes for one). Pure and client-safe.
//
// The parser (parse-catalog.ts) skips the header line and reads every leg through the ordinary straight-pick path,
// so a leg is matched, priced and questioned exactly like any pick. It also reports the slip: its capper, its size and
// the source text of each leg. The import screen then offers the user a choice per slip: import it as a parlay, or
// its legs as singles. Splitting a slip is only ever the user's choice.
//
// "Import as parlay" goes through the existing two-leg MLP import (bulkImportParlaysAction), so it is offered only
// for a slip that path can store and grade: exactly two legs, each a moneyline, spread or total, in one league.
import type { ParsedPick } from "@/lib/parse-catalog";
import { combineOdds } from "@/lib/parlay/combine-odds";

// "2 leg parlay", "3-leg parlay:", "2 Leg Parlay (2u)", "4 leg SGP". Optional units for the whole parlay.
const SLIP_HEADER_RE = /^(\d{1,2})\s*-?\s*legs?\s+(?:parlay|sgp\+?|same\s+game\s+parlay)\b\s*(?:\(?\s*(\d+(?:\.\d+)?)\s*u(?:nits?)?\s*\)?)?\s*:?$/i;

export function parseSlipHeader(line: string): { size: number; units: number | null } | null {
  const m = SLIP_HEADER_RE.exec(line.trim());
  if (!m) return null;
  const size = parseInt(m[1], 10);
  if (size < 2) return null;
  return { size, units: m[2] ? parseFloat(m[2]) : null };
}

export function slipHeaderLine(size: number, units: number | null): string {
  return size + " leg parlay" + (units !== null && units !== 1 ? " " + units + "u" : "");
}

// One slip as the parser read it. `legs` is each leg's source text, exactly as it appears as the pick's `raw` (or,
// for a leg the parser had to hand to the roster pass, as the unresolved line - the recovered pick's `raw`).
// A slip whose lines stopped short (fewer leg lines than the header says, or a line that was not a single pick)
// keeps the legs it did read.
// A capper's MLP (lib/mlp.ts, parse-catalog.ts expandMlpLine) is a slip too, marked `mlp`: ONE pick with these legs,
// never a parlay and never singles. `size` is the number of parts the line was cut into (1 allowed - the import screen
// holds it as a question), `source` the line as written, `odds` the price written for the whole MLP (null = none).
export type ParsedSlip = {
  capperName: string;
  size: number;
  units: number | null;
  legs: string[];
  source?: string;
  mlp?: true;
  odds?: number | null;
};

// A slip's legs among the picks on the import screen: the index of each leg's pick, or null when that leg is not
// among them (still unresolved). Each pick is used once, in order, so two slips with an identical leg line each get
// their own pick.
export type SlipGroup = { key: string; slip: ParsedSlip; legIdx: (number | null)[] };

export function matchSlipLegs(slips: ParsedSlip[], entries: { p: ParsedPick; idx: number }[]): SlipGroup[] {
  const used = new Set<number>();
  return slips.map((slip, i) => ({
    key: "slip-" + i,
    slip,
    legIdx: slip.legs.map((raw) => {
      const hit = entries.find((e) => !used.has(e.idx) && e.p.raw === raw && e.p.capperName === slip.capperName);
      if (!hit) return null;
      used.add(hit.idx);
      return hit.idx;
    }),
  }));
}

export const PARLAY_PROP_REASON = "Parlays with player props aren't supported yet - import legs as singles.";
export const PARLAY_TOO_MANY_LEGS_REASON = "Parlays with more than 2 legs aren't supported yet - import legs as singles.";

// missingLeg: a leg was not read, or not answered yet (see slipMissingLeg) - the slip is held, not split.
export type SlipParlaySupport = { ok: true } | { ok: false; reason: string; missingLeg?: true };

// A leg the slip names that is not a pick ready to save: fewer leg lines than the header, a line that went to "couldn't
// read" (a "cbb" quarter on a football school, say), or a team question not answered yet. Saving the other legs on
// their own would change the bet, so such a slip is never split by default (effectiveSlipChoice holds it).
export function slipMissingLeg(size: number, legs: (ParsedPick | null)[]): boolean {
  return legs.length < size || legs.some((p) => p === null || Boolean(p.ambiguous));
}

// Whether "Import as parlay" can be offered for this slip. `legs` is each leg's current pick (null = not matched to
// a pick yet). Checked in this order so the reason names what the user can't fix by answering a question.
export function slipParlaySupport(size: number, legs: (ParsedPick | null)[]): SlipParlaySupport {
  const support = parlaySupportReason(size, legs);
  return !support.ok && slipMissingLeg(size, legs) ? { ...support, missingLeg: true } : support;
}

function parlaySupportReason(size: number, legs: (ParsedPick | null)[]): SlipParlaySupport {
  const known = legs.filter((p): p is ParsedPick => p !== null);
  if (known.some((p) => p.betType === "PLAYER_PROP")) return { ok: false, reason: PARLAY_PROP_REASON };
  if (size > 2 || legs.length > 2) return { ok: false, reason: PARLAY_TOO_MANY_LEGS_REASON };
  if (legs.length < size) return { ok: false, reason: "Only " + legs.length + " of the " + size + " legs were read - import legs as singles, or fix the text and check again." };
  if (known.some((p) => p.betType !== "MONEYLINE" && p.betType !== "SPREAD" && p.betType !== "TOTAL")) {
    return { ok: false, reason: "Only moneyline, spread and total legs can be imported as a parlay yet - import legs as singles." };
  }
  if (known.length < legs.length || known.some((p) => p.ambiguous)) {
    return { ok: false, reason: "Every leg has to be matched to a game first - answer the questions on its legs, or import legs as singles." };
  }
  if (new Set(known.map((p) => p.sportName.toUpperCase())).size > 1) {
    return { ok: false, reason: "Legs from different leagues can't be imported as one parlay yet - import legs as singles." };
  }
  return { ok: true };
}

export type SlipChoice = "parlay" | "singles";

export const SLIP_HELD_NOTE =
  "Not imported: a leg isn't read or answered yet, and saving the other legs on their own would change the bet. Fix or answer that leg, or choose Import legs as singles to save the readable legs as separate picks.";

// The user's choice when there is one and it is allowed; otherwise parlay when supported, else singles - except a slip
// with a leg missing (support.missingLeg), which is "held": nothing of it is imported until the leg is fixed or the user
// explicitly picks singles. Never split silently.
export function effectiveSlipChoice(support: SlipParlaySupport, chosen: SlipChoice | undefined): SlipChoice | "held" {
  if (!support.ok) return chosen === "singles" || !support.missingLeg ? "singles" : "held";
  return chosen ?? "parlay";
}

// The slip's total price, from its legs' own odds (the slip's printed total is never read). null when a leg has no
// stated price - a placeholder -110 is not a price anyone quoted.
export function slipTotalOdds(legs: (ParsedPick | null)[]): number | null {
  if (legs.some((p) => p === null || !p.hasExplicitOdds)) return null;
  const combined = combineOdds(legs.map((p) => ({ odds: p!.odds })));
  return combined.status === "AVAILABLE" ? Math.round(combined.american) : null;
}

// ---- MLPs (lib/mlp.ts) ----
//
// An MLP is always ONE pick: no Parlay / Singles choice, and its legs never go in with the single picks. It is ready to
// import only when every part of the line was read as a leg and every leg is matched to a game (each leg's own
// questions - a team name with two leagues, say - are asked on its row). Otherwise it is held, with the reason, and
// nothing of it is imported.
export const MLP_ONE_LEG_REASON = "Only 1 leg found in this MLP";

export function mlpSupport(slip: Pick<ParsedSlip, "size">, legs: (ParsedPick | null)[]): SlipParlaySupport {
  if (slip.size < 2) return { ok: false, reason: MLP_ONE_LEG_REASON };
  if (legs.length < slip.size) return { ok: false, reason: "Only " + legs.length + " of the " + slip.size + " legs in this MLP were read - fix the text and check again." };
  const missing = legs.findIndex((p) => p === null);
  if (missing >= 0) return { ok: false, reason: "Leg " + (missing + 1) + " isn't matched yet - see \"couldn't read\" below." };
  const ambiguous = legs.findIndex((p) => p!.ambiguous);
  if (ambiguous >= 0) return { ok: false, reason: "Answer the question on leg " + (ambiguous + 1) + " first." };
  return { ok: true };
}

// The MLP's price as the screen shows it: the price written for it, else its legs' combined price when every leg has
// a stated price (a placeholder -110 is not a price anyone quoted - the import prices those legs from the market).
export function mlpDisplayOdds(slip: Pick<ParsedSlip, "odds">, legs: (ParsedPick | null)[]): number | null {
  return slip.odds ?? slipTotalOdds(legs);
}
