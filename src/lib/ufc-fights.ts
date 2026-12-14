// UFC fights as the app's game rows, and matching a capper's fighter line to one.
//
// ESPN's free UFC scoreboard (site.api.espn.com/apis/site/v2/sports/mma/ufc/scoreboard) has one EVENT per card and one
// COMPETITION per fight. The rest of the app thinks in games with a home and an away side, so each fight becomes one
// game: the fighter ESPN lists as order 1 is "home", order 2 "away". Nothing about a fight is home or away; the labels
// only give the two fighters fixed slots, and every reader that joins feeds (finalsWithPicks, pickedSideOnScoreRow)
// already accepts either orientation.
//
// Scores: a fight has none. A finished fight with a winner reads "1" for the winner and "0" for the loser, which is
// exactly what full-game moneyline grading compares. A finished fight with no winner reads 0-0 (a moneyline push, the
// stake back) only when ESPN's own text says draw or no contest. Any other finished fight with no winner is flagged
// scoreMissing, so nothing is written or graded from it until ESPN names a winner or the result. Before and during a
// fight there is no score at all (null), so nothing reads a live 0-0 as a tie.
//
// The scoreboard only says "Final" for a draw or a no contest. For those, getUfcLiveScores reads ESPN's fight page
// for that card once and copies each bout's result in (withFightResults) before this file turns fights into games.
//
// Pure and client-safe: no fetch, no database.
import { espnFeedStatus, isUnplayed, type FeedGameStatus } from "@/lib/feed-game-status";
import { foldDiacritics } from "@/lib/fuzzy-match";

export const MMA_SPORT_KEY = "mma_mixed_martial_arts";
export const MMA_LABEL = "MMA";

export type UfcFightGame = {
  id: string;
  homeTeam: string;
  awayTeam: string;
  status: FeedGameStatus;
  scores: { name: string; score: string }[] | null;
  commenceTime: string;
  inningHalf: null;
  inningOrdinal: null;
  innings: null;
  segments: null;
  period: number | null;
  clock: string | null;
  scoreMissing?: true;
  // Finished fights only: how long the fight lasted and how long it was scheduled for, in seconds (a 3-round fight is
  // 900). Round totals and goes the distance grade from these. Absent when ESPN gave no round or clock.
  fightClock?: FightClock;
};

export type FightClock = { elapsedSeconds: number; scheduledSeconds: number };

const ROUND_SECONDS = 300;

// "4:05" or a number of seconds -> seconds. ESPN's clock on a finished fight is the time elapsed in its last round.
function clockSeconds(displayClock: unknown, clock: unknown): number | null {
  if (typeof displayClock === "string") {
    const m = /^(\d{1,2}):(\d{2})$/.exec(displayClock.trim());
    if (m) return Number(m[1]) * 60 + Number(m[2]);
  }
  if (typeof clock === "number" && Number.isFinite(clock)) return Math.round(clock);
  return null;
}

// The finished fight's length from ESPN's status (period = the round it ended in, displayClock = time into that
// round) and its scheduled rounds (format.regulation.periods). Null unless all three read sensibly.
export function finishedFightClock(comp: any): FightClock | null {
  const round = Number(comp?.status?.period);
  const scheduledRounds = Number(comp?.format?.regulation?.periods);
  const seconds = clockSeconds(comp?.status?.displayClock, comp?.status?.clock);
  if (!Number.isInteger(round) || round < 1 || !Number.isInteger(scheduledRounds) || scheduledRounds < 1) return null;
  if (round > scheduledRounds || seconds === null || seconds <= 0 || seconds > ROUND_SECONDS) return null;
  return { elapsedSeconds: (round - 1) * ROUND_SECONDS + seconds, scheduledSeconds: scheduledRounds * ROUND_SECONDS };
}

const NO_WINNER_RESULT = /\b(draw|no contest)\b/i;

function fighterName(c: any): string {
  return String(c?.athlete?.displayName ?? c?.athlete?.fullName ?? "").trim();
}

