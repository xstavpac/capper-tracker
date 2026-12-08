// The screenshot reader's structured reply: the JSON schema the vision call is held to, the check every reply goes
// through, and the editable text built from it. The model never writes the text box itself - only this code does,
// from fields that passed the check - so no free text (reasoning, corrections, commentary) can reach it.
// Pure and client-safe.
import type { ScreenshotBlock } from "@/lib/screenshot-import";
import { cleanCapperDisplayName } from "@/lib/capper-display-name";
import { isNcaabSchoolKey, ncaabSchoolForMatchupCode } from "@/lib/college-teams";
import { stripRotationNumber } from "@/lib/parse-catalog";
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

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A market line that repeats the selection ("Tyrese Haliburton" / "Over 6.5 Tyrese Haliburton - Assists"): the name
// is taken out of the bet, so the line says it once and keeps the market ("Over 6.5 Assists"). The name is the whole
// selection, or its first words when the selection carries the line too ("Tyrese Haliburton Over 6.5").
function betWithoutName(selection: string, bet: string): string {
  const words = selection.split(" ");
  for (let k = words.length; k >= (words.length > 1 ? 2 : 1); k--) {
    const name = new RegExp(`(?<![\\p{L}\\p{N}])${words.slice(0, k).map(escapeRe).join("\\s+")}(?![\\p{L}\\p{N}])`, "giu");
    if (!name.test(bet)) continue;
    return clean(bet.replace(name, " ")).replace(/^[-–—:,]\s*/, "").replace(/\s*[-–—:,]$/, "").replace(/(^|\s)[-–—](?=\s)/g, "$1").replace(/\s{2,}/g, " ").trim();
  }
  return bet;
}

// "U143" / "O 140.5" on its own is written out, so the box reads "Under 143".
const writtenOut = (bet: string) => bet.replace(/^([ou])\s*(\d+(?:\.\d+)?)$/i, (_m, side: string, n: string) => (side.toLowerCase() === "o" ? "Over " : "Under ") + n);

// A college matchup with one side as a bare code ("UMKC/DEN"): the code is written as its school when the other side
// is one (ncaabSchoolForMatchupCode). NCAAB only, so a pro team's code is never read as a school.
function writtenMatchup(league: string, selection: string): string {
  const sides = selection.split("/").map((s) => s.trim());
  if (league !== "NCAAB" || sides.length !== 2) return selection;
  const written = sides.map((side, i) => (isNcaabSchoolKey(sides[1 - i]) ? (ncaabSchoolForMatchupCode(side) ?? side) : side));
  return written.join("/");
}

function legLine(leg: ScreenshotLeg): string | null {
  const selection = writtenMatchup(leg.league, clean(leg.selection));
  if (!selection) return null;
  const bet = writtenOut(betWithoutName(selection, clean(leg.bet)));
  // A sportsbook's rotation number in front of the team comes off here too, so the box shows the pick as it imports.
  return stripRotationNumber([leg.league, selection, bet, odds(leg.odds)].filter((p) => p !== "").join(" "));
}

const isMatchup = (selection: string) => /\/|\s(?:vs\.?|@|at)\s/i.test(selection);
const selectionKey = (leg: ScreenshotLeg) => clean(leg.selection).toLowerCase().replace(/^\d{3,6}\s+/, "").replace(/\s*\/\s*/g, "/");

// The price of a "bet" that is nothing but a price: no market, no line ("UMKC/DEN" + "-110"). "" otherwise.
function loosePrice(bet: ScreenshotBet): string {
  if (bet.legs.length !== 1) return "";
  const leg = bet.legs[0];
  const market = clean(leg.bet);
  const own = odds(leg.odds);
  if (market === "") return own;
  const asPrice = odds(market);
  return asPrice !== "" && (own === "" || own === asPrice) ? asPrice : "";
}

// A graphic that shows the price apart from its line ("-110" large, "U143" under it) can be read as two bets. On a
// matchup a price alone is no bet of its own (it names no side), so when the same matchup has exactly one bet with no
// price, the price goes on that bet. Anything less certain is left as read and flagged: nothing is ever dropped.
function attachLoosePrices(bets: ScreenshotBet[]): { bets: ScreenshotBet[]; flagged: Set<ScreenshotBet> } {
  const out = [...bets];
  const flagged = new Set<ScreenshotBet>();
  for (const bet of bets) {
    const price = loosePrice(bet);
    if (!price) continue;
    const key = selectionKey(bet.legs[0]);
    const others = out.filter((b) => b !== bet && b.legs.length === 1 && selectionKey(b.legs[0]) === key);
    const target = others.length === 1 && !loosePrice(others[0]) && clean(others[0].legs[0].bet) !== "" && odds(others[0].legs[0].odds) === "" ? others[0] : null;
    if (target && isMatchup(key)) {
      out[out.indexOf(target)] = { units: target.units || bet.units, legs: [{ ...target.legs[0], league: target.legs[0].league || bet.legs[0].league, odds: price }] };
      out.splice(out.indexOf(bet), 1);
    } else if (others.length > 0 || isMatchup(key)) {
      flagged.add(bet);
    }
  }
  return { bets: out, flagged };
}

// checkLines: lines in the blocks that may not be a bet as read (a price with no market) - the form names them.
export type BuiltReading = { blocks: ScreenshotBlock[]; pickCount: number; parlayCount: number; legCount: number; checkLines: string[] };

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
  const checkLines: string[] = [];
  if (reading.status !== "ok") return { blocks, pickCount, parlayCount, legCount, checkLines };
  for (const c of reading.cappers) {
    const name = cleanCapperDisplayName(clean(c.name));
    const lines: string[] = [];
    const { bets, flagged } = attachLoosePrices(c.bets);
    for (const bet of bets) {
      const legs = bet.legs.filter((leg) => !isSlipSummary(leg)).map(legLine);
      if (legs.length === 0 || legs.some((l) => l === null)) continue;
      const u = units(bet.units);
      if (legs.length === 1) {
        lines.push(legs[0] + (u !== null ? " " + u + "u" : ""));
        if (flagged.has(bet)) checkLines.push(lines[lines.length - 1]);
        pickCount++;
      } else {
        lines.push(slipHeaderLine(legs.length, u), ...(legs as string[]));
        parlayCount++;
        legCount += legs.length;
      }
    }
    if (lines.length > 0) blocks.push({ capper: name === "" || name === "?" ? null : name, picks: lines });
  }
  return { blocks, pickCount, parlayCount, legCount, checkLines };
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
