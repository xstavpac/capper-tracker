// Cross-source team-name matching.
//
// A score / schedule source (ESPN's scoreboard, the MLB Stats API) and the
// odds source (The Odds API) spell a handful of teams differently:
//
//   - accented vs plain:  "Montréal Canadiens"  vs  "Montreal Canadiens"
//   - "St." vs "St":       "St. Louis Blues"     vs  "St Louis Blues"
//
// The Odds API is not even internally consistent about the second one - its
// MLB feed writes "St. Louis Cardinals" with the period, its NHL feed writes
// "St Louis Blues" without. Confirmed live for NHL during the NHL grading
// build; MLB names happen to agree today, so this only bites once a sport
// with a divergent name (NHL: Canadiens, Blues) is graded.
//
// Every join between the two sources compares full team names with `===`
// (deriveLedgerFields, resolveOddsGame, matchScoreToGame, team-tendencies'
// findOddsGameForResult / moneylinePrice / spreadPoint). For a divergent
// team that silently never matches: the finished game gets no
// favTeam/totalLine ledger fields and no team-tendency contribution, and any
// downstream check that assumes `GameResult.favTeam` is string-equal to
// `homeTeam` or `awayTeam` (e.g. decay-delta-backtest) misclassifies fav vs
// dog. This normalizes both sides of such a comparison for matching only -
// the stored / displayed name is always left exactly as the source gave it.
//
// Deliberately NOT fuzzy-match.ts's normalizeName: that strips every
// non-alphanumeric character, which deletes an accented letter entirely
// ("Montréal" -> "montral") rather than folding it to its base letter, so it
// still wouldn't match "Montreal". Diacritics must fold here, not vanish.

import { NCAAB_ODDS_ALIAS_ROWS } from "@/lib/generated/ncaab-odds-aliases.generated";