// Every text ESPN puts on a finished fight that could name its result. status.result is the method ("No Contest",
// "Draw", "Submission"): the scoreboard never carries it, ESPN's fight page does (withFightResults merges it in).
function resultTexts(comp: any): string[] {
  const t = comp?.status?.type ?? {};
  const r = comp?.status?.result ?? {};
  const details = Array.isArray(comp?.details) ? comp.details : [];
  return [t.description, t.detail, t.shortDetail, r.displayName, r.shortDisplayName, r.name, ...details.map((d: any) => d?.type?.text)]
    .filter((s): s is string => typeof s === "string")
    .map((s) => s.replace(/-+/g, " "));
}

// A finished fight that ESPN's scoreboard leaves unsettled: Final, neither fighter marked the winner, and no draw or
// no contest in any text. Only these need ESPN's fight page, which names the result.
export function needsFightResult(comp: any): boolean {
  if (comp?.status?.type?.state !== "post" || comp?.status?.type?.completed !== true) return false;
  const competitors: any[] = Array.isArray(comp?.competitors) ? comp.competitors : [];
  if (competitors.length !== 2 || competitors.some((c) => c?.winner === true)) return false;
  return !resultTexts(comp).some((s) => NO_WINNER_RESULT.test(s));
}

// The scoreboard event ids that hold at least one fight needsFightResult flags: one fight-page read per such card.
export function eventsNeedingFightResults(events: any[]): string[] {
  const ids = new Set<string>();
  for (const e of events ?? []) {
    const comps = Array.isArray(e?.competitions) ? e.competitions : [];
    if (e?.id != null && comps.some(needsFightResult)) ids.add(String(e.id));
  }
  return Array.from(ids);
}

// Every bout's status.result on ESPN's fight page (site.web.api.espn.com .../mma/ufc/fightcenter/{eventId}), by
// competition id. The page groups bouts by card segment (cards, prelims1, prelims2...), so this walks the whole
// document for objects with an id and a non-empty status.result rather than trusting one path.
export function fightResultsFromFightPage(data: unknown): Map<string, { name?: string; displayName?: string; shortDisplayName?: string }> {
  const out = new Map<string, { name?: string; displayName?: string; shortDisplayName?: string }>();
  const seen = new Set<unknown>();
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== "object" || depth > 12 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    const o = node as any;
    const r = o?.status?.result;
    if (o.id != null && r && typeof r === "object" && (typeof r.name === "string" || typeof r.displayName === "string")) {
      out.set(String(o.id), {
        ...(typeof r.name === "string" ? { name: r.name } : {}),
        ...(typeof r.displayName === "string" ? { displayName: r.displayName } : {}),
        ...(typeof r.shortDisplayName === "string" ? { shortDisplayName: r.shortDisplayName } : {}),
      });
    }
    for (const v of Object.values(o)) walk(v, depth + 1);
  };
  walk(data, 0);
  return out;
}

// The scoreboard events with each unsettled fight's result copied in from the fight page. Only the result is taken;
// winner flags, status and clock stay the scoreboard's own. A fight the page has no result for is left as it was.
export function withFightResults(events: any[], results: Map<string, { name?: string; displayName?: string; shortDisplayName?: string }>): any[] {
  if (results.size === 0) return events;
  return (events ?? []).map((e) => {
    const comps = Array.isArray(e?.competitions) ? e.competitions : null;
    if (!comps) return e;
    return {
      ...e,
      competitions: comps.map((comp: any) => {
        const r = comp?.id != null ? results.get(String(comp.id)) : undefined;
        if (!r || !needsFightResult(comp)) return comp;
        return { ...comp, status: { ...comp.status, result: r } };
      }),
    };
  });
}

