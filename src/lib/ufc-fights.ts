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
};

const NO_WINNER_RESULT = /\b(draw|no contest)\b/i;

function fighterName(c: any): string {
  return String(c?.athlete?.displayName ?? c?.athlete?.fullName ?? "").trim();
}

// Every text ESPN puts on a finished fight that could name its result.
function resultTexts(comp: any): string[] {
  const t = comp?.status?.type ?? {};
  const details = Array.isArray(comp?.details) ? comp.details : [];
  return [t.description, t.detail, t.shortDetail, ...details.map((d: any) => d?.type?.text)].filter(
    (s): s is string => typeof s === "string"
  );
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
function fighterHit(tokens: string[], fight: FightOnSlate): NameHit | null {
  const name = words(fight.fighter);
  if (name.length === 0) return null;
  const full = findPhrase(tokens, name);
  if (full.length > 0) return { fight, start: full[0], length: name.length, tier: "full" };
  if (name.length >= 3) {
    const two = name.slice(-2);
    const hit = findPhrase(tokens, two);
    if (hit.length > 0) return { fight, start: hit[0], length: 2, tier: "surname" };
  }
  const last = name[name.length - 1];
  if (name.length >= 2 && last.length >= 3) {
    const hit = findPhrase(tokens, [last]);
    if (hit.length > 0) return { fight, start: hit[0], length: 1, tier: "surname" };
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