export function normalizeTeamName(name: string): string {
  return name
    .normalize("NFD")
    // strip the combining diacritical marks NFD just split off (U+0300-U+036F)
    .replace(/\p{M}/gu, "")
    .replace(/\./g, "") // "St." -> "St"
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// Names the folding above cannot reconcile: the two sources use genuinely
// different words for the same team ("App State" vs "Appalachian State"), or
// differ by a character normalizeTeamName deliberately keeps (an apostrophe).
// One table, keyed by The Odds API sport key, each row
// [score-feed spelling, Odds API spelling]. Every spelling here was read off
// the real feeds on 2026-10-12 (ESPN's team list and scoreboards; The Odds
// API's /participants list), not written from memory.
//
// Scoped per league on purpose: a row only ever applies when the caller says
// which league it is comparing within, so an alias can never join teams across
// sports. And each row is a whole-name pair, never a prefix or a nickname:
// "Louisiana Ragin' Cajuns" aliases to "Louisiana Ragin Cajuns" and to nothing
// else, so it cannot match "Louisiana Tech Bulldogs" or "UL Monroe Warhawks".
//
// Montréal/Montreal and "St Louis"/"St. Louis" (NHL) are NOT here - the
// folding above already reconciles them, re-verified against the same feeds.
export const CROSS_SOURCE_TEAM_ALIASES: Record<string, readonly (readonly [scoreFeed: string, oddsApi: string])[]> = {
  americanfootball_ncaaf: [
    // FBS
    ["Sam Houston Bearkats", "Sam Houston State Bearkats"],
    ["App State Mountaineers", "Appalachian State Mountaineers"],
    ["Massachusetts Minutemen", "UMass Minutemen"],
    ["Louisiana Ragin' Cajuns", "Louisiana Ragin Cajuns"],
    ["Southern Miss Golden Eagles", "Southern Mississippi Golden Eagles"],
    ["Hawai'i Rainbow Warriors", "Hawaii Rainbow Warriors"],
    // FCS (they reach the board as an FBS team's opponent)
    ["Youngstown State Penguins", "Youngstown St Penguins"],
    ["The Citadel Bulldogs", "Citadel Bulldogs"],
    ["Nicholls Colonels", "Nicholls State Colonels"],
    ["Houston Christian Huskies", "Houston Baptist Huskies"],
    ["SE Louisiana Lions", "Southeastern Louisiana Lions"],
    ["Southern Jaguars", "Southern University Jaguars"],
    ["Gardner-Webb Runnin' Bulldogs", "Gardner-Webb Runnin Bulldogs"],
    ["Grambling Tigers", "Grambling State Tigers"],
    ["William & Mary Tribe", "William and Mary Tribe"],
    ["Long Island University Sharks", "LIU Sharks"],
    ["McNeese Cowboys", "McNeese State Cowboys"],
  ],
  basketball_nba: [["LA Clippers", "Los Angeles Clippers"]],
  // ESPN -> Odds API, generated from both feeds' team lists by scripts/generate-ncaab-odds-aliases.mjs. Only
  // the names the "state" -> "st" fold in teamNamesMatch cannot reconcile; the fold covers the other ~55.
  basketball_ncaab: NCAAB_ODDS_ALIAS_ROWS,
};

// sportKey -> normalized spelling -> the normalized Odds API spelling it stands for.
const ALIAS_LOOKUP: Record<string, Map<string, string>> = Object.fromEntries(
  Object.entries(CROSS_SOURCE_TEAM_ALIASES).map(([sportKey, rows]) => [
    sportKey,
    new Map(rows.map(([scoreFeed, oddsApi]) => [normalizeTeamName(scoreFeed), normalizeTeamName(oddsApi)])),
  ])
);

// sportKey -> normalized spelling -> both spellings of that row, as written.
const ROW_LOOKUP: Record<string, Map<string, readonly string[]>> = Object.fromEntries(
  Object.entries(CROSS_SOURCE_TEAM_ALIASES).map(([sportKey, rows]) => [
    sportKey,
    new Map(rows.flatMap((row) => row.map((spelling): [string, readonly string[]] => [normalizeTeamName(spelling), row]))),
  ])
);

// The Odds API abbreviates "State" to "St" in college basketball ("Cleveland St
// Vikings") where ESPN spells it out ("Cleveland State Vikings"): about 55 D1
// programs. Folded for matching only, and only for this league: every other
// league compares exactly as before. Only the WHOLE WORD "state" folds, and
// only inside a full-name comparison, so "Michigan" never meets "Michigan
// State" ("michigan" vs "michigan st"), and "St." / "St" elsewhere ("St.
// John's", "St Bonaventure") and "Saint" are left alone (normalizeTeamName has
// already dropped the period). Defined here, not imported from final-pick-gate,
// which imports this file.
const NCAAB_KEY = "basketball_ncaab";

export function foldNcaabState(normalized: string): string {
  return normalized.replace(/\bstate\b/g, "st");
}

// Whether two team names refer to the same team, tolerating the cross-source
// spelling differences documented above. For names that already agree
// exactly (the overwhelming majority) this is identical to `a === b`.
//
// sportKey (The Odds API key, e.g. "americanfootball_ncaaf") turns on that
// league's alias rows. Without it only the folding applies - the behaviour
// every caller had before the alias table existed. basketball_ncaab also folds
// "state" to "st" (foldNcaabState); no other league does.
export function teamNamesMatch(a: string, b: string, sportKey?: string): boolean {
  const na = normalizeTeamName(a);
  const nb = normalizeTeamName(b);
  if (na === nb) return true;
  const aliases = sportKey ? ALIAS_LOOKUP[sportKey] : undefined;
  if (sportKey === NCAAB_KEY) {
    const canon = (n: string) => foldNcaabState(aliases?.get(n) ?? n);
    return canon(na) === canon(nb);
  }
  if (!aliases) return false;
  return (aliases.get(na) ?? na) === (aliases.get(nb) ?? nb);
}

// normalizeTeamName plus apostrophes dropped - for comparing a team name with
// a nickname phrase rather than with another full name. The nickname tables
// (parse-catalog.ts) hold the score feed's spelling lowercased, accent and
// apostrophe included ("san josé state spartans", "hawai'i rainbow warriors"),
// while the Odds API writes neither.
function foldTeamText(text: string): string {
  return normalizeTeamName(text).replace(/['’]/g, "");
}

// Whether a feed's team name ends with a nickname phrase - the test catalog
// import uses to find a pick's game (resolveGameForNickname / resolveGameForTeams
// in odds.ts), which used to be a bare `name.toLowerCase().endsWith(nickname)`.
// That only ever recognised one feed's spelling: the nickname is the score
// feed's ("app state mountaineers"), so a game only the Odds API lists yet -
// a pick posted days before kickoff - never matched for a team the two feeds
// spell differently ("Appalachian State Mountaineers"). Here the name is tried
// under every spelling its league's alias row gives it, and both sides are
// folded, so either feed's game answers to either feed's nickname.
//
// Still a suffix test on a whole alias row: "Louisiana Tech Bulldogs" has no
// row and does not end with "louisiana ragin' cajuns", so it cannot answer to
// Louisiana's nickname.
//
// The suffix must be whole words (endsWithWholeWords): "Charlotte Hornets"
// ends with the letters "nets" and is not the Nets, so a Nets pick could
// attach to a Hornets game.
export function teamNameEndsWith(teamName: string, nickname: string, sportKey?: string): boolean {
  // basketball_ncaab: "state" folds to "st" on both sides (foldNcaabState), so the nickname
  // "cleveland state vikings" answers to the Odds API's "Cleveland St Vikings".
  const fold = sportKey === NCAAB_KEY ? (t: string) => foldNcaabState(foldTeamText(t)) : foldTeamText;
  const nick = fold(nickname);
  if (!nick) return false;
  const row = sportKey ? ROW_LOOKUP[sportKey]?.get(normalizeTeamName(teamName)) : undefined;
  return [teamName, ...(row ?? [])].some((spelling) => endsWithWholeWords(fold(spelling), nick));
}

// Whether `text` ends with `phrase` starting at a word boundary: the phrase
// is the whole text, or the character in front of it is not a letter or digit
// ("brooklyn nets" / "nets" yes, "charlotte hornets" / "nets" no; a hyphen
// counts as a boundary, so "hamilton tiger-cats" ends with "cats"). Both are
// expected already lowercased / folded the same way.
export function endsWithWholeWords(text: string, phrase: string): boolean {
  if (!phrase || !text.endsWith(phrase)) return false;
  const before = text[text.length - phrase.length - 1];
  return before === undefined || !/[\p{L}\p{N}]/u.test(before);
}

// Which side of a resolved game a single-team pick's nickname names - HOME,
// AWAY, or null when it names neither or both. Same alias-aware suffix test
// that found the game (teamNameEndsWith), so a game matched through an alias
// row keeps its side: "los angeles clippers" (the city-key candidate's
// nickname) against ESPN's "LA Clippers" is the Clippers' side, where a bare
// endsWith said neither.
export function sideForNickname(
  game: { homeTeam: string; awayTeam: string },
  nickname: string,
  sportKey?: string
): "HOME" | "AWAY" | null {
  const home = teamNameEndsWith(game.homeTeam, nickname, sportKey);
  const away = teamNameEndsWith(game.awayTeam, nickname, sportKey);
  return home && !away ? "HOME" : away && !home ? "AWAY" : null;
}