export function ufcCompetitionToGame(comp: any, eventDate: string | undefined, now: Date): UfcFightGame | null {
  const competitors: any[] = Array.isArray(comp?.competitors) ? comp.competitors : [];
  if (competitors.length !== 2) return null;
  const ordered = [...competitors].sort((x, y) => Number(x?.order ?? 0) - Number(y?.order ?? 0));
  const home = ordered[0];
  const away = ordered[1];
  const homeName = fighterName(home);
  const awayName = fighterName(away);
  if (!homeName || !awayName || comp?.id == null) return null;
  const commenceTime = String(comp?.date ?? eventDate ?? "");
  const status = espnFeedStatus(comp?.status?.type, commenceTime, now);

  let scores: UfcFightGame["scores"] = null;
  let scoreMissing = false;
  if (status === "final") {
    const homeWon = home?.winner === true;
    const awayWon = away?.winner === true;
    if (homeWon !== awayWon) {
      scores = [
        { name: homeName, score: homeWon ? "1" : "0" },
        { name: awayName, score: awayWon ? "1" : "0" },
      ];
    } else {
      scores = [
        { name: homeName, score: "0" },
        { name: awayName, score: "0" },
      ];
      // Both "winner" or neither: only a result ESPN itself calls a draw or a no contest is a 0-0.
      if (homeWon || !resultTexts(comp).some((s) => NO_WINNER_RESULT.test(s))) scoreMissing = true;
    }
  }

  const live = status === "live";
  const fightClock = status === "final" && !scoreMissing ? finishedFightClock(comp) : null;
  return {
    id: String(comp.id),
    homeTeam: homeName,
    awayTeam: awayName,
    status,
    scores: isUnplayed(status) ? null : scores,
    commenceTime,
    inningHalf: null,
    inningOrdinal: null,
    innings: null,
    segments: null,
    period: live ? comp?.status?.period ?? null : null,
    clock: live ? comp?.status?.displayClock ?? null : null,
    ...(scoreMissing ? { scoreMissing: true as const } : {}),
    ...(fightClock ? { fightClock } : {}),
  };
}

// Every fight on the given scoreboard events, one game each, deduped by fight id (the same card can come back from
// more than one request).
export function ufcEventsToGames(events: any[], now: Date): UfcFightGame[] {
  const seen = new Set<string>();
  const out: UfcFightGame[] = [];
  for (const e of events ?? []) {
    for (const comp of Array.isArray(e?.competitions) ? e.competitions : []) {
      const game = ufcCompetitionToGame(comp, e?.date, now);
      if (!game || seen.has(game.id)) continue;
      seen.add(game.id);
      out.push(game);
    }
  }
  return out;
}

// --- Matching a capper's line to a fighter -------------------------------------------------------------------------

export type FightOnSlate = { fighter: string; opponent: string; commenceTime?: string };

export type FighterLineMatch =
  | { status: "resolved"; fighter: string; opponent: string }
  | { status: "ambiguous"; typed: string; candidates: FightOnSlate[] }
  | { status: "none" };

