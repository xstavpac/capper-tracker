// The screenshot reader's structured reply: the JSON schema the vision call is held to, the check every reply goes
// through, and the editable text built from it. The model never writes the text box itself - only this code does,
// from fields that passed the check - so no free text (reasoning, corrections, commentary) can reach it.
// Pure and client-safe.
import type { ScreenshotBlock } from "@/lib/screenshot-import";
import { parseSlipHeader, slipHeaderLine } from "@/lib/slip-import";

export const SCREENSHOT_LEAGUES = ["NFL", "NBA", "MLB", "NHL", "NCAAF", "NCAAB", "WNBA"] as const;

const MAX_FIELD = 120;
const MAX_CAPPERS = 20;
const MAX_BETS = 100;
const MAX_LEGS = 25;

// Every field is a string ("" = not shown) rather than nullable: the simplest shape for constrained decoding, and
// one rule for the check below.
export const SCREENSHOT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["status", "cappers"],
  properties: {
    status: { type: "string", enum: ["ok", "no_picks", "unreadable"] },
    cappers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "bets"],
        properties: {
          name: { type: "string" },
          bets: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["units", "legs"],
              properties: {
                units: { type: "string" },
                legs: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["league", "selection", "bet", "odds"],
                    properties: {
                      league: { type: "string", enum: ["", ...SCREENSHOT_LEAGUES] },
                      selection: { type: "string" },
                      bet: { type: "string" },
                      odds: { type: "string" },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
} as const;

export type ScreenshotLeg = { league: string; selection: string; bet: string; odds: string };
export type ScreenshotBet = { units: string; legs: ScreenshotLeg[] };
export type ScreenshotReading = { status: "ok" | "no_picks" | "unreadable"; cappers: { name: string; bets: ScreenshotBet[] }[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const hasOnly = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).every((k) => keys.includes(k)) && keys.every((k) => k in o);
const isStr = (v: unknown, max = MAX_FIELD): v is string => typeof v === "string" && v.length <= max;

/** The reply text as a reading, or null when it is not exactly the schema's shape (or past its size limits). */
export function validateReading(text: string): ScreenshotReading | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObj(v) || !hasOnly(v, ["status", "cappers"])) return null;
  if (v.status !== "ok" && v.status !== "no_picks" && v.status !== "unreadable") return null;
  if (!Array.isArray(v.cappers) || v.cappers.length > MAX_CAPPERS) return null;
  for (const c of v.cappers) {
    if (!isObj(c) || !hasOnly(c, ["name", "bets"]) || !isStr(c.name)) return null;
    if (!Array.isArray(c.bets) || c.bets.length > MAX_BETS) return null;
    for (const b of c.bets) {
      if (!isObj(b) || !hasOnly(b, ["units", "legs"]) || !isStr(b.units, 20)) return null;
      if (!Array.isArray(b.legs) || b.legs.length > MAX_LEGS) return null;
      for (const l of b.legs) {
        if (!isObj(l) || !hasOnly(l, ["league", "selection", "bet", "odds"])) return null;
        if (!isStr(l.league) || (l.league !== "" && !(SCREENSHOT_LEAGUES as readonly string[]).includes(l.league))) return null;
        if (!isStr(l.selection) || !isStr(l.bet) || !isStr(l.odds, 20)) return null;
      }
    }
  }
  return v as ScreenshotReading;
}

// One line of text: no line breaks, no runs of spaces.
const clean = (s: string) => s.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
// A leg's own American price ("+1500", "-110", "EVEN"); anything else is left off the leg, never replaced.
const odds = (s: string): string => {
  const t = clean(s).replace(/^\((.*)\)$/, "$1");
  if (/^even$/i.test(t)) return "+100";
  return /^[+-]\d{3,5}$/.test(t) ? t : "";
};
// "2u", "1.5 units" -> "2u"; anything else (a money stake) -> "".
const units = (s: string): number | null => {
  const m = /^\(?\s*(\d+(?:\.\d+)?)\s*u(?:nits?)?\s*\)?$/i.exec(clean(s));
  return m ? parseFloat(m[1]) : null;
};

// A "leg" that is really the slip's own header or summary: "4 leg parlay", "Parlay", "SGP", the slip's total
// ("+7021"), a boost / rewards / points banner. The prompt says to leave these out, but a reply can still put one
// in a leg. It is not a selection, so it is dropped: never a text line, never a leg. The slip's grouping is the
// bet's legs array, and only buildBlocks writes the "N leg parlay" line, from the count of real legs.
const SLIP_SUMMARY_RE = new RegExp(
  "^(?:" +
    [
      "\\d{1,2}\\s*-?\\s*legs?\\b.*", // "4 leg parlay", "3-Leg SGP"
      "(?:parlay|sgp\\+?|same\\s+game\\s+parlay)\\b.*", // "Parlay", "SGP +1450"
      "(?:profit|odds|parlay)\\s+boost\\b.*", // "Profit Boost 25%"
      "(?:boost(?:ed)?|rewards?|bet\\s+protect)\\b.*", // "Boosted", "Rewards", "Bet Protect+"
      "(?:earn\\s+)?\\d[\\d,]*\\s+(?:reward\\s+)?points?\\s+(?:earned|reward|rewards)\\b.*", // "250 points earned"
      "earn\\s+\\d[\\d,]*\\s+points?\\b.*",
      "(?:total\\s+)?odds\\b.*", // "Total odds +7021"
      "[+-]?\\d{3,6}", // a bare price: the slip's total
    ].join("|") +
    ")$",
  "i"
);
function isSlipSummary(leg: ScreenshotLeg): boolean {
  return SLIP_SUMMARY_RE.test(clean(leg.selection));
}

function legLine(leg: ScreenshotLeg): string | null {
  const selection = clean(leg.selection);
  if (!selection) return null;
  return [leg.league, selection, clean(leg.bet), odds(leg.odds)].filter((p) => p !== "").join(" ");
}

export type BuiltReading = { blocks: ScreenshotBlock[]; pickCount: number; parlayCount: number; legCount: number };

/**
 * The text box lines for a reading. A straight bet is one line ("NCAAB Lindenwood/Mizz St O140.5 -110"). A bet with
 * several legs is a slip: "2 leg parlay" and one line per leg with that leg's own odds - never the slip's total, which
 * the import computes from the legs. A bet with a leg that has no readable selection is left out whole (a parlay
 * missing a leg is not that parlay). A leg that is only the slip's header or summary (isSlipSummary) is not a leg.
 * Each leg line starts with its league code when the reply gave one ("NHL Tim Stützle Anytime Goal Scorer +209"),
 * which the parser reads for team picks and player props alike.
 */
export function buildBlocks(reading: ScreenshotReading): BuiltReading {
  const blocks: ScreenshotBlock[] = [];
  let pickCount = 0;
  let parlayCount = 0;
  let legCount = 0;
  if (reading.status !== "ok") return { blocks, pickCount, parlayCount, legCount };
  for (const c of reading.cappers) {
    const name = clean(c.name);
    const lines: string[] = [];
    for (const bet of c.bets) {
      const legs = bet.legs.filter((leg) => !isSlipSummary(leg)).map(legLine);
      if (legs.length === 0 || legs.some((l) => l === null)) continue;
      const u = units(bet.units);
      if (legs.length === 1) {
        lines.push(legs[0] + (u !== null ? " " + u + "u" : ""));
        pickCount++;
      } else {
        lines.push(slipHeaderLine(legs.length, u), ...(legs as string[]));
        parlayCount++;
        legCount += legs.length;
      }
    }
    if (lines.length > 0) blocks.push({ capper: name === "" || name === "?" ? null : name, picks: lines });
  }
  return { blocks, pickCount, parlayCount, legCount };
}

/** Bets in a block's lines: a straight line is one, a "N leg parlay" line and its N legs are one. */
export function countBets(lines: string[]): number {
  let n = 0;
  for (let i = 0; i < lines.length; i++) {
    n++;
    const header = parseSlipHeader(lines[i]);
    if (header) i += header.size;
  }
  return n;
}

/** "Read 1 pick", "Read 1 parlay (2 legs)", "Read 2 picks and 1 parlay (3 legs)". */
export function readCountText(r: { pickCount: number; parlayCount: number; legCount: number }): string {
  const parts: string[] = [];
  if (r.pickCount > 0 || r.parlayCount === 0) parts.push(r.pickCount + " pick" + (r.pickCount === 1 ? "" : "s"));
  if (r.parlayCount > 0) parts.push(r.parlayCount + " parlay" + (r.parlayCount === 1 ? "" : "s") + " (" + r.legCount + " legs)");
  return "Read " + parts.join(" and ");
}
