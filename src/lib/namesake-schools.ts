// Schools that share a place name ("Charleston" and "Charleston Southern", "Kansas" and "Kansas State"), and the rule
// that picks between them when a pick's school is not playing on the day the pick is about.
//
// Why: the Telegram bot's model writes out the school it thinks a capper meant. On 2026-12-28 TheSharpSheets posted
// "Charleston +12.5" for that afternoon's Charleston Southern @ Old Dominion (Charleston Southern +12.5 at every book),
// the bot wrote "College of Charleston Cougars +12.5", and the import matched College of Charleston's game three days
// later and held it for review. The name the bot wrote is a guess; the day and the line are not.
//
// Pure and static (the generated Division I list): no network, no database. The matcher side lives in
// bulk-import-core.ts (checkNamesakeSchool), which reads only what matching already reads.
import { NCAAB_D1_TEAMS, type GeneratedCollegeTeam } from "@/lib/generated/college-teams.generated";
import { NCAAB_LISTED_TEAMS } from "@/lib/college-teams";
import { findFeedTeamHits } from "@/lib/feed-teams";
import { lineFit, lineMatchesExactly, type LeagueFit, type LeagueFitBet, type PostedLines } from "@/lib/league-line-fit";

const canonicalOf = (t: GeneratedCollegeTeam) => t.name.toLowerCase();
const BY_CANONICAL = new Map(NCAAB_D1_TEAMS.map((t) => [canonicalOf(t), t]));
const LISTED_BY_NAME = new Map(NCAAB_LISTED_TEAMS.map((t) => [t.name.toLowerCase(), t]));

// One school's location is the other's followed by more words: "Charleston" / "Charleston Southern",
// "Miami" / "Miami (OH)", "Texas" / "Texas A&M-Corpus Christi". Never the same school.
function sharesPlace(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (x === y) return false;
  const extends_ = (longer: string, shorter: string) => longer.startsWith(shorter) && /^[\s-]/.test(longer.slice(shorter.length));
  return extends_(x, y) || extends_(y, x);
}

// The other Division I schools sharing this school's place name, as canonical nicknames (the feed name, lowercased -
// the form matching uses). Football ("NCAAF") keeps only schools that play football. A name not on the list: none.
export function namesakeSchools(canonical: string, sportName: string): string[] {
  const team = BY_CANONICAL.get(canonical.toLowerCase());
  if (!team) return [];
  const football = sportName.toUpperCase() === "NCAAF";
  if (football && team.football === null) return [];
  return NCAAB_D1_TEAMS.filter((t) => sharesPlace(t.location, team.location) && (!football || t.football !== null)).map(canonicalOf);
}

// The pick's text with the one school it names written as the other school's feed name ("College of Charleston
// Cougars +12.5" -> "Charleston Southern Buccaneers +12.5"), so the saved pick reads as the game it is on. Unchanged
// when the text does not name that school exactly once, or when folding would move character positions (accents).
export function renameSchoolInText(text: string, fromCanonical: string, toCanonical: string): string {
  const from = LISTED_BY_NAME.get(fromCanonical.toLowerCase());
  const to = BY_CANONICAL.get(toCanonical.toLowerCase());
  if (!from || !to) return text;
  if (text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").length !== text.length) return text;
  const hits = findFeedTeamHits(text, [from]);
  if (hits.length !== 1) return text;
  const { start, end } = hits[0];
  return text.slice(0, start) + to.name + text.slice(end);
}

// One school as the namesake check saw it: its game by the pick's day rule, if any. onDay: that game is on the day the
// pick is about (the day it names, else the day it arrived). playable: not already over when a real-time line arrived.
// fit / exact: the pick's number against that game's posted line (league-line-fit.ts).
export type NamesakeCandidate = { nickname: string; hasGame: boolean; onDay: boolean; playable: boolean; fit: LeagueFit; exact: boolean };

export type NamesakeDecision = { kind: "keep" } | { kind: "switch"; nickname: string; reason: string };

// own: the school the pick names. others: its namesakes. A switch needs all of:
//   - a line to compare (a spread or total on the full game) - a moneyline has nothing to go on;
//   - the named school has no game on the pick's day (a game that day always keeps the pick where it is);
//   - exactly one namesake playing that day whose posted line the pick's number fits - and when several fit, exactly
//     one whose posted line is the pick's number itself;
//   - the named school's own (later) game does not post the pick's exact number while the namesake's only fits.
// Anything else: keep, and the existing day rule and far-future hold decide as before.
export function decideNamesake(bet: LeagueFitBet, own: NamesakeCandidate, others: NamesakeCandidate[]): NamesakeDecision {
  if (bet.line === null || bet.period !== "FULL_GAME" || (bet.betType !== "SPREAD" && bet.betType !== "TOTAL")) return { kind: "keep" };
  if (own.hasGame && own.onDay) return { kind: "keep" };
  const fitting = others.filter((o) => o.hasGame && o.onDay && o.playable && o.fit === "fit");
  if (fitting.length === 0) return { kind: "keep" };
  const exact = fitting.filter((o) => o.exact);
  const chosen = fitting.length === 1 ? fitting[0] : exact.length === 1 ? exact[0] : null;
  if (!chosen) return { kind: "keep" };
  if (own.hasGame && own.exact && !chosen.exact) return { kind: "keep" };
  return {
    kind: "switch",
    nickname: chosen.nickname,
    reason: `the named school has no game that day; ${chosen.nickname} does, and its posted line ${chosen.exact ? "is" : "fits"} the pick's number`,
  };
}

// The fit fields of a candidate from its posted lines.
export function namesakeFit(bet: LeagueFitBet, sportName: string, posted: PostedLines | null): { fit: LeagueFit; exact: boolean } {
  return { fit: lineFit(sportName.toUpperCase(), bet, posted), exact: lineMatchesExactly(bet, posted) };
}