function words(s: string): string[] {
  return foldDiacritics(s)
    .toLowerCase()
    .replace(/[^a-z0-9'\s-]/g, " ")
    .replace(/['-]/g, "")
    .split(/\s+/)
    .filter(Boolean);
}

// A moneyline said any of the ways cappers say it. Round totals, goes the distance and method of victory are not
// read here: a line with any of them is never placed as a moneyline.
const MONEYLINE_WORDS = /\b(ml|moneyline|money\s*line|to\s+win|wins?)\b/i;
const AMERICAN_ODDS = /(^|\s)[+-]\d{3,4}\b/;
const NOT_A_MONEYLINE = /\b(over|under|o\d|u\d|rounds?|rds?|distance|gtd|ko|tko|sub|submission|decision|dec|points?|method|by|inside|itd|props?|parlay)\b/i;

// Words a fighter moneyline line may carry besides the fighter's own name and the opponent's: the bet, the stake, the
// league code. Any other word means the line is about something else ("Green Bay ML") and is left alone.
const FILLER = new Set([
  "ml", "moneyline", "money", "line", "to", "win", "wins", "vs", "v", "ufc", "mma", "u", "unit", "units", "max",
  "play", "pick", "lock", "bet", "fight", "the", "straight", "x",
]);

function isNumberToken(w: string): boolean {
  return /^[+-]?\d+(\.\d+)?u?$/.test(w);
}

// Indices in `tokens` where `phrase` (already split into words) occurs as whole words.
function findPhrase(tokens: string[], phrase: string[]): number[] {
  const hits: number[] = [];
  if (phrase.length === 0) return hits;
  for (let i = 0; i + phrase.length <= tokens.length; i++) {
    if (phrase.every((p, j) => tokens[i + j] === p)) hits.push(i);
  }
  return hits;
}

type NameHit = { fight: FightOnSlate; start: number; length: number; tier: "full" | "surname" };

// Where a fighter's name is in the line: the full name first, then the last two words (a two-word surname - "Machado
// Garry"), then the last word alone. A surname shorter than three letters never counts on its own.
// A surname written with the first name's initial before it ("J. Cavalcanti", "C Oliveira") is that fighter's full
// name; any other initial is not. `words` has already dropped the dot.
function fighterHit(tokens: string[], fight: FightOnSlate): NameHit | null {
  const name = words(fight.fighter);
  if (name.length === 0) return null;
  const full = findPhrase(tokens, name);
  if (full.length > 0) return { fight, start: full[0], length: name.length, tier: "full" };
  const surnameHit = (start: number, length: number): NameHit | null => {
    const before = start > 0 ? tokens[start - 1] : "";
    if (before.length === 1 && /[a-z]/.test(before) && (before === name[0][0] || !FILLER.has(before))) {
      return before === name[0][0] ? { fight, start: start - 1, length: length + 1, tier: "full" } : null;
    }
    return { fight, start, length, tier: "surname" };
  };
  if (name.length >= 3) {
    const two = name.slice(-2);
    const hit = findPhrase(tokens, two);
    if (hit.length > 0) return surnameHit(hit[0], 2);
  }
  const last = name[name.length - 1];
  if (name.length >= 2 && last.length >= 3) {
    const hit = findPhrase(tokens, [last]);
    if (hit.length > 0) return surnameHit(hit[0], 1);
  }
  return null;
}

// Whether every word of the line other than the fighter's own name (and, when it is written, the opponent's) is a
// number or filler. `extra` is the opponent's name words and the fighter's first names, which may appear too.
function onlyFillerBesides(tokens: string[], taken: Set<number>, extra: Set<string>): boolean {
  return tokens.every((w, i) => taken.has(i) || FILLER.has(w) || isNumberToken(w) || extra.has(w));
}

// A capper's fighter moneyline matched to one fighter on the slate ("Pereira ML -150", "Alex Pereira to win (2u)",
// "Oliveira vs Lopes ML" - the first fighter named is the pick). `slate` is every fight known now, one entry per
// fighter. Ambiguous when the name fits fighters in different fights (two cards, or two fighters with one surname);
// "none" for anything that is not plainly a fighter moneyline.
export function matchFighterLine(line: string, slate: FightOnSlate[]): FighterLineMatch {
  if (NOT_A_MONEYLINE.test(foldDiacritics(line))) return { status: "none" };
  if (!MONEYLINE_WORDS.test(line) && !AMERICAN_ODDS.test(line)) return { status: "none" };
  const tokens = words(line);
  if (tokens.length === 0) return { status: "none" };

  const hits = slate.map((f) => fighterHit(tokens, f)).filter((h): h is NameHit => h !== null);
  if (hits.length === 0) return { status: "none" };
  const best = hits.some((h) => h.tier === "full") ? hits.filter((h) => h.tier === "full") : hits;

  // The first fighter written is the pick; a second name is only allowed when it is that fighter's own opponent.
  const firstStart = Math.min(...best.map((h) => h.start));
  const atFirst = best.filter((h) => h.start === firstStart);
  const sameFighter = (a: string, b: string) => words(a).join(" ") === words(b).join(" ");

  const accepted: NameHit[] = [];
  for (const h of atFirst) {
    const taken = new Set<number>();
    for (let i = h.start; i < h.start + h.length; i++) taken.add(i);
    const extra = new Set<string>([...words(h.fight.fighter), ...words(h.fight.opponent)]);
    // Other names in the line must all be this fight's opponent.
    // A hit inside this fighter's own name ("Johnson" in "Charles Johnson") is not a second name.
    const inside = (o: NameHit) => o.start >= h.start && o.start + o.length <= h.start + h.length;
    const others = hits.filter((o) => !inside(o) && !sameFighter(o.fight.fighter, h.fight.fighter));
    if (others.some((o) => !sameFighter(o.fight.fighter, h.fight.opponent))) continue;
    if (!onlyFillerBesides(tokens, taken, extra)) continue;
    if (!accepted.some((a) => sameFighter(a.fight.fighter, h.fight.fighter) && sameFighter(a.fight.opponent, h.fight.opponent))) {
      accepted.push(h);
    }
  }
  if (accepted.length === 0) return { status: "none" };
  if (accepted.length === 1) return { status: "resolved", fighter: accepted[0].fight.fighter, opponent: accepted[0].fight.opponent };
  const typed = tokens.slice(firstStart, firstStart + accepted[0].length).join(" ");
  return { status: "ambiguous", typed, candidates: accepted.map((a) => a.fight) };
}

// --- Round totals and goes the distance ----------------------------------------------------------------------------
//
// Both are fight bets, not fighter bets: they are stored as a TOTAL on the fight. A round total keeps its line in
// rounds ("Over 1.5" wins once the fight passes 2:30 of round 2). Goes the distance has no line: its text says yes
// ("goes the distance", "GTD") or no ("doesn't go the distance", "inside the distance", "ITD"), and it grades from the
// fight's scheduled length.

// Yes / no for a goes-the-distance bet, or null when the text isn't one.
export function fightDistanceSide(text: string): "YES" | "NO" | null {
  const t = foldDiacritics(text).toLowerCase().replace(/[’']/g, "");
  if (/\b(doesnt|does not|wont|will not|not|no)\s+(go|goes|going)\s+(the\s+)?distance\b/.test(t)) return "NO";
  if (/\b(inside the distance|itd)\b/.test(t)) return "NO";
  if (/\b(distance|gtd)\b\W*\bno\b/.test(t)) return "NO";
  if (/\b(goes|go|going|to go)\s+(the\s+)?distance\b|\bgtd\b/.test(t)) return "YES";
  return null;
}

export type FightPropBet = { kind: "total"; direction: "OVER" | "UNDER"; line: number } | { kind: "distance"; side: "YES" | "NO" };

export type FightPropMatch =
  | { status: "resolved"; fighter: string; opponent: string; bet: FightPropBet }
  | { status: "ambiguous"; typed: string; candidates: FightOnSlate[]; bet: FightPropBet }
  | { status: "none" };

const ROUND_TOTAL = /\b(over|under|o|u)\s*(\d(?:\.5)?)\b/i;
const MAX_FIGHT_ROUNDS_LINE = 5.5;
const PROP_WORDS = new Set([
  "over", "under", "o", "u", "rounds", "round", "rds", "rd", "fight", "goes", "go", "going", "the", "distance", "gtd",
  "itd", "inside", "yes", "no", "doesnt", "does", "not", "wont", "will", "total", "fts",
]);

// A capper's round total or goes-the-distance line matched to one fight on the slate ("Oliveira/Lopes O2.5",
// "Pereira fight under 1.5 rounds", "Moreno vs Johnson goes the distance"). Every fighter named must be in the same
// fight; nothing else but bet words, numbers and the stake may be on the line. Method of victory ("by KO") is out
// of scope and never matches.
export function matchFightPropLine(line: string, slate: FightOnSlate[]): FightPropMatch {
  const folded = foldDiacritics(line);
  if (/\b(ko|tko|sub|submission|decision|dec|points?|method|by|parlay|props?)\b/i.test(folded)) return { status: "none" };
  let bet: FightPropBet | null = null;
  const side = fightDistanceSide(folded);
  if (side) bet = { kind: "distance", side };
  else {
    const m = ROUND_TOTAL.exec(folded.replace(/\b([ou])(\d)/gi, "$1 $2"));
    if (!m) return { status: "none" };
    const value = Number(m[2]);
    if (!(value > 0 && value <= MAX_FIGHT_ROUNDS_LINE)) return { status: "none" };
    bet = { kind: "total", direction: /^o/i.test(m[1]) ? "OVER" : "UNDER", line: value };
  }

  const tokens = words(line.replace(/\b([ou])(\d)/gi, "$1 $2"));
  const hits = slate.map((f) => fighterHit(tokens, f)).filter((h): h is NameHit => h !== null);
  if (hits.length === 0) return { status: "none" };
  const best = hits.some((h) => h.tier === "full") ? hits.filter((h) => h.tier === "full") : hits;
  const fightKey = (f: FightOnSlate) => [words(f.fighter).join(" "), words(f.opponent).join(" ")].sort().join(" | ");

  const firstStart = Math.min(...best.map((h) => h.start));
  const accepted: NameHit[] = [];
  for (const h of best.filter((b) => b.start === firstStart)) {
    const taken = new Set<number>();
    for (let i = h.start; i < h.start + h.length; i++) taken.add(i);
    const inside = (o: NameHit) => o.start >= h.start && o.start + o.length <= h.start + h.length;
    // Any other name on the line has to be someone in this same fight.
    const others = hits.filter((o) => !inside(o) && fightKey(o.fight) !== fightKey(h.fight));
    if (others.length > 0) continue;
    const extra = new Set<string>([...words(h.fight.fighter), ...words(h.fight.opponent), ...PROP_WORDS]);
    if (!onlyFillerBesides(tokens, taken, extra)) continue;
    if (!accepted.some((a) => fightKey(a.fight) === fightKey(h.fight))) accepted.push(h);
  }
  if (accepted.length === 0) return { status: "none" };
  if (accepted.length === 1) return { status: "resolved", fighter: accepted[0].fight.fighter, opponent: accepted[0].fight.opponent, bet };
  const typed = tokens.slice(firstStart, firstStart + accepted[0].length).join(" ");
  return { status: "ambiguous", typed, candidates: accepted.map((a) => a.fight), bet };
}

// The text a fight prop is stored and graded with.
export function fightPropDescription(fighter: string, opponent: string, bet: FightPropBet): string {
  if (bet.kind === "distance") return `${fighter} vs ${opponent} ${bet.side === "YES" ? "goes the distance" : "doesn't go the distance"}`;
  return `${fighter} vs ${opponent} ${bet.direction === "OVER" ? "Over" : "Under"} ${bet.line} rounds`;
}

// Grades a fight's round total or goes-the-distance bet from the stored fight clock (elapsed and scheduled seconds).
// Null (stays pending) without a clock, without a winner (a draw or no contest is settled by hand), or when the text
// is neither bet.
export function gradeFightTotal(
  betDetail: string,
  line: number | null,
  fight: { homeScore: number; awayScore: number; elapsedSeconds: number | null; scheduledSeconds: number | null }
): "WIN" | "LOSS" | "PUSH" | null {
  const { elapsedSeconds: elapsed, scheduledSeconds: scheduled } = fight;
  if (elapsed === null || scheduled === null || !(elapsed > 0) || !(scheduled > 0)) return null;
  if (fight.homeScore === fight.awayScore) return null;
  const side = fightDistanceSide(betDetail);
  if (side) {
    const wentDistance = elapsed >= scheduled;
    return wentDistance === (side === "YES") ? "WIN" : "LOSS";
  }
  const text = foldDiacritics(betDetail).toLowerCase();
  const direction = /\bover\b|\bo\s?\d/.test(text) ? "OVER" : /\bunder\b|\bu\s?\d/.test(text) ? "UNDER" : null;
  if (!direction || line === null || !(line > 0)) return null;
  const lineSeconds = line * ROUND_SECONDS;
  if (elapsed === lineSeconds) return "PUSH";
  return (elapsed > lineSeconds) === (direction === "OVER") ? "WIN" : "LOSS";
}
