import { foldDiacritics, normalizeName } from "@/lib/fuzzy-match";
import { leagueLabel } from "@/lib/league-label";
import { MAX_STAKE_UNITS } from "@/lib/stake";
import { looksPickLikeHeader } from "@/lib/market-hint";
import { withRegulationPeriod, threeWayToken, threeWayWording } from "@/lib/nhl-three-way";
import {
  parsePlayerProp,
  parseNflNhlPlayerProp,
  pickPeriodFromText,
  isTeamTotalText,
  normalizeMarketShorthand,
  betScope,
  betScopeToken,
  extractLine,
  isOverShorthand,
  isUnderShorthand,
  isSidelessOverUnder,
  stripOverUnderMarket,
  normalizeNPlusPlayerProp,
  parsePlayerPropLine,
  type SegmentPeriod,
  PERIOD_SHORTHAND_RE,
  PICK_EM_TOKEN,
} from "@/lib/bet-line";
import { isKnownFullPlayerName, withRosterName } from "@/lib/player-roster-fallback";
import { findFeedTeamHits, findSharedMascotTeams, type FeedTeam, type FeedTeamHit } from "@/lib/feed-teams";
import { parseNhlPlayerProp } from "@/lib/nhl-prop";
import { parseMlbPlayerProp, normalizeMlbNPlus } from "@/lib/mlb-prop";
import { teamNamesForCode } from "@/lib/team-abbreviations";
import { parseNbaProp, normalizeNbaNPlus, type ParsedNbaProp } from "@/lib/nba-prop";
import { nbaPlayerAliasName } from "@/lib/nba-player-aliases";
import {
  NCAAB_SCHOOLS,
  collegeAliasSchools,
  findCollegeAliasConflict,
  ncaabDisplayName,
  ncaabFootballLevel,
  isNcaabSchoolKey,
} from "@/lib/college-teams";
import { cleanCapperDisplayName } from "@/lib/capper-display-name";
import { parseSlipHeader, type ParsedSlip } from "@/lib/slip-import";
import { splitMlpToken, withBorrowedTeam } from "@/lib/mlp";
import {
  detectUnsupportedProp,
  detectUnsupportedNflStat,
  UNSUPPORTED_PROP_REASONS,
  type UnsupportedPropInfo,
} from "@/lib/unsupported-prop-vocab";

export type ParsedPick = {
  capperName: string;
  sportName: string;
  description: string;
  betType: "SPREAD" | "MONEYLINE" | "TOTAL" | "TEAM_TOTAL" | "PLAYER_PROP" | "NRFI";
  odds: number;
  hasExplicitOdds: boolean;
  totalSide?: "over" | "under";
  units: number;
  // Which slice of the game this pick is scoped to, derived from the text via
  // bet-line.ts's betScope - stored on Pick.period at import (see bulk-picks).
  // "FIRST_HALF" still doubles as MLB's F5. Was a bare isFirstFive boolean
  // before quarter/period grading existed.
  period: SegmentPeriod;
  raw: string;
  ambiguous?: AmbiguousOption[];
  // The AMBIGUOUS_NICKNAMES key (e.g. "cardinals") that produced `ambiguous`,
  // set alongside it - lets a caller group every pick sharing the same
  // ambiguous team across one catalog paste, so resolving one resolves all
  // of them instead of asking about the same name repeatedly.
  ambiguousKey?: string;
  // The bet type/line inferred from the pick's OWN text, independent of
  // which league it resolves to - computed once here (via the same
  // parsePickText/extractLine parseCatalog already uses for every resolved
  // pick, not a second parser) so the disambiguation-line-plausibility
  // filter can compare a real line against each candidate's realistic range
  // without re-parsing raw text itself. Only set (non-undefined) alongside
  // `ambiguous`; ambiguousLine is null when the bet type has no numeric line
  // (moneyline, player prop) or none could be parsed - the plausibility
  // filter treats that as "nothing to check" and passes every candidate
  // through unfiltered.
  ambiguousBetType?: ParsedPick["betType"];
  ambiguousLine?: number | null;
  // True when the same text scopes the bet to part of a game ("1P", "F5",
  // "1st half"). The plausibility filter needs it: a full-game total's
  // minimum doesn't apply to a slice of the game.
  ambiguousPartialGame?: boolean;
  // Set by promoteSharedCollegePick: the pick exactly as it parsed before a
  // shared college school became a question. Choosing a league restores it with
  // that league's sport, so NCAAF comes back byte-for-byte what it always was.
  sharedCollegeBase?: ParsedPick;
  // True when the pick's sport came from the capper's section header ("CBB",
  // "College Football") above it rather than from the line. The capper named the
  // league, so promoteSharedCollegePick treats it like a code on the line: a shared
  // school stays in that league and never becomes a question. Absent otherwise.
  sportExplicit?: boolean;
  // The league a code on the line (or a section header) named when the parser read the pick as another league: a
  // quarter under "cbb" on a school that also plays football is read as that football pick, since basketball plays
  // halves. The import's league check (league-line-fit.ts) treats it as the line's code. Absent otherwise.
  leagueHint?: string;
  // A person chose this pick's league (an answer to the import screen's team question). The import's league check
  // never second-guesses it. Absent otherwise.
  leagueChosen?: boolean;
  // Set when the line was just one team with no market, read under an active
  // capper as that team's moneyline (the header rule's bare-team exception). The
  // line could instead be a capper's name, so the import preview offers a toggle
  // back to a header and the review queue can show the flag.
  fromBareTeamLine?: boolean;
  // Team nicknames found in the raw text, e.g. from "Over 9.5 (Angels/Orioles)"
  // or "Cardinals vs Panthers". Captured before parens/odds get stripped out of
  // `description`, so game resolution still has both teams even for bets (like
  // Totals) whose team info lives only inside that annotation.
  teamNicknames: string[];
  // 1 or 2, extracted from an explicit doubleheader marker in the pick's own
  // text ("Game Two", "G2", "nightcap", ...- see extractGameNumber) and
  // stripped out of `description` before any other parsing runs, so it can
  // never be misread as a spread/total/prop number. Null for every pick with
  // no such marker - resolution then falls back to PR #105's existing
  // doubleheader flag (refuses to guess) rather than trusting a start-time
  // guess. See resolveGameAndOdds (bulk-picks.ts) and pickBestScheduleCandidate
  // (server/data/odds.ts) for how this is actually used to resolve a game.
  gameNumber: 1 | 2 | null;
  // Set by resolveAmbiguousPick when the chosen answer leaves the pick's text
  // unreadable: a bare "1P"/"2P"/"3P" is a hockey period only in the NHL, so a
  // line with one that resolves to any other sport can't be stored as a
  // full-game bet. A pick carrying this goes to the unresolved list (with this
  // as its reason), never to the import. Absent otherwise.
  unresolvedReason?: string;
};

// A leg fragment that is really the tail of a combined stat ("Tatum 20+ Reb + Ast + Celtics ML mlp" splits into
// "Tatum 20+ Reb", "Ast" and "Celtics ML"): it starts with a stat word, so it goes back onto the leg before it.
const STAT_CONTINUATION_RE =
  /^(?:pts|points?|reb(?:ounds?|s)?|boards|asts?|assists?|stl|steals?|blk|blocks?|3pm|threes|sog|shots(?:\s+on\s+goal)?|hits|runs|rbis?|yds|yards|tds?|receptions|rec)\b/i;
const LEADING_LEAGUE_CODE = /^(NFL|NBA|MLB|NHL|NCAAF|NCAAB|NCAAM|WNBA|CBB|CFB|KBO)\b\s*[:\-–—]?\s*/i;

// A player prop written with its league's code first ("NHL Tim Stützle Anytime Goal Scorer +209", "nfl: Josh Allen
// o250.5 pass yds", "MLB Chris Sale o5.5 K") and no team named. Without the code such a line is parked in
// `unresolved` for the roster pass, which finds the player's team. With it, the line used to become a pick with no
// team at all, which the import can never match to a game ("couldn't match to today's schedule"). Now the code goes
// to the roster pass with the line (unresolvedCodes) and limits it to that league's roster, the way a CBB / NCAAF
// code keeps a shared school in that league. null for any other line: a prop that names a team keeps the ordinary
// path. (NBA props are parked before this check whatever the line says - see parseSupportedNbaProp in parseCatalog.)
export type PropLineCode = "NFL" | "NHL" | "MLB";
export function codedPlayerPropLeague(text: string): PropLineCode | null {
  const trimmed = text.trim();
  const code = LEADING_LEAGUE_CODE.exec(trimmed);
  if (!code) return null;
  const league = code[1].toUpperCase();
  if (league !== "NFL" && league !== "NHL" && league !== "MLB") return null;
  const body = trimmed.slice(code[0].length).trim();
  // A stat with no grader ("receiving targets") keeps its own unsupported reason, never a roster lookup.
  if (!body || findTeamNicknames(body, league).length > 0 || detectUnsupportedPropLine(trimmed)) return null;
  const prop = league === "NFL" ? parsePlayerProp(body) : league === "NHL" ? parseNhlPlayerProp(body) : parseSupportedMlbProp(body);
  return prop ? league : null;
}

// The text after a line's leading league code, for the roster pass, which is told the code separately.
export function withoutLeadingLeagueCode(text: string): string {
  const trimmed = text.trim();
  const code = LEADING_LEAGUE_CODE.exec(trimmed);
  return code ? trimmed.slice(code[0].length).trim() : trimmed;
}

// The one MLP rule (lib/mlp.ts): ANY line with the word "MLP" in it (any case) is one bet, split on " + " (a plus with
// a space on both sides - never the sign of "+12.5") into its legs. The parser reads the line as a header for the MLP
// followed by one line per leg; each leg is then read exactly like a single pick (its own league, team, market), and
// the import keeps the legs together as ONE pick (never singles, never a parlay_bets row).
//   - the MLP token and what is written with it for the whole bet - units ("MLP 2u") and price ("MLP +250") - come
//     off the line first (splitMlpToken)
//   - a league code leading the line ("NFL 49ers +10.5 + Over 42.5 MLP") goes on every leg
//   - a leg that is the tail of a combined stat ("Tatum 20+ Reb + Ast + Celtics ML") goes back onto the leg before it
//   - a bare total leg ("Over 42.5") takes the team of the leg before it (withBorrowedTeam: that game's total)
// A line with one part only ("Seahawks +3.5 MLP") still comes back, with one leg: the import screen holds it as a
// question ("Only 1 leg found in this MLP"). null for a line without the word, and for a line that is exactly one of
// the user's saved capper names.
export type ExpandedMlpLine = { legs: string[]; units: number | null; odds: number | null };
export function expandMlpLine(line: string, knownCapperNames: readonly string[] = []): ExpandedMlpLine | null {
  const parts = splitMlpToken(line);
  if (!parts) return null;
  const normalized = normalizeName(line);
  if (knownCapperNames.some((n) => normalizeName(n) === normalized)) return null;
  let body = parts.body;
  const code = LEADING_LEAGUE_CODE.exec(body);
  if (code) body = body.slice(code[0].length);
  const legs: string[] = [];
  for (const part of body.split(/\s+\+\s+/).map((x) => x.trim())) {
    if (!part) continue;
    if (legs.length > 0 && STAT_CONTINUATION_RE.test(part)) legs[legs.length - 1] += " + " + part;
    else legs.push(withBorrowedTeam(part, legs[legs.length - 1] ?? null));
  }
  if (legs.length === 0) return null;
  const prefix = code ? code[1].toUpperCase() + " " : "";
  return { legs: legs.map((leg) => prefix + leg), units: parts.units, odds: parts.odds };
}

type TeamEntry = [string, string];

// One resolvable possibility for an ambiguous nickname - `nickname` is the
// canonical disambiguated phrase (matches a DISAMBIGUATED_TEAMS entry) so
// resolving a pick can plug it straight into teamNicknames without having to
// re-derive it from `label` by parsing text back out of a display string.
//
// A "which player?" option also carries `playerName` (the roster's name, for
// the prompt's wording) and, when the typed name was only a near-miss of it,
// `typedName`: choosing that option then puts the roster's name in the
// pick's text in place of the typed one (see resolveAmbiguousPick).
// opponent: a two-city matchup's question ("Detroit vs Chicago") offers whole games, one per league both cities
// play in. nickname is the first-named city's team there, opponent the other city's; answering it matches both.
export type AmbiguousOption = { label: string; sport: string; nickname: string; opponent?: string; playerName?: string; typedName?: string };

const KNOWN_SPORTS = [
  "WNBA", "NCAAF", "NCAAB", "MLB", "NBA", "NHL", "NFL", "CFL", "MLS", "UFC", "MMA",
  "PGA", "ATP", "WTA", "EPL", "LA LIGA", "SERIE A", "BUNDESLIGA", "LIGUE 1",
  "CHAMPIONS LEAGUE", "KBO",
];

// A small, exact-match list of section labels cappers paste as boilerplate
// between their name and their actual picks ("Full Card" seen in a real
// catalog) - never a capper name, never a pick, so a line matching one of
// these (whole line, case-insensitive) is skipped entirely: currentCapper is
// left exactly as it was, nothing is added to results or unresolved. Kept
// small and exact rather than guessed broadly - add to this only from a
// confirmed real example, the same standard as every other list in this file.
const BOILERPLATE_LABELS = new Set(["full card"]);

// Same idea as BOILERPLATE_LABELS above, but for the "Play of the Day" family
// of pick-highlight labels cappers paste directly under their name, before
// the actual pick line - confirmed real example: "Play of the Month" sitting
// between "Out of Line Bets" and its real pick "Lorenzo Musetti ML (6u)".
// Without this, "Play of the Month" fell through every other check (it
// doesn't look like a pick, so detectSport's nickname fallback and the
// pick-detection branches below are both gated off) all the way to the
// generic "unrecognized line -> new capper name" fallback at the bottom of
// the loop, silently overwriting currentCapper and misattributing every pick
// under it. Matched as a whole line (case-insensitive), same as
// isBoilerplateLabel, so it can't eat a real pick or name that merely
// contains one of these words.
const LABEL_LINE_PATTERN = /^(?:play|pick|lock)\s+of\s+the\s+(?:day|week|month|year)$|^best\s+bets?$/i;

function isBoilerplateLabel(text: string): boolean {
  const trimmed = text.toLowerCase().trim();
  return BOILERPLATE_LABELS.has(trimmed) || LABEL_LINE_PATTERN.test(trimmed);
}

// A capper's section header: a line that is only a college league's name ("CBB",
// "College Basketball", "🏀 CFB Picks 🏀"), written above that league's picks
// because the schools' names are shared between football and basketball. Matched
// as a whole line once the emoji / punctuation around it is stripped, so a capper
// name that merely contains one of these words ("Five Star CBB") is not a header.
const SECTION_HEADER =
  /^(?:(cbb|ncaab|ncaam|ncaa basketball|college basketball|college hoops|men'?s college basketball)|(cfb|ncaaf|college football))(?: (?:picks|plays|bets|card))?$/i;

export function sectionHeaderSport(line: string): "NCAAB" | "NCAAF" | null {
  const core = line.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "").replace(/\s+/g, " ");
  const m = SECTION_HEADER.exec(core);
  if (!m) return null;
  return m[1] ? "NCAAB" : "NCAAF";
}

// Shorthand cappers write on the line itself for the two college leagues. Read
// like the league's own code, after KNOWN_SPORTS, so "NCAAB" is still preferred
// when both appear. NCAAM (men's college basketball) is CBB's other spelling.
const LEAGUE_CODE_ALIASES: [RegExp, string][] = [
  [/\bcbb\b/i, "NCAAB"],
  [/\bncaam\b/i, "NCAAB"],
  [/\bcfb\b/i, "NCAAF"],
];

// "cardinals" is deliberately excluded here - it's ambiguous with NFL (see
// AMBIGUOUS_NICKNAMES) and must fall through to that check instead of always
// resolving to MLB. "St Louis Cardinals" is still reachable via DISAMBIGUATED_TEAMS.
// "tigers" and "twins" are excluded for the same reason - both now collide
// with a KBO team (KIA Tigers, LG Twins); see AMBIGUOUS_NICKNAMES.
const MLB_TEAMS = [
  "diamondbacks", "braves", "orioles", "red sox", "cubs", "white sox", "reds",
  "guardians", "rockies", "astros", "royals", "angels", "dodgers",
  "marlins", "brewers", "mets", "yankees", "athletics", "phillies",
  "pirates", "padres", "mariners", "rays", "blue jays", "nationals",
];

const NBA_TEAMS = [
  "hawks", "celtics", "nets", "hornets", "bulls", "cavaliers", "mavericks",
  "nuggets", "pistons", "warriors", "rockets", "pacers", "clippers", "lakers",
  "grizzlies", "heat", "bucks", "timberwolves", "pelicans", "knicks", "thunder",
  "magic", "76ers", "sixers", "suns", "trail blazers", "blazers", "spurs",
  "raptors", "jazz", "wizards",
];

// "panthers" is deliberately excluded here - it's ambiguous with NHL (see
// AMBIGUOUS_NICKNAMES) and must fall through to that check instead of always
// resolving to NFL. "Carolina Panthers" is still reachable via DISAMBIGUATED_TEAMS.
// "bears", "lions", and "eagles" are excluded for the same reason - all three
// now collide with a KBO team (Doosan Bears, Samsung Lions, Hanwha Eagles);
// see AMBIGUOUS_NICKNAMES. "jets" is excluded too - it collides with NHL's
// Winnipeg Jets (confirmed a real, currently-tracked team, not hypothetical
// - see the "sport not tracked" grading-bug investigation), same treatment.
const NFL_TEAMS = [
  "falcons", "ravens", "bills", "bengals", "browns",
  "cowboys", "broncos", "packers", "texans", "colts", "jaguars",
  "chiefs", "raiders", "chargers", "rams", "dolphins", "vikings", "patriots",
  "saints", "steelers", "49ers", "niners", "seahawks",
  "buccaneers", "titans", "commanders",
];

// "jets" is deliberately excluded here - it's ambiguous with NFL's New York
// Jets (see AMBIGUOUS_NICKNAMES) and must fall through to that check instead
// of always resolving to whichever league's array happened to list it first.
// "Winnipeg Jets" is still reachable via DISAMBIGUATED_TEAMS. "coyotes" is
// kept even though the Arizona Coyotes relocated and rebranded to Utah
// Mammoth - a capper referencing old game history/props by the former name
// should still resolve, and "coyotes" doesn't collide with anything else.
const NHL_TEAMS = [
  "ducks", "coyotes", "bruins", "sabres", "flames", "hurricanes", "blackhawks",
  "avalanche", "blue jackets", "stars", "red wings", "oilers", "wild",
  "canadiens", "predators", "devils", "islanders", "senators", "flyers",
  "penguins", "sharks", "kraken", "blues", "lightning", "maple leafs",
  "canucks", "golden knights", "capitals", "mammoth",
];

// "liberty" deliberately excluded - it collides with NCAAF's Liberty Flames,
// and during the ~5 months WNBA and NCAAF seasons overlap a bare "Liberty"
// pick is far more often the Flames than the NY Liberty. Bare "Liberty"
// resolves via AMBIGUOUS_NICKNAMES (schedule-first hierarchy - see
// ambiguous-hierarchy.ts); "New York Liberty" typed in full resolves via
// DISAMBIGUATED_TEAMS below, and "Liberty Flames" via NCAAF pass 0.
const WNBA_TEAMS = [
  "dream", "sky", "sun", "fever", "aces", "mercury", "lynx",
  "valkyries", "wings", "mystics", "storm", "sparks", "fire", "tempo",
];

// "lions" deliberately excluded - BC Lions collides with NFL's Detroit Lions,
// same "let it fall through rather than always resolving to one sport"
// reasoning as cardinals/panthers/giants above. Bare "Lions" stays NFL/KBO-
// ambiguous; the city-qualified "BC Lions" resolves via DISAMBIGUATED_TEAMS
// below. Adding BC Lions as a third bare AMBIGUOUS_NICKNAMES option waits for
// CFL to gain real schedule data (LIVE_SPORTS + SPORT_SEASON_CONFIG at
// enable time) - until then there'd be no way to disambiguate it.
//
// "red blacks" (two words) is listed alongside "redblacks": The Odds API's
// spelling of the Ottawa team is unconfirmed (no Ottawa game in the slate
// during the CFL grading build) and could be either, and without the
// two-word form a pick written "Ottawa Red Blacks" mis-parses as a tennis
// player ("Blacks") - a real latent bug. Both forms resolve to CFL.
const CFL_TEAMS = [
  "redblacks", "red blacks", "blue bombers", "roughriders", "argonauts", "elks",
  "alouettes", "stampeders", "tiger-cats",
];

const AMBIGUOUS_NICKNAMES: Record<string, AmbiguousOption[]> = {
  cardinals: [
    // The period matters here: this nickname feeds straight into
    // resolveGameForNickname's `g.homeTeam.toLowerCase().endsWith(nickname)`
    // check against the live schedule, where the real team name is always
    // "St. Louis Cardinals" (with the period) - a period-less nickname
    // silently never matches, unlike every other AMBIGUOUS_NICKNAMES entry
    // (none of which have punctuation in their real team name).
    { label: "St. Louis Cardinals (MLB)", sport: "MLB", nickname: "st. louis cardinals" },
    { label: "Arizona Cardinals (NFL)", sport: "NFL", nickname: "arizona cardinals" },
  ],
  rangers: [
    { label: "Texas Rangers (MLB)", sport: "MLB", nickname: "texas rangers" },
    { label: "New York Rangers (NHL)", sport: "NHL", nickname: "new york rangers" },
  ],
  kings: [
    { label: "Sacramento Kings (NBA)", sport: "NBA", nickname: "sacramento kings" },
    { label: "Los Angeles Kings (NHL)", sport: "NHL", nickname: "los angeles kings" },
  ],
  panthers: [
    { label: "Carolina Panthers (NFL)", sport: "NFL", nickname: "carolina panthers" },
    { label: "Florida Panthers (NHL)", sport: "NHL", nickname: "florida panthers" },
  ],
  giants: [
    { label: "San Francisco Giants (MLB)", sport: "MLB", nickname: "san francisco giants" },
    { label: "New York Giants (NFL)", sport: "NFL", nickname: "new york giants" },
    { label: "Lotte Giants (KBO)", sport: "KBO", nickname: "lotte giants" },
  ],
  // The following five keys exist solely because of KBO team-name collisions
  // (see KBO_TEAMS/DISAMBIGUATED_TEAMS above) - each bare nickname used to
  // resolve straight to its one US-league team in MLB_TEAMS/NFL_TEAMS; now
  // that a KBO team shares the same bare nickname, it must fall through to
  // here (and from there to the schedule/season/pick-context hierarchy in
  // ambiguous-hierarchy.ts, or a manual choice) instead of silently
  // guessing. A capper naming the city too ("Doosan Bears") never reaches
  // this - it resolves directly via DISAMBIGUATED_TEAMS.
  bears: [
    { label: "Chicago Bears (NFL)", sport: "NFL", nickname: "chicago bears" },
    { label: "Doosan Bears (KBO)", sport: "KBO", nickname: "doosan bears" },
  ],
  twins: [
    { label: "Minnesota Twins (MLB)", sport: "MLB", nickname: "minnesota twins" },
    { label: "LG Twins (KBO)", sport: "KBO", nickname: "lg twins" },
  ],
  lions: [
    { label: "Detroit Lions (NFL)", sport: "NFL", nickname: "detroit lions" },
    { label: "Samsung Lions (KBO)", sport: "KBO", nickname: "samsung lions" },
  ],
  eagles: [
    { label: "Philadelphia Eagles (NFL)", sport: "NFL", nickname: "philadelphia eagles" },
    { label: "Hanwha Eagles (KBO)", sport: "KBO", nickname: "hanwha eagles" },
  ],
  tigers: [
    { label: "Detroit Tigers (MLB)", sport: "MLB", nickname: "detroit tigers" },
    { label: "KIA Tigers (KBO)", sport: "KBO", nickname: "kia tigers" },
  ],
  // Confirmed a real, currently-tracked collision (not hypothetical) during
  // the "sport not tracked" grading-bug investigation - both are real teams
  // with real games in this app's own live odds data, and bare "jets" was
  // silently always resolving NFL regardless (NFL_TEAMS happened to be
  // spread into TEAM_SPORT_ENTRIES before NHL_TEAMS, and same-length entries
  // keep their original order in the length-sort).
  jets: [
    { label: "New York Jets (NFL)", sport: "NFL", nickname: "new york jets" },
    { label: "Winnipeg Jets (NHL)", sport: "NHL", nickname: "winnipeg jets" },
  ],
  // "Bucs" is shared slang for the Tampa Bay Buccaneers (NFL) and the
  // Pittsburgh Pirates (MLB) - real reported friction: a bare "Bucs ML" was
  // routing to `unresolved` ("add manually"), forcing the capper to spell out
  // "Buccaneers". It was deliberately kept OUT of PRO_TEAM_ALIASES for exactly
  // this collision; the schedule -> season -> pick-context hierarchy handles it
  // the same way `jets` / `panthers` are. "Pirates" and "Buccaneers" spelled
  // out still resolve directly (each is unambiguous) - only the shared short
  // form comes here. The two full team names are the live-schedule spellings
  // the hierarchy's endsWith check needs. NFL (Sep-Feb) and MLB (Apr-Oct)
  // overlap Sep/Oct, so the calendar can't settle it in that window - the
  // schedule check (which of the two actually plays that day) usually can, and
  // if not it surfaces for a one-click choice.
  bucs: [
    { label: "Tampa Bay Buccaneers (NFL)", sport: "NFL", nickname: "tampa bay buccaneers" },
    { label: "Pittsburgh Pirates (MLB)", sport: "MLB", nickname: "pittsburgh pirates" },
  ],
  // A city-only reference to a Boston team - three sports, told apart by the
  // schedule -> season -> pick-context hierarchy in ambiguous-hierarchy.ts,
  // same as every entry above. Added because "Shark - Boston Over 7.5" (a Red
  // Sox total) was mistagging as a phantom ATP tennis pick - "boston" is in
  // no nickname list, so it fell all the way through to findPlayerPick.
  // Originally the only bare CITY name in this table; generalized below (see
  // "Bare CITY names" block after `liberty`) to every other pro-sports city
  // this app tracks, the same way this entry already worked.
  boston: [
    { label: "Boston Red Sox (MLB)", sport: "MLB", nickname: "red sox" },
    { label: "Boston Celtics (NBA)", sport: "NBA", nickname: "celtics" },
    { label: "Boston Bruins (NHL)", sport: "NHL", nickname: "bruins" },
  ],
  // "Trojans" is shared by two real, tracked FBS schools (USC, Troy) - a
  // bare "Trojans -22.5" was falling all the way through to the phantom-ATP
  // fallback (same failure mode SPORTS_PLACE_NAMES/findPlayerPick guard
  // against below), since NCAAF_SCHOOLS is deliberately keyed by school
  // name, never bare mascot (see its own header comment), so this nickname
  // was registered nowhere at all - unlike Tigers/Bears/Wildcats/etc, whose
  // NCAAF collisions were at least considered (see PART D(b) in the test
  // file). No text-based heuristic can pick USC vs Troy from the bare word
  // alone, so - same as every entry above - this surfaces for a manual
  // choice instead of guessing. "USC Trojans"/"Troy Trojans" (school name
  // stated) never reach here at all: detectSport's NCAAF pass already
  // resolves those confidently, and this table is only consulted after
  // detectSport fails to find a sport.
  //
  // `nickname` is the real, full team name (canonical ESPN suffix for the
  // NCAAF sides) - the disambiguation hierarchy's schedule check and
  // bulk-picks.ts's lookupGame both `endsWith`-match it against the live
  // schedule directly, no NCAAF_CANONICAL_SUFFIX round-trip needed. Same
  // shape as every other entry in this table (all use the full team name).
  trojans: [
    { label: "USC Trojans (NCAAF)", sport: "NCAAF", nickname: "usc trojans" },
    { label: "Troy Trojans (NCAAF)", sport: "NCAAF", nickname: "troy trojans" },
  ],
  // "Liberty" collides across two real, tracked, currently-in-season teams:
  // WNBA's New York Liberty and NCAAF's Liberty Flames. It used to resolve
  // silently to WNBA (WNBA_TEAMS was spread into TEAM_SPORT_ENTRIES first) -
  // a wrong-import risk for the ~5 months the seasons overlap, since a bare
  // "Liberty" pick in that window is far more often the Flames. Now it goes
  // through the schedule-first hierarchy (ambiguous-hierarchy.ts): whichever
  // one actually has a game resolves it, calendar season only as a
  // fallback, prompt only if both are genuinely playing. "Liberty Flames" /
  // "New York Liberty" typed in full still resolve directly (pass 0 /
  // DISAMBIGUATED_TEAMS).
  liberty: [
    { label: "New York Liberty (WNBA)", sport: "WNBA", nickname: "new york liberty" },
    { label: "Liberty Flames (NCAAF)", sport: "NCAAF", nickname: "liberty flames" },
  ],

  // ---- Bare CITY names, generalizing the "boston" entry above ----
  // Before this, a bare city with no nickname ("Chicago -6.5", "New York
  // ML") always fell all the way through detectSport with no sport, then hit
  // the SPORTS_PLACE_NAMES guard in findPlayerPick and landed in
  // `unresolved` ("add manually") no matter how many real, currently-tracked
  // franchises that city has. Each city below now runs the exact same
  // schedule -> season -> pick-context hierarchy as every shared-nickname
  // entry above (ambiguous-hierarchy.ts): every one of its tracked
  // franchises across MLB/NBA/NFL/NHL/WNBA/CFL becomes a candidate, and the
  // hierarchy narrows it the same way it already narrows "Cardinals" or
  // "Bucs" - never a silent "this city always means team X" shortcut, and
  // never auto-picked just because a city has one obviously-bigger team. A
  // city with only one tracked franchise (e.g. "green bay") still goes
  // through this same pipeline with a single-element candidate list, rather
  // than being special-cased as an unambiguous nickname.
  //
  // A city whose bare name is ALSO an NCAAF_SCHOOLS key (arizona, buffalo,
  // charlotte, cincinnati, colorado, houston, indiana, memphis, miami,
  // minnesota, pittsburgh, tennessee, texas, utah, washington, florida) used
  // to be deliberately EXCLUDED from this promotion, on the theory that
  // detectSport's pass 1/2 already resolves a bare one of those straight to
  // its NCAAF school (a case that "already succeeds") and adding the same
  // bare string as an AMBIGUOUS_NICKNAMES key would make detectSport's own
  // `if (AMBIGUOUS_NICKNAMES[phrase]) continue` guard (see pass 1 above) skip
  // that NCAAF match entirely - "fixing" a case that wasn't broken.
  //
  // That reasoning had a real hole: "already succeeds" only meant detectSport
  // returned SOME sport with total confidence - it never checked whether the
  // bare word was ALSO a real, currently-tracked pro franchise's own brand
  // name, which every one of these is (Pittsburgh Pirates/Steelers/Penguins,
  // Texas Rangers, Miami Dolphins/Heat/Marlins, Florida Panthers, Washington
  // Commanders/Wizards/Capitals/Nationals/Mystics, and so on). Two real
  // reported mis-imports proved this out: "Texas Moneyline" (a Rangers pick,
  // days-old and already played) silently attached to a future NCAAF
  // Longhorns game, and "Pittsburgh Moneyline" (a Pirates pick) silently
  // attached to a future NCAAF Panthers game - both graded against the wrong
  // outcome with no warning, no clarification question, and no
  // unresolved/manual-review flag. "washington" was already flagged here as
  // this exact gap before the fix (bare "Washington" resolving to the
  // Huskies ahead of DC's five pro franchises); the other 15 have the
  // identical shape and are fixed the same way. Every one of these 16 is now
  // a real AMBIGUOUS_NICKNAMES key below, its NCAAF school included as one
  // candidate alongside every pro franchise that is genuinely branded with
  // that bare word (NOT every pro franchise merely located in that city - a
  // team branded by its own city, like Detroit's Lions/Tigers/Pistons/Red
  // Wings, isn't a candidate for a DIFFERENT city/state's bare-word key).
  // This is exactly the mechanism a genuinely ambiguous nickname
  // (Cardinals/Bucs/Jets) already uses - no new inference, just the same
  // promotion Chicago/Boston/Atlanta/etc. already got, extended to the
  // cities an incomplete exclusion list had left out.
  //
  // Every nickname below is the real, full live-schedule team name (same
  // convention as every entry above) - including the two cases where that
  // name does NOT simply prefix with the city that triggers it:
  // "vegas golden knights" (the franchise dropped "Las" from its own name)
  // and "indiana pacers"/"indiana fever" (both officially "Indiana", not
  // "Indianapolis", even though "Indianapolis" is the city a capper types).
  // "st louis"/"st. louis" and "tampa"/"tampa bay" are listed as separate
  // keys for the same set of candidates, covering both real spellings
  // cappers use for one metro.
  anaheim: [{ label: "Anaheim Ducks (NHL)", sport: "NHL", nickname: "anaheim ducks" }],
  // Phoenix Suns/Mercury and the (relocated) NHL side are branded by their
  // own city (Phoenix) or now Utah - only the Diamondbacks/Cardinals are
  // actually branded "Arizona", alongside the NCAAF school.
  arizona: [
    { label: "Arizona Diamondbacks (MLB)", sport: "MLB", nickname: "arizona diamondbacks" },
    { label: "Arizona Cardinals (NFL)", sport: "NFL", nickname: "arizona cardinals" },
    { label: "Arizona Wildcats (NCAAF)", sport: "NCAAF", nickname: "arizona wildcats" },
  ],
  atlanta: [
    { label: "Atlanta Braves (MLB)", sport: "MLB", nickname: "atlanta braves" },
    { label: "Atlanta Falcons (NFL)", sport: "NFL", nickname: "atlanta falcons" },
    { label: "Atlanta Hawks (NBA)", sport: "NBA", nickname: "atlanta hawks" },
    { label: "Atlanta Dream (WNBA)", sport: "WNBA", nickname: "atlanta dream" },
  ],
  baltimore: [
    { label: "Baltimore Orioles (MLB)", sport: "MLB", nickname: "baltimore orioles" },
    { label: "Baltimore Ravens (NFL)", sport: "NFL", nickname: "baltimore ravens" },
  ],
  brooklyn: [{ label: "Brooklyn Nets (NBA)", sport: "NBA", nickname: "brooklyn nets" }],
  buffalo: [
    { label: "Buffalo Bills (NFL)", sport: "NFL", nickname: "buffalo bills" },
    { label: "Buffalo Sabres (NHL)", sport: "NHL", nickname: "buffalo sabres" },
    { label: "Buffalo Bulls (NCAAF)", sport: "NCAAF", nickname: "buffalo bulls" },
  ],
  calgary: [
    { label: "Calgary Flames (NHL)", sport: "NHL", nickname: "calgary flames" },
    { label: "Calgary Stampeders (CFL)", sport: "CFL", nickname: "calgary stampeders" },
  ],
  carolina: [
    { label: "Carolina Panthers (NFL)", sport: "NFL", nickname: "carolina panthers" },
    { label: "Carolina Hurricanes (NHL)", sport: "NHL", nickname: "carolina hurricanes" },
  ],
  charlotte: [
    { label: "Charlotte Hornets (NBA)", sport: "NBA", nickname: "charlotte hornets" },
    { label: "Charlotte 49ers (NCAAF)", sport: "NCAAF", nickname: "charlotte 49ers" },
  ],
  chicago: [
    { label: "Chicago Cubs (MLB)", sport: "MLB", nickname: "chicago cubs" },
    { label: "Chicago White Sox (MLB)", sport: "MLB", nickname: "chicago white sox" },
    { label: "Chicago Bears (NFL)", sport: "NFL", nickname: "chicago bears" },
    { label: "Chicago Bulls (NBA)", sport: "NBA", nickname: "chicago bulls" },
    { label: "Chicago Blackhawks (NHL)", sport: "NHL", nickname: "chicago blackhawks" },
    { label: "Chicago Sky (WNBA)", sport: "WNBA", nickname: "chicago sky" },
  ],
  cincinnati: [
    { label: "Cincinnati Reds (MLB)", sport: "MLB", nickname: "cincinnati reds" },
    { label: "Cincinnati Bengals (NFL)", sport: "NFL", nickname: "cincinnati bengals" },
    { label: "Cincinnati Bearcats (NCAAF)", sport: "NCAAF", nickname: "cincinnati bearcats" },
  ],
  cleveland: [
    { label: "Cleveland Guardians (MLB)", sport: "MLB", nickname: "cleveland guardians" },
    { label: "Cleveland Browns (NFL)", sport: "NFL", nickname: "cleveland browns" },
    { label: "Cleveland Cavaliers (NBA)", sport: "NBA", nickname: "cleveland cavaliers" },
  ],
  // Denver's NBA/NFL teams are branded by the city, not the state - only the
  // Rockies/Avalanche/Buffaloes use "Colorado" as their own name.
  colorado: [
    { label: "Colorado Rockies (MLB)", sport: "MLB", nickname: "colorado rockies" },
    { label: "Colorado Avalanche (NHL)", sport: "NHL", nickname: "colorado avalanche" },
    { label: "Colorado Buffaloes (NCAAF)", sport: "NCAAF", nickname: "colorado buffaloes" },
  ],
  columbus: [{ label: "Columbus Blue Jackets (NHL)", sport: "NHL", nickname: "columbus blue jackets" }],
  dallas: [
    { label: "Dallas Cowboys (NFL)", sport: "NFL", nickname: "dallas cowboys" },
    { label: "Dallas Mavericks (NBA)", sport: "NBA", nickname: "dallas mavericks" },
    { label: "Dallas Stars (NHL)", sport: "NHL", nickname: "dallas stars" },
    { label: "Dallas Wings (WNBA)", sport: "WNBA", nickname: "dallas wings" },
  ],
  denver: [
    { label: "Denver Broncos (NFL)", sport: "NFL", nickname: "denver broncos" },
    { label: "Denver Nuggets (NBA)", sport: "NBA", nickname: "denver nuggets" },
  ],
  detroit: [
    { label: "Detroit Lions (NFL)", sport: "NFL", nickname: "detroit lions" },
    { label: "Detroit Tigers (MLB)", sport: "MLB", nickname: "detroit tigers" },
    { label: "Detroit Pistons (NBA)", sport: "NBA", nickname: "detroit pistons" },
    { label: "Detroit Red Wings (NHL)", sport: "NHL", nickname: "detroit red wings" },
  ],
  edmonton: [
    { label: "Edmonton Oilers (NHL)", sport: "NHL", nickname: "edmonton oilers" },
    { label: "Edmonton Elks (CFL)", sport: "CFL", nickname: "edmonton elks" },
  ],
  // Miami/Tampa Bay/Orlando's teams are branded by their own city - only the
  // NHL's Panthers use "Florida" as their own name, alongside the NCAAF
  // school. Previously misfiled in US_STATE_NAMES on the wrong assumption no
  // Florida pro franchise used the bare state name.
  florida: [
    { label: "Florida Panthers (NHL)", sport: "NHL", nickname: "florida panthers" },
    { label: "Florida Gators (NCAAF)", sport: "NCAAF", nickname: "florida gators" },
  ],
  "golden state": [
    { label: "Golden State Warriors (NBA)", sport: "NBA", nickname: "golden state warriors" },
    { label: "Golden State Valkyries (WNBA)", sport: "WNBA", nickname: "golden state valkyries" },
  ],
  "green bay": [{ label: "Green Bay Packers (NFL)", sport: "NFL", nickname: "green bay packers" }],
  hamilton: [{ label: "Hamilton Tiger-Cats (CFL)", sport: "CFL", nickname: "hamilton tiger-cats" }],
  houston: [
    { label: "Houston Astros (MLB)", sport: "MLB", nickname: "houston astros" },
    { label: "Houston Rockets (NBA)", sport: "NBA", nickname: "houston rockets" },
    { label: "Houston Texans (NFL)", sport: "NFL", nickname: "houston texans" },
    { label: "Houston Cougars (NCAAF)", sport: "NCAAF", nickname: "houston cougars" },
  ],
  // The Colts are Indianapolis-branded (their own key below); the Pacers and
  // Fever are officially "Indiana" (see the header comment), which is also
  // the bare NCAAF_SCHOOLS key for the Hoosiers - a genuinely different
  // ambiguity from "indianapolis" below, not a duplicate of it.
  indiana: [
    { label: "Indiana Pacers (NBA)", sport: "NBA", nickname: "indiana pacers" },
    { label: "Indiana Fever (WNBA)", sport: "WNBA", nickname: "indiana fever" },
    { label: "Indiana Hoosiers (NCAAF)", sport: "NCAAF", nickname: "indiana hoosiers" },
  ],
  indianapolis: [
    { label: "Indianapolis Colts (NFL)", sport: "NFL", nickname: "indianapolis colts" },
    { label: "Indiana Pacers (NBA)", sport: "NBA", nickname: "indiana pacers" },
    { label: "Indiana Fever (WNBA)", sport: "WNBA", nickname: "indiana fever" },
  ],
  jacksonville: [{ label: "Jacksonville Jaguars (NFL)", sport: "NFL", nickname: "jacksonville jaguars" }],
  "kansas city": [
    { label: "Kansas City Chiefs (NFL)", sport: "NFL", nickname: "kansas city chiefs" },
    { label: "Kansas City Royals (MLB)", sport: "MLB", nickname: "kansas city royals" },
  ],
  "las vegas": [
    { label: "Las Vegas Raiders (NFL)", sport: "NFL", nickname: "las vegas raiders" },
    { label: "Vegas Golden Knights (NHL)", sport: "NHL", nickname: "vegas golden knights" },
    { label: "Las Vegas Aces (WNBA)", sport: "WNBA", nickname: "las vegas aces" },
  ],
  vegas: [
    { label: "Las Vegas Raiders (NFL)", sport: "NFL", nickname: "las vegas raiders" },
    { label: "Vegas Golden Knights (NHL)", sport: "NHL", nickname: "vegas golden knights" },
    { label: "Las Vegas Aces (WNBA)", sport: "WNBA", nickname: "las vegas aces" },
  ],
  "los angeles": [
    { label: "Los Angeles Rams (NFL)", sport: "NFL", nickname: "los angeles rams" },
    { label: "Los Angeles Chargers (NFL)", sport: "NFL", nickname: "los angeles chargers" },
    { label: "Los Angeles Lakers (NBA)", sport: "NBA", nickname: "los angeles lakers" },
    { label: "Los Angeles Clippers (NBA)", sport: "NBA", nickname: "los angeles clippers" },
    { label: "Los Angeles Kings (NHL)", sport: "NHL", nickname: "los angeles kings" },
    { label: "Los Angeles Dodgers (MLB)", sport: "MLB", nickname: "los angeles dodgers" },
    { label: "Los Angeles Angels (MLB)", sport: "MLB", nickname: "los angeles angels" },
    { label: "Los Angeles Sparks (WNBA)", sport: "WNBA", nickname: "los angeles sparks" },
  ],
  memphis: [
    { label: "Memphis Grizzlies (NBA)", sport: "NBA", nickname: "memphis grizzlies" },
    { label: "Memphis Tigers (NCAAF)", sport: "NCAAF", nickname: "memphis tigers" },
  ],
  // Miami's own real mascot appearing after "Miami" ("Miami Heat/Dolphins")
  // already resolves directly via that team's own unambiguous nickname
  // before this key is ever reached - this only fires on the truly bare
  // "Miami", which is genuinely ambiguous among all four.
  miami: [
    { label: "Miami Dolphins (NFL)", sport: "NFL", nickname: "miami dolphins" },
    { label: "Miami Heat (NBA)", sport: "NBA", nickname: "miami heat" },
    { label: "Miami Marlins (MLB)", sport: "MLB", nickname: "miami marlins" },
    { label: "Miami Hurricanes (NCAAF)", sport: "NCAAF", nickname: "miami hurricanes" },
  ],
  milwaukee: [
    { label: "Milwaukee Bucks (NBA)", sport: "NBA", nickname: "milwaukee bucks" },
    { label: "Milwaukee Brewers (MLB)", sport: "MLB", nickname: "milwaukee brewers" },
  ],
  // Every one of Minnesota's five pro franchises is branded with the state
  // name itself (not a city), the most heavily-collided bare word in this
  // table alongside Washington.
  minnesota: [
    { label: "Minnesota Twins (MLB)", sport: "MLB", nickname: "minnesota twins" },
    { label: "Minnesota Vikings (NFL)", sport: "NFL", nickname: "minnesota vikings" },
    { label: "Minnesota Timberwolves (NBA)", sport: "NBA", nickname: "minnesota timberwolves" },
    { label: "Minnesota Wild (NHL)", sport: "NHL", nickname: "minnesota wild" },
    { label: "Minnesota Lynx (WNBA)", sport: "WNBA", nickname: "minnesota lynx" },
    { label: "Minnesota Golden Gophers (NCAAF)", sport: "NCAAF", nickname: "minnesota golden gophers" },
  ],
  montreal: [
    { label: "Montreal Canadiens (NHL)", sport: "NHL", nickname: "montreal canadiens" },
    { label: "Montreal Alouettes (CFL)", sport: "CFL", nickname: "montreal alouettes" },
  ],
  nashville: [{ label: "Nashville Predators (NHL)", sport: "NHL", nickname: "nashville predators" }],
  "new england": [{ label: "New England Patriots (NFL)", sport: "NFL", nickname: "new england patriots" }],
  "new orleans": [
    { label: "New Orleans Saints (NFL)", sport: "NFL", nickname: "new orleans saints" },
    { label: "New Orleans Pelicans (NBA)", sport: "NBA", nickname: "new orleans pelicans" },
  ],
  nola: [
    { label: "New Orleans Saints (NFL)", sport: "NFL", nickname: "new orleans saints" },
    { label: "New Orleans Pelicans (NBA)", sport: "NBA", nickname: "new orleans pelicans" },
  ],
  "new york": [
    { label: "New York Giants (NFL)", sport: "NFL", nickname: "new york giants" },
    { label: "New York Jets (NFL)", sport: "NFL", nickname: "new york jets" },
    { label: "New York Yankees (MLB)", sport: "MLB", nickname: "new york yankees" },
    { label: "New York Mets (MLB)", sport: "MLB", nickname: "new york mets" },
    { label: "New York Knicks (NBA)", sport: "NBA", nickname: "new york knicks" },
    { label: "New York Rangers (NHL)", sport: "NHL", nickname: "new york rangers" },
    { label: "New York Islanders (NHL)", sport: "NHL", nickname: "new york islanders" },
    { label: "New York Liberty (WNBA)", sport: "WNBA", nickname: "new york liberty" },
  ],
  "oklahoma city": [{ label: "Oklahoma City Thunder (NBA)", sport: "NBA", nickname: "oklahoma city thunder" }],
  orlando: [{ label: "Orlando Magic (NBA)", sport: "NBA", nickname: "orlando magic" }],
  ottawa: [
    { label: "Ottawa Senators (NHL)", sport: "NHL", nickname: "ottawa senators" },
    { label: "Ottawa Redblacks (CFL)", sport: "CFL", nickname: "ottawa redblacks" },
  ],
  philadelphia: [
    { label: "Philadelphia Eagles (NFL)", sport: "NFL", nickname: "philadelphia eagles" },
    { label: "Philadelphia Phillies (MLB)", sport: "MLB", nickname: "philadelphia phillies" },
    { label: "Philadelphia 76ers (NBA)", sport: "NBA", nickname: "philadelphia 76ers" },
    { label: "Philadelphia Flyers (NHL)", sport: "NHL", nickname: "philadelphia flyers" },
  ],
  // Same four franchises as "philadelphia" (the "nola" / "vegas" pattern).
  philly: [
    { label: "Philadelphia Eagles (NFL)", sport: "NFL", nickname: "philadelphia eagles" },
    { label: "Philadelphia Phillies (MLB)", sport: "MLB", nickname: "philadelphia phillies" },
    { label: "Philadelphia 76ers (NBA)", sport: "NBA", nickname: "philadelphia 76ers" },
    { label: "Philadelphia Flyers (NHL)", sport: "NHL", nickname: "philadelphia flyers" },
  ],
  phoenix: [
    { label: "Phoenix Suns (NBA)", sport: "NBA", nickname: "phoenix suns" },
    { label: "Phoenix Mercury (WNBA)", sport: "WNBA", nickname: "phoenix mercury" },
  ],
  // The real reported mis-import that prompted this fix: a bare "Pittsburgh
  // Moneyline" pick (meant as the Pirates) was silently attaching to a
  // future NCAAF Panthers game with no warning - detectSport's pass 1 had
  // resolved "pittsburgh" straight to the school (see the AMBIGUOUS_NICKNAMES
  // header comment) because it was never in this table at all.
  pittsburgh: [
    { label: "Pittsburgh Pirates (MLB)", sport: "MLB", nickname: "pittsburgh pirates" },
    { label: "Pittsburgh Steelers (NFL)", sport: "NFL", nickname: "pittsburgh steelers" },
    { label: "Pittsburgh Penguins (NHL)", sport: "NHL", nickname: "pittsburgh penguins" },
    { label: "Pittsburgh Panthers (NCAAF)", sport: "NCAAF", nickname: "pittsburgh panthers" },
  ],
  portland: [
    { label: "Portland Trail Blazers (NBA)", sport: "NBA", nickname: "portland trail blazers" },
    { label: "Portland Fire (WNBA)", sport: "WNBA", nickname: "portland fire" },
  ],
  sacramento: [{ label: "Sacramento Kings (NBA)", sport: "NBA", nickname: "sacramento kings" }],
  "san antonio": [{ label: "San Antonio Spurs (NBA)", sport: "NBA", nickname: "san antonio spurs" }],
  "san diego": [{ label: "San Diego Padres (MLB)", sport: "MLB", nickname: "san diego padres" }],
  "san francisco": [
    { label: "San Francisco Giants (MLB)", sport: "MLB", nickname: "san francisco giants" },
    { label: "San Francisco 49ers (NFL)", sport: "NFL", nickname: "san francisco 49ers" },
  ],
  "san jose": [{ label: "San Jose Sharks (NHL)", sport: "NHL", nickname: "san jose sharks" }],
  saskatchewan: [{ label: "Saskatchewan Roughriders (CFL)", sport: "CFL", nickname: "saskatchewan roughriders" }],
  seattle: [
    { label: "Seattle Seahawks (NFL)", sport: "NFL", nickname: "seattle seahawks" },
    { label: "Seattle Mariners (MLB)", sport: "MLB", nickname: "seattle mariners" },
    { label: "Seattle Kraken (NHL)", sport: "NHL", nickname: "seattle kraken" },
    { label: "Seattle Storm (WNBA)", sport: "WNBA", nickname: "seattle storm" },
  ],
  "st louis": [
    { label: "St. Louis Cardinals (MLB)", sport: "MLB", nickname: "st. louis cardinals" },
    { label: "St. Louis Blues (NHL)", sport: "NHL", nickname: "st. louis blues" },
  ],
  "st. louis": [
    { label: "St. Louis Cardinals (MLB)", sport: "MLB", nickname: "st. louis cardinals" },
    { label: "St. Louis Blues (NHL)", sport: "NHL", nickname: "st. louis blues" },
  ],
  tampa: [
    { label: "Tampa Bay Buccaneers (NFL)", sport: "NFL", nickname: "tampa bay buccaneers" },
    { label: "Tampa Bay Rays (MLB)", sport: "MLB", nickname: "tampa bay rays" },
    { label: "Tampa Bay Lightning (NHL)", sport: "NHL", nickname: "tampa bay lightning" },
  ],
  "tampa bay": [
    { label: "Tampa Bay Buccaneers (NFL)", sport: "NFL", nickname: "tampa bay buccaneers" },
    { label: "Tampa Bay Rays (MLB)", sport: "MLB", nickname: "tampa bay rays" },
    { label: "Tampa Bay Lightning (NHL)", sport: "NHL", nickname: "tampa bay lightning" },
  ],
  // Nashville's NHL team is city-branded, not state-branded - only the
  // Titans use "Tennessee" as their own name, alongside the NCAAF school.
  tennessee: [
    { label: "Tennessee Titans (NFL)", sport: "NFL", nickname: "tennessee titans" },
    { label: "Tennessee Volunteers (NCAAF)", sport: "NCAAF", nickname: "tennessee volunteers" },
  ],
  // The real reported mis-import that prompted this fix: a bare "Texas
  // Moneyline" pick (meant as the Rangers) was silently attaching to a
  // future NCAAF Longhorns game with no warning - "texas" used to sit in
  // US_STATE_NAMES on the wrong assumption Texas had no state-branded pro
  // franchise; the Rangers are branded "Texas", not "Arlington"/"Dallas".
  // Dallas's own Cowboys/Mavericks/Stars are city-branded, not "Texas", so
  // they are deliberately NOT candidates here.
  texas: [
    { label: "Texas Rangers (MLB)", sport: "MLB", nickname: "texas rangers" },
    { label: "Texas Longhorns (NCAAF)", sport: "NCAAF", nickname: "texas longhorns" },
  ],
  toronto: [
    { label: "Toronto Blue Jays (MLB)", sport: "MLB", nickname: "toronto blue jays" },
    { label: "Toronto Raptors (NBA)", sport: "NBA", nickname: "toronto raptors" },
    { label: "Toronto Maple Leafs (NHL)", sport: "NHL", nickname: "toronto maple leafs" },
    { label: "Toronto Argonauts (CFL)", sport: "CFL", nickname: "toronto argonauts" },
    { label: "Toronto Tempo (WNBA)", sport: "WNBA", nickname: "toronto tempo" },
  ],
  // The Jazz's own bare mascot ("Jazz ML") and the Mammoth's ("Mammoth ML")
  // are each already unambiguous NBA/NHL nicknames on their own; this key
  // only fires on the truly bare "Utah", genuinely ambiguous among all
  // three.
  utah: [
    { label: "Utah Jazz (NBA)", sport: "NBA", nickname: "utah jazz" },
    { label: "Utah Mammoth (NHL)", sport: "NHL", nickname: "utah mammoth" },
    { label: "Utah Utes (NCAAF)", sport: "NCAAF", nickname: "utah utes" },
  ],
  vancouver: [{ label: "Vancouver Canucks (NHL)", sport: "NHL", nickname: "vancouver canucks" }],
  // A known, previously-flagged gap fixed by this same promotion: bare
  // "Washington" used to resolve straight to Washington STATE's Huskies
  // (NCAAF), ahead of DC's five real pro franchises, because it was never in
  // this table. Now runs the same schedule -> season -> pick-context
  // hierarchy as every other multi-candidate city.
  washington: [
    { label: "Washington Commanders (NFL)", sport: "NFL", nickname: "washington commanders" },
    { label: "Washington Wizards (NBA)", sport: "NBA", nickname: "washington wizards" },
    { label: "Washington Capitals (NHL)", sport: "NHL", nickname: "washington capitals" },
    { label: "Washington Nationals (MLB)", sport: "MLB", nickname: "washington nationals" },
    { label: "Washington Mystics (WNBA)", sport: "WNBA", nickname: "washington mystics" },
    { label: "Washington Huskies (NCAAF)", sport: "NCAAF", nickname: "washington huskies" },
  ],
  winnipeg: [
    { label: "Winnipeg Jets (NHL)", sport: "NHL", nickname: "winnipeg jets" },
    { label: "Winnipeg Blue Bombers (CFL)", sport: "CFL", nickname: "winnipeg blue bombers" },
  ],
};

// Which AMBIGUOUS_NICKNAMES keys are a bare CITY rather than a genuine
// shared NICKNAME - every key added by the "Bare CITY names" block above,
// plus "boston" (the original city-only entry that block generalized).
// GROUPING_TEAM_NICKNAMES below needs this split: it wants the short form a
// capper actually types for one specific TEAM ("twins", not "Minnesota
// Twins") to match against betDetail text, and a city name is never that -
// spreading it in unfiltered made classifyPickTeamGroup treat "Chicago Cubs"
// betDetail text as matching the bare alias "chicago" instead of "cubs" (or
// "cub"/"cubbies"), which isn't a team-specific short form at all. Nothing
// else reads this Set: the import-parsing path (findAmbiguousNickname/
// ambiguousOptionsFor/runAmbiguousHierarchy) treats every AMBIGUOUS_NICKNAMES
// key identically, city or nickname - this split exists only for the
// display-grouping consumer below.
const AMBIGUOUS_CITY_KEYS = new Set<string>([
  "boston", "anaheim", "arizona", "atlanta", "baltimore", "brooklyn",
  "buffalo", "calgary", "carolina", "charlotte", "chicago", "cincinnati",
  "cleveland", "colorado", "columbus", "dallas", "denver", "detroit",
  "edmonton", "florida", "golden state", "green bay", "hamilton", "houston",
  "indiana", "indianapolis", "jacksonville", "kansas city", "las vegas",
  "vegas", "los angeles", "memphis", "miami", "milwaukee", "minnesota",
  "montreal", "nashville", "new england", "new orleans", "nola", "new york",
  "oklahoma city", "orlando", "ottawa", "philadelphia", "philly", "phoenix",
  "pittsburgh", "portland", "sacramento", "san antonio", "san diego",
  "san francisco", "san jose", "saskatchewan", "seattle", "st louis",
  "st. louis", "tampa", "tampa bay", "tennessee", "texas", "toronto", "utah",
  "vancouver", "washington", "winnipeg",
]);

const DISAMBIGUATED_TEAMS: TeamEntry[] = [
  ["texas rangers", "MLB"],
  ["new york rangers", "NHL"],
  ["ny rangers", "NHL"],
  ["sacramento kings", "NBA"],
  ["los angeles kings", "NHL"],
  ["la kings", "NHL"],
  ["st louis cardinals", "MLB"],
  ["st. louis cardinals", "MLB"],
  ["arizona cardinals", "NFL"],
  ["carolina panthers", "NFL"],
  ["florida panthers", "NHL"],
  ["san francisco giants", "MLB"],
  ["sf giants", "MLB"],
  ["new york giants", "NFL"],
  ["ny giants", "NFL"],
  // KBO collisions (see KBO_TEAMS above) - a capper naming the city alongside
  // the nickname (confirmed the norm for every KBO example seen: "Doosan
  // Bears", "Lotte Giants", "KIA Tigers vs Hanwha Eagles") resolves directly
  // here, same mechanism as every entry above. Each US-league side is also
  // listed explicitly since removing the bare nickname from MLB_TEAMS/
  // NFL_TEAMS below means "Chicago Bears" typed in full needs its own entry
  // too, not just the KBO side.
  ["doosan bears", "KBO"],
  ["chicago bears", "NFL"],
  ["lg twins", "KBO"],
  ["minnesota twins", "MLB"],
  ["lotte giants", "KBO"],
  ["samsung lions", "KBO"],
  ["detroit lions", "NFL"],
  ["hanwha eagles", "KBO"],
  ["philadelphia eagles", "NFL"],
  ["kia tigers", "KBO"],
  ["detroit tigers", "MLB"],
  ["new york jets", "NFL"],
  ["ny jets", "NFL"],
  ["winnipeg jets", "NHL"],
  // "lions" is excluded from CFL_TEAMS (collides with Detroit Lions / Samsung
  // Lions), so the BC Lions need an explicit city-qualified entry to resolve
  // to CFL at all - same pattern as chicago bears / detroit lions above.
  ["bc lions", "CFL"],
  // "liberty" is removed from WNBA_TEAMS (collides with NCAAF's Liberty
  // Flames) - the full/city-qualified WNBA form needs its own entry, same
  // pattern as chicago bears / bc lions above. "Liberty Flames" resolves via
  // NCAAF pass 0 (its canonical), so only the WNBA side is listed here.
  ["new york liberty", "WNBA"],
  ["ny liberty", "WNBA"],
];

// KBO (Korean Baseball Organization). Four of the ten teams' nicknames don't
// collide with any other sport's team list (confirmed against the real
// mis-tagged import: Doosan Bears -> NFL, Lotte Giants -> MLB, KIA Tigers/
// Hanwha Eagles -> MLB/NFL), so they resolve the same simple way every other
// unambiguous nickname above does - bare nickname, no city needed. The six
// that DO collide (Bears/Twins/Giants/Lions/Eagles/Tigers) are deliberately
// left out of this list, same as cardinals/panthers/lions-vs-CFL above - see
// DISAMBIGUATED_TEAMS (city-qualified form) and AMBIGUOUS_NICKNAMES (bare
// form) below for how each of those is actually resolved.
const KBO_TEAMS = ["wiz", "landers", "dinos", "heroes"];

// NCAAF - all 138 FBS schools (every team in ESPN's group-80 roster for the
// current season, the exact same live feed getEspnScores/resolveGameForNickname
// resolve picks against). Originally a Power-4-plus-Notre-Dame curated 68 for
// the week-1 launch; widened to full FBS after a real capper's slate ("Porter
// PICKS") mixed Group-of-5 games in with Power-4 ones and the missing schools
// ("Hawaii +5.5", "UNLV -5.5", "Louisiana Tech -3") fell straight through to
// findPlayerPick's ATP tennis-phantom fallback - see the comment above
// looksLikeTeamAbbreviation and docs/resolver-team-gap-followups.md.
//
// Each entry is [school-name key, canonical ESPN displayName]. A school may
// have SEVERAL entries - one per spelling a capper realistically types
// (abbreviations like "fau"/"wku"/"umass", alternate forms like "appalachian
// state" alongside "app state", "louisiana monroe"/"ulm" alongside "ul
// monroe") - all pointing at the same canonical.
//
// Keyed by SCHOOL name, deliberately never by bare mascot - unlike every
// pro-sport list above, a bare college mascot is very often shared by many
// schools (Tigers: Auburn/LSU/Missouri/Clemson/Memphis; Bulldogs: Georgia/
// Miss State/Fresno State/Louisiana Tech; Aggies: Texas A&M/New Mexico State/
// Utah State; and so on) - and Ducks, Bruins, Cowboys, Raiders, Hurricanes,
// Cavaliers, Rebels, Cardinals, Panthers etc. each already resolve to an
// existing pro entry above. A school's own name has none of these problems.
// A bare mascot-only NCAAF pick ("Tigers ML", no school named) is left
// exactly as it was before NCAAF existed - the pre-existing pro/ambiguous
// resolution, or unresolved - never guessed at as any particular school.
//
// The canonical (second element) exists because resolveGameForNickname/
// resolveGameForTeams (odds.ts) match a nickname against the END of the real
// live-schedule team name via endsWith - a bare school name is a PREFIX of
// that name, not a suffix ("lsu" doesn't end "LSU Tigers"). It is the exact
// ESPN displayName, lowercased, so the endsWith is against the same string
// the score feed returns (keeping the "'" in "hawai'i rainbow warriors" and
// the "(oh)" in "miami (oh) redhawks"). NCAAF_CANONICAL_SUFFIX below exports
// the translation; its one call site is lookupGame in bulk-picks.ts, applied
// only for NCAAF.
//
// "liberty" collides with WNBA's New York Liberty. It's removed from
// WNBA_TEAMS and lives in AMBIGUOUS_NICKNAMES now: a bare "Liberty" pick
// runs the schedule-first hierarchy (whichever team actually has a game
// resolves it) instead of silently taking WNBA. It stays a KEY here (not
// removed the way cardinals/bears were from their lists) because it's still
// needed for two-team lines ("Liberty vs Sam Houston"), an explicit "NCAAF"
// code, and its own canonical ("Liberty Flames") in pass 0 - detectSport's
// pass 1/2 skip any phrase that is also an AMBIGUOUS_NICKNAMES key, so
// keeping it here doesn't let a bare "Liberty" resolve NCAAF directly.
const NCAAF_SCHOOLS: [string, string][] = [
  // SEC
  ["alabama", "alabama crimson tide"], ["bama", "alabama crimson tide"],
  ["arkansas", "arkansas razorbacks"],
  ["auburn", "auburn tigers"],
  ["florida", "florida gators"],
  ["georgia", "georgia bulldogs"], ["uga", "georgia bulldogs"],
  ["kentucky", "kentucky wildcats"],
  ["lsu", "lsu tigers"],
  ["ole miss", "ole miss rebels"],
  // "Mississippi Rebels" (the Telegram bot's spelling) is Ole Miss. Bare "Mississippi" stays unresolved: it is also Mississippi State.
  ["mississippi rebels", "ole miss rebels"],
  ["mississippi state", "mississippi state bulldogs"],
  ["missouri", "missouri tigers"], ["mizzou", "missouri tigers"],
  ["oklahoma", "oklahoma sooners"],
  ["south carolina", "south carolina gamecocks"],
  ["tennessee", "tennessee volunteers"],
  ["texas", "texas longhorns"],
  ["texas a&m", "texas a&m aggies"], ["tamu", "texas a&m aggies"],
  ["vanderbilt", "vanderbilt commodores"],
  // Big Ten
  ["illinois", "illinois fighting illini"],
  ["iowa", "iowa hawkeyes"],
  ["indiana", "indiana hoosiers"],
  ["maryland", "maryland terrapins"],
  ["michigan", "michigan wolverines"],
  ["michigan state", "michigan state spartans"],
  ["minnesota", "minnesota golden gophers"],
  ["nebraska", "nebraska cornhuskers"],
  ["northwestern", "northwestern wildcats"],
  ["ohio state", "ohio state buckeyes"],
  ["oregon", "oregon ducks"],
  ["penn state", "penn state nittany lions"],
  ["purdue", "purdue boilermakers"],
  ["rutgers", "rutgers scarlet knights"],
  ["ucla", "ucla bruins"],
  ["usc", "usc trojans"],
  ["washington", "washington huskies"],
  ["wisconsin", "wisconsin badgers"],
  // Big 12
  ["arizona", "arizona wildcats"],
  ["arizona state", "arizona state sun devils"],
  ["colorado", "colorado buffaloes"],
  ["utah", "utah utes"],
  ["cincinnati", "cincinnati bearcats"],
  ["houston", "houston cougars"],
  ["ucf", "ucf knights"],
  ["central florida", "ucf knights"],
  ["byu", "byu cougars"],
  ["baylor", "baylor bears"],
  ["iowa state", "iowa state cyclones"],
  ["kansas", "kansas jayhawks"],
  ["kansas state", "kansas state wildcats"],
  ["oklahoma state", "oklahoma state cowboys"],
  ["tcu", "tcu horned frogs"],
  ["texas tech", "texas tech red raiders"],
  ["west virginia", "west virginia mountaineers"], ["wvu", "west virginia mountaineers"],
  // ACC
  ["clemson", "clemson tigers"],
  ["miami", "miami hurricanes"],
  // "Miami Florida" (the Telegram bot's spelling) is the Hurricanes, not Miami plus the Gators.
  ["miami florida", "miami hurricanes"], ["miami fl", "miami hurricanes"], ["miami fla", "miami hurricanes"], ["miami (fl)", "miami hurricanes"], ["miami (fla)", "miami hurricanes"], ["miami, fl", "miami hurricanes"], ["miami, fla", "miami hurricanes"],
  ["florida state", "florida state seminoles"],
  ["louisville", "louisville cardinals"],
  ["pittsburgh", "pittsburgh panthers"], ["pitt", "pittsburgh panthers"],
  ["smu", "smu mustangs"], ["southern methodist", "smu mustangs"],
  ["north carolina", "north carolina tar heels"], ["unc", "north carolina tar heels"],
  ["duke", "duke blue devils"],
  ["virginia tech", "virginia tech hokies"],
  ["syracuse", "syracuse orange"], ["cuse", "syracuse orange"],
  ["nc state", "nc state wolfpack"],
  ["boston college", "boston college eagles"],
  ["georgia tech", "georgia tech yellow jackets"],
  ["stanford", "stanford cardinal"],
  ["california", "california golden bears"],
  ["virginia", "virginia cavaliers"],
  ["wake forest", "wake forest demon deacons"],
  // Independent
  ["notre dame", "notre dame fighting irish"],

  // ---- Group of 5 + the remaining independents (full-FBS widening) ----
  // American (AAC)
  ["army", "army black knights"],
  ["charlotte", "charlotte 49ers"],
  ["east carolina", "east carolina pirates"], ["ecu", "east carolina pirates"],
  ["florida atlantic", "florida atlantic owls"], ["fau", "florida atlantic owls"],
  ["memphis", "memphis tigers"],
  ["navy", "navy midshipmen"],
  ["north texas", "north texas mean green"], ["n texas", "north texas mean green"], ["n. texas", "north texas mean green"],
  ["rice", "rice owls"],
  ["south florida", "south florida bulls"], ["usf", "south florida bulls"],
  ["temple", "temple owls"],
  ["tulane", "tulane green wave"],
  ["tulsa", "tulsa golden hurricane"],
  ["uab", "uab blazers"],
  ["utsa", "utsa roadrunners"],
  // UTSA written out. Without these "UT San Antonio -7" read the "San Antonio" city key and was saved on the NBA
  // Spurs game (2026-11-05).
  ["ut san antonio", "utsa roadrunners"], ["ut-san antonio", "utsa roadrunners"],
  ["texas-san antonio", "utsa roadrunners"], ["texas san antonio", "utsa roadrunners"],
  // Conference USA
  ["delaware", "delaware blue hens"],
  ["florida international", "florida international panthers"], ["fiu", "florida international panthers"],
  ["jacksonville state", "jacksonville state gamecocks"],
  ["kennesaw state", "kennesaw state owls"],
  ["liberty", "liberty flames"],
  ["middle tennessee", "middle tennessee blue raiders"], ["mtsu", "middle tennessee blue raiders"], ["middle tennessee state", "middle tennessee blue raiders"],
  ["missouri state", "missouri state bears"],
  ["new mexico state", "new mexico state aggies"],
  ["sam houston", "sam houston bearkats"], ["sam houston state", "sam houston bearkats"],
  ["western kentucky", "western kentucky hilltoppers"], ["wku", "western kentucky hilltoppers"],
  // MAC
  ["akron", "akron zips"],
  ["ball state", "ball state cardinals"],
  ["bowling green", "bowling green falcons"],
  ["buffalo", "buffalo bulls"],
  ["central michigan", "central michigan chippewas"], ["cmu", "central michigan chippewas"],
  ["eastern michigan", "eastern michigan eagles"], ["emu", "eastern michigan eagles"],
  ["kent state", "kent state golden flashes"],
  ["massachusetts", "massachusetts minutemen"], ["umass", "massachusetts minutemen"],
  ["miami (oh)", "miami (oh) redhawks"], ["miami oh", "miami (oh) redhawks"], ["miami ohio", "miami (oh) redhawks"], ["miami, oh", "miami (oh) redhawks"], ["miami, ohio", "miami (oh) redhawks"],
  // Every spelling that names the Ohio school has to be a key of its own:
  // without one, "Miami (Ohio)" / "Miami of Ohio" read as bare "miami" (the
  // Hurricanes) plus "ohio" (the Bobcats), two teams neither of which is the
  // RedHawks. Bare "miami" is never a key for this school.
  ["miami (ohio)", "miami (oh) redhawks"], ["miami of ohio", "miami (oh) redhawks"], ["miami redhawks", "miami (oh) redhawks"],
  ["ohio", "ohio bobcats"],
  ["sacramento state", "sacramento state hornets"],
  ["toledo", "toledo rockets"],
  ["western michigan", "western michigan broncos"], ["wmu", "western michigan broncos"],
  // Mountain West
  ["air force", "air force falcons"],
  ["hawaii", "hawai'i rainbow warriors"],
  ["nevada", "nevada wolf pack"],
  ["new mexico", "new mexico lobos"],
  ["north dakota state", "north dakota state bison"],
  ["northern illinois", "northern illinois huskies"], ["niu", "northern illinois huskies"],
  ["san jose state", "san josé state spartans"], ["san jose st", "san josé state spartans"],
  ["unlv", "unlv rebels"],
  ["utep", "utep miners"],
  ["wyoming", "wyoming cowboys"],
  // Pac-12
  ["boise state", "boise state broncos"],
  ["colorado state", "colorado state rams"],
  ["fresno state", "fresno state bulldogs"],
  ["oregon state", "oregon state beavers"],
  ["san diego state", "san diego state aztecs"],
  ["texas state", "texas state bobcats"],
  ["utah state", "utah state aggies"],
  ["washington state", "washington state cougars"],
  // Sun Belt
  ["app state", "app state mountaineers"], ["appalachian state", "app state mountaineers"],
  ["arkansas state", "arkansas state red wolves"],
  ["coastal carolina", "coastal carolina chanticleers"],
  ["georgia southern", "georgia southern eagles"],
  ["georgia state", "georgia state panthers"],
  ["james madison", "james madison dukes"], ["jmu", "james madison dukes"],
  ["louisiana", "louisiana ragin' cajuns"], ["louisiana lafayette", "louisiana ragin' cajuns"], ["ul lafayette", "louisiana ragin' cajuns"], ["ragin cajuns", "louisiana ragin' cajuns"],
  ["louisiana tech", "louisiana tech bulldogs"], ["la tech", "louisiana tech bulldogs"],
  ["marshall", "marshall thundering herd"],
  ["old dominion", "old dominion monarchs"],
  ["south alabama", "south alabama jaguars"],
  ["southern miss", "southern miss golden eagles"], ["southern mississippi", "southern miss golden eagles"],
  ["troy", "troy trojans"],
  ["ul monroe", "ul monroe warhawks"], ["louisiana monroe", "ul monroe warhawks"], ["ulm", "ul monroe warhawks"], ["la monroe", "ul monroe warhawks"],
  // Independent (non-Notre Dame)
  ["uconn", "uconn huskies"], ["connecticut", "uconn huskies"],

  // ---- FCS schools that appear on ESPN's FBS scoreboard by virtue of
  // playing an FBS opponent (a "money game"). docs/resolver-team-gap-
  // followups.md #3 is about all-FCS games, which are in NEITHER feed - an
  // FCS-vs-FBS game IS on ESPN's college-football scoreboard (it's the FBS
  // team's game), so the FCS side just needs to be a resolvable name.
  // The ~30 other FCS money-game opponents on a given Saturday have the same
  // gap and can be added the same way. NOTE: the canonical (2nd element)
  // must exactly match ESPN's team.displayName for the live endsWith match
  // to work - "Tennessee State Tigers" is the expected form but was not
  // verifiable from the dev environment when added (ESPN API was IP-blocked
  // here at the time); worth a real-import spot check. "Alabama State
  // Hornets" and "Montana State Bobcats" (below) were confirmed live against
  // ESPN's own FCS team list (groups=81) - both are on the current roster
  // verbatim.
  ["tennessee state", "tennessee state tigers"],
  ["alabama state", "alabama state hornets"],
  ["montana state", "montana state bobcats"],
];

const NCAAF_TEAMS = NCAAF_SCHOOLS.map(([key]) => key);

// ---- Short-form / slang aliases a capper types for a PRO team ----
// [alias, sport, canonicalMascot]. Unlike the bare-mascot lists above, a
// slang alias is NOT a suffix of the real live-schedule team name ("halos"
// is not the end of "Los Angeles Angels", "dbacks" not the end of "Arizona
// Diamondbacks"), so - exactly like the NCAAF school keys, which are a
// PREFIX - it has to be translated to its canonical mascot (which IS the
// suffix) before any resolveGameForNickname / pickedSide `endsWith` check.
// That translation is TEAM_NICKNAME_CANONICAL below; bulk-picks.ts applies
// it for every sport now (NCAAF used to be the only one that needed it).
//
// Curated low-collision only (see the pro-team short-alias proposal): every
// entry is a token that (a) is not an ordinary word in capper text and (b)
// maps to exactly one tracked team. Slang that doubles as a common word
// ("caps", "boys", "wings", "guards") or collides across teams ("bucs" =
// Buccaneers + Pirates, "canes" = Hurricanes + Miami, "sox" = Red Sox + White
// Sox, "red" = Reds + Red Sox + Red Wings, "wiz" = Wizards + KBO's KT Wiz) is
// deliberately NOT here.
//
// The Tier 1 batch 2 (2026-09) additions below were tiered externally and
// then verified here against the full team lists. Three of the proposed
// entries were dropped: "wiz" (a hard collision - KBO's KT Wiz is a real
// tracked team, already in KBO_TEAMS), "guards" (common word - basketball
// position / "security guards"; same bar as the "boys"/"caps" excludes), and
// the bare "ms" form (the "MS" state abbreviation - "mississippi" is already
// an excluded token for the Ole Miss / Miss State collision; "m's" is kept).
// "sixers" / "niners" were already bare NBA_TEAMS / NFL_TEAMS entries but
// resolved to the sport only, not to a game ("Philadelphia 76ers" does not
// end with "sixers"); the alias adds the canonical translation that makes
// bulk-picks.ts's endsWith match.
export const PRO_TEAM_ALIASES: [string, string, string][] = [
  // MLB
  ["dbacks", "MLB", "diamondbacks"], ["d-backs", "MLB", "diamondbacks"],
  ["bosox", "MLB", "red sox"], ["sawx", "MLB", "red sox"],
  ["chisox", "MLB", "white sox"],
  ["stros", "MLB", "astros"],
  ["halos", "MLB", "angels"],
  ["yanks", "MLB", "yankees"],
  ["nats", "MLB", "nationals"],
  ["cubbies", "MLB", "cubs"], ["cub", "MLB", "cubs"],
  ["phils", "MLB", "phillies"],
  ["brew crew", "MLB", "brewers"],
  ["pads", "MLB", "padres"],
  ["o's", "MLB", "orioles"], ["os", "MLB", "orioles"],
  ["jays", "MLB", "blue jays"],
  // bare "tigers" is an AMBIGUOUS_NICKNAMES key (Detroit MLB / KIA KBO), so
  // this maps to the FULL name - "tigs" is Detroit-only slang, never KIA.
  ["tigs", "MLB", "detroit tigers"],
  ["m's", "MLB", "mariners"],
  ["bravos", "MLB", "braves"],
  ["redlegs", "MLB", "reds"],
  ["rox", "MLB", "rockies"],
  // NBA
  ["mavs", "NBA", "mavericks"],
  ["cavs", "NBA", "cavaliers"],
  ["grizz", "NBA", "grizzlies"],
  ["pels", "NBA", "pelicans"],
  ["dubs", "NBA", "warriors"],
  ["nugs", "NBA", "nuggets"],
  ["sixers", "NBA", "76ers"],
  ["raps", "NBA", "raptors"],
  // "wolves" is Timberwolves-only among the tracked pro leagues. The one
  // other tracked team it is the last word of is Arkansas State's Red Wolves:
  // NCAAF is keyed by school name, never bare mascot, so "Red Wolves -3" used
  // to stay unresolved and would now read as the Timberwolves. "red wolves"
  // (one FBS school, longer than "wolves", so it is matched first) keeps that
  // line an Arkansas State pick.
  ["wolves", "NBA", "timberwolves"],
  ["red wolves", "NCAAF", "arkansas state red wolves"],
  ["t-wolves", "NBA", "timberwolves"],
  ["twolves", "NBA", "timberwolves"],
  ["clips", "NBA", "clippers"],
  // "okc" is the Thunder's own short name and Oklahoma City has no other
  // tracked franchise. ("philly" is four franchises - it is an
  // AMBIGUOUS_NICKNAMES city key, not an alias.)
  ["okc", "NBA", "thunder"],
  // "Philly Eagles": "philly" and "eagles" (NFL / KBO) are both
  // AMBIGUOUS_NICKNAMES keys, and two ambiguous keys on one line read as a
  // two-team matchup. Named whole, it is one team.
  ["philly eagles", "NFL", "philadelphia eagles"],
  // NBA 3-letter team codes (2026-10), vetted the way the NHL batch below was:
  // each code was checked against ESPN's live abbreviations for every team in
  // the NFL, MLB, NHL, WNBA, CFL and all of college football, and against
  // every phrase in this file. Only the eight with no other owner are here.
  // Aliases match in any letter case, so a code that is also an ordinary word
  // is out regardless of collisions.
  ["bkn", "NBA", "nets"],
  ["cha", "NBA", "hornets"],
  ["gsw", "NBA", "warriors"],
  ["lal", "NBA", "lakers"],
  ["nyk", "NBA", "knicks"],
  ["nop", "NBA", "pelicans"],
  ["orl", "NBA", "magic"],
  ["sas", "NBA", "spurs"],
  // Deliberately EXCLUDED - the code belongs to another tracked team too (ESPN
  // abbreviation in brackets), or is an ordinary word:
  // - atl (Falcons, Braves, Dream), bos (Red Sox, Bruins), chi (Bears,
  //   Blackhawks, Sky), cle (Browns, Guardians), dal (Cowboys, Stars, Wings),
  //   den (Broncos; also a word), det (Lions, Tigers, Red Wings), hou (Texans,
  //   Astros, Houston Cougars), ind (Colts, Fever), mia (Dolphins, Marlins,
  //   Miami Hurricanes; also a first name), mil (Brewers), min (Vikings,
  //   Twins, Wild, Lynx; also a word), phi (Eagles, Phillies, Flyers), tor
  //   (Blue Jays, Maple Leafs, Tempo), wsh (Commanders, Nationals, Capitals,
  //   Mystics): the bare city is already an AMBIGUOUS_NICKNAMES key for each.
  // - lac (Los Angeles Chargers), mem (Memphis Tigers), phx (Phoenix Mercury),
  //   por (Portland Fire; also Spanish "por"), sac (Sacramento State Hornets).
  // - uta / utah (Utah Mammoth - "UTA" is the NHL's own code; "utah" is an
  //   AMBIGUOUS_NICKNAMES key already).
  // - was: the NBA's code for the Wizards, and the English word "was".
  // - the two-letter ESPN codes gs (Golden State Valkyries), no (the word, and
  //   the Saints), ny (New York Liberty; a locality prefix here), sa.
  // - "wiz": KBO's KT Wiz (see the note above this table).
  // NFL - "iggles" only ever means Philadelphia, so unlike bare "eagles"
  // (which collides with KBO's Hanwha Eagles and routes through the
  // ambiguous hierarchy) it can resolve NFL directly.
  ["iggles", "NFL", "eagles"],
  ["jags", "NFL", "jaguars"],
  ["niners", "NFL", "49ers"],
  ["commies", "NFL", "commanders"],
  ["pats", "NFL", "patriots"],
  ["vikes", "NFL", "vikings"],
  ["fins", "NFL", "dolphins"],
  ["falcs", "NFL", "falcons"],
  // NFL 3-letter team codes (2026-12), vetted like the NBA and NHL batches:
  // checked against ESPN's abbreviations for every NFL, MLB, NBA, NHL and
  // WNBA team (__fixtures__/espn-pro-teams.ts) and every phrase in this file.
  // A capper's "NYJ -4.5" was dropping to "couldn't match to today's
  // schedule". "jets" (Winnipeg) and "giants" (San Francisco) are ambiguous
  // nicknames, so these two map to the FULL name, like nyr/lak below.
  // Excluded: jax (Jacksonville Dolphins' code in college basketball), ten
  // (an ordinary word), and every code another tracked team shares - see the
  // NBA exclusion list above for the cities.
  ["nyj", "NFL", "new york jets"],
  ["nyg", "NFL", "new york giants"],
  ["lar", "NFL", "rams"],
  // NHL
  ["habs", "NHL", "canadiens"],
  ["preds", "NHL", "predators"],
  ["nucks", "NHL", "canucks"],
  ["yotes", "NHL", "coyotes"],
  ["leafs", "NHL", "maple leafs"],
  ["avs", "NHL", "avalanche"],
  ["isles", "NHL", "islanders"],
  ["sens", "NHL", "senators"],
  // NHL 3-letter team abbreviations (2026-09, NHL PR 2) - cappers commonly
  // write "CBJ Moneyline" / "TBL -1.5" instead of the mascot, but
  // looksLikeTeamAbbreviation (below) exists specifically to REJECT bare
  // 3-letter all-caps tokens as tennis-player surnames, so these were
  // dropping straight to `unresolved` with no path to a real match. Only
  // codes confirmed collision-free against every other tracked league's
  // team names/aliases/abbreviations (NFL, MLB, NBA, WNBA, NCAAF, CFL) and
  // ESPN's own abbreviations for them are here - see the exclusions noted
  // below for the ones that aren't.
  //
  // rangers/kings are AMBIGUOUS_NICKNAMES keys (Texas Rangers MLB / NY
  // Rangers NHL, Sacramento Kings NBA / LA Kings NHL), so - same "tigs" ->
  // "detroit tigers" pattern as the MLB block above - nyr/lak map to the
  // FULL team name rather than the bare mascot.
  ["cbj", "NHL", "blue jackets"],
  ["tbl", "NHL", "lightning"],
  ["vgk", "NHL", "golden knights"],
  ["njd", "NHL", "devils"],
  ["nyr", "NHL", "new york rangers"],
  ["nyi", "NHL", "islanders"],
  ["lak", "NHL", "los angeles kings"],
  ["sjs", "NHL", "sharks"],
  ["nsh", "NHL", "predators"],
  ["ana", "NHL", "ducks"],
  // Deliberately EXCLUDED from the abbreviation batch above, despite being
  // on the original candidate list:
  // - "cgy"/"edm"/"mtl"/"ott"/"wpg": each is also the real ESPN CFL
  //   abbreviation for a currently-tracked CFL franchise (Calgary
  //   Stampeders, Edmonton Elks, Montreal Alouettes, Ottawa Redblacks,
  //   Winnipeg Blue Bombers - see CFL_TEAMS above), and the bare city name
  //   is already a live AMBIGUOUS_NICKNAMES entry modeling exactly this
  //   NHL/CFL ambiguity (calgary/edmonton/montreal/ottawa/winnipeg below).
  //   Adding these as unconditional NHL aliases would bypass that
  //   disambiguation entirely and silently misresolve a real CFL pick
  //   ("CGY -3.5") to the wrong sport's team.
  // - "van": collides with a real ATP player already in
  //   KNOWN_TENNIS_PLAYERS ("van rijthoven" - see below), so adding it
  //   would break resolution of a genuine "Van Rijthoven ML" tennis pick.
  //   It's also a live risk for any two-word surname beginning with "Van"
  //   (e.g. NFL's Kyle Van Noy) - isPlayerPropSurnameCollision only guards
  //   the LAST word of a player-prop name against a team-key collision, not
  //   the first/middle word, so "Van" would still win before that guard is
  //   ever consulted.
];

// Other spellings of an AMBIGUOUS_NICKNAMES city key, read ONLY directly in
// front of a nickname ("LA Kings", "KC Royals") - never as a team on their own:
// most are ordinary words or another league's code when they stand alone
// ("no", "car", "min", "det"). Each maps to every pro team its city key lists,
// in every league; the nickname after it does the narrowing. Most rows only
// matter the day one of the city's teams shares a nickname: "KC Royals" and
// "TB Rays" already resolve by the nickname alone.
const CITY_ABBREVIATIONS: Record<string, string[]> = {
  arizona: ["ari", "az", "zona"],
  carolina: ["car"],
  chicago: ["chi"],
  detroit: ["det"],
  florida: ["fla"],
  "golden state": ["gs"],
  "green bay": ["gb"],
  "kansas city": ["kc"],
  "las vegas": ["lv"],
  "los angeles": ["la", "l.a."],
  minnesota: ["min", "minn", "minny"],
  "new england": ["ne"],
  "new york": ["ny", "nyc", "n.y."],
  "oklahoma city": ["okc"],
  philadelphia: ["phi"],
  pittsburgh: ["pit"],
  sacramento: ["sac"],
  "san antonio": ["sa"],
  "san diego": ["sd"],
  "san francisco": ["sf", "san fran"],
  "san jose": ["sj"],
  "st. louis": ["stl", "saint louis"],
  "tampa bay": ["tb"],
  texas: ["tex"],
  washington: ["wsh", "was", "dc"],
  winnipeg: ["wpg"],
};

// "<city> <nickname>" names one team. Built from the tables above rather than
// typed out: every team a city key lists (and every NCAAF school key) is
// paired with its own nickname and with the last word of a longer one, so
//   - a nickname two leagues share stops being a question once the city is on
//     the line ("LA Kings", "SAC Kings", "Chi Bears", "Tex Rangers"),
//   - a whole word of the real nickname is enough next to its city ("Vegas
//     Knights" -> Golden Knights, "Detroit Wings" -> Red Wings, "Minnesota
//     Gophers", "Duke Devils") while the bare word reads as it always did,
//   - a school in front of a mascot a pro team also uses is that school ("USF
//     Bulls", "ECU Pirates", "WMU Broncos", "Hawaii Warriors").
// Each row is [phrase, sport, the full team name the game match needs]. A
// phrase is left out when its nickname alone already reads as that league's
// team ("Tampa Bay Rays" resolves by "rays", as before), so nothing that
// already worked changes how it is read.
//
// CITY_NICKNAME_COLLISIONS lists any phrase two different teams would both
// claim. Those are not registered (the line keeps today's prompt); the
// acceptance test asserts there are none.
export const CITY_NICKNAME_COLLISIONS: string[] = [];
const CITY_NICKNAME_TEAMS: [string, string, string][] = (() => {
  const alreadyRead = new Set(
    [
      ...DISAMBIGUATED_TEAMS,
      ...MLB_TEAMS.map((t): TeamEntry => [t, "MLB"]),
      ...NBA_TEAMS.map((t): TeamEntry => [t, "NBA"]),
      ...NFL_TEAMS.map((t): TeamEntry => [t, "NFL"]),
      ...NHL_TEAMS.map((t): TeamEntry => [t, "NHL"]),
      ...WNBA_TEAMS.map((t): TeamEntry => [t, "WNBA"]),
      ...CFL_TEAMS.map((t): TeamEntry => [t, "CFL"]),
      ...KBO_TEAMS.map((t): TeamEntry => [t, "KBO"]),
      ...NCAAF_SCHOOLS.map(([key]): TeamEntry => [key, "NCAAF"]),
      ...PRO_TEAM_ALIASES.map(([alias, sport]): TeamEntry => [alias, sport]),
    ].map(([phrase, sport]) => phrase + "|" + sport)
  );
  // phrase -> the teams claiming it; a full nickname outranks a last word.
  const claims = new Map<string, { sport: string; canonical: string; whole: boolean }[]>();
  const claim = (locality: string, nickname: string, sport: string, canonical: string) => {
    const words = nickname.split(" ");
    const forms: [string, boolean][] = [[nickname, true]];
    if (words.length > 1) forms.push([words[words.length - 1], false]);
    for (const [form, whole] of forms) {
      if (alreadyRead.has(form + "|" + sport)) continue;
      const phrase = locality + " " + form;
      // A school's own full name is read by detectSport's pass 0 already, and
      // a school key that carries its mascot ("ragin cajuns") needs no second.
      if (sport === "NCAAF" && (phrase === canonical || locality.split(" ").includes(form))) continue;
      const list = claims.get(phrase) ?? [];
      if (!list.some((c) => c.sport === sport && c.canonical === canonical)) list.push({ sport, canonical, whole });
      claims.set(phrase, list);
    }
  };

  const cityKeys = [...AMBIGUOUS_CITY_KEYS].sort((a, b) => b.length - a.length);
  for (const city of AMBIGUOUS_CITY_KEYS) {
    for (const option of AMBIGUOUS_NICKNAMES[city] ?? []) {
      // The team's own nickname is its full name minus the locality in front
      // ("vegas golden knights" under "las vegas" -> "golden knights"); the
      // "boston" options are bare nicknames already.
      const prefix = cityKeys.find((key) => option.nickname.startsWith(key + " "));
      const nickname = prefix ? option.nickname.slice(prefix.length + 1) : option.nickname;
      // Abbreviations are pro shorthand: nobody writes "DC Huskies".
      const abbreviations = option.sport === "NCAAF" ? [] : CITY_ABBREVIATIONS[city] ?? [];
      for (const locality of [city, ...abbreviations]) claim(locality, nickname, option.sport, option.nickname);
    }
  }
  for (const [school, canonical] of NCAAF_SCHOOLS) {
    const ownKey = NCAAF_SCHOOLS.filter(([key, c]) => c === canonical && canonical.startsWith(key + " "))
      .map(([key]) => key)
      .sort((a, b) => b.length - a.length)[0];
    const nickname = ownKey ? canonical.slice(ownKey.length + 1) : canonical.split(" ").pop()!;
    claim(school, nickname, "NCAAF", canonical);
  }

  const rows: [string, string, string][] = [];
  for (const [phrase, list] of claims) {
    const whole = list.filter((c) => c.whole);
    const winners = whole.length > 0 ? whole : list;
    if (winners.length === 1) rows.push([phrase, winners[0].sport, winners[0].canonical]);
    else CITY_NICKNAME_COLLISIONS.push(phrase + ": " + winners.map((c) => c.canonical + " (" + c.sport + ")").join(" / "));
  }
  return rows;
})();

// The built phrases no hand-kept list already carries ("la kings", "ny giants"
// and "philly eagles" keep their own rows and only gain the translation).
const CITY_NICKNAME_PHRASES = new Set(
  CITY_NICKNAME_TEAMS.map(([phrase]) => phrase).filter(
    (phrase) => !DISAMBIGUATED_TEAMS.some(([p]) => p === phrase) && !PRO_TEAM_ALIASES.some(([p]) => p === phrase)
  )
);

export const NCAAF_CANONICAL_SUFFIX: Record<string, string> = Object.fromEntries(NCAAF_SCHOOLS);

// school key -> the full name, for an NCAAB school. A key NCAAF_SCHOOLS also has
// names the same school there, except where listed in NCAAB_ALIAS_CONFLICTS.
export const NCAAB_CANONICAL_SUFFIX: Record<string, string> = Object.fromEntries(NCAAB_SCHOOLS);

// alias / school-key -> the canonical mascot phrase that IS a suffix of the
// real live-schedule team name. bulk-picks.ts maps every teamNickname
// through this before its `endsWith` game-resolution (see the comment
// there). NCAAF school keys and pro slang aliases share one table; a bare
// mascot that's already its own suffix ("cubs", "yankees") isn't in here and
// passes straight through unchanged.
export const TEAM_NICKNAME_CANONICAL: Record<string, string> = {
  ...Object.fromEntries(CITY_NICKNAME_TEAMS.map(([phrase, , canonical]) => [phrase, canonical])),
  ...NCAAB_CANONICAL_SUFFIX,
  ...NCAAF_CANONICAL_SUFFIX,
  ...Object.fromEntries(PRO_TEAM_ALIASES.map(([alias, , canonical]) => [alias, canonical])),
};

const TEAM_SPORT_ENTRIES: TeamEntry[] = [
  ...DISAMBIGUATED_TEAMS,
  ...MLB_TEAMS.map((t): TeamEntry => [t, "MLB"]),
  ...NBA_TEAMS.map((t): TeamEntry => [t, "NBA"]),
  ...NFL_TEAMS.map((t): TeamEntry => [t, "NFL"]),
  ...NHL_TEAMS.map((t): TeamEntry => [t, "NHL"]),
  ...WNBA_TEAMS.map((t): TeamEntry => [t, "WNBA"]),
  ...CFL_TEAMS.map((t): TeamEntry => [t, "CFL"]),
  ...KBO_TEAMS.map((t): TeamEntry => [t, "KBO"]),
  ...NCAAF_TEAMS.map((t): TeamEntry => [t, "NCAAF"]),
  ...PRO_TEAM_ALIASES.map(([alias, sport]): TeamEntry => [alias, sport]),
  ...CITY_NICKNAME_TEAMS.filter(([phrase]) => CITY_NICKNAME_PHRASES.has(phrase)).map(([phrase, sport]): TeamEntry => [phrase, sport]),
].sort((a, b) => b[0].length - a[0].length);

// Purpose-built for classifyPickTeamGroup/shortTeamName (pick-team-group.ts)
// ONLY - never for import parsing. Those callers are solving a different
// problem than findTeamNickname/TEAM_SPORT_ENTRIES: they already know the
// exact team and sport unambiguously (from the live schedule's own
// homeTeam/awayTeam), so there's no risk of the KBO-collision misresolution
// DISAMBIGUATED_TEAMS/AMBIGUOUS_NICKNAMES exists to prevent (see
// "Disambiguate bare KBO nicknames..." commit) - that risk is specifically
// about *inferring* which sport a bare nickname belongs to from free text
// alone, which never happens here. What they need instead is the short form
// a capper actually types for a team ("Twins", not "Minnesota Twins") to
// match against betDetail text - using findTeamNickname for this (as
// classifyPickTeamGroup used to) returns the disambiguated long form for any
// KBO-collision team, which then never matches betDetail's short form,
// silently misgrouping every Twins/Tigers/Bears/Lions/Eagles moneyline pick
// into "Other markets" (or "Totals") instead of its own team header.
//
// Built from the same bare-nickname lists TEAM_SPORT_ENTRIES uses, plus the
// bare key of every genuine-NICKNAME AMBIGUOUS_NICKNAMES entry (which is
// exactly the short form a capper types for cardinals/rangers/kings/panthers/
// giants/bears/twins/lions/eagles/tigers) for each sport it lists -
// deliberately omitting DISAMBIGUATED_TEAMS (the long, city-qualified forms,
// wrong shape for matching betDetail) AND every CITY key (AMBIGUOUS_CITY_KEYS
// above) - a bare city ("chicago") is never the short form of one specific
// team's betDetail text the way "cardinals" is, so including it here made
// classifyPickTeamGroup match "Chicago Cubs" betDetail against the alias
// "chicago" instead of "cubs"/"cub"/"cubbies". The import-parsing path this
// must not touch (parseCatalog/detectSport/findTeamNickname/
// TEAM_SPORT_ENTRIES) is entirely separate from this constant and this
// function.
const GROUPING_TEAM_NICKNAMES: TeamEntry[] = [
  ...MLB_TEAMS.map((t): TeamEntry => [t, "MLB"]),
  ...NBA_TEAMS.map((t): TeamEntry => [t, "NBA"]),
  ...NFL_TEAMS.map((t): TeamEntry => [t, "NFL"]),
  ...NHL_TEAMS.map((t): TeamEntry => [t, "NHL"]),
  ...WNBA_TEAMS.map((t): TeamEntry => [t, "WNBA"]),
  ...CFL_TEAMS.map((t): TeamEntry => [t, "CFL"]),
  ...KBO_TEAMS.map((t): TeamEntry => [t, "KBO"]),
  ...NCAAF_TEAMS.map((t): TeamEntry => [t, "NCAAF"]),
  ...PRO_TEAM_ALIASES.map(([alias, sport]): TeamEntry => [alias, sport]),
  ...Object.entries(AMBIGUOUS_NICKNAMES)
    .filter(([bare]) => !AMBIGUOUS_CITY_KEYS.has(bare))
    .flatMap(([bare, options]): TeamEntry[] => options.map((o): TeamEntry => [bare, o.sport])),
].sort((a, b) => b[0].length - a[0].length);

// Folds diacritics and drops apostrophes/periods for the pick-grouping match
// ONLY (pick-team-group.ts) - the same NFD + combining-mark strip that
// team-name-match.ts's normalizeTeamName uses for cross-source team matching,
// plus apostrophes, so an accented / punctuated live-schedule name lines up
// with its plain-ascii nickname keys: "Hawai'i Rainbow Warriors" -> "hawaii
// rainbow warriors" matches the key "hawaii", "San José State Spartans" ->
// "san jose state spartans" matches "san jose state". Without this,
// findGroupingNickname returned undefined for those teams and every one of
// their picks fell through to "Other markets". NOT used by the
// import parser (detectSport/findTeamNickname/parseCatalog).
export function normalizeForGrouping(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/['’.]/g, "")
    .toLowerCase();
}

// Given a live-schedule team's full name (e.g. "Minnesota Twins") and its
// already-known sport, returns the short nickname a capper actually types
// for it (e.g. "twins") - see GROUPING_TEAM_NICKNAMES above for why this is
// a separate function from findTeamNickname rather than a shared one.
export function findGroupingNickname(text: string, sportName: string): string | undefined {
  const lower = normalizeForGrouping(text);
  for (const [phrase, sport] of GROUPING_TEAM_NICKNAMES) {
    if (sport !== sportName) continue;
    if (teamPhraseRegex(phrase).test(lower)) return phrase;
  }
  return undefined;
}

// Every short alias a capper might realistically type for a live-schedule
// team, for pick-team-group.ts's betDetail matching. For NCAAF - where one
// school has several NCAAF_SCHOOLS keys ("fiu"/"florida international",
// "emu"/"eastern michigan", "connecticut"/"uconn") all pointing at one
// canonical ESPN name - this returns the WHOLE set, so a pick written with
// any of them groups under the right team header instead of the single
// nickname findGroupingNickname happens to derive from the schedule name.
// Every other sport keeps that single bare nickname: MLB/NFL/NBA/NHL/WNBA
// nicknames are bare mascots that don't have this many-aliases-per-team
// problem (the Twins/Tigers/Bears collisions are cross-SPORT, one nickname
// each - see GROUPING_TEAM_NICKNAMES).
export function teamGroupAliases(teamDisplayName: string, sportName: string): string[] {
  const primary = findGroupingNickname(teamDisplayName, sportName);
  if (!primary) return [];
  if (sportName === "NCAAF") {
    const canonical = NCAAF_CANONICAL_SUFFIX[primary];
    if (!canonical) return [primary];
    return NCAAF_SCHOOLS.filter(([, c]) => c === canonical).map(([key]) => key);
  }
  // Pro sports: `primary` is the bare mascot ("cubs"); add any curated
  // short-form aliases that translate to it ("cub", "cubbies") so a pick
  // written with the alias still groups under the right team header on
  // /live instead of "Other markets". Most aliases translate to
  // exactly `primary`; the few whose canonical is the FULL name (e.g. "tigs"
  // -> "detroit tigers", since bare "tigers" is an AMBIGUOUS_NICKNAMES key)
  // are matched by that full name being a suffix of the display name.
  const normDisplay = normalizeForGrouping(teamDisplayName);
  const aliases = PRO_TEAM_ALIASES.filter(
    ([, s, canonical]) => s === sportName && (canonical === primary || normDisplay.endsWith(canonical))
  ).map(([alias]) => alias);
  return [primary, ...aliases];
}

// Strong "this is definitely a pick, not a capper's name" signals - a units
// annotation, an explicit signed number, or betting shorthand a real name
// essentially never contains. Used to override the "right after a blank
// line, assume it's a header" caution below: some pasted catalogs (Twitter
// copy/paste especially) put a blank line between a capper's name and their
// first pick, not just between different cappers, and without this override
// that first pick was indistinguishable from a header and got silently
// swallowed as one - corrupting every pick after it for the rest of the paste.
function looksLikePick(text: string): boolean {
  return (
    /\(\s*[\d.]+\s*u(nits?)?\b/i.test(text) ||
    /\b\d+(\.\d+)?\s*u(nits?)?\b/i.test(text) ||
    // Same units signal, reversed word order ("Units: 1", "unit 1 each") -
    // a capper's own bet-size shorthand is always digit-first ("1u", "2
    // units"), but a trailing meta note describing the whole batch's unit
    // size ("All 1 unit each", or word-order-reversed "Units: 1 each") isn't
    // a pick at all and needs the same signal to route to `unresolved`
    // instead of falling through to being read as a capper name.
    /\bunits?\b\s*:?\s*\d+(\.\d+)?\b/i.test(text) ||
    /[+-]\d+(\.\d+)?/.test(text) ||
    /\bML\b/i.test(text) ||
    /money\s*line/i.test(text) ||
    /\b(over|under)\b/i.test(text) ||
    // "o3.5" / "u45.5" shorthand for over/under - the letter directly
    // touching the digit (no space) is what makes this a safe signal; a
    // stray "o" or "u" elsewhere in ordinary text never sits flush against a
    // number like this.
    /\bo\s*\d+(\.\d+)?\b/i.test(text) ||
    /\bu\s*\d+(\.\d+)?\b/i.test(text) ||
    /\b[NY]RFI\b/i.test(text) ||
    // A bare, team-less TD-market pick ("Gibbs touchdown", "Gibbs TD",
    // "Gibbs ATD", "Gibbs 2+ TDs") has no digit and no team name - the two
    // signals every other branch here leans on - so without this it fell
    // through every check above, then detectSport/findPlayerPick/etc. all
    // failed too (no sport code, no team, no ATP player), landing back at
    // the bottom of the parseCatalog loop where it was silently misread as a
    // brand-new capper-name header, overwriting currentCapper and producing
    // zero picks AND zero unresolved entries - worse than Part A's "lands in
    // the unresolved bucket" failure, since there was no trace at all.
    // "touchdown(s)"/"td(s)" alone already covers every qualified form too
    // (first/1st/anytime/2+ all sit directly next to one of these words -
    // see parseTouchdownProp), so no separate qualifier pattern is needed
    // here. "atd" needs its own check since it doesn't contain "td" at a
    // word boundary (the "t" is preceded by "a", a word character).
    //
    // A capper whose real display name IS a bare TD keyword ("TD") is
    // already handled safely without any extra guard here: parseCatalog
    // checks a line against knownCapperNames (see the "standalone line that
    // matches a SAVED capper's name" check near the top of the loop) BEFORE
    // ever reaching looksLikePick, so an already-known capper's header still
    // wins. A brand-new, not-yet-saved capper named "TD" has the same
    // "*Name" escape hatch every other keyword-colliding name already
    // relies on (ML, NRFI, ...) - not a new exposure this change introduces.
    /\btouchdowns?\b/i.test(text) ||
    /\btds?\b/i.test(text) ||
    /\batd\b/i.test(text) ||
    // A "Team vs Team" / "Team @ Team" matchup shape, even with no bet-type
    // keyword on the same line (e.g. the number is stated on a following
    // line) - two things named as opposing sides is itself a strong "this is
    // describing a game, not a person's name" signal, independent of whether
    // either side is a team this app actually has a nickname list for.
    /\b\w[\w'.-]*\s+(?:vs\.?|@)\s+\w/i.test(text) ||
    // MLB/NHL player-prop shapes ("2+ shots on goal", "anytime goal scorer",
    // "Chris Sale o5.5 K") - no signed number or over/under word for the
    // signals above to catch, so they used to fall through to the capper-name
    // fallback and vanish. See unsupported-prop-vocab.ts.
    detectUnsupportedPropLine(text) !== null ||
    // A supported NHL prop ("Draisaitl anytime goal scorer", "2+ shots on goal")
    // - no longer flagged unsupported above, so it must still count as a pick.
    // (Abbreviations - ATGS/AGS/FGS - count too: without it "McDavid ATGS" was read
    // as a capper header and silently dropped. The cost is that a BRAND-NEW capper
    // whose header contains one of those tokens is read as a pick; a saved capper's
    // name is matched earlier and is unaffected, and "*Name" escapes it.)
    parseNhlPlayerProp(text) !== null ||
    // A supported MLB prop ("Juan Soto 1+ BB", "Skubal o6.5 Ks") - same reasoning: no
    // longer flagged unsupported above, so it must still count as a pick.
    parseSupportedMlbProp(text) !== null ||
    // An NBA prop ("Tatum PRA o38.5", "Jokic double-double", "Jokic triple-double")
    // - same reasoning. "Jokic DD" counts too, at the same cost the NHL
    // abbreviations above carry for a brand-new capper header ending in "DD".
    parseSupportedNbaProp(text) !== null ||
    // "brunson 25+ points": the NBA threshold form has no signed number or over/under word either,
    // and a lowercase name is not positively a prop above. An "N+" flush against a basketball stat is.
    normalizeNbaNPlus(text) !== text ||
    // "Zach Ertz 3+ receptions" - a SUPPORTED NFL market in N+ form. No signed
    // number / over-under word here either, so it was read as a capper name
    // (and the next pick got credited to that fake capper). parsePickText
    // rewrites it to "Over 2.5 receptions".
    normalizeNPlusPlayerProp(text) !== text
  );
}

// An MLB player prop the importer supports (mlb-prop.ts), with the evidence that makes it one:
// mlb-prop's parser is sport- and team-blind ("Yankees over 2.5 runs" parses as RUNS for
// "Yankees"), so this additionally requires the unsupported-prop detector's own verdict that
// the line is an MLB PLAYER prop - MLB vocabulary or an explicit MLB code with a PERSON subject
// (a team subject is a team total and never reaches here), or a team-prefixed player name
// ("Yankees Judge over 1.5 hits"). Two explicit codes, or another sport's code, never qualify.
// Sport-less lines pass too: they are parked for roster recovery, never imported sport-less.
export function parseSupportedMlbProp(text: string): ReturnType<typeof parseMlbPlayerProp> {
  if (parsePlayerProp(text) || detectUnsupportedNflStat(text)) return null;
  const prop = parseMlbPlayerProp(text);
  if (!prop) return null;
  const info = detectUnsupportedProp(
    text,
    (subject) => detectSport(subject, true).sportName !== "" || RECOGNIZED_TEAM_PHRASES.has(subject.toLowerCase()),
    classifyTeamSide
  );
  if (info?.sport === "MLB") return prop;
  if (info?.reason === UNSUPPORTED_PROP_REASONS.TEAM_STAT) {
    if (classifyTeamSide(prop.playerName) === "team+extra" && detectSport(prop.playerName, true).sportName === "MLB") return prop;
  }
  return null;
}

// An NBA player prop (nba-prop.ts), with the evidence that makes it one. The NBA parser is sport- and
// team-blind ("Lakers over 220.5 points" parses as POINTS for "Lakers"; "New York over 44.5 points"
// for "New York"), so the words left over as the player's name decide:
//   - "person": a name-shaped subject (capitalized words) that is not a team, city or league. The
//     line names no team, so it is parked for the roster pass (recover-unresolved-lines.ts), which
//     is also where a POINTS / ASSISTS line is told apart from an NHL one. Never imported as is.
//   - "team": an NBA team plus a player's name ("Lakers LeBron over 7.5 rebounds") - imports directly.
// A bare team, a city, a matchup, or a line carrying another league's code is not one. `prop` may be
// an unsupported market (triple-double, first basket): still a player prop, never a moneyline/total.
export type SupportedNbaProp = { prop: ParsedNbaProp; subject: "person" | "team" };
// City words of the NBA's full team names ("Los Angeles Lakers LeBron" - "Los" and "Angeles" are
// the team, not the player), and bet words that can sit between a team and its number.
const NBA_TEAM_NAME_WORDS = new Set(
  "atlanta boston brooklyn charlotte chicago cleveland dallas denver detroit golden state houston indiana la los angeles memphis miami milwaukee minnesota new orleans york oklahoma city orlando philadelphia phoenix portland trail sacramento san antonio toronto utah washington".split(" ")
);
const NBA_PROP_NON_NAME_WORDS = new Set(
  "team total totals tt game alt alternate live full first second half quarter and or the a to ml moneyline spread line parlay sgp plus tonight today tomorrow night early late lean play pick bet max over under points pts combined".split(
    " "
  )
);
// No player's points line is anywhere near a team's or a game's: above this, a team-prefixed
// "points" line is the team's own total whatever words sit beside the team.
const NBA_MAX_PLAYER_POINTS_LINE = 65;
const NBA_PROP_PERSON_SHAPE = /^[A-Z][A-Za-z'.-]*(?:\s+[A-Z][A-Za-z'.-]*){0,3}$/;
// The team after "@" / "vs" on a player line: a team nickname or full name ("Celtics", "Boston
// Celtics"), a city key ("Boston"), or a 2-4 letter team code ("BOS", "LAC" - a code the NBA shares
// with other leagues is fine here). Any league's team counts: the points / assists lines this
// parser reads are hockey's too ("McDavid o1.5 points vs Oilers"), and the roster pass decides.
function isOpponentTeam(text: string): boolean {
  const t = text.trim();
  if (/^[A-Z]{2,4}$/.test(t)) return true;
  return findTeamNicknames(t, "NBA").length > 0 || detectSport(t, true).sportName === "NBA" || RECOGNIZED_TEAM_PHRASES.has(t.toLowerCase());
}
export function parseSupportedNbaProp(
  text: string,
  // anyCase: also accept an all-lowercase name ("jokic o10.5 reb"). Only the roster pass asks for
  // it - there a miss falls back to the ordinary team resolvers, so a lowercase school or place
  // that is not in the lists is never lost. Import classification stays capitalized-only.
  opts: { anyCase?: boolean } = {}
): SupportedNbaProp | null {
  const prop = parseNbaProp(text);
  if (!prop) return null;
  if (parsePlayerProp(text) || detectUnsupportedNflStat(text) || parseSupportedMlbProp(text)) return null;
  // An explicit league code other than NBA: that league's line ("NHL McDavid over 1.5 points").
  const code = detectSport(text, false).sportName;
  if (code && code !== "NBA") return null;
  // A trailing opponent ("@ Celtics", "vs NYK") was taken off the name by the parser. It has to
  // read as a team; anything else after "vs" / "at" is not an opponent this line can be about.
  if (prop.opponent !== undefined && !isOpponentTeam(prop.opponent)) return null;
  // Accents folded for the shape tests only ("Nikola Jokić" is a name); the name itself is kept.
  const name = prop.playerName;
  const plainName = foldDiacritics(name);
  const nameSport = detectSport(plainName, true).sportName;
  if (!nameSport && !RECOGNIZED_TEAM_PHRASES.has(plainName.toLowerCase())) {
    // A capper alias is a name whatever its shape ("PG13" has a digit); the roster pass still has to find the player.
    return (opts.anyCase ? BARE_NAME_SHAPE : NBA_PROP_PERSON_SHAPE).test(plainName) || nbaPlayerAliasName(plainName) !== null
      ? { prop, subject: "person" }
      : null;
  }
  // Exactly one NBA team plus something else that is not a matchup ("Lakers vs Nuggets over 220.5
  // pts" is the game's total).
  if (nameSport !== "NBA" || classifyTeamSide(name) !== "team+extra") return null;
  if (/\b(?:vs?\.?|at)\b|@/i.test(name) || findTeamNicknames(name, "NBA").length !== 1) return null;
  // ...and that something else has to read as a person's name, not as more of the bet: "Lakers Team
  // Total over 110.5 points" and "Thunder -6.5 and over 220.5 points" are the team's own lines.
  const extra = name
    .split(/\s+/)
    .filter((w) => !RECOGNIZED_TEAM_PHRASES.has(w.toLowerCase()) && !NBA_TEAM_NAME_WORDS.has(w.toLowerCase()));
  if (extra.length === 0 || !extra.every((w) => /^[A-Z][A-Za-z'.-]*$/.test(w) && !NBA_PROP_NON_NAME_WORDS.has(w.toLowerCase()))) return null;
  if (prop.propMarket === "POINTS") {
    const line = parsePlayerPropLine(normalizeNbaNPlus(text));
    if (line && line.line > NBA_MAX_PLAYER_POINTS_LINE) return null;
  }
  return { prop, subject: "team" };
}

// Why a line that reads as an NBA player prop could not be one - the reason the import screen shows
// for a line no resolver placed and nothing else explained (recover-unresolved-lines.ts). null for
// a line that is not an NBA player prop at all: another league's prop, or a team / game line the
// NBA parser also reads ("Lakers over 220.5 points").
export function explainDroppedNbaProp(text: string): string | null {
  const prop = parseNbaProp(text);
  if (!prop) return null;
  if (parsePlayerProp(text) || detectUnsupportedNflStat(text) || parseSupportedMlbProp(text)) return null;
  const code = detectSport(text, false).sportName;
  if (code && code !== "NBA") return null;
  const name = prop.playerName;
  const plainName = foldDiacritics(name);
  if (detectSport(plainName, true).sportName || RECOGNIZED_TEAM_PHRASES.has(plainName.toLowerCase())) return null;
  if (prop.opponent !== undefined && !isOpponentTeam(prop.opponent)) {
    return 'this reads as an NBA player prop on "' + name + '", but "' + prop.opponent + "\" after the @ / vs isn't a team this app knows - use the team's name or code (\"@ Celtics\", \"vs BOS\")";
  }
  if (!parseSupportedNbaProp(text, { anyCase: true })) {
    return 'this reads as an NBA player prop, but "' + name + "\" doesn't look like a player's name - write the player's name, then the line (\"Jalen Brunson over 24.5 points\")";
  }
  return "this reads as an NBA player prop, but it couldn't be matched to a player or a game";
}

// MLB/NHL (and other not-yet-supported) player-prop vocabulary - see
// unsupported-prop-vocab.ts. An NFL prop parsePlayerProp already recognizes is
// never reported here, so NFL prop behavior is untouched. The team-subject
// check reuses detectSport (explicit sport code or a team nickname before the
// number), so game/team totals ("Yankees over 4.5 runs", "NBA LeBron James
// over 25.5 points") keep flowing to their normal resolvers.
// NHL player goals lines: "<player> over/under N goals" (also "o0.5", "total goals").
//
// The NHL parser has no goals-LINE market - only goal-scorer wording ("anytime goal", "1+ goals",
// "goal scorer") - so these lines fell through to a game TOTAL. Over 0.5 goals IS the anytime-goal bet
// and under 0.5 goals is its NO side, so a 0.5 line is rewritten to that wording before parsing (the
// same way normalizeNhlNPlus rewrites "1+ goals"); every later reader - the NHL roster pass, market
// stamping, grading, labels - then sees an anytime-goal pick. Any other number ("over 1.5 goals") is a
// multi-goal bet this app does not grade: nhlPlayerGoalsLineIsUnsupported routes it to the
// unsupported-prop list instead of a game total.
//
// The team guard is the team / city / alias data game matching uses (classifyTeamSide): only a subject
// with NO recognized team or city in it is treated as a player. "Panthers over 3.5 goals",
// "Florida over 3.5 goals" and "Panthers vs Oilers over 6.5 goals" keep reading as totals. Period- or
// situation-scoped lines ("1st period over 0.5 goals") are left alone - they are a different market.
const NHL_GOALS_LINE_RE = /^(.+?)\s+(over|under|[ou])\s*(\d+(?:\.\d+)?)\s+(?:total\s+)?goals?\b(.*)$/i;
const NHL_GOALS_SCOPED_RE = /\b(?:1st|2nd|3rd|first|second|third)\s+(?:period|per)\b|\bp[123]\b|\b[123]p\b|\bpower\s*play\b|\bpp\b|\bshorthanded\b|\bperiod\b|\bregulation\b/i;

function nhlPlayerGoalsLine(text: string): { subject: string; under: boolean; line: number; rest: string } | null {
  const m = NHL_GOALS_LINE_RE.exec(text);
  if (!m) return null;
  if (NHL_GOALS_SCOPED_RE.test(text)) return null;
  const [, subject, side, num, rest] = m;
  // What the team guard reads: no parentheticals, sport code, leading emoji / punctuation.
  const who = subject
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(?:NHL|MLB|NBA|NFL|WNBA)\b:?/gi, " ")
    .replace(/^[^\p{L}]+/u, "")
    .replace(/[:\-–]+\s*$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!/\p{L}/u.test(who)) return null;
  if (classifyTeamSide(who) !== "none") return null;
  return { subject, under: /^u/i.test(side), line: parseFloat(num), rest };
}

export function normalizeNhlPlayerGoalsLine(text: string): string {
  const g = nhlPlayerGoalsLine(text);
  if (!g || g.line !== 0.5) return text;
  return g.subject + (g.under ? " No Goal Scorer" : " Anytime Goal") + g.rest;
}

function nhlPlayerGoalsLineIsUnsupported(text: string): boolean {
  const g = nhlPlayerGoalsLine(text);
  return g !== null && g.line !== 0.5;
}

export function detectUnsupportedPropLine(text: string): UnsupportedPropInfo | null {
  // NFL stats with no grader ("3+ sacks", "5+ receiving targets") are checked
  // first: parsePlayerProp would otherwise claim "receiving targets" as
  // REC_YDS and let it import as a yardage pick.
  const nflUnsupported = detectUnsupportedNflStat(text);
  if (nflUnsupported) return nflUnsupported;
  // "Connor McDavid over 1.5 goals": a multi-goal player bet, not a game total (see normalizeNhlPlayerGoalsLine).
  if (nhlPlayerGoalsLineIsUnsupported(text)) return { sport: "NHL", reason: UNSUPPORTED_PROP_REASONS.NHL };
  if (parsePlayerProp(text)) return null;
  const info = detectUnsupportedProp(
    text,
    (subject) => detectSport(subject, true).sportName !== "" || RECOGNIZED_TEAM_PHRASES.has(subject.toLowerCase()),
    classifyTeamSide
  );
  // A supported NHL market (nhl-prop.ts) is no longer "unsupported" - but ONLY
  // when the vocabulary/explicit code already says NHL (info.sport === "NHL").
  // Team/game stat totals (sport null, TEAM_STAT/GAME_STAT), MLB/NBA/WNBA
  // codes, and sport-less points/assists (GENERIC - basketball vocabulary too)
  // keep their existing reasons; the last of these is recovered later, and only
  // via a unique hit in the NHL roster (recover-unresolved-lines.ts).
  if (info?.sport === "NHL" && parseNhlPlayerProp(text)) return null;
  // A supported MLB market (mlb-prop.ts) - see parseSupportedMlbProp for the evidence it needs.
  if (parseSupportedMlbProp(text)) return null;
  // An NBA prop (nba-prop.ts) - see parseSupportedNbaProp for the evidence it needs. A line with no
  // team on it is parked for the roster pass by parseCatalog, not imported sport-less.
  if (parseSupportedNbaProp(text)) return null;
  // Team-prefixed NHL player prop ("Oilers McDavid over 3.5 shots on goal"): the
  // subject "Oilers McDavid" reads as a team, so the detector above calls it a
  // team stat total. It is a player prop when the NHL parser finds a name that
  // is a recognized NHL team PLUS extra words that are not themselves a team
  // ("Oilers Flames" stays a team/game stat). NFL never reaches here for its own
  // markets (parsePlayerProp returned above), and a bare team ("Oilers over 30.5
  // shots on goal") has no extra words, so it stays TEAM_STAT.
  if (info?.reason === UNSUPPORTED_PROP_REASONS.TEAM_STAT) {
    const nhl = parseNhlPlayerProp(text);
    if (nhl && classifyTeamSide(nhl.playerName) === "team+extra" && detectSport(nhl.playerName, true).sportName === "NHL") return null;
  }
  return info;
}

// One side of an "X vs Y" matchup: purely a team, a team plus extra words (a
// player's name after the matchup: "Yankees vs Red Sox Schlittler"), or
// unrecognized. The longest known team phrase is stripped; leftover words that
// are themselves words of some team phrase ("los angeles" left over from
// "Los Angeles Lakers") still count as part of the team name. Built lazily -
// RECOGNIZED_TEAM_PHRASES is declared further down this module.
let teamPhrasesLongestFirst: string[] | null = null;
let teamPhraseWords: Set<string> | null = null;
function classifyTeamSide(side: string): "team" | "team+extra" | "none" {
  if (!teamPhrasesLongestFirst || !teamPhraseWords) {
    teamPhrasesLongestFirst = [...RECOGNIZED_TEAM_PHRASES].sort((a, b) => b.length - a.length);
    teamPhraseWords = new Set(teamPhrasesLongestFirst.flatMap((p) => p.split(/\s+/)));
  }
  const lower = side.toLowerCase().trim();
  if (RECOGNIZED_TEAM_PHRASES.has(lower)) return "team";
  for (const phrase of teamPhrasesLongestFirst) {
    const re = teamPhraseRegex(phrase);
    if (!re.test(lower)) continue;
    const leftover = lower.replace(re, " ").split(/\s+/).filter(Boolean);
    return leftover.every((w) => teamPhraseWords!.has(w)) ? "team" : "team+extra";
  }
  return "none";
}

// Builds the word-boundary regex a multi-word team phrase ("red sox", "blue
// jays") is matched with, tolerating zero or more spaces between its words -
// a capper writing "RedSox" or "BlueJays" with no space at all is common
// enough (confirmed against real pasted text) that requiring at least one
// space (the old `\s+`) silently failed to match a real team name. `\s*`
// still requires the words to be flush against each other or separated by
// whitespace only, so it can't match across unrelated intervening text.
//
// Regex metacharacters in the phrase are escaped first, so "Miami (OH)"
// matches a literal "(OH)" (not a capture group) and "St." matches a literal
// dot (not any char - a latent bug the old `\b...\b` form had for the one
// "st. louis cardinals" entry). Anchors are `(?<!\w) / (?!\w)` rather than
// `\b` so a phrase that ends in a non-word char - "miami (oh)" ends in ")" -
// still anchors correctly; for phrases that begin and end with letters
// (every other entry) these are exactly equivalent to `\b`.
export function teamPhraseRegex(phrase: string): RegExp {
  const body = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s*");
  return new RegExp("(?<!\\w)" + body + "(?!\\w)", "i");
}

// Guard against a real player's surname colliding with a short, single-word
// school/team key that happens to spell the same word - "Rashee Rice Over
// 59.5 Receiving Yards" contains "rice" (NCAAF_SCHOOLS' Rice Owls key), but
// the capper meant the Chiefs' Rashee Rice, not a Rice Owls game. Reuses
// parsePlayerProp (bet-line.ts) rather than inventing a parallel stat-word
// check: that function already knows precisely which phrasings are genuine
// player-prop markets (passing/rushing/receiving yards, receptions,
// touchdowns) and already strips the matched stat phrase, Over/Under, and
// the number back out to isolate just the name - so a real team total
// ("Lakers Over 220.5 Points", "Oilers Over 5.5 Goals") never triggers this
// at all, since neither "Points" nor "Goals" is one of its five recognized
// markets. Firing only when the matched phrase is the LAST word of that
// extracted name (never the first) targets exactly the "Firstname Surname"
// shape and leaves a bare one-word mention ("Rice Over 59.5...", no first
// name) to resolve as the team it names, same as before this guard existed.
//
// Deliberately skipped for any multi-word phrase (a school's full mascot
// name in detectSport's pass 0, or a multi-word team like "west virginia")
// - a person's name colliding with a two-word phrase word-for-word isn't a
// realistic case this bug report surfaced, and staying single-word-only
// keeps the guard from ever second-guessing a genuine multi-word team match.
//
// Exported (2026-09, the live-team-fallback.ts follow-up) - live-team-
// fallback.ts's resolveLineAgainstLiveTeams has its own, separate team-
// matching implementation with the exact same exposure ("Rashee Rice Over
// 59.5 Receiving Yards" resolving to a live "Rice Owls" via its own "prefix"
// match, confirmed live), so it reuses this exact check rather than a
// second, slightly-different reimplementation of the same policy. `phrase`
// there is already lowercase (buildTeamKeys' phraseKeys/acronymKeys), same
// as every caller here.
export function isPlayerPropSurnameCollision(text: string, phrase: string): boolean {
  if (phrase.includes(" ")) return false;
  const prop = parseNflNhlPlayerProp(text) ?? parseSupportedMlbProp(text);
  if (!prop) return false;
  const nameWords = prop.playerName.toLowerCase().split(/\s+/).filter(Boolean);
  if (nameWords.length < 2) return false;
  return nameWords[nameWords.length - 1] === phrase;
}

// allowNicknameFallback gates the second (fuzzy, team-nickname-only) branch -
// callers pass false right after a blank line, where a bare nickname match
// ("Tigers Kitchen") is far more likely to be a capper's name than a pick
// with no explicit sport code - UNLESS the line also looks unmistakably like
// a pick (see looksLikePick), in which case it's trusted even right after a
// blank. The explicit-code branch always stays on.
// `leadingText` is only ever populated by the explicit-code loop just below
// (an actual league code like "NFL"/"NCAAF" is a hard, unambiguous anchor to
// slice on) - every nickname-fallback pass beneath it returns the ORIGINAL
// text as `rest` with no slicing at all, so there is no well-defined "text
// before the match" for those to report, and leaving it empty there means a
// caller that acts on `leadingText` can never misfire off a fuzzy nickname
// match (see the afterBlank/new-capper-name handling in parseCatalog's main
// loop, the reason this field exists).
// `allowAliases` (default on) also reads CBB / CFB as their league's code (see
// LEAGUE_CODE_ALIASES). Off only where a line without bet content is being told
// apart from a capper's name, so "Five Star CBB" stays that capper's header.
function detectSport(text: string, allowNicknameFallback = true, allowAliases = true): { sportName: string; rest: string; leadingText: string } {
  const sliceAt = (sportName: string, match: RegExpMatchArray) => {
    const index = match.index ?? 0;
    let rest = text.slice(index + match[0].length).replace(/^[:\s]+/, "");
    // "NCAAB - Indiana -4": a dash with a space after it, right after a code that opens the line, separates the
    // code from the pick. Only there: "-4" (no space) is a line, and text before a code keeps its own reading.
    // "(NFL) Chiefs -3", "[NBA] Lakers ML", "NFL | Chiefs -3": the code's own brackets and a bar after it go too.
    const before = text.slice(0, index);
    const opensLine = /^\s*[([]?\s*$/.test(before);
    if (opensLine) rest = rest.replace(/^[)\]]\s*/, "").replace(/^[:|]\s*/, "").replace(/^[-–—]\s+/, "");
    return { sportName, rest, leadingText: opensLine ? "" : before };
  };
  for (const code of KNOWN_SPORTS) {
    const re = new RegExp("\\b" + code.replace(/ /g, "\\s+") + "\\b", "i");
    const match = text.match(re);
    if (match && match.index !== undefined) return sliceAt(code, match);
  }
  if (allowAliases) {
    for (const [re, code] of LEAGUE_CODE_ALIASES) {
      const match = text.match(re);
      if (match && match.index !== undefined) return sliceAt(code, match);
    }
  }

  if (!allowNicknameFallback) return { sportName: "", rest: text, leadingText: "" };

  const lower = text.toLowerCase();

  // Pass 0 (canonical NCAAF full name): a school's OWN real mascot appearing
  // right after its name ("Oregon Ducks", "Duke Blue Devils", "Arizona
  // State Sun Devils") is stronger, more specific evidence than either word
  // matched alone - checked first so it can't be shadowed by (or itself
  // shadow) some unrelated single-word entry on either side. Several of
  // these mascots are, by this file's own design, already claimed bare by
  // an NFL/NBA/NHL entry (see the NCAAF_SCHOOLS comment) - e.g. "bruins"
  // is longer than "ucla" and would otherwise win the length-sorted pass 1
  // below outright before "ucla" is ever even reached. NCAAF_CANONICAL_SUFFIX
  // (already used elsewhere for this exact prefix-vs-suffix mismatch) is
  // checked uniformly for all 68 schools; nothing team-specific is hardcoded.
  for (const [school, canonical] of NCAAF_SCHOOLS) {
    const match = teamPhraseRegex(canonical).exec(lower);
    if (!match) continue;

    // Guard against a DIFFERENT, shorter school name that's actually just
    // the trailing word of a longer one also in this list ("West Virginia"
    // contains "Virginia" as a whole word) - without this, "West Virginia
    // Cavaliers" would match Virginia's own canonical "Virginia Cavaliers"
    // embedded inside it, even though West Virginia (Mountaineers) has
    // nothing to do with Virginia (Cavaliers). Checked uniformly against
    // all 68 schools, not just this one pair - only the school that's
    // genuinely the LONGEST match starting at this exact word boundary is
    // allowed to claim it.
    const schoolEnd = match.index + school.length;
    const shadowedByLongerSchool = NCAAF_SCHOOLS.some(([otherSchool]) => {
      if (otherSchool.length <= school.length || !otherSchool.endsWith(school)) return false;
      const body = otherSchool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s*");
      return new RegExp("(?<!\\w)" + body + "$").test(lower.slice(0, schoolEnd));
    });
    if (shadowedByLongerSchool) continue;

    return { sportName: "NCAAF", rest: text, leadingText: "" };
  }

  // Pass 1 (exact): a match only counts here if nothing immediately after
  // it is ALSO a recognized team entry - i.e. it isn't sitting in front of
  // a different, more specific team match. This is what lets a real mascot
  // ("Washington Mystics" -> WNBA's "mystics") win over an NCAAF school
  // name that happens to precede it ("washington" -> Washington Huskies)
  // when pass 0 didn't already resolve it via the school's OWN mascot:
  // NCAAF_SCHOOLS is deliberately keyed by school name, which is always a
  // PREFIX of the live team name (see its comment above), never a suffix -
  // so a school-name match is structurally the only kind that can
  // legitimately have another sport's real match trailing it. Nothing here
  // names any specific team; it falls out of adjacency between two
  // independently-matching TEAM_SPORT_ENTRIES.
  //
  // A phrase that is also a bare AMBIGUOUS_NICKNAMES key ("liberty" - a real
  // NCAAF school key AND the WNBA nickname) is skipped in both passes below:
  // resolving it here to whichever sport happens to be listed first is
  // exactly the silent-wrong-guess the ambiguous hierarchy exists to
  // prevent. Falling through leaves detectSport with no sport, which routes
  // it to findAmbiguousNickname. (Every other AMBIGUOUS_NICKNAMES key -
  // cardinals, bears, boston, ... - is already absent from the team lists,
  // so this guard is a no-op for them; it only matters for keys that must
  // stay in a team list for a DIFFERENT reason, like "liberty" staying in
  // NCAAF_TEAMS so two-team lines and the canonical still resolve.)
  for (const entry of TEAM_SPORT_ENTRIES) {
    const phrase = entry[0];
    const sport = entry[1];
    if (AMBIGUOUS_NICKNAMES[phrase]) continue;
    const match = teamPhraseRegex(phrase).exec(lower);
    if (!match) continue;
    if (isPlayerPropSurnameCollision(text, phrase)) continue;
    const after = lower.slice(match.index + match[0].length);
    const followedByAnotherTeam = TEAM_SPORT_ENTRIES.some(
      ([otherPhrase]) => otherPhrase !== phrase && teamPhraseRegex(otherPhrase).test(after)
    );
    if (!followedByAnotherTeam) {
      return { sportName: sport, rest: text, leadingText: "" };
    }
  }

  // Pass 2 (fallback): the original longest-first substring/word search.
  // Provably unreachable when pass 1 finds any match at all - the
  // rightmost-starting match in the text can never have another match
  // trailing it, so pass 1 always resolves whenever pass 2 would - but kept
  // explicit as a safety net rather than relying on that proof staying true
  // through future edits.
  for (const entry of TEAM_SPORT_ENTRIES) {
    const phrase = entry[0];
    const sport = entry[1];
    if (AMBIGUOUS_NICKNAMES[phrase]) continue;
    if (teamPhraseRegex(phrase).test(lower)) {
      if (isPlayerPropSurnameCollision(text, phrase)) continue;
      return { sportName: sport, rest: text, leadingText: "" };
    }
  }

  return { sportName: "", rest: text, leadingText: "" };
}

// Doubleheader game-number markers a capper writes inline with the pick
// itself ("Cubs Game Two Moneyline", "Yankees G2 ML", "Red Sox nightcap ML",
// "Cubs 2nd game -1.5"). Every pattern is anchored to an explicit
// game-number keyword ("game"/"g"/"gm"/"nightcap") - never a bare/generic
// number - so this can never collide with a spread/total/player-prop line,
// or with the period-scope tokens bet-line.ts's BET_SCOPE_RULES matches
// ("1st 5"/"F5"/"first five"/"1H"/"1st half"/"2H"/"2nd half"/quarters/
// periods/a bare inning ordinal): every one of those is keyed on
// half/quarter/period/inning/q/p, never on "game", so the two pattern sets
// share no text shape. First match wins; order doesn't affect correctness
// here since the patterns are mutually exclusive by construction (see the
// comment on each), but longer/more specific phrasings are listed first for
// clarity.
const GAME_NUMBER_RULES: [RegExp, 1 | 2][] = [
  [/\bgame\s*#?\s*(?:one|1)\b/i, 1],
  [/\bgame\s*#?\s*(?:two|2)\b/i, 2],
  [/\b(?:1st|first)\s+game\b/i, 1],
  [/\b(?:2nd|second)\s+game\b/i, 2],
  // Bare "g1"/"g2" and "gm1"/"gm2"/"gm 1"/"gm 2" - "g\s*1" can't accidentally
  // match inside "gm1"/"game 1" (both have a non-whitespace character
  // between "g" and the digit), so these never double-count a game/gm match.
  [/\bgm\s*1\b/i, 1],
  [/\bgm\s*2\b/i, 2],
  [/\bg\s*1\b/i, 1],
  [/\bg\s*2\b/i, 2],
  [/\bnightcap\b/i, 2],
];

// Extracts the doubleheader game number from free pick text and returns the
// text with that token removed, so every downstream parser (parsePickText,
// findTeamNicknames, extractLine via bet-line.ts) never sees it - critical
// for TOTAL bets, whose extractLine falls back to "first bare number
// anywhere in the text" when no over/under keyword is present: "Cubs 2nd
// game total 9" must extract line 9, not the 2 from "2nd game".
export function extractGameNumber(text: string): { gameNumber: 1 | 2 | null; rest: string } {
  for (const [pattern, gameNumber] of GAME_NUMBER_RULES) {
    const match = text.match(pattern);
    if (match && match.index !== undefined) {
      const rest = (text.slice(0, match.index) + text.slice(match.index + match[0].length))
        .replace(/\s{2,}/g, " ")
        .trim()
        // A colon/comma cappers used to separate the token from the rest
        // ("Game 2: Cubs ML") is orphaned once the token itself is gone -
        // strip it from whichever end it ended up on, or it survives into
        // the stored description as a stray leading/trailing separator.
        // Deliberately NOT a dash: a leading "-" is very likely a real
        // negative spread/total value ("Cubs G2 -1.5" must stay "-1.5", not
        // become "1.5").
        .replace(/^[:,]\s*/, "")
        .replace(/\s*[:,]$/, "");
      return { gameNumber, rest };
    }
  }
  return { gameNumber: null, rest: text };
}

// Appends the "(G1)"/"(G2)" display marker a doubleheader pick's stored
// description carries from import onward (see the "bake the label into
// betDetail" decision - formatPickLabel has no separate gameNumber param,
// and there's no existing suffix convention to hook into instead). Safe by
// construction against being misread as a line/total/spread number later:
// extractLine (bet-line.ts) strips this exact trailing "(G1)"/"(G2)" token
// before it does any number extraction - see that function's own comment.
export function withGameNumberSuffix(description: string, gameNumber: 1 | 2 | null): string {
  return gameNumber === null ? description : `${description} (G${gameNumber})`;
}

// Exported for player-roster-fallback.ts's recover-unresolved-picks
// integration: a roster-resolved bare player-prop line ("Patrick Mahomes
// Over 225 Passing Yards") needs the exact same betType/odds/units/period
// derivation a team-prefixed player-prop line already gets here, so it's
// re-read through this one function rather than a second, parallel
// implementation - same "one function, re-read wherever needed" pattern as
// parseTouchdownProp/extractLine elsewhere in this app.
// School keys spelled with a parenthetical of their own ("miami (oh)").
const PAREN_TEAM_PHRASES = NCAAF_SCHOOLS.map(([key]) => key).filter((key) => key.includes("("));

// True when the parenthetical at [start, end) is part of a team's name rather
// than a note about the bet - the "(Ohio)" in "Miami (Ohio) -3". parsePickText
// keeps these: dropping one leaves the stored text saying bare "Miami", which
// names a different team.
function isTeamNameParenthetical(text: string, start: number, end: number): boolean {
  const lower = text.toLowerCase();
  return PAREN_TEAM_PHRASES.some((phrase) => {
    const m = teamPhraseRegex(phrase).exec(lower);
    return m !== null && m.index <= start && m.index + m[0].length >= end;
  });
}

export { MAX_STAKE_UNITS };
// The most stars read as a stake; a bigger number before a "*" is not a star rating.
const MAX_STAR_STAKE = 10;

// A capper's stake written as stars or MAX, and the exact text that wrote it:
//   - "3*", "3 star", "3 stars", "3-star" (whole numbers 1-10, not part of a line like "+3" or "8.5")
//   - a run of star glyphs, "★★★" / "⭐⭐⭐", one unit each
//   - "max play", "max bet", "max units" in any case, or MAX in capitals as its own word. In a line
//     written all in capitals a bare MAX counts only at the end of the line, so "MAX FRIED UNDER 5.5"
//     (Max Fried) is not read as a MAX stake; mixed-case "Max Fried" never is.
export function stakeToken(text: string): { units: number; token: string; max: boolean } | null {
  const stars = text.match(/(?<![+\-\d.\w])(\d{1,2})(?:\s*\*|\s*-?\s*stars?\b)/i);
  if (stars) {
    const n = parseInt(stars[1], 10);
    if (n >= 1 && n <= MAX_STAR_STAKE) return { units: n, token: stars[0], max: false };
  }
  const glyphs = text.match(/(?:\u2605|\u2b50\ufe0f?)+/u);
  if (glyphs) {
    const n = [...glyphs[0].matchAll(/\u2605|\u2b50/gu)].length;
    if (n >= 1 && n <= MAX_STAR_STAKE) return { units: n, token: glyphs[0], max: false };
  }
  const maxPhrase = text.match(/\bmax(?:imum)?\s*(?:play|bet|wager|units?)\b/i);
  if (maxPhrase) return { units: MAX_STAKE_UNITS, token: maxPhrase[0], max: true };
  const allCaps = !/[a-z]/.test(text);
  const bareMax = allCaps ? text.match(/\bMAX\b(?=[\s!.)]*$)/) : text.match(/\bMAX\b/);
  if (bareMax) return { units: MAX_STAKE_UNITS, token: bareMax[0], max: true };
  return null;
}

// Whether a pick's line calls it a MAX play (Pick.maxStake). Read from the line as written, so a MAX play keeps its own
// record on the capper page even when the capper also writes a unit size ("MAX 3u") or plays plain 5u picks.
export function isMaxStake(line: string | undefined | null): boolean {
  if (!line) return false;
  let rest = line;
  // A stars stake earlier on the line ("3* ... max") is not the MAX token; look past it.
  for (let i = 0; i < 3; i++) {
    const t = stakeToken(rest);
    if (!t) return false;
    if (t.max) return true;
    rest = rest.replace(t.token, " ");
  }
  return false;
}

// `sport`: the pick's sport name when the caller already knows it. Passed to
// bet-line's betScope, which reads the bare "1P"/"2P"/"3P" shorthand as a
// hockey period only for "NHL"; any other sport, or none, reads what it always did.
export function parsePickText(description: string, sport?: string): {
  betType: ParsedPick["betType"];
  odds: number | null;
  units: number;
  period: SegmentPeriod;
  cleanDescription: string;
  totalSide?: "over" | "under";
} {
  // "Zach Ertz 3+ receptions" -> "Zach Ertz Over 2.5 receptions" (supported NFL
  // markets only - see normalizeNPlusPlayerProp), so the stored betDetail
  // carries the over/under line that grading and odds lookup read.
  description = normalizeNPlusPlayerProp(description);
  // "NFRI" -> "NRFI", "TTO 3.5" -> "TT over 3.5". parseCatalog already does
  // this per line; repeated here for the callers that hand in their own text.
  description = normalizeNhlPlayerGoalsLine(normalizeMarketShorthand(description));
  // MLB N+ ("2+ hits" -> "Over 1.5 hits", "to hit a home run" -> "Over 0.5 Home Runs") only for a
  // line the importer positively identifies as an MLB prop - never a team's "8+ runs".
  if (parseSupportedMlbProp(description)) description = normalizeMlbNPlus(description);
  // NBA N+ ("25+ points" -> "Over 24.5 points") only for a line positively identified as an NBA
  // player prop - never a team's "110+ points".
  if (parseSupportedNbaProp(description)) description = normalizeNbaNPlus(description);
  let odds: number | null = null;
  let units: number | null = null;
  const parens = [...description.matchAll(/\(([^)]+)\)/g)];
  for (const p of parens) {
    const val = p[1].trim();
    // Matches the unit number anywhere in the parenthetical, not just when
    // it's the ONLY thing there - cappers often tack on a same-parens tag
    // like "(10u POTD)" ("pick of the day"), which the old end-anchored
    // /u(nits?)?$/ pattern didn't tolerate (POTD isn't "u"), silently losing
    // the real unit size and defaulting to 1u instead.
    const unitMatch = val.match(/(\d+(?:\.\d+)?)\s*u(nits?)?\b/i);
    if (unitMatch) {
      units = parseFloat(unitMatch[1]);
    } else if (/^[+-]?\d+$/.test(val)) {
      // American odds are never 0 (risk $X to win $0 is meaningless), so a
      // parenthetical "(0)" / "(+0)" is a stray token, not a real price -
      // treat it as no odds parsed, so odds falls through to the -110 default
      // and the real-market lookup (bulk-picks' resolveGameAndOdds), same as
      // any pick with no odds in its text. The manual pick form already
      // rejects a 0 the same way (createPickAction).
      const parsedOdds = parseInt(val, 10);
      if (parsedOdds !== 0) odds = parsedOdds;
    }
  }

  // Units aren't always wrapped in parens, and can be spelled out ("2 units",
  // "1 unit") rather than the "2u" shorthand - e.g. "Cubs moneyline 2 units"
  // with no parenthetical wrapper at all. Only checked when the paren scan
  // above found nothing, so an explicit "(1u)" still wins if present.
  let bareUnitPhrase: string | null = null;
  if (units === null) {
    const spelledOut = description.match(/\b(\d+(?:\.\d+)?)\s*units?\b/i);
    const shorthand = description.match(/\b(\d+(?:\.\d+)?)\s*u\b/i);
    const unitMatch = spelledOut ?? shorthand;
    if (unitMatch) {
      units = parseFloat(unitMatch[1]);
      bareUnitPhrase = unitMatch[0];
    }
  }

  // A stake written as stars or MAX: "3*", "3 stars", "3-star", "★★★" / "⭐⭐⭐" = that many units,
  // "MAX" / "max play" = MAX_STAKE_UNITS. A written unit size ("2u") still wins; the token is
  // dropped from the stored text either way.
  const stake = stakeToken(description);
  if (stake && units === null) units = stake.units;

  // Parentheticals are dropped from the stored text (units, a price, a tag
  // like "POTD"), except one that is part of a team's name. A period written
  // in one ("Liberty Flames -3.5 (1H)") is read here, before it's gone, and
  // put back below.
  let parenScopeToken: string | null = null;
  // Same for hockey 3-way wording ("Oilers ML (regulation)"): without it the
  // stored text would read as a plain 2-way moneyline.
  let parenThreeWayToken: string | null = null;
  let cleanDescription = description.replace(/\([^)]*\)/g, (paren, offset: number) => {
    if (isTeamNameParenthetical(description, offset, offset + paren.length)) return paren;
    parenScopeToken ??= betScopeToken(paren.slice(1, -1), sport);
    parenThreeWayToken ??= threeWayToken(paren.slice(1, -1));
    return "";
  });
  if (bareUnitPhrase) cleanDescription = cleanDescription.replace(bareUnitPhrase, "");
  if (stake) cleanDescription = cleanDescription.replace(stake.token, " ");
  cleanDescription = cleanDescription.replace(/\s{2,}/g, " ").trim();
  // Odds written without parentheses: "Yankees ML -132", "Giants +6.5 -110",
  // "Over 8.5 -115". Only when no parenthesised price was found (that form
  // keeps winning), and only a TRAILING signed whole number that is a valid
  // American price (|value| >= 100) - so a spread line ("Detroit -6.5") can
  // never be read as odds. In "Giants +6.5 -110" the first signed number is
  // the line and this second one the price. With nothing else naming the bet
  // ("Yankees -132") it is a moneyline price, not a 132-point spread: once the
  // price is removed, the bare team name falls to the MONEYLINE default below.
  // Units were stripped above, so "Yankees ML -132 2u" ends in the price here.
  // Removed from the description the same way a parenthesised price is, so
  // the stored bet text carries only the line.
  if (odds === null) {
    const trailing = cleanDescription.match(/^(.*\S)\s+([+-]\d{3,})$/);
    if (trailing && Math.abs(parseInt(trailing[2], 10)) >= 100) {
      odds = parseInt(trailing[2], 10);
      cleanDescription = trailing[1];
    }
  }
  // A period that was only in a parenthetical goes back on the end, bare, so
  // the stored text still names it: grading and resolveAmbiguousPick both
  // re-read the period from this text. After the price check above, which
  // needs the price to be the last thing in the text.
  if (parenScopeToken && betScope(cleanDescription, sport) === "FULL_GAME") {
    cleanDescription = cleanDescription + " " + parenScopeToken;
  }
  if (parenThreeWayToken && !threeWayWording(cleanDescription)) {
    cleanDescription = cleanDescription + " " + parenThreeWayToken;
  }
  // Which slice of the game this pick is scoped to: F5 / first half (both map
  // to FIRST_HALF), second half, an individual quarter (NFL/NBA/WNBA/NCAAF),
  // or an individual period (NHL). One shared classifier (bet-line.ts) so the
  // importer and grading.ts can never disagree on what "Q1" / "1st half" /
  // "P2" means. A segment the grader has no score source for at all (a lone
  // inning outside MLB's F5 path) collapses to FULL_GAME here and is declined
  // later in grading, not graded against the full-game score.
  const period = pickPeriodFromText(cleanDescription, sport);

  // Bare team name with no qualifier (e.g. "Tampa Bay Rays") defaults to
  // MONEYLINE, not SPREAD - a straight team-name pick is the standard
  // shorthand for "to win", and SPREAD requires an actual line number to
  // mean anything at all. Previously defaulted to SPREAD unconditionally,
  // which - combined with the automatic real-odds lookup at import time -
  // silently attached a real spreads-market price to what was really a
  // moneyline pick, with no `line` value stored to make the SPREAD read
  // coherent (see the "-220 doesn't match the market" investigation).
  let betType: ParsedPick["betType"] = "MONEYLINE";
  let totalSide: "over" | "under" | undefined;
  // "o/u 6.5" / "over/under 6.5" is the market, not a side (see bet-line.ts).
  const sideText = stripOverUnderMarket(cleanDescription);
  const hasExplicitSpreadNumber = /[+-]\d+(\.\d+)?/.test(cleanDescription);
  const hasSpreadKeyword = /\b(spread|run\s*line|puck\s*line|point\s*spread)\b/i.test(cleanDescription);
  // "inning" is optional - "no run 1st" / "yes run first" are common
  // shorthand that the old inning-required pattern missed entirely, falling
  // through to the MONEYLINE default instead.
  if (
    /\b[NY]RFI\b/i.test(cleanDescription) ||
    /\b(no|yes)\s+run\s+(?:first|1st)(?:\s+inning)?\b/i.test(cleanDescription)
  ) {
    betType = "NRFI";
  } else if (
    parseNflNhlPlayerProp(cleanDescription) ||
    parseSupportedMlbProp(cleanDescription) ||
    parseSupportedNbaProp(cleanDescription) ||
    detectUnsupportedPropLine(cleanDescription)?.sport
  ) {
    // (detectUnsupportedPropLine(...).sport is only set for a confidently MLB/
    // NHL prop - a generic "points"/"assists" line, which NBA uses too, keeps
    // its existing classification.)
    // Checked before the ML/spread/total keyword branches below - a
    // player-prop pick ("Puka Nacua Anytime TD", "Josh Allen Over 275.5
    // Passing Yards") often contains an over/under/number that would
    // otherwise misclassify it as a TOTAL, or has none of the ML/spread
    // keywords at all and would silently fall through to the MONEYLINE
    // default. Recognizes every structured market this app supports
    // (touchdown, passing/rushing/receiving yards, receptions - see
    // parsePlayerProp); text matching none of them still falls through
    // unchanged (stays MONEYLINE default for a bare player name, same as
    // before).
    betType = "PLAYER_PROP";
  } else if (/\bML\b/i.test(cleanDescription) || /money\s*line/i.test(cleanDescription)) {
    betType = "MONEYLINE";
  } else if (/\bover\b/i.test(sideText) || isOverShorthand(sideText)) {
    betType = isTeamTotalText(cleanDescription) ? "TEAM_TOTAL" : "TOTAL";
    totalSide = "over";
  } else if (/\bunder\b/i.test(sideText) || isUnderShorthand(sideText)) {
    betType = isTeamTotalText(cleanDescription) ? "TEAM_TOTAL" : "TOTAL";
    totalSide = "under";
  } else if (/\btotal\b/i.test(cleanDescription)) {
    betType = isTeamTotalText(cleanDescription) ? "TEAM_TOTAL" : "TOTAL";
  } else if (hasExplicitSpreadNumber || hasSpreadKeyword || PICK_EM_TOKEN.test(cleanDescription)) {
    // "LaSalle PK" is a spread of 0 (the import stores the 0: bet-line's importLine).
    betType = "SPREAD";
  }

  return { betType, odds, units: units ?? 1, period, cleanDescription, totalSide };
}

// Computes the ambiguousBetType/ambiguousLine pair an ambiguous ParsedPick
// carries (see ParsedPick's own comment) - reuses parsePickText + bet-line's
// extractLine exactly as every resolved pick already does, so the
// disambiguation-line-plausibility filter consumes a real parsed value
// instead of re-parsing raw text itself. Called at the two ambiguous-branch
// push sites below; sport-independent, so it doesn't need to wait for the
// pick to actually resolve to a league.
//
// partialGame is deliberately wider than a pick's `period`: it also counts a
// segment grading can't score (betScope's UNSUPPORTED_SEGMENT, which `period`
// collapses to FULL_GAME) and the bare "1P"/"2P"/"3P" shorthand betScope
// doesn't read. Erring toward "partial" only ever keeps an option on the list.
function lineForPlausibility(text: string): { betType: ParsedPick["betType"]; line: number | null; partialGame: boolean } {
  const { betType } = parsePickText(text);
  const partialGame = betScope(text) !== "FULL_GAME" || /\b[1-3]p\b/i.test(text);
  return { betType, line: extractLine(betType, text), partialGame };
}

// Re-parses an ambiguous pick's original text now that the user has picked a
// specific team off the button row - reruns the same bet-type/odds/units
// extraction the unambiguous path already does (the ambiguous branch skips
// that work entirely, since sport-less text can't be resolved against a
// schedule yet), then plugs the chosen team in directly as teamNicknames
// rather than re-deriving it via regex, since the user just told us exactly
// which team they meant.
export function resolveAmbiguousPick(pick: ParsedPick, choice: AmbiguousOption): ParsedPick {
  const unresolvedReason = periodShorthandOutsideNhl(pick, choice.sport);
  if (pick.sharedCollegeBase) {
    const base = pick.sharedCollegeBase;
    // A conflicting alias ("USF") can resolve to a different school than the one
    // it parsed as; every other choice keeps the nicknames it parsed with.
    const sameSchool = base.teamNicknames.some((n) => (TEAM_NICKNAME_CANONICAL[n] ?? n) === choice.nickname);
    return {
      ...base,
      sportName: choice.sport,
      teamNicknames: sameSchool ? base.teamNicknames : [choice.nickname],
      ...(unresolvedReason ? { unresolvedReason } : {}),
    };
  }
  // pick.description may already carry a "(G1)"/"(G2)" suffix from the
  // original ambiguous push (see withGameNumberSuffix) - parsePickText
  // strips every parenthetical unconditionally, so it's removed here along
  // with any other parens, then re-appended below from pick.gameNumber
  // (untouched by the ...pick spread) rather than trusted to survive in text.
  const parsed = parsePickText(pick.description, choice.sport);
  // A near-miss player confirmed: grading reads the roster's name, not the typo (`raw` keeps the capper's line).
  const description =
    choice.playerName && choice.typedName ? withRosterName(parsed.cleanDescription, choice.typedName, choice.playerName) : parsed.cleanDescription;
  return {
    ...pick,
    sportName: choice.sport,
    description: withGameNumberSuffix(description, pick.gameNumber),
    betType: parsed.betType,
    odds: parsed.odds ?? -110,
    hasExplicitOdds: parsed.odds !== null,
    totalSide: parsed.totalSide,
    units: parsed.units,
    // The sport is only known now, so this is where an ambiguous line's 3-way
    // wording can first be read (see withRegulationPeriod).
    period: withRegulationPeriod({
      sportName: choice.sport,
      betType: parsed.betType,
      period: parsed.period,
      description: parsed.cleanDescription,
    }),
    teamNicknames: choice.opponent ? [choice.nickname, choice.opponent] : [choice.nickname],
    ambiguous: undefined,
    ambiguousKey: undefined,
    ...(unresolvedReason ? { unresolvedReason } : {}),
  };
}

export const PERIOD_SHORTHAND_OUTSIDE_NHL_REASON =
  "1P/2P/3P is a hockey period, but this line was answered as another sport - enter it manually";

// The reason an ambiguous pick (team or player) can't be imported under the
// sport just chosen for it, or null. Its text has the bare "1P"/"2P"/"3P"
// shorthand, which is a period only in the NHL; under any other sport it would
// silently store as a full-game bet. Reads the line as written (`raw`) as well as
// the stored text, since a parse under a non-NHL sport drops a "(1P)" parenthetical.
export function periodShorthandOutsideNhl(pick: Pick<ParsedPick, "description" | "raw">, sport: string): string | null {
  if (sport === "NHL") return null;
  return PERIOD_SHORTHAND_RE.test(pick.description) || PERIOD_SHORTHAND_RE.test(pick.raw) ? PERIOD_SHORTHAND_OUTSIDE_NHL_REASON : null;
}

// Uses teamPhraseRegex (escapes punctuation, treats internal whitespace
// flexibly) rather than a bare `\b...\b` template - required now that city
// keys include punctuation ("st. louis") and multi-word phrases ("kansas
// city", "new york"); a raw template would either break on the literal "."
// or fail to match a variant spacing/punctuation of the same city.
//
// Player-prop guard (2026-09, the "Parker Washington Over 4.5 Receptions"
// investigation): a bare AMBIGUOUS_NICKNAMES key ("washington", "dallas", ...
// - see that table's own comment for why these bare city/state words are
// promoted here rather than living in TEAM_SPORT_ENTRIES) can also be part of
// a real player's full name - a surname ("Parker Washington") or a first name
// ("Dallas Goedert"). The two shapes are textually indistinguishable from a
// legitimate team-prefixed player prop ("Giants touchdown scorer Barkley" -
// see ambiguous-hierarchy-acceptance-test.ts's PART G "Bug 7" coverage, which
// relies on exactly this shape still resolving via the ambiguous-team/
// pick_context hierarchy): both are `[team/city word] [name word]`, so
// position within the extracted name (first/last/only) can't be the
// discriminator the way it is for isPlayerPropSurnameCollision above. What
// actually distinguishes them is whether the extracted name belongs to a
// REAL roster player - "Parker Washington" and "Dallas Goedert" are real
// current NFL players in their own right (the city/state word IS part of
// their name); "Giants Barkley" and "Washington McLaurin" are not (the
// city/state word is a capper's team-prefix in front of a different name) -
// so `rosterFullNames`, when the caller has it, is checked via
// isKnownFullPlayerName (player-roster-fallback.ts - the SAME exact/fuzzy
// full-name logic that file's own resolution tiers use, not a second
// matcher) before falling back to today's unconditional behavior.
// Deliberately excludes the bare-surname tier: a single collided word
// ("Washington" alone, no first name) must never suppress the ambiguous-team
// prompt on its own - 6 different current players share that one surname
// (confirmed live), so "is this exact bare word someone's surname" is never
// evidence enough on its own; a bare surname collision is a known,
// unchanged limitation (still shows the ambiguous-team prompt) rather than a
// case this guard attempts to fix.
//
// `rosterFullNames` is optional and, when omitted, this function is
// byte-for-byte the pre-investigation implementation - parseCatalog itself
// stays a pure/sync function with no roster dependency of its own; callers
// that have roster data available (recover-unresolved-picks.ts server-side,
// a prefetched name list client-side) opt in by passing it, and a caller
// that can't (or whose fetch hasn't resolved yet) gets identical behavior to
// before this guard existed, never a broken or partial suppression.
function findAmbiguousNickname(
  text: string,
  rosterFullNames?: Iterable<string>
): { key: string; options: AmbiguousOption[] } | undefined {
  if (rosterFullNames) {
    const prop = parsePlayerProp(text);
    if (prop && isKnownFullPlayerName(prop.playerName, rosterFullNames)) return undefined;
  }
  for (const [nickname, options] of Object.entries(AMBIGUOUS_NICKNAMES)) {
    const at = text.search(teamPhraseRegex(nickname));
    if (at < 0) continue;
    // A city written as part of a college school's name ("UT San Antonio", "UNC Charlotte", "Cal State ...") is that
    // school, never the city's pro team: a college school must not resolve to a pro team.
    if (AMBIGUOUS_CITY_KEYS.has(nickname) && COLLEGE_CITY_QUALIFIER.test(text.slice(0, at))) continue;
    return { key: nickname, options };
  }
  return undefined;
}

// Text right before a city that makes it a college school's name: "UT ", "UT-", "Texas-", "UNC ", "Cal State ", "UC ".
const COLLEGE_CITY_QUALIFIER = /(?:^|[^\p{L}\p{N}])(?:ut|unc|uc|texas|cal\s+state|cal\s+st\.?)[\s-]+$/iu;

// ---- College basketball candidates ----
//
// parseCatalog reads a school both sports share as NCAAF, as it always has. These
// two functions, run by the disambiguation hierarchy before its first step, add
// NCAAB as a candidate. The hierarchy then settles it the way it settles every
// other shared name, and a choice of NCAAF restores the original pick untouched.

const QUARTER_SCOPES: ReadonlySet<string> = new Set(["FIRST_QUARTER", "SECOND_QUARTER", "THIRD_QUARTER", "FOURTH_QUARTER"]);
// A quarter scope betScope reads ("Q1", "1Q", "1st quarter"), or the bare word,
// which it doesn't and which would otherwise pass for the full game.
export function isQuarterScope(text: string): boolean {
  return QUARTER_SCOPES.has(betScope(text)) || /\b(?:quarters?|qtrs?)\b/i.test(text);
}

function collegeOption(canonical: string, sport: "NCAAF" | "NCAAB"): AmbiguousOption {
  return { label: (ncaabDisplayName(canonical) ?? canonical) + " (" + leagueLabel(sport) + ")", sport, nickname: canonical };
}

// A shared school's two candidates. Football first, as every list here reads.
function sharedSchoolOptions(canonical: string): AmbiguousOption[] {
  return [collegeOption(canonical, "NCAAF"), collegeOption(canonical, "NCAAB")];
}

// Every candidate a conflicting alias could mean: each school in each league it plays.
function collegeAliasOptions(alias: string): AmbiguousOption[] {
  return (collegeAliasSchools(alias) ?? []).flatMap(({ canonical, football }) =>
    football ? sharedSchoolOptions(canonical) : [collegeOption(canonical, "NCAAB")]
  );
}

// NCAAB schools a key the static table already holds can also name, because the
// key IS how a capper writes that school ("Portland", "Green Bay", "St. Louis").
// Exported for the acceptance test, which pins the set the lists produce.
export const NCAAB_SCHOOLS_ON_AMBIGUOUS_KEYS: Record<string, string[]> = (() => {
  const out: Record<string, string[]> = {};
  for (const [key, canonical] of NCAAB_SCHOOLS) {
    const options = AMBIGUOUS_NICKNAMES[key];
    if (!options || options.some((o) => o.nickname === canonical)) continue;
    (out[key] ??= []).push(canonical);
  }
  return out;
})();

// A static-table key's candidates with NCAAB added: the same school for every
// NCAAF candidate that plays basketball, plus any school the key itself names.
export function withCollegeBasketballOptions(key: string, options: AmbiguousOption[]): AmbiguousOption[] {
  // A two-city matchup's choices are whole games: a single school is never one of them.
  if (isPlayerAmbiguityKey(key) || options.some((o) => o.opponent)) return options;
  const added = [
    ...options.filter((o) => o.sport === "NCAAF" && ncaabFootballLevel(o.nickname)).map((o) => o.nickname),
    ...(NCAAB_SCHOOLS_ON_AMBIGUOUS_KEYS[key] ?? []),
  ];
  const fresh = [...new Set(added)]
    .filter((canonical) => !options.some((o) => o.sport === "NCAAB" && o.nickname === canonical))
    .map((canonical) => collegeOption(canonical, "NCAAB"));
  return fresh.length > 0 ? [...options, ...fresh] : options;
}

// A line naming its league outright was settled by the code, not by a school.
const EXPLICIT_COLLEGE_LEAGUE = /\b(?:NCAA[FBM]|CBB|CFB)\b/i;

// A parsed pick on a school both sports share becomes that pair's question. A pick
// with a code on the line or a section header above it (sportExplicit), a
// basketball-only school on it, or no team stays as it is, and so does a player
// prop: those stay out of NCAAB. A quarter settles it for football, since
// basketball plays halves.
export function promoteSharedCollegePick(pick: ParsedPick): ParsedPick {
  if (pick.ambiguous || (pick.sportName !== "NCAAF" && pick.sportName !== "NCAAB")) return pick;
  if (pick.sportExplicit) return pick;
  if (pick.teamNicknames.length === 0 || pick.betType === "PLAYER_PROP" || EXPLICIT_COLLEGE_LEAGUE.test(pick.raw)) return pick;

  const canonicals = pick.teamNicknames.map((n) => TEAM_NICKNAME_CANONICAL[n] ?? n);
  if (!canonicals.every((c) => ncaabFootballLevel(c))) return pick;
  if (QUARTER_SCOPES.has(pick.period)) return pick.sportName === "NCAAF" ? pick : { ...pick, sportName: "NCAAF" };

  // Shorthand NCAAF_SCHOOLS already claims and a basketball-only school also
  // answers to ("USF"): that school is one more candidate. See NCAAB_ALIAS_CONFLICTS.
  const alias = pick.teamNicknames.length === 1 ? collegeAliasSchools(pick.teamNicknames[0]) : undefined;
  const extra = (alias ?? []).filter((s) => s.football === null).map((s) => collegeOption(s.canonical, "NCAAB"));

  const line = extractLine(pick.betType, pick.description);
  return {
    ...pick,
    sportName: "",
    ambiguous: [...sharedSchoolOptions(canonicals[0]), ...extra],
    ambiguousKey: alias ? pick.teamNicknames[0] : canonicals.join(" / "),
    ambiguousBetType: pick.betType,
    ambiguousLine: line,
    ambiguousPartialGame: pick.period !== "FULL_GAME",
    sharedCollegeBase: pick,
  };
}

// Step 0 of the disambiguation hierarchy, over a whole parse: every shared school
// becomes its question, and NCAAB joins every key whose NCAAF candidate plays
// basketball. Safe to run twice. The ingest path runs it before narrowing to its
// league allowlist, so a league the allowlist leaves out never gets a question.
export function withCollegeCandidates(picks: ParsedPick[]): ParsedPick[] {
  return picks.map((p) => {
    if (!p.ambiguous || !p.ambiguousKey) return promoteSharedCollegePick(p);
    // Basketball plays halves: a quarter never offers it.
    if (isQuarterScope(p.description)) return p;
    return { ...p, ambiguous: withCollegeBasketballOptions(p.ambiguousKey, p.ambiguous) };
  });
}

// Every candidate sport for a given AMBIGUOUS_NICKNAMES key - exported so the
// auto-resolution pipeline (ambiguous-hierarchy.ts) can enumerate
// candidates without duplicating this table.
export function ambiguousOptionsFor(key: string): AmbiguousOption[] {
  return AMBIGUOUS_NICKNAMES[key] ?? [];
}

// Every bare-city key (AMBIGUOUS_CITY_KEYS) the text names as a city, with its candidates - a city written as part of
// a college school's name is not one (see findAmbiguousNickname). For the import's league check (league-counterpart.ts).
export function cityKeysIn(text: string): { key: string; options: AmbiguousOption[] }[] {
  const out: { key: string; options: AmbiguousOption[] }[] = [];
  for (const key of AMBIGUOUS_CITY_KEYS) {
    const at = text.search(teamPhraseRegex(key));
    if (at < 0 || COLLEGE_CITY_QUALIFIER.test(text.slice(0, at))) continue;
    out.push({ key, options: AMBIGUOUS_NICKNAMES[key] ?? [] });
  }
  return out;
}

// A second kind of ambiguity sharing the same prompt: a bare player surname
// that 2+ rostered players share ("McCaffrey" - see player-roster-fallback.ts).
// Its options are players, not AMBIGUOUS_NICKNAMES teams, and live on the
// pick's own `ambiguous` list. The key names the sport, the typed surname and
// the exact candidate set, so one answer covers every pick in the paste asking
// the same question and never one whose candidates differ (the QB-only
// passing-TDs market sees a subset). Nothing but the user (or their earlier
// answer in this import) may settle one - see runAmbiguousHierarchy.
const PLAYER_AMBIGUITY_PREFIX = "player|";

export function playerAmbiguityKey(sport: string, typedName: string, candidateIds: string[]): string {
  return PLAYER_AMBIGUITY_PREFIX + sport + "|" + typedName.trim().toLowerCase() + "|" + [...candidateIds].sort().join(",");
}

export function isPlayerAmbiguityKey(key: string): boolean {
  return key.startsWith(PLAYER_AMBIGUITY_PREFIX);
}

// Sport-specific betting terminology, used as one signal (not the sole
// determining factor - see inferSportFromPickContext) when a team name is
// ambiguous between two sports that are both in season with both teams
// scheduled. Deliberately narrow, high-signal phrases only - generic words
// that could plausibly appear in any sport's pick text are left out.
//
// "ML" / "money line" are NOT here: every sport uses that exact shorthand, so
// treating them as an MLB signal silently resolved an MLB/NFL ambiguous
// nickname ("Cardinals ML", "Bucs ML") to MLB whenever the schedule and
// calendar were both inconclusive - a wrong-guess for a football pick. Bare
// "ML" with no other discriminator now stays ambiguous and surfaces for a
// one-click choice. The entries that remain ARE MLB-only (no NFL/NBA/NHL
// equivalent).
const SPORT_CONTEXT_SIGNALS: Record<string, RegExp[]> = {
  MLB: [
    /\brun\s*line\b/i,
    /\b[NY]RFI\b/i,
    /\b(no|yes)\s+run\s+(?:first|1st)\b/i,
    /\bf5\b/i,
    /\bfirst\s*five\b/i,
    /\b1st\s*5\b/i,
    // "Over 8.5 runs". KBO scores in runs too: matchingSportsForPickContext drops this MLB match when KBO is a candidate.
    /\bruns?\b/i,
  ],
  NFL: [
    /\bspread\b/i,
    /\btouchdown\b/i,
    /\bTDs?\b/,
    /\b(?:passing\s+yards?|yards?\s+passing)\b/i,
    /\b(?:rushing\s+yards?|yards?\s+rushing)\b/i,
    /\b(?:receiving\s+yards?|yards?\s+receiving)\b/i,
    /\bfirst[\s-]half\s+spread\b/i,
  ],
  // "Goals": no other league these tables carry scores in goals ("Detroit over 6.5 goals" is the Red Wings).
  NHL: [/\bpuck\s*line\b/i, /\bpower\s*play\b/i, /\bperiod\b/i, /\bgoalie\b/i, /\bshots?\s+on\s+goal\b/i, /\bgoals?\b/i],
  // Basketball stat vocabulary, long and short forms. "DD" is matched in
  // capitals only (like NFL's "TDs"). "points" / "pts" are not here: every
  // football and basketball league scores in points - see hasNbaPointsSignal.
  NBA: [
    /\brebounds?\b/i,
    /\bassists?\b/i,
    /\bquarter\b/i,
    /\b3-?pointers?\b/i,
    /\bpra\b/i,
    /\b(?:p\s*\+\s*r|p\s*\+\s*a|r\s*\+\s*a)\b/i,
    /\b3pm\b/i,
    /\b3s\b/i,
    /\bthrees\b/i,
    /\b(?:stl|steals?)\b/i,
    /\b(?:blk|blocks?)\b/i,
    /\bdouble[\s-]doubles?\b/i,
    /\bDD\b/,
  ],
  // Only what names the league outright: a shared school's bet reads the same in
  // both sports otherwise.
  NCAAF: [/\bcfb\b/i, /\bcollege\s+football\b/i],
  NCAAB: [/\bcbb\b/i, /\bncaam\b/i, /\bcollege\s+(?:basketball|hoops)\b/i],
};

// "points" / "pts" separate the NBA from the leagues that score in runs or
// goals (MLB, KBO, NHL) and from nothing else: a football, WNBA or college
// basketball candidate scores in points too, so with one of those in the
// running the word says nothing ("New York over 44.5 points" is a football
// total) and the line is left to the plausibility step.
const POINTS_SCORING_SPORTS = ["NFL", "NCAAF", "CFL", "WNBA", "NCAAB"];
function hasNbaPointsSignal(text: string, candidateSports: string[]): boolean {
  return /\b(?:points?|pts)\b/i.test(text) && !candidateSports.some((s) => POINTS_SCORING_SPORTS.includes(s));
}

// A baseball total ("over/under 6.5-11.5") is a real signal specifically
// against NFL (whose totals run much higher, ~38-55) - only applied when
// NFL is one of the candidates, so it doesn't get invoked for e.g. an
// NHL-vs-NBA conflict where it wouldn't mean anything.
function hasMlbTotalRangeSignal(text: string): boolean {
  return /\b(over|under)\s*(6|7|8|9|10|11)\.5\b/i.test(text);
}

// The raw candidate-sports whose terminology matched the pick's text, before
// inferSportFromPickContext collapses that down to "exactly one or null".
// Exported separately so the disambiguation-hierarchy's cross-check (see
// ambiguous-hierarchy.ts) can inspect a genuinely INCONCLUSIVE match too - a
// 2-of-3 match is still real, checked evidence (it positively excludes the
// third candidate) even though it isn't decisive enough for
// inferSportFromPickContext's own single-sport return value.
export function matchingSportsForPickContext(text: string, candidateSports: string[]): string[] {
  let matches = candidateSports.filter((sport) => {
    const patterns = SPORT_CONTEXT_SIGNALS[sport] ?? [];
    if (patterns.some((re) => re.test(text))) return true;
    // A baseball-sized total says nothing once the line itself says goals.
    if (sport === "MLB" && candidateSports.includes("NFL") && hasMlbTotalRangeSignal(text) && !/\bgoals?\b/i.test(text)) return true;
    if (sport === "NBA" && hasNbaPointsSignal(text, candidateSports)) return true;
    return false;
  });
  // KBO uses the exact same betting vocabulary as MLB (ML, run line, NRFI,
  // F5) and has no terminology of its own in SPORT_CONTEXT_SIGNALS - so an
  // "MLB" match here doesn't actually discriminate against KBO the way it
  // discriminates against, say, NFL. Without this, a bare-nickname KBO pick
  // (e.g. "Tigers ML" meaning KIA Tigers) would silently resolve to MLB's
  // Detroit Tigers just because it used ordinary baseball wording - exactly
  // the wrong-silent-guess failure mode this whole hierarchy exists to avoid.
  if (matches.includes("MLB") && candidateSports.includes("KBO")) {
    matches = matches.filter((s) => s !== "MLB");
  }
  return matches;
}

// The pick-context step of the disambiguation hierarchy (see
// ambiguous-hierarchy.ts), reached only after the schedule and calendar
// steps both come back inconclusive - supporting evidence only. Returns a
// single sport only when exactly one
// candidate's terminology matches and none of the others also match -
// conflicting or absent signals return null so the caller falls through to
// asking the user instead of guessing.
export function inferSportFromPickContext(text: string, candidateSports: string[]): string | null {
  const matches = matchingSportsForPickContext(text, candidateSports);
  return matches.length === 1 ? matches[0] : null;
}

// Every AMBIGUOUS_NICKNAMES key the text names, once per place: a key sitting
// inside a longer one's match is the same name ("tampa" in "Tampa Bay", "vegas"
// in "Las Vegas", "st louis" against "st. louis"), not a second team.
function findAllAmbiguousNicknames(text: string): string[] {
  const hits: { key: string; start: number; end: number }[] = [];
  for (const nickname of Object.keys(AMBIGUOUS_NICKNAMES)) {
    const m = teamPhraseRegex(nickname).exec(text);
    if (m) hits.push({ key: nickname, start: m.index, end: m.index + m[0].length });
  }
  return hits
    .filter(
      (h, i) =>
        !hits.some((o, j) => j !== i && o.start <= h.start && o.end >= h.end && (o.end - o.start > h.end - h.start || j < i))
    )
    .sort((a, b) => a.start - b.start)
    .map((h) => h.key);
}

function ambiguousSports(nickname: string): string[] {
  const options = AMBIGUOUS_NICKNAMES[nickname] ?? [];
  return options.map((o) => o.sport);
}

// The team's own name in a label: "Detroit Red Wings (NHL)" -> "Detroit Red Wings".
const teamLabel = (o: AmbiguousOption) => o.label.replace(/\s*\([^)]*\)\s*$/, "");

// Two names on a line where at least one is a bare city ("Anaheim vs Montreal",
// "Detroit/Chicago o6.5"): a game between one team from each, in a league both
// play in. The nicknames handed on are the teams' full names ("anaheim ducks"),
// which is what the game matcher needs - a city word alone matches no game.
//   - Market words narrow the leagues ("goals" is the NHL, "runs" MLB; see
//     matchingSportsForPickContext). They never empty the list.
//   - One league left with one team per city: that game, no question.
//   - Otherwise one question whose choices are the games themselves ("Detroit
//     Red Wings vs Chicago Blackhawks (NHL)"), for the schedule / season / line
//     steps of the hierarchy (ambiguous-hierarchy.ts) and, last, the user.
// undefined when the two names share no league.
function cityMatchup(
  text: string,
  a: string,
  b: string
): { kind: "resolved"; sportName: string; teamNicknames: string[] } | { kind: "question"; key: string; options: AmbiguousOption[] } | undefined {
  const games: { sport: string; first: AmbiguousOption; second: AmbiguousOption }[] = [];
  for (const first of AMBIGUOUS_NICKNAMES[a] ?? []) {
    for (const second of AMBIGUOUS_NICKNAMES[b] ?? []) {
      if (first.sport === second.sport && first.nickname !== second.nickname) games.push({ sport: first.sport, first, second });
    }
  }
  const allSports = [...new Set(games.map((g) => g.sport))];
  if (allSports.length === 0) return undefined;
  const signalled = matchingSportsForPickContext(text, allSports);
  const sports = signalled.length > 0 ? signalled : allSports;
  const left = games.filter((g) => sports.includes(g.sport));
  if (left.length === 1) {
    return { kind: "resolved", sportName: left[0].sport, teamNicknames: [left[0].first.nickname, left[0].second.nickname] };
  }
  return {
    kind: "question",
    key: a + " vs " + b + (signalled.length > 0 && signalled.length < allSports.length ? " (" + signalled.join("/") + ")" : ""),
    options: left.map((g) => ({
      label: teamLabel(g.first) + " vs " + teamLabel(g.second) + " (" + leagueLabel(g.sport) + ")",
      sport: g.sport,
      nickname: g.first.nickname,
      opponent: g.second.nickname,
    })),
  };
}

// When a pick names two ambiguous-nickname teams (e.g. "Cardinals vs Panthers"),
// their possible sports usually intersect at exactly one - "Panthers" isn't an
// MLB team, so it narrows "Cardinals" down to NFL. Resolves cleanly instead of
// blocking on ambiguity whenever that intersection is unambiguous. A pair with a
// bare city in it goes through cityMatchup, which can also come back as a
// question (the caller asks it like findAmbiguousNickname's).
function resolveAmbiguousPair(
  text: string
): { sportName: string; teamNicknames: string[]; question?: undefined } | { question: { key: string; options: AmbiguousOption[] } } | undefined {
  const nicknames = findAllAmbiguousNicknames(text);
  if (nicknames.length !== 2) return undefined;

  const [a, b] = nicknames;
  // A city and a nickname apart on the line ("Kings - Sacramento ML") are one
  // team, not a matchup, when exactly one team is listed under both.
  if (AMBIGUOUS_CITY_KEYS.has(a) !== AMBIGUOUS_CITY_KEYS.has(b)) {
    const shared = AMBIGUOUS_NICKNAMES[a].filter((x) =>
      AMBIGUOUS_NICKNAMES[b].some((y) => y.sport === x.sport && y.nickname === x.nickname)
    );
    if (shared.length === 1) return { sportName: shared[0].sport, teamNicknames: [shared[0].nickname] };
  }
  if (AMBIGUOUS_CITY_KEYS.has(a) || AMBIGUOUS_CITY_KEYS.has(b)) {
    const matchup = cityMatchup(text, a, b);
    if (!matchup) return undefined;
    return matchup.kind === "resolved" ? matchup : { question: { key: matchup.key, options: matchup.options } };
  }
  const sportsA = new Set(ambiguousSports(a));
  const common = ambiguousSports(b).filter((s) => sportsA.has(s));
  if (common.length !== 1) return undefined;

  return { sportName: common[0], teamNicknames: nicknames };
}

// Words that can legitimately sit right after a team name in a pick - bet
// types, sides, periods, matchup joiners. Used by the NCAAF prefix-match
// guard in findTeamNicknames: a capitalized word after a school name that is
// NOT one of these (and not part of the school's own name) means the capper
// typed a longer school name we only prefix-matched.
const NCAAF_TRAILING_TOKEN_OK =
  /^(ml|moneyline|money|line|pk|pick|tt|f5|ats|vs|v|at|over|under|o|u|spread|spreads|total|totals|runline|puckline|first|second|1h|2h|h1|fh|1q|2q|3q|4q|half|reg|alt|team)$/i;

// Generic words that formalize a school's name without changing which
// school it is - "West Virginia University", "Miami College". The NCAAF
// prefix-match guard in findTeamNicknames strips these rather than reading
// them as evidence of a DIFFERENT, longer school ("North Carolina A&T").
const INSTITUTIONAL_SUFFIX = /^(university|college|univ)$/i;

const NCAAF_LEADING_COMPASS =
  /(?:^|[^\w])(north|south|east|west|northern|southern|eastern|western|central|southeast|southeastern|northeast|northeastern|southwest|southwestern|northwest|northwestern)\s+$/i;

// Returns every distinct team nickname found in the text, longest-match-first
// (matches the order TEAM_SPORT_ENTRIES is sorted in). Lets a caller pin an
// exact matchup when a pick names both teams, e.g. "Dodgers Cubs under 8.5".
//
// A phrase whose match sits entirely inside a longer phrase's match at the
// same spot ("tennessee" inside "middle tennessee", "virginia" inside "west
// virginia", "new mexico" inside "new mexico state", "florida" inside
// "florida state") is dropped - it's the same one team named once, not a
// second opponent, and lookupGame (bulk-picks.ts) would otherwise read the
// two as a matchup and fail to resolve either. A genuine two-team pick names
// the sides in non-overlapping spans, so both survive.
export function findTeamNicknames(text: string, sportName: string): string[] {
  const lower = text.toLowerCase();
  const hits: { phrase: string; start: number; end: number }[] = [];
  for (const [phrase, sport] of TEAM_SPORT_ENTRIES) {
    if (sport !== sportName) continue;
    const m = teamPhraseRegex(phrase).exec(lower);
    if (m && !hits.some((h) => h.phrase === phrase)) {
      if (isPlayerPropSurnameCollision(text, phrase)) continue;
      hits.push({ phrase, start: m.index, end: m.index + m[0].length });
    }
  }
  // A phrase's words may sit flush, so a built "<city> <nickname>" phrase
  // ("chi sox") also matches a hand-kept alias written as one word ("chisox")
  // on the very same span. That is one team named once: the alias stands.
  const kept = hits.filter(
    (h) =>
      !hits.some(
        (o) =>
          o !== h &&
          o.start <= h.start &&
          o.end >= h.end &&
          (o.end - o.start > h.end - h.start ||
            (o.start === h.start && o.end === h.end && CITY_NICKNAME_PHRASES.has(h.phrase) && !CITY_NICKNAME_PHRASES.has(o.phrase)))
      )
  );

  // NCAAF school keys are a PREFIX of the real team name (see NCAAF_SCHOOLS),
  // so a bare "north carolina" match is just as likely the front of a school
  // we DON'T list - "North Carolina A&T", "North Carolina Central" (both
  // FCS). When exactly one school matched and the next word in the text is
  // capitalized, is not part of that school's own name, and is not a bet
  // keyword, the capper named a different school we only prefix-matched -
  // drop it so the pick surfaces as "couldn't match, add manually" instead
  // of being silently attached to the listed school's game. Only the
  // one-match case is guarded: a genuine two-team line ("North Carolina vs
  // Clemson") is left alone.
  if (sportName === "NCAAF" && kept.length === 1) {
    const only = kept[0];
    // Same guard on the other side: a compass word directly in front
    // ("Southern Illinois", "Eastern Kentucky") names a different school than
    // the one matched. A listed school that starts with one ("Northern
    // Illinois") was matched whole and never reaches here.
    if (NCAAF_LEADING_COMPASS.test(text.slice(0, only.start))) return [];
    const after = text.slice(only.end).replace(/^[\s.:-]+/, "");
    const nextWord = after.match(/^([A-Za-z][A-Za-z&.'-]*)/)?.[1];
    if (nextWord && !NCAAF_TRAILING_TOKEN_OK.test(nextWord)) {
      const nextLower = nextWord.toLowerCase();
      // (a) The prefix-match is actually the front of a longer school we DO
      // list ("Tennessee" -> "Tennessee State", "Ohio" -> "Ohio State") -
      // resolve to that fuller school rather than dropping. Checked against
      // the real canonical list, so it only fires for schools genuinely in
      // it.
      const combined = only.phrase + " " + nextLower;
      if (NCAAF_CANONICAL_SUFFIX[combined]) return [combined];
      // (b) A generic institutional suffix ("West Virginia University") is
      // just the same school written formally - keep the match.
      if (INSTITUTIONAL_SUFFIX.test(nextWord)) return kept.map((h) => h.phrase);
      // Otherwise: a longer school we DON'T list ("North Carolina A&T",
      // "Tennessee Tech") - drop it so the pick surfaces for manual review
      // rather than being silently attached to the listed school's game.
      const canonical = NCAAF_CANONICAL_SUFFIX[only.phrase] ?? only.phrase;
      if (!canonical.includes(nextLower)) return [];
    }
  }

  return kept.map((h) => h.phrase);
}

// findFeedTeamHits with the hand-kept team phrases as the other teams a hyphen may join a school to ("Duke-UNC": UNC
// is a listed phrase, not a Division I list key), so a hyphenated two-team line keeps both sides.
function feedTeamHits(text: string, teams: FeedTeam[]): FeedTeamHit[] {
  return findFeedTeamHits(text, teams, staticTeamSpans(text.toLowerCase()));
}

// Every hand-kept team phrase found in the text, with where it sits and which
// sport it names (null for an AMBIGUOUS_NICKNAMES key, which names several).
function staticTeamSpans(lower: string): { start: number; end: number; sport: string | null }[] {
  const phrases: [string, string | null][] = [
    ...TEAM_SPORT_ENTRIES.map(([phrase, sport]): [string, string | null] => [phrase, sport]),
    ...NCAAF_SCHOOLS.map(([, canonical]): [string, string | null] => [canonical, "NCAAF"]),
    ...Object.keys(AMBIGUOUS_NICKNAMES).map((key): [string, string | null] => [key, null]),
  ];
  const spans: { start: number; end: number; sport: string | null }[] = [];
  for (const [phrase, sport] of phrases) {
    const m = teamPhraseRegex(phrase).exec(lower);
    if (m) spans.push({ start: m.index, end: m.index + m[0].length, sport });
  }
  return spans;
}

// Team nicknames for a line the live game feed (feed-teams.ts) reads better
// than the lists above do - above all an FCS school, which the lists
// deliberately don't carry, but also a listed school written in a form the
// lists miss ("Ohio St"). Returns null whenever the hand-kept lists should
// decide, so a line they already read in full parses exactly as it did before
// this existed.
//
// The longest name wins, across both sources: a feed match inside (or equal
// to) a listed phrase is dropped ("Montana" inside "Montana State", "Georgia"
// against the listed "georgia"), and a listed phrase inside a feed match is
// ignored ("Illinois" inside "Illinois State", "Rams" inside "Rhode Island
// Rams"). A listed team of another sport left standing
// next to the feed match means the line isn't clearly college football, so the
// lists decide. Each nickname returned for a feed team is its full feed name,
// lowercased - the game resolver's endsWith check matches it exactly.
export function feedTeamNicknames(text: string, feedTeams: FeedTeam[]): string[] | null {
  if (feedTeams.length === 0) return null;
  // Player props are resolved by name against a roster, never by a team word.
  if (parseNflNhlPlayerProp(text) ?? parseSupportedMlbProp(text)) return null;

  const lower = text.toLowerCase();
  const statics = staticTeamSpans(lower);
  const hits = findFeedTeamHits(text, feedTeams, statics).filter(
    (h) => !statics.some((s) => s.start <= h.start && s.end >= h.end)
  );
  if (hits.length === 0) return null;

  const inFeedHit = (start: number, end: number) => hits.some((h) => h.start <= start && h.end >= end);
  if (statics.some((s) => !inFeedHit(s.start, s.end) && s.sport !== null && s.sport !== "NCAAF")) return null;

  const listed = findTeamNicknames(text, "NCAAF").flatMap((phrase) => {
    const m = teamPhraseRegex(phrase).exec(lower);
    return m && !inFeedHit(m.index, m.index + m[0].length) ? [{ start: m.index, nickname: phrase }] : [];
  });
  return [...hits.map((h) => ({ start: h.start, nickname: h.team.name.toLowerCase() })), ...listed]
    .sort((a, b) => a.start - b.start)
    .map((n) => n.nickname);
}

// Player-based (not team-based) picks - e.g. tennis moneylines like "Tallon
// Griekspoor ML". Checked only as a last resort, after every team-nickname
// and explicit-sport-code check above has already failed. This app has no
// live schedule/roster source for any individual-athlete sport (LIVE_SPORTS
// only covers team sports), so there's no table of every ATP/WTA/PGA player
// to match against the way TEAM_SPORT_ENTRIES matches teams - instead this
// extracts whatever capitalized name precedes a recognized bet keyword and
// treats it the same role a team nickname plays elsewhere (teamNicknames),
// keyed on just the LAST word so "Tallon Griekspoor" and a later, terser
// "Griekspoor" from a different capper both resolve to the same key and are
// treated as the same player/match once real schedule data exists to check
// against. Defaults sportName to ATP (tennis) - the only individual sport
// with real examples in this app's catalogs today, and there's no text
// signal here to distinguish it from WTA/PGA/etc when one isn't stated
// explicitly (e.g. a "WTA" or "PGA" code earlier in the same line).
// A short (<=3 letters), fully-uppercase word - "KT", "LG", "NC", "KIA",
// "SSG" - is how a team abbreviation is written, never how a real person's
// given name is written in these catalogs (always Title Case: "Tallon",
// "Al"). Confirmed against a real mistag: "KT Wiz ML" - no KBO team list
// existed yet for "KT Wiz" specifically, so it fell all the way through to
// findPlayerPick/findMatchupPlayerPick and was silently guessed as an ATP
// tennis player instead of surfacing in `unresolved` for manual review, the
// way every other not-yet-recognized team correctly does. This is a general
// gap, not specific to KBO or to "KT Wiz" - any not-yet-listed team from any
// sport whose name happens to fit "capitalized word(s) + ML/spread/total"
// hits the same false default, so the guard is name-shape-based rather than
// KBO-specific.
//
// The phantom-ATP fallback (docs/resolver-team-gap-followups.md #1) - fixed
// 2026-09. The failure mode: findPlayerPick used to accept ANY 1-4 Title-Case
// word candidate before a bet keyword as a tennis player, purely because
// nothing else matched. Real, active data corruption - "Mississippi -6.5"
// and "Red +1.5" were both stamped as confident ATP picks with the raw bet
// text dumped into the pick's homeTeam field, ungradeable forever ("Fire
// over 165.5" / "KT Wiz ML" were earlier instances of the same thing).
//
// The fix: findPlayerPick now requires POSITIVE evidence the line is a
// tennis pick before accepting it - a name in KNOWN_TENNIS_PLAYERS, or
// tennis-specific bet vocabulary (TENNIS_BET_CONTEXT), or an explicit
// "tennis" word. Anything else (a mystery Title-Case token with no tennis
// signal) returns null and the line routes to `unresolved` - the same safe,
// visible failure every other unrecognized name already gets. From there
// the existing recover-unresolved-picks pass (live-team-fallback.ts) still
// cross-checks it against the real live team names, so a genuine but
// unlisted team ("Mississippi" = Ole Miss / Miss State) can still be
// recovered from the schedule; only the silent tennis guess is gone.
//
// This deliberately does NOT tighten the NAME SHAPE (real tennis picks are
// commonly a bare surname - "Djokovic ML", "Sinner ML") and does NOT thread
// a DB team-name set into this pure module - the recover-unresolved pass
// already owns that cross-check, and routing here to `unresolved` hands the
// line straight to it.
function looksLikeTeamAbbreviation(name: string): boolean {
  return name.split(/\s+/).some((w) => w.length <= 3 && w === w.toUpperCase());
}

// Place names that are the locality of a tracked pro franchise, reaching
// findPlayerPick with no nickname and nothing else able to resolve them -
// route to `unresolved` ("add manually") rather than silently inventing a
// tennis player named after the place. This is the general guard against the
// phantom-ATP fallback (see the long TODO above and
// docs/resolver-team-gap-followups.md #1); "Sharp Sheet - Ottawa +7.5" (a CFL
// pick) and "Shark - Boston Over 7.5" were both hitting it before their
// cities were promoted to real AMBIGUOUS_NICKNAMES entries (below).
//
// Every city that used to live in this Set as a NEGATIVE-only guard is now a
// POSITIVE identifier instead - a real AMBIGUOUS_NICKNAMES key that generates
// that city's tracked franchises as candidates for the schedule/season/
// pick-context hierarchy (see the "Bare CITY names" block in
// AMBIGUOUS_NICKNAMES above) - so they were removed from here entirely; a
// city that resolves to one or more real teams doesn't also need a
// do-nothing negative guard, and doesn't need one for the negative-guard use
// either: findPlayerPick's RECOGNIZED_TEAM_PHRASES check already covers every
// AMBIGUOUS_NICKNAMES key (Object.keys(AMBIGUOUS_NICKNAMES) is spread into
// it below), so the tennis-phantom protection carries over automatically.
//
// This Set used to also hold 14 cities deliberately EXCLUDED from that
// promotion - arizona, buffalo, charlotte, cincinnati, colorado, houston,
// indiana, memphis, miami, minnesota, pittsburgh, tennessee, utah,
// washington - on the theory that each one's bare name is ALSO an
// NCAAF_SCHOOLS key, and detectSport's pass 1/2 already resolves it straight
// to that school (a case that "already succeeds" and must not be disturbed).
// That theory was wrong: "already succeeds" was true only in the sense that
// detectSport returns SOME sport confidently - it never checked whether the
// bare word was also a real pro franchise's own name, which every one of
// these 14 is (Texas Rangers-style branding aside, e.g. Pittsburgh
// Pirates/Steelers/Penguins, Miami Dolphins/Heat/Marlins, Washington
// Commanders/Wizards/Capitals/Nationals/Mystics). Two real reported
// mis-imports ("Texas Moneyline" and "Pittsburgh Moneyline" silently
// attaching to the wrong sport's game, with no warning) confirmed this is a
// live bug, not a hypothetical - the exact same shape the "washington"
// comment below already flagged as a known, not-yet-fixed gap. All 14 are
// now promoted to AMBIGUOUS_NICKNAMES city keys, same treatment as every
// other bare city, and this Set is empty pending a genuinely NCAAF-only
// collision being found (kept, rather than deleted, since it's still the
// established place such a case would go - see the header comment above and
// the promotion-exclusion writeup on the AMBIGUOUS_NICKNAMES "Bare CITY
// names" block for the reasoning that no longer applies to any current
// entry).
const SPORTS_PLACE_NAMES = new Set<string>([]);

// Real FCS college football schools, confirmed hitting the exact same
// phantom-ATP fallback as SPORTS_PLACE_NAMES guards against above (a bare
// Title Case school name before a spread/ML/total reads as a tennis
// player's surname). Unlike SPORTS_PLACE_NAMES this isn't a pro-franchise
// locality - it's a real team name. When this was added both NCAAF sources
// were FBS-only, so an FCS school had no game to match. Since 2026-10 the
// score feed carries FCS (docs/resolver-team-gap-followups.md #3) and a
// school with a game on it is recognized from the feed before this is ever
// reached (feedTeamNicknames); this guard still covers the same names when
// the feed has no game for them, routing to `unresolved` ("add manually")
// instead of a false ATP tag.
//
// This list is NOT a general "every FCS school" registry - it's the
// specific instances confirmed in a real capper's rejected batch (2026-09).
// A future FCS name hitting this same fallback is the same still-open,
// deprioritized gap this file's long TODO above describes; add it here as
// found, the same way SPORTS_PLACE_NAMES/AMBIGUOUS_NICKNAMES grew.
const KNOWN_OUT_OF_SCOPE_SCHOOLS = new Set<string>([
  "merrimack", "albany", "samford", "lindenwood",
]);

// US state / region names that a capper might use bare as a college team
// ("Mississippi -6.5" for Ole Miss). No tennis player is named after a US
// state, so a bare one hitting findPlayerPick is a team the resolver didn't
// place - route to `unresolved` (and the recover-unresolved pass then tries
// it against the live schedule). The pro-franchise states are meant to be
// covered by SPORTS_PLACE_NAMES/AMBIGUOUS_NICKNAMES instead; this covers the
// rest. "texas" and "florida" USED to live here on the (wrong) assumption
// neither had a real state-branded pro franchise - a real reported
// mis-import ("Texas Moneyline" silently attaching to the NCAAF Longhorns
// instead of the MLB Rangers, whose own brand name IS "Texas") showed that
// was false for Texas, and Florida has the identical shape (the NHL's
// Florida Panthers use the state name too) - both are promoted to
// AMBIGUOUS_NICKNAMES city keys now, same as the SPORTS_PLACE_NAMES cities
// below.
const US_STATE_NAMES = new Set<string>([
  "alabama", "alaska", "arkansas", "connecticut", "delaware",
  "georgia", "hawaii", "idaho", "illinois", "iowa", "kansas", "kentucky",
  "louisiana", "maine", "maryland", "massachusetts", "michigan", "mississippi",
  "missouri", "montana", "nebraska", "nevada", "new hampshire", "new jersey",
  "new mexico", "north carolina", "north dakota", "ohio", "oklahoma", "oregon",
  "rhode island", "south carolina", "south dakota", "vermont",
  "virginia", "west virginia", "wisconsin", "wyoming",
]);

// Positive tennis evidence, signal 1: this line uses tennis-specific betting
// vocabulary. Deliberately narrow - phrases that a team-sport pick's text
// essentially never contains. "aces" is only counted as an over/under prop
// (a bare "Aces" is the WNBA Las Vegas team).
const TENNIS_BET_CONTEXT = new RegExp(
  [
    "\\btennis\\b",
    "\\bchallenger\\b",
    "\\bqualifying\\b",
    "\\b(?:straight|deciding|final|first|second|third|1st|2nd|3rd)\\s+sets?\\b",
    "\\bwin\\s+(?:a|the|in)\\b[^.]*\\bsets?\\b",
    "\\btie\\s?-?break(?:er)?\\b",
    "\\b(?:total\\s+)?games?\\s+won\\b",
    "\\b(?:over|under)\\s+\\d+(?:\\.\\d+)?\\s+games\\b",
    "\\bdouble\\s+faults?\\b",
    "\\bservice\\s+(?:game|break|hold)s?\\b",
    "\\bbreak\\s+points?\\b",
    "\\b(?:over|under|[ou])\\s?\\d+(?:\\.\\d+)?\\s+aces\\b",
  ].join("|"),
  "i"
);

// Positive tennis evidence, signal 2: the candidate is a real, recognizable
// ATP or WTA player. There's no live roster feed for tennis (LIVE_SPORTS is
// team sports only), so this is a curated list - keyed by surname, lower
// case, both tours. It does not need to be exhaustive: a pick on a player
// not listed here, with no tennis vocabulary, simply routes to `unresolved`
// for manual review (a safe, visible failure), and names get added here the
// same way SPORTS_PLACE_NAMES / KNOWN_OUT_OF_SCOPE_SCHOOLS grew. Some
// surnames here are also ordinary words or common surnames ("sinner",
// "paul", "evans", "harris", "thompson") - kept anyway: they only ever
// reach this check on a line that already failed every sport-code and
// team-name test, where "is the surname of a top-100 tennis player" is
// genuinely the best evidence available.
const KNOWN_TENNIS_PLAYERS = new Set<string>([
  // --- ATP ---
  "sinner", "alcaraz", "djokovic", "zverev", "medvedev", "fritz", "ruud",
  "rublev", "hurkacz", "de minaur", "deminaur", "dimitrov", "tsitsipas",
  "rune", "shelton", "paul", "tiafoe", "khachanov", "humbert", "mensik",
  "machac", "cerundolo", "baez", "jarry", "griekspoor", "musetti", "korda",
  "struff", "bublik", "fils", "tien", "michelsen", "nakashima", "nishikori",
  "etcheverry", "navone", "borges", "djere", "munar", "coric", "davidovich",
  "fokina", "baena", "carballes", "tabilo", "martinez", "thompson",
  "kecmanovic", "evans", "murray", "wawrinka", "monfils", "gasquet", "cilic",
  "isner", "opelka", "kokkinakis", "popyrin", "oconnell", "duckworth",
  "vukic", "walton", "kubler", "halys", "moutet", "rinderknech", "gaston",
  "muller", "bergs", "blanch", "basavareddy", "shang", "zhang", "wu",
  "mcdonald", "brooksby", "eubanks", "giron", "wolf", "nava", "altmaier",
  "hanfmann", "otte", "koepfer", "zandschulp", "brouwer", "huesler",
  "stricker", "kym", "safiullin", "kotov", "nardi", "darderi", "sonego",
  "arnaldi", "cobolli", "nagal", "bautista agut", "bautista", "carreno",
  "goffin", "paire", "fognini", "ramos", "vinolas", "berrettini",
  "auger-aliassime", "aliassime", "raonic", "pouille", "simon", "verdasco",
  "kyrgios", "millman", "de jong", "van rijthoven", "mannarino",
  "shapovalov", "nishioka", "kovacevic", "comesana", "faria", "tirante",
  "gigante", "boyer", "atmane", "royer", "prizmic", "landaluce", "fonseca",
  "mochizuki", "kopriva", "krutykh", "cazaux", "bonzi",
  // --- WTA ---
  "swiatek", "sabalenka", "gauff", "rybakina", "pegula", "vondrousova",
  "jabeur", "sakkari", "ostapenko", "collins", "keys", "kasatkina",
  "samsonova", "haddad", "haddad maia", "krejcikova", "muchova", "azarenka",
  "badosa", "kostyuk", "svitolina", "andreeva", "shnaider", "navarro",
  "danilovic", "alexandrova", "mertens", "cocciaretto", "paolini",
  "bronzetti", "siniakova", "potapova", "kalinskaya", "kalinina",
  "putintseva", "bouzkova", "linette", "frech", "garcia", "cornet",
  "kudermetova", "blinkova", "tomljanovic", "boulter", "raducanu",
  "burrage", "watson", "dart", "fernandez", "townsend", "stephens", "kenin",
  "bencic", "teichmann", "golubic", "pliskova", "kvitova", "halep", "muguruza",
  "kontaveit", "bertens", "wozniacki", "williams", "venus", "sharapova",
  "zheng", "wang", "yuan", "sun", "birrell", "tauson", "noskova", "avanesyan",
  "parry", "bogdan", "sorribes", "tormo", "zidansek", "juvan", "maria",
  "niemeier", "korpatsch", "grabher", "lys", "seidel", "friedsam",
]);

// A bare candidate string that IS a recognized team phrase in any tracked
// sport (or an AMBIGUOUS_NICKNAMES key) - "Cardinals ML", "Red Sox -1.5".
// These normally resolve upstream in detectSport; this is defense in depth
// so one that slips through (an ambiguous key that didn't resolve, say)
// never gets a phantom tennis tag either.
const RECOGNIZED_TEAM_PHRASES = new Set<string>([
  ...TEAM_SPORT_ENTRIES.map(([phrase]) => phrase),
  ...Object.keys(AMBIGUOUS_NICKNAMES),
]);

// Letters, digits and "&" only, accents folded - so case, spacing and
// punctuation never decide whether two spellings name the same team
// ("St. Louis" / "St Louis", "RedSox" / "Red Sox", "Hawai'i" / "Hawaii").
function teamPhraseKey(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9&]/g, "");
}

// Localities cappers put in front of a nickname that are not AMBIGUOUS_NICKNAMES
// city keys ("LA Dodgers", "NY Yankees", "New Jersey Devils", "KT Wiz"). Only
// ever read as a prefix to a recognized nickname, never as a team on their own.
const EXTRA_TEAM_LOCALITIES = [
  "la", "ny", "sf", "kc", "tb", "nj", "okc", "philly", "new jersey", "oakland", "connecticut",
  "kt", "ssg", "nc", "kiwoom", "doosan", "lg", "lotte", "samsung", "hanwha", "kia", "bc",
];

const TEAM_NICKNAME_KEYS = new Set([...RECOGNIZED_TEAM_PHRASES].map(teamPhraseKey));
const TEAM_FULL_NAME_KEYS = new Set(
  [
    ...NCAAF_SCHOOLS.map(([, canonical]) => canonical),
    ...Object.values(AMBIGUOUS_NICKNAMES).flatMap((options) => options.map((o) => o.nickname)),
  ].map(teamPhraseKey)
);
const TEAM_LOCALITY_KEYS = [...AMBIGUOUS_CITY_KEYS, ...EXTRA_TEAM_LOCALITIES].map(teamPhraseKey);

// True when `text`, taken whole, names a team: a nickname, slang alias,
// abbreviation, school or city key from the lists above ("Rays", "Dbacks",
// "TBL", "UNC", "Tampa Bay"), a full name ("Tampa Bay Rays", "LA Dodgers",
// "North Carolina Tar Heels"), or a team on the live game feed (every FCS
// school with a game - see feed-teams.ts). parseCatalog uses it to keep a
// saved capper who is named like a team from claiming that team's bets, and
// scripts/report-team-named-cappers.ts lists those cappers.
export function isTeamPhrase(text: string, feedTeams: FeedTeam[] = []): boolean {
  const key = teamPhraseKey(text).replace(/^the(?=.)/, "");
  if (!key) return false;
  if (TEAM_NICKNAME_KEYS.has(key) || TEAM_FULL_NAME_KEYS.has(key)) return true;
  if (TEAM_LOCALITY_KEYS.some((loc) => key.length > loc.length && key.startsWith(loc) && TEAM_NICKNAME_KEYS.has(key.slice(loc.length)))) {
    return true;
  }
  return feedTeams.some((t) => [t.name, t.location, t.shortName, t.mascot, ...(t.aliases ?? [])].some((k) => k !== undefined && teamPhraseKey(k) === key));
}

// Whether the team phrase a line opens with (its first `prefixLength`
// characters) is one of the teams in the bet the line parsed to: some team
// read inside that prefix plays in the bet's sport. "Tampa Bay Rays vs Yankees
// ML" (MLB) uses it; "Marshall: Yankees ML" (MLB, Marshall is NCAAF) does not.
function leadingTeamIsInBet(line: string, prefixLength: number, sportName: string, feedTeams: FeedTeam[] = []): boolean {
  const lower = line.toLowerCase();
  const leading = (phrase: string) => {
    const m = teamPhraseRegex(phrase).exec(lower);
    return m !== null && m.index < prefixLength;
  };
  return (
    TEAM_SPORT_ENTRIES.some(([phrase, sport]) => sport === sportName && leading(phrase)) ||
    (sportName === "NCAAF" && NCAAF_SCHOOLS.some(([, canonical]) => leading(canonical))) ||
    Object.entries(AMBIGUOUS_NICKNAMES).some(([key, options]) => options.some((o) => o.sport === sportName) && leading(key)) ||
    feedTeamHits(line, feedTeams).some((h) => h.team.sport === sportName && h.start < prefixLength)
  );
}

// `rosterFullNames`, when the caller has it, is the same optional NFL-roster
// full-name list threaded through findAmbiguousNickname (see its own header
// comment) - not a second roster fetch. Two NFL-specific signals gate the
// tennis guess here, both checked BEFORE the surname-list lookup so a real
// NFL prop can never lose to a coincidental tennis-surname collision (the
// "Christian Watson Over 4.5 Receptions" bug - Heather Watson (WTA) shares
// Christian Watson's (Packers WR) surname):
//   1. Market exclusivity - parsePlayerProp (bet-line.ts) recognizes only
//      this app's supported NFL player-prop markets (passing/rushing/
//      receiving yards, receptions, combined yardage, touchdowns). None of
//      those markets exist in tennis, so a line parsePlayerProp matches is
//      never a tennis pick, full stop - checked unconditionally, even with
//      no roster data available, since the market vocabulary alone is
//      sport-exclusive evidence.
//   2. Roster precedence - even without a recognized market keyword (a
//      shorthand phrasing parsePlayerProp doesn't cover), a candidate that
//      is a real NFL roster player's full name (exact or fuzzy, via
//      isKnownFullPlayerName - the SAME check findAmbiguousNickname uses,
//      not a second matcher) outranks a bare surname collision on the
//      tennis list.
// Either guard returning null routes the line to `unresolved`, where the
// server-side roster/team recovery pass (recover-unresolved-picks.ts) then
// resolves it for real - this function's job is only to stop guessing
// tennis, never to resolve NFL itself.
function findPlayerPick(
  text: string,
  rosterFullNames?: Iterable<string>
): { playerName: string; playerKey: string } | null {
  const withoutParens = text.replace(/\([^)]*\)/g, "").trim();
  const mlMatch = withoutParens.match(/^(.+?)\s+(?:ML|money\s*line)\b/i);
  const spreadMatch = withoutParens.match(/^(.+?)\s+[+-]\d+(?:\.\d+)?\b/);
  const totalMatch = withoutParens.match(/^(.+?)\s+(?:over|under)\s+\d+(?:\.\d+)?\b/i);
  // Same "o3.5"/"u45.5" shorthand looksLikePick and parsePickText's betType
  // detection recognize - checked only as a fallback so the spelled-out form
  // above still wins when both are somehow present.
  const totalShorthandMatch = withoutParens.match(/^(.+?)\s+[ou]\s*\d+(?:\.\d+)?\b/i);
  const nameMatch = mlMatch ?? spreadMatch ?? totalMatch ?? totalShorthandMatch;
  if (!nameMatch) return null;

  const candidate = nameMatch[1].trim();
  // Must actually look like a personal name - 1-4 capitalized words, no
  // digits - guards against matching arbitrary unresolved text that just
  // happens to be followed by "ML" or a number (e.g. a typo'd team name).
  if (!/^[A-Z][A-Za-z'.-]*(?:\s+[A-Z][A-Za-z'.-]*){0,3}$/.test(candidate)) return null;

  // NFL market exclusivity (signal 1 above) - checked against the FULL line
  // text (not just `candidate`), since the market phrase sits after the
  // number/keyword the name regexes above stopped at.
  if (parsePlayerProp(text)) return null;
  // Supported NHL markets are no longer caught by detectUnsupportedPropLine
  // below, so they need their own exclusivity here (Nick Paul, Dustin Wolf...).
  if (parseNhlPlayerProp(text)) return null;
  if (parseSupportedMlbProp(text)) return null;
  // And NBA ("Paul o2.5 3pm" - Chris Paul / Paul George, not Tommy Paul).
  if (parseSupportedNbaProp(text)) return null;
  // Same exclusivity for MLB/NHL prop vocabulary (Heliot Ramos, Dustin Wolf and
  // Nick Paul all share a surname with a KNOWN_TENNIS_PLAYERS entry).
  if (detectUnsupportedPropLine(text)) return null;

  const lower = candidate.toLowerCase();
  const words = lower.split(/\s+/);
  const surname = words[words.length - 1];

  // Negative guards - a candidate that is a known team / place / out-of-scope
  // school is never a tennis player, no matter what.
  if (looksLikeTeamAbbreviation(candidate)) return null;
  if (SPORTS_PLACE_NAMES.has(lower)) return null;
  if (US_STATE_NAMES.has(lower)) return null;
  if (KNOWN_OUT_OF_SCOPE_SCHOOLS.has(lower)) return null;
  if (RECOGNIZED_TEAM_PHRASES.has(lower)) return null;

  // NFL roster precedence (signal 2 above).
  if (rosterFullNames && isKnownFullPlayerName(candidate, rosterFullNames)) return null;

  // Positive evidence required (see the comment block above
  // looksLikeTeamAbbreviation): accept an ATP pick ONLY when the line
  // actually looks like tennis - a recognized player, or tennis-specific
  // bet vocabulary. Otherwise this is a mystery Title-Case token that
  // failed every other resolver, and guessing "tennis player" is exactly
  // the data-corruption bug this guards against - return null and let it
  // route to `unresolved`.
  const isTennis =
    KNOWN_TENNIS_PLAYERS.has(surname) ||
    KNOWN_TENNIS_PLAYERS.has(lower) ||
    TENNIS_BET_CONTEXT.test(text);
  if (!isTennis) return null;

  return { playerName: candidate, playerKey: surname };
}

// A fight's round total is at most 4.5 (5-round fights); 5.5 leaves room for a
// typo'd "o5.5". Anything bigger is a points/games/goals total, never rounds.
const MAX_ROUND_TOTAL = 5.5;
const ROUNDS_WORD = /\b(?:rounds?|rds?)\b/i;
const MMA_CONTEXT = /\b(?:ufc|mma)\b/i;

// True when one side of an "A vs B" line is a team or school rather than a
// person: the whole side is a Division I school spelling ("Sacred Heart",
// "New Hampshire", "Ohio State") or a known team phrase, or it contains a
// multi-word team phrase ("Boston Celtics"). Single-word mascots only count as
// the WHOLE side, so a fighter whose surname happens to spell one stays a
// fighter.
function sideNamesATeam(side: string): boolean {
  const lower = foldDiacritics(side).toLowerCase().replace(/\s+/g, " ").trim();
  if (isNcaabSchoolKey(lower)) return true;
  for (const [phrase] of TEAM_SPORT_ENTRIES) {
    if (phrase === lower) return true;
    if (phrase.includes(" ") && teamPhraseRegex(phrase).test(lower)) return true;
  }
  return false;
}

// Two-name matchup version of findPlayerPick, for individual-vs-individual
// sports (MMA/boxing) where the pick states both sides directly ("Islam
// Makhachev vs. Ian Machado Garry Over 2 Rounds") rather than one
// competitor's name the way this app's tennis picks normally do
// ("Griekspoor ML") - findPlayerPick's single-name regex never matches text
// with a second name (and "vs.") in the middle, so a line like this
// otherwise falls through every branch. Checked before findPlayerPick
// wherever both are used. Defaults sportName to MMA (not ATP) - "vs" between
// two full names is this app's real signal for combat sports specifically;
// no tennis catalog seen here states both players this way.
function findMatchupPlayerPick(text: string): { players: [string, string]; playerKeys: [string, string] } | null {
  const withoutParens = text.replace(/\([^)]*\)/g, "").trim();
  const mlMatch = withoutParens.match(/^(.+?)\s+vs\.?\s+(.+?)\s+(?:ML|money\s*line)\b/i);
  const totalMatch = withoutParens.match(/^(.+?)\s+vs\.?\s+(.+?)\s+(?:over|under)\s+\d+(?:\.\d+)?\b/i);
  const spreadMatch = withoutParens.match(/^(.+?)\s+vs\.?\s+(.+?)\s+[+-]\d+(?:\.\d+)?\b/);
  const nameMatch = mlMatch ?? totalMatch ?? spreadMatch;
  if (!nameMatch) return null;

  // Requires at least TWO capitalized words per side (unlike findPlayerPick's
  // single-name version) - a bare single word like "Ottawa" or "Winnipeg"
  // trivially satisfies a 1-word name pattern too, which was misreading a
  // city-vs-city matchup ("Ottawa vs Winnipeg Over 56.5") as a fighter
  // matchup instead of leaving it unresolved. A real "vs" fight card always
  // names both people with at least a first+last name in these catalogs.
  const isPersonName = (s: string) =>
    /^[A-Z][A-Za-z'.-]*(?:\s+[A-Z][A-Za-z'.-]*){1,3}$/.test(foldDiacritics(s.trim())) && !looksLikeTeamAbbreviation(s.trim());
  const a = nameMatch[1].trim();
  const b = nameMatch[2].trim();
  if (!isPersonName(a) || !isPersonName(b)) return null;

  // Positive evidence it's a fight, not a two-team game written "A vs B"
  // (docs: UFC investigation, Dec 2026). Two real mistags this guards:
  // "Sacred Heart vs New Hampshire Under 41.5" (an FCS football total, graded
  // as an MMA loss) and "Juan Manuel Cerundolo vs Miomir Kecmanovic over 22.5"
  // (a tennis games total). Both sides passed the two-capitalized-words name
  // shape above. So:
  //   - a side that is a known team or school name is never a fighter;
  //   - a total is a fight's only when it's a round total (at most 5.5, the
  //     longest fight is 5 rounds), or says "rounds";
  //   - a spread is never a fight line unless the text says UFC/MMA.
  // A line that fails this goes to `unresolved`, where the recover pass can
  // still place it against the real schedule - the same safe failure every
  // other unrecognized line gets.
  if (sideNamesATeam(a) || sideNamesATeam(b)) return null;
  const explicitFight = MMA_CONTEXT.test(text);
  if (!mlMatch && totalMatch) {
    const lineValue = Number(/(?:over|under)\s+(\d+(?:\.\d+)?)/i.exec(withoutParens)?.[1]);
    if (!(lineValue <= MAX_ROUND_TOTAL) && !ROUNDS_WORD.test(text)) return null;
  } else if (!mlMatch && !totalMatch && !explicitFight) {
    return null;
  }

  const lastWord = (s: string) => s.split(/\s+/).pop()!.toLowerCase();
  return { players: [a, b], playerKeys: [lastWord(a), lastWord(b)] };
}

export function findTeamNickname(text: string, sportName: string): string | undefined {
  const lower = text.toLowerCase();
  for (const [phrase, sport] of TEAM_SPORT_ENTRIES) {
    if (sport !== sportName) continue;
    // Callers hand this a real team's name and want the short form a pick's
    // text would carry ("san jose state"). A built "<city> <nickname>" phrase
    // ("san jose state spartans") is the long form - never the answer here.
    if (CITY_NICKNAME_PHRASES.has(phrase)) continue;
    if (teamPhraseRegex(phrase).test(lower)) return phrase;
  }
  return undefined;
}

// Strips a leading/trailing team nickname the capper included in a
// player-prop pick's extracted player name (it's usually needed for game
// resolution at import time, e.g. "Rams Puka Nacua Anytime TD" ->
// playerName "Rams Puka Nacua") - only reliable to do once the pick's real
// matched team names (not just whatever text the capper typed) are known, so
// this takes them as `teams` rather than trying to re-derive them. Shared by
// resolveTouchdownProp (grading.ts, TD-prop grading) and resolvePropOdds's
// caller (bulk-picks.ts, live-odds enrichment for the other four player-prop
// markets) - both need the exact same stripping before fuzzy-matching a
// player name against a real roster/odds-API name, so this is the one place
// that logic lives rather than two copies drifting apart.
export function stripTeamNamesFromPlayerName(playerName: string, teams: string[], sportName: string): string {
  let stripped = playerName;
  for (const team of teams) {
    const nick = findTeamNickname(team, sportName);
    if (nick) stripped = stripped.replace(new RegExp("\\b" + nick.replace(/ /g, "\\s+") + "\\b", "i"), "").trim();
    // findTeamNickname can return a longer disambiguated phrase for a team
    // shared with another sport (e.g. "carolina panthers", not just
    // "panthers" - see DISAMBIGUATED_TEAMS) - a capper writing just
    // "Panthers Haynes King TD" wouldn't match that full phrase, so also
    // strip the team's own last word (its plain short nickname) directly.
    const lastWord = team.trim().split(/\s+/).pop();
    if (lastWord) stripped = stripped.replace(new RegExp("\\b" + lastWord + "\\b", "i"), "").trim();
  }
  return stripped.replace(/\s{2,}/g, " ").trim();
}

// A won-loss record shape specifically ("19-0", "12-2", "8-1") - digits
// flush against both sides of the dash, no sign. Deliberately distinct from
// the generic signed-number signal in looksLikePick, which also matches a
// real spread/moneyline number ("-3.5", "+150") - those are always a bare
// sign directly before the digits, never digit-DASH-digit the way a record
// is. That narrower shape is what makes it safe to key a capper-tagline
// extraction off of - see extractCapperNameFromTagline below.
const RECORD_PATTERN = /\b\d+-\d+\b/;

// Same "looks like a real name" shape findPlayerPick uses for a bet's player
// name - 1 to 4 capitalized words, no digits.
const NAME_SHAPE = /^[A-Z][A-Za-z'.-]*(?:\s+[A-Z][A-Za-z'.-]*){0,3}$/;

// A full personal name and nothing else: two to four words, letters only.
const ROSTER_NAME_SHAPE = /^[A-Za-z][A-Za-z'.-]*(?:\s+[A-Za-z][A-Za-z'.-]*){1,3}$/;
// A name of any length, surname alone included ("Gibbs").
const BARE_NAME_SHAPE = /^[A-Za-z][A-Za-z'.-]*(?:\s+[A-Za-z][A-Za-z'.-]*){0,3}$/;

// Words that make the text after a league code a section label, not a new capper's name ("NBA Picks", "NFL Sunday
// Plays", "NBA Player Props", "NHL Tonight"). A NEW capper whose name has one of these still needs "*Name" when a code
// is written in front of it; a saved capper's name is matched before this is asked.
const CODED_LABEL_WORD =
  /\b(?:picks?|plays?|bets?|card|locks?|props?|parlays?|potd|leans?|slate|games?|today|tonight|tomorrow|day|night|week|weekend|morning|afternoon|evening|late|early|free|vip|max|bonus|whales?|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i;

// A number standing as its own word: a line, odds or stake ("-6.5", "+120",
// "0.5", "o10.5", "25+", "2u", "(-110)"). A digit inside a word ("P4D",
// "49ers") is not one.
const BET_NUMBER_TOKEN = /^[ou]?[+-]?\d+(?:\.\d+)?(?:\+|u|units?|%|\*)?$/i;
// Market words, over/under and units - the words a capper writes a bet
// with (the hockey 3-way wordings are nhl-three-way.ts's). A capper's name
// that contains one is read as a pick; "*Name" is the
// way to head a block with it. Prop shapes beyond these ("Jokic
// double-double", "Draisaitl ATGS") are caught by looksLikePick's prop
// parsers, which already tell them from headers like "Double Double Picks".
const BET_WORD =
  /\b(?:ml|money\s*line|spread|over|under|o\/u|units?|tds?|atd|touchdowns?|hrs?|home\s*runs?|homeruns?|yards?|yds|rec|pts|reb|ast|sog|strikeouts?|outs|(?:3|three)[\s-]*way|regulation|reg|draw|tie|dnb|double\s+chance|(?:no|yes)\s+runs?\s+(?:in\s+(?:the\s+)?)?(?:1st|first)(?:\s+inn(?:ing)?)?)\b/i;

// The capper-header rule: a line with no bet content - no line or number, no
// over/under, no market word, no units - is a capper's header, whatever else
// it names (an active player, a team, a saved capper). Only a line that has
// bet content is read as a pick, and only then are the roster and team lists
// consulted.
function hasBetContent(text: string): boolean {
  if (BET_WORD.test(text) || looksLikePick(text) || isPickEmBet(text)) return true;
  return text.split(/\s+/).some((token) => BET_NUMBER_TOKEN.test(token.replace(/^[([{:,]+|[)\]}:,]+$/g, "")));
}

// A pro team written as its code ("NFL NYJ -4.5", "NBA PHX vs DEN over 228.5"). Read only through withCityTeams -
// once a leading code or a section header settled the league and the lists found at most one team - and only as a standalone
// all-capitals token: a code alone can be two leagues' team ("KC" is the Chiefs and the Royals), and "ne" / "no" are
// words. The import's live-schedule pass reads a code written with no league (live-team-fallback.ts).
function codedTeams(text: string, sportName: string): string[] {
  const out: string[] = [];
  for (const token of text.match(/(?<![A-Za-z0-9])[A-Z]{2,4}(?![A-Za-z0-9])/g) ?? []) {
    for (const name of teamNamesForCode(token, sportName)) {
      const hit = findTeamNicknames(name, sportName)[0];
      if (hit === undefined) continue;
      if (!out.includes(hit)) out.push(hit);
      break;
    }
  }
  return out;
}

// A pro league already settled ("NHL Anaheim vs Montreal o6.5", "NFL Bears ML"): a
// bare city, or a nickname two leagues share (Bears, Cardinals, Giants, Kings ...),
// is that league's team there when the league has exactly one, added to the teams
// the lists found (a shared nickname only when they found none). Before Dec 12 2026 only cities were read here, so "NFL Bears ML"
// kept no team at all and never matched a game. A city already part of a found team ("Tampa Bay
// Lightning") adds nothing, and neither does a player prop ("Dallas Goedert over
// 4.5 receptions" is no Cowboys line) or a line already naming two teams. With no team found, a team code
// ("NFL KC -3", "NFL NYJ vs ARI") is read first (codedTeams).
function withCityTeams(text: string, sportName: string, found: string[]): string[] {
  if (found.length >= 2 || sportName === "NCAAF" || sportName === "NCAAB") return found;
  if (parseNflNhlPlayerProp(text) ?? parseSupportedMlbProp(text) ?? parseSupportedNbaProp(text)) return found;
  const sameTeam = (a: string, b: string) => (TEAM_NICKNAME_CANONICAL[a] ?? a) === (TEAM_NICKNAME_CANONICAL[b] ?? b);
  const coded = codedTeams(text, sportName).filter((c) => !found.some((f) => sameTeam(f, c)));
  if (coded.length > 0) {
    const named = [...found, ...coded];
    return named.length > 2 ? found : named;
  }
  const out = [...found];
  for (const key of findAllAmbiguousNicknames(text)) {
    // A shared nickname is read only when the lists found no team at all ("NFL Bears ML", "NFL Lions vs Bears"),
    // so a line the lists already placed ("Kings vs Lakers over 230.5") reads exactly as before.
    if (!AMBIGUOUS_CITY_KEYS.has(key) && found.length > 0) continue;
    const teams = (AMBIGUOUS_NICKNAMES[key] ?? []).filter((o) => o.sport === sportName);
    if (teams.length !== 1) continue;
    const team = teams[0].nickname;
    const covered = out.some((n) => {
      const name = TEAM_NICKNAME_CANONICAL[n] ?? n;
      return name === team || team.endsWith(" " + name);
    });
    if (!covered) out.push(team);
  }
  return out.length > 2 ? found : out;
}

// The pick after a leading label ("Lightning locks - Anaheim vs Montreal Over 6.5
// Goals" -> "Anaheim vs Montreal Over 6.5 Goals"), or null. Only when the label
// has no bet content and no league code, and the text after the spaced dash is a
// bet that names two sides on its own - so the label can't be one of them.
function matchupAfterLabel(line: string): string | null {
  const m = line.match(/^(\S.{0,39}?)\s+[-\u2013\u2014]\s+(\S.*)$/);
  if (!m) return null;
  const [, label, rest] = m;
  if (hasBetContent(label) || !hasBetContent(rest) || detectSport(label, false).sportName) return null;
  const pair = resolveAmbiguousPair(rest);
  if (pair) return rest;
  const { sportName } = detectSport(rest);
  return sportName && findTeamNicknames(rest, sportName).length >= 2 ? rest : null;
}

// Does the text open with a team ("LaSalle PK", "Atlanta Hawks +5.5", "UMKC/Denver Under 143")?
function startsWithTeam(text: string, feedTeams: FeedTeam[] = []): boolean {
  const words = text.split("/")[0].trim().split(/\s+/);
  for (let k = Math.min(words.length, 5); k > 0; k--) {
    const phrase = words.slice(0, k).join(" ").replace(/[.,:]+$/, "");
    if (isTeamPhrase(phrase, feedTeams) || isNcaabSchoolKey(phrase)) return true;
  }
  return false;
}

// What may follow "PK" on a pick'em line: a price, units, a period.
const AFTER_PICK_EM = /^(?:\s|\(?[+-]\d{3,}\)?|\(?\d+(?:\.\d+)?\s*u(?:nits?)?\)?|\b(?:1h|2h|f5|(?:1st|2nd|first|second)\s+half)\b)*$/i;

// "LaSalle PK": a team (or any text after a league code) and then "PK" / "pick'em". Without this the line has no bet
// content and heads a block as a capper's name. A name that merely contains the words ("Pick Em Kings") is not one.
function isPickEmBet(text: string, feedTeams: FeedTeam[] = []): boolean {
  const m = PICK_EM_TOKEN.exec(text);
  if (!m || !AFTER_PICK_EM.test(text.slice(m.index + m[0].length))) return false;
  const before = text.slice(0, m.index).replace(/^[^\w]+/, "").trim();
  const uncoded = withoutLeadingLeagueCode(before);
  return uncoded !== before ? uncoded !== "" : startsWithTeam(before, feedTeams);
}

// A sportsbook's rotation (board) number in front of a pick: "607 LaSalle PK", "NBA 532 Atlanta Hawks +5.5". Taken
// off only when a standalone 3-6 digit number opens the line (after a league code), a team follows it and the rest is
// a bet on its own - so "76ers -3", "49ers ML", lines, totals, prices, "1H" and prop thresholds are never touched.
const ROTATION_NUMBER = /^((?:-\s*)?(?:(?:NFL|NBA|MLB|NHL|NCAAF|NCAAB|NCAAM|WNBA|CBB|CFB)\b\s*[:-]?\s*)?)\d{3,6}\s+(?=[A-Za-z])(.*)$/i;
export function stripRotationNumber(line: string, feedTeams: FeedTeam[] = []): string {
  const m = ROTATION_NUMBER.exec(line);
  if (!m) return line;
  const [, prefix, rest] = m;
  return startsWithTeam(rest, feedTeams) && (hasBetContent(rest) || isPickEmBet(rest, feedTeams)) ? prefix + rest : line;
}

// The saved capper a header names: the same name, or the same once the page furniture is off BOTH
// (cleanCapperDisplayName) - so "PhillyGodfather" files under a capper saved as "PhillyGodfather ® Sports..." and the
// other way round. Two saved cappers that clean to the same name answer nothing.
function savedCapper(name: string, knownCapperNames: readonly string[]): string | undefined {
  const own = normalizeName(name);
  const exact = knownCapperNames.find((n) => normalizeName(n) === own);
  if (exact !== undefined) return exact;
  const cleaned = normalizeName(cleanCapperDisplayName(name));
  if (cleaned === "") return undefined;
  const hits = knownCapperNames.filter((n) => normalizeName(cleanCapperDisplayName(n)) === cleaned);
  return hits.length === 1 ? hits[0] : undefined;
}

// Text that is only a market, line, odds or stake - no team or player in it
// ("+21.5", "Moneyline", "Over 8.5 -110 (2u)").
export function hasNoSubject(text: string): boolean {
  return !/[a-z]/i.test(
    text.replace(/\b(?:ml|money\s*line|over|under|o|u|pk|pick'?em|spread|run\s*line|puck\s*line|total|team|tt|f5|1h|2h|1st|2nd|first|second|half|five|alt|units?)\b/gi, " ")
  );
}

// A capper announcing their own category-specific record ("Bambino 19-0
// NRFI Run", "Sharp Sam 12-2 ML Run", "Vegas John 8-1 ATS heater") trips
// looksLikePick via the very keyword it's meant to signal a REAL pick with
// (NRFI/ML/ATS/...) - a tagline and a real pick can legitimately use the
// exact same vocabulary, so the keyword alone can't tell them apart. A
// won-loss record can: a real pick's own numbers are always a spread/total
// line or an explicit moneyline price, never a bare "digit-dash-digit"
// won-loss shape, and a capper citing their own record is close to the only
// realistic source of that shape in catalog text. So this only fires when a
// record is actually present, and only extracts the name-shaped text before
// it - a genuinely unresolvable pick that merely happens to have a
// name-shaped lead-in before its keyword but no record at all (e.g. "Tokyo
// Giants NRFI" for a team this app doesn't track) has nothing here to key
// off of and correctly falls through to `unresolved` unchanged.
// Strips a leading emoji/symbol prefix the same way the generic "unrecognized
// line -> new capper name" fallback at the bottom of parseCatalog's loop
// already does (line.replace(/^[^\w]+/, "")) - cappers commonly prefix their
// section header with an emoji ("⚾ Bambino Bets"), and without stripping it
// here first, NAME_SHAPE (anchored on a leading [A-Z]) would reject the name
// outright.
function stripLeadingSymbols(text: string): string {
  return text.replace(/^[^\w]+/, "").trim();
}

function extractCapperNameFromTagline(text: string): string | null {
  const match = text.match(RECORD_PATTERN);
  if (!match || match.index === undefined) return null;

  const lead = stripLeadingSymbols(text.slice(0, match.index));
  if (lead && NAME_SHAPE.test(lead)) return lead;

  // The record can also sit inside a trailing parenthetical AFTER the name,
  // rather than directly after it with no parens ("Bambino Bets (24-6 NRFI
  // Run)" vs "Bambino 19-0 NRFI Run") - confirmed real example. When the
  // record match falls inside a "(...)" that runs to the end of the line,
  // the name is everything before that parenthetical, not everything before
  // the record itself (which would wrongly include the open paren).
  const trailingParen = text.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
  if (trailingParen && RECORD_PATTERN.test(trailingParen[2])) {
    const parenLead = stripLeadingSymbols(trailingParen[1]);
    if (parenLead && NAME_SHAPE.test(parenLead)) return parenLead;
  }

  return null;
}

// A line parseCatalog consumed without producing a pick or surfacing it in
// `unresolved` - see parseCatalog's droppedAsHeaders. Feeds the import
// skipped-line log only; never affects parse results.
export type DroppedLine = { text: string; capperName: string };

// Phone keyboards write typographic punctuation: "De’Aaron" with a curly apostrophe, "Gilgeous‑Alexander"
// with a non-breaking hyphen. Every name-shape test and roster key in the parser knows the straight
// ' and - only, so the paste is made straight once, here, before any line is read.
export function normalizeTypography(text: string): string {
  return text.replace(/[‘’ʼ´`]/g, "'").replace(/[–—‑]/g, "-");
}

export function parseCatalog(
  text: string,
  knownCapperNames: string[] = [],
  // Optional pre-fetched NFL roster full names, threaded straight into
  // findAmbiguousNickname's player-prop guard (see its own comment) - this
  // function stays sync/pure either way; omitting it (the default) reproduces
  // this function's exact pre-guard behavior for every caller that has no
  // roster data available (or whose fetch hasn't resolved yet).
  rosterFullNames?: Iterable<string>,
  // Optional teams from the live NCAAF game feed (feed-teams.ts), so a school
  // outside the hand-kept list - every FCS school - resolves when it has a game
  // on the feed. Same contract as rosterFullNames: omitted, nothing changes.
  feedTeams?: FeedTeam[],
  // Automated imports only (Telegram / bot API ingest, see lib/capper-name-guard.ts). acceptNewHeader is asked about
  // every NEW capper header (a name that is not a saved capper); false means the line is not a capper: it is skipped
  // and the header above it stays active, so the picks under it still go to that capper. Omitted (the form, every
  // other caller): nothing changes.
  options?: { acceptNewHeader?: (name: string) => boolean }
): {
  picks: ParsedPick[];
  unresolved: string[];
  unresolvedCapperNames: string[];
  // unresolved-line index -> the league of the bare "NBA" / "NHL" sub-header
  // the line sat under, when its capper wrote one ("Capper / NBA / Jokic o10.5
  // reb"). Only recorded for NBA-prop lines parked for the roster pass, where it
  // settles a points / assists line the way a code on the line itself would.
  unresolvedLeagues: Record<number, "NBA" | "NHL">;
  // unresolved-line index -> the league code written first on a player-prop line that names no team ("NHL Tim
  // Stützle Anytime Goal Scorer"): see codedPlayerPropLeague. The roster pass reads only that league's roster.
  unresolvedCodes: Record<number, PropLineCode>;
  // Lines that were read as capper names (the final fallback below) but look
  // pick-like - a digit, "+", or known market vocabulary. They still become
  // the active header exactly as before; this is a side list for logging.
  // capperName is the last header NOT itself in this list. Expect false
  // positives ("KRASH 12-2").
  droppedAsHeaders: DroppedLine[];
  // Header lines acceptNewHeader refused, with the capper that stayed active. Empty without the option.
  rejectedHeaders: DroppedLine[];
  // Multi-leg bet slips ("2 leg parlay" and its leg lines - lib/slip-import.ts). Every leg is ALSO an ordinary pick
  // (or unresolved line) above; this only says which ones belong together. The import screen decides what to do.
  slips: ParsedSlip[];
} {
  const sortedNames = [...knownCapperNames].sort((a, b) => b.length - a.length);
  // An MLP line (expandMlpLine) becomes its header line - kept as written, read as nothing but the MLP's start - then
  // one line per leg. mlpHeaders maps the header's index to the MLP.
  const rawLines: string[] = [];
  const mlpHeaders = new Map<number, ExpandedMlpLine & { source: string }>();
  for (const l of normalizeTypography(text).split("\n")) {
    // A rotation number comes off first - unless the line opens with a saved capper's name ("365 Sharps").
    const trimmed = l.trim();
    const opensWithCapper = knownCapperNames.some((n) => trimmed.toLowerCase().startsWith(n.toLowerCase()));
    const lineText = normalizeNhlPlayerGoalsLine(normalizeMarketShorthand(opensWithCapper ? trimmed : stripRotationNumber(trimmed, feedTeams)));
    const mlp = expandMlpLine(lineText.replace(/^-\s*/, ""), knownCapperNames);
    if (mlp) {
      mlpHeaders.set(rawLines.length, { ...mlp, source: lineText });
      rawLines.push(lineText, ...mlp.legs.map((x) => normalizeNhlPlayerGoalsLine(normalizeMarketShorthand(x))));
    } else rawLines.push(lineText);
  }

  const results: ParsedPick[] = [];
  // Lines that look pick-shaped (looksLikePick) but couldn't be resolved to
  // any sport/team/player - these must NOT fall through to being read as a
  // capper name (see the final fallback below), since a misread name then
  // silently hijacks every real pick that follows it for the rest of the
  // paste. Surfaced separately so the caller can show them for manual
  // review instead of either losing them or corrupting attribution.
  const unresolved: string[] = [];
  // The capper header active at the moment each `unresolved` line was
  // pushed - parallel to `unresolved` (same index, same length). This is the
  // ONLY place that association is ever known: a line in `unresolved` is
  // plain text with no capper of its own, and a caller resolving it later
  // (recoverUnresolvedPicksAction) has no reliable way to reconstruct it
  // after the fact - re-deriving it by scanning already-resolved `picks`
  // breaks whenever the recovered line is the only (or first) pick under its
  // header, or when a header's picks ALL need later recovery (confirmed: the
  // capper name matched correctly right here, but the resulting pick still
  // showed "Unknown" because there was no earlier resolved pick to infer
  // from). Recorded directly here instead.
  // "" when no header came before the line: the import blocks those lines
  // and asks for a capper, never attributes them to a placeholder.
  const unresolvedCapperNames: string[] = [];
  const unresolvedLeagues: Record<number, "NBA" | "NHL"> = {};
  const unresolvedCodes: Record<number, PropLineCode> = {};
  let blockLeague: { league: "NBA" | "NHL"; capper: string } | null = null;
  let currentCapper = "";
  const droppedAsHeaders: DroppedLine[] = [];
  const rejectedHeaders: DroppedLine[] = [];
  // A new (not saved) capper name, or - when options.acceptNewHeader refuses it - the capper already active.
  const guardNewHeader = (name: string, line: string): string => {
    if (!options?.acceptNewHeader || options.acceptNewHeader(name)) return name;
    rejectedHeaders.push({ text: line, capperName: currentCapper });
    return currentCapper;
  };
  // Attribution for droppedAsHeaders: the last capper header that wasn't
  // itself a dropped pick-like line. A dropped line still overwrites
  // currentCapper (behavior unchanged), so without this a run of dropped
  // lines would each be attributed to the previous dropped line.
  let trustedCapper = "";
  let droppedHeaderValue: string | null = null;
  // A line right after a blank one (or the paste's first line) opens a
  // block: only then is a "Name - pick" line with a league code read as a
  // brand-new capper's first pick (see effectiveRest below).
  let precededByBlank = true;
  // The college league a capper's section header ("CBB", "College Football")
  // named, for that capper's picks below it. A blank line keeps it; a capper
  // header (a new one, or the same name again), a different bare league code or
  // the end of the paste ends it. See applySection.
  let section: { sport: "NCAAB" | "NCAAF"; capper: string } | null = null;

  // A team read from the feed (see feedTeamNicknames) settles the sport for a line the
  // lists left sport-less or read as another sport by nickname alone. A line
  // carrying an explicit league code is left as written.
  //
  // Football is read first, exactly as it was. A Division I basketball school then
  // settles a line only if it says something football couldn't: a basketball-only
  // school is on it, or football read the sport but found no team. A shared school
  // football already reads stays NCAAF here; promoteSharedCollegePick turns that
  // into a question for the disambiguation hierarchy.
  const footballTeams = feedTeams?.filter((t) => t.sport !== "NCAAB") ?? [];
  const basketballTeams = feedTeams?.filter((t) => t.sport === "NCAAB") ?? [];
  const withFeedSport = (text: string, detected: ReturnType<typeof detectSport>): ReturnType<typeof detectSport> => {
    if (!feedTeams) return detected;
    if (detected.rest !== text) {
      // A league code is left as written - except a football code on a line naming a basketball-only school, which has
      // no football game to be on (2026-12-19: "ncaaf Towson Tigers +6 (vs George Mason Patriots)", a basketball game;
      // the Telegram reader's code is a model's guess). The import's league check never sees such a line otherwise.
      if (detected.sportName !== "NCAAF" || basketballTeams.length === 0) return detected;
      const names = feedTeamNicknames(detected.rest, basketballTeams);
      const basketballOnly = names?.some((n) => ncaabFootballLevel(TEAM_NICKNAME_CANONICAL[n] ?? n) === null) ?? false;
      return basketballOnly ? { ...detected, sportName: "NCAAB" } : detected;
    }
    const football: ReturnType<typeof detectSport> =
      detected.sportName !== "NCAAF" && feedTeamNicknames(text, footballTeams) ? { sportName: "NCAAF", rest: text, leadingText: "" } : detected;
    if (basketballTeams.length === 0 || parseSupportedNbaProp(text)) return football;
    const names = feedTeamNicknames(text, basketballTeams);
    if (!names) return football;
    const basketballOnly = names.some((n) => ncaabFootballLevel(TEAM_NICKNAME_CANONICAL[n] ?? n) === null);
    if (!basketballOnly && football.sportName === "NCAAF" && nicknamesFor(text, "NCAAF").length > 0) return football;
    return { sportName: "NCAAB", rest: text, leadingText: "" };
  };
  const nicknamesFor = (rest: string, sportName: string): string[] => {
    if (sportName === "NCAAB" && basketballTeams.length > 0) {
      const viaList = feedTeamNicknames(rest, basketballTeams);
      if (viaList) return viaList;
      const listed = findTeamNicknames(rest, "NCAAF");
      if (listed.length > 0) return listed;
      // An explicit "NCAAB Portland -3": the code settled the sport, so a school
      // a pro team also answers to is that school here.
      return feedTeamHits(rest, basketballTeams).map((h) => h.team.name.toLowerCase());
    }
    if (sportName !== "NCAAF" || !feedTeams) return withCityTeams(rest, sportName, findTeamNicknames(rest, sportName));
    const viaFeed = feedTeamNicknames(rest, footballTeams);
    if (viaFeed) return viaFeed;
    const listed = findTeamNicknames(rest, sportName);
    if (listed.length > 0) return listed;
    // The lists settled the sport but named no team (a full name whose accent
    // the school keys miss: "Hawai'i Rainbow Warriors"). A full feed name is
    // unambiguous on its own.
    return feedTeamHits(rest, footballTeams)
      .filter((h) => h.via === "name")
      .map((h) => h.team.name.toLowerCase());
  };

  // College basketball has two halves. A quarter on an NCAAB pick is never read
  // as a half or as the game: it goes to manual review.
  const isNcaabQuarterLine = (sportName: string, text: string): boolean => sportName === "NCAAB" && isQuarterScope(text);
  // ...unless every school on it also plays football: then the code is the likelier mistake ("cbb Miami Ohio RedHawks
  // over 9.5 1Q" - the Telegram script's code is a model's guess). It is read as that football pick with the code kept
  // as leagueHint, and the import's league check sends it to review: the line's code names a league it is impossible in.
  const ncaabQuarterAsFootball = (detected: ReturnType<typeof detectSport>): ReturnType<typeof detectSport> | null => {
    const names = nicknamesFor(detected.rest, "NCAAF");
    if (names.length === 0 || !names.every((n) => Boolean(ncaabFootballLevel(TEAM_NICKNAME_CANONICAL[n] ?? n)))) return null;
    return { ...detected, sportName: "NCAAF" };
  };

  // Under a section header, a pick by that header's capper on a college school
  // takes the header's league. Only a school the lists read as college (NCAAF /
  // NCAAB) is moved, and only to a league that school plays in: a code on the
  // line itself wins, a pro team ("Lakers") keeps its league, a player prop is
  // left alone, and a basketball-only school stays NCAAB under a CFB header.
  const applySection = (
    text: string,
    detected: ReturnType<typeof detectSport>,
    owner: string
  ): { detected: ReturnType<typeof detectSport>; fromHeader: boolean } => {
    const unchanged = { detected, fromHeader: false };
    if (!section || section.capper !== owner) return unchanged;
    if (detected.sportName !== "NCAAF" && detected.sportName !== "NCAAB") return unchanged;
    if (detectSport(text, false).sportName) return unchanged;
    if (parseNflNhlPlayerProp(text) || parseSupportedMlbProp(text)) return unchanged;
    if (detected.sportName !== section.sport && nicknamesFor(text, section.sport).length === 0) return unchanged;
    return { detected: { sportName: section.sport, rest: text, leadingText: "" }, fromHeader: true };
  };

  // "Duke -4.5 NCAAB": the college code trails the bet, so detectSport leaves the
  // bet in leadingText and nothing in rest. The bet is the leading text - it used
  // to fall into the bare-sub-header skip below and vanish.
  const trailingCollegeBet = (detected: ReturnType<typeof detectSport>): string | null => {
    if (detected.sportName !== "NCAAB" && detected.sportName !== "NCAAF") return null;
    if (detected.rest.trim()) return null;
    const lead = detected.leadingText.trim();
    return lead && hasBetContent(lead) ? lead : null;
  };

  // Shorthand several schools answer to ("Loyola ML"), with no school of its own
  // on the line. The same question a shared mascot asks, built from the list.
  const collegeAliasPick = (
    pickText: string,
    capperName: string,
    raw: string,
    gameNumber: ParsedPick["gameNumber"]
  ): ParsedPick | undefined => {
    if (basketballTeams.length === 0 || parseNflNhlPlayerProp(pickText) || parseSupportedMlbProp(pickText)) return undefined;
    const alias = findCollegeAliasConflict(pickText);
    if (!alias) return undefined;
    const forPlausibility = lineForPlausibility(pickText);
    return {
      capperName,
      sportName: "",
      description: withGameNumberSuffix(pickText, gameNumber),
      betType: "SPREAD",
      odds: -110,
      hasExplicitOdds: false,
      units: 1,
      period: "FULL_GAME",
      raw,
      ambiguous: collegeAliasOptions(alias),
      ambiguousKey: alias,
      ambiguousBetType: forPlausibility.betType,
      ambiguousLine: forPlausibility.line,
      ambiguousPartialGame: forPlausibility.partialGame,
      teamNicknames: [],
      gameNumber,
    };
  };

  // A line nothing else could place whose only team word is a mascot two or
  // more feed teams share ("Bobcats ML" with Montana State and Ohio both on
  // the feed): an ambiguous pick whose options are those teams, by full feed
  // name, instead of an unresolved line. Same shape as a findAmbiguousNickname
  // pick; the key is the mascot, the options are built from the feed.
  const sharedMascotPick = (
    pickText: string,
    capperName: string,
    raw: string,
    gameNumber: ParsedPick["gameNumber"]
  ): ParsedPick | undefined => {
    if (!feedTeams || (parseNflNhlPlayerProp(pickText) ?? parseSupportedMlbProp(pickText) ?? parseSupportedNbaProp(pickText))) return undefined;
    const shared = findSharedMascotTeams(pickText, feedTeams);
    if (!shared) return undefined;
    const forPlausibility = lineForPlausibility(pickText);
    return {
      capperName,
      sportName: "",
      description: withGameNumberSuffix(pickText, gameNumber),
      betType: "SPREAD",
      odds: -110,
      hasExplicitOdds: false,
      units: 1,
      period: "FULL_GAME",
      raw,
      ambiguous: shared.teams.map((t) => ({
        label: t.name + " (" + leagueLabel(t.sport) + ")",
        sport: t.sport,
        nickname: t.name.toLowerCase(),
      })),
      ambiguousKey: shared.mascot.toLowerCase(),
      ambiguousBetType: forPlausibility.betType,
      ambiguousLine: forPlausibility.line,
      ambiguousPartialGame: forPlausibility.partialGame,
      teamNicknames: [],
      gameNumber,
    };
  };

  // Text after a saved capper's name, or the name itself, that is an NFL
  // roster player's full name. Only asked of a line with bet content (see
  // hasBetContent). Needs the roster; without it nothing is read as a player.
  const isRosterPlayer = (name: string): boolean =>
    rosterFullNames !== undefined && ROSTER_NAME_SHAPE.test(name.trim()) && isKnownFullPlayerName(name.trim(), rosterFullNames);

  // Anything that makes text after a saved capper's name a bet rather than
  // the rest of a longer capper name: a team, a player, a market, a line, odds.
  const hasBetSignal = (rest: string): boolean =>
    looksLikePick(rest) ||
    looksPickLikeHeader(rest) ||
    detectSport(rest).sportName !== "" ||
    findAmbiguousNickname(rest) !== undefined ||
    (feedTeams !== undefined && feedTeamHits(rest, feedTeams).length > 0) ||
    isRosterPlayer(rest);

  // A line opening with a saved capper's name that is also a team or a roster
  // player: true when the line, read whole with no capper prefix, is a bet
  // about that team / player. The team or player then wins over the capper.
  const subjectLeadsBet = (line: string, name: string, nameIsTeam: boolean): boolean => {
    const probe = parseCatalog(`Probe\n${line}`, [], rosterFullNames, feedTeams);
    const pick = probe.picks[0];
    if (!nameIsTeam) {
      const prop = parseNflNhlPlayerProp(line) ?? parseSupportedMlbProp(line) ?? parseSupportedNbaProp(line)?.prop ?? null;
      return pick !== undefined && prop !== null && normalizeName(prop.playerName).includes(normalizeName(name));
    }
    if (pick?.ambiguousKey) {
      const m = teamPhraseRegex(pick.ambiguousKey).exec(line.toLowerCase());
      return m !== null && m.index < name.length;
    }
    const sportName = pick?.sportName;
    return sportName !== undefined && leadingTeamIsInBet(line, name.length, sportName, feedTeams ?? []);
  };

  // A saved capper's own name written into the pick: "Picks Office Orlando
  // Magic", "Picks Office: Arizona", "Orlando Magic - Picks Office". Such a line
  // is a pick when what is left, with the capper's name taken out, is exactly one
  // team. A team alone has no market word, so the no-bet-content rule below would
  // otherwise read the whole line as a header and register "Picks Office Orlando
  // Magic" as a capper. Returns the line rewritten as "<capper> <team>", which the
  // saved-capper path reads as a pick by that capper: a team and no other market
  // is a moneyline, and a city shared by several leagues stays a question.
  // Left to the existing handling: a capper name that is itself a team or a roster
  // player, a remainder that is not purely one team, and a bare name with nothing
  // after it. Case, spacing and ":" "-" "." separators between words do not matter.
  const teamOnlyAfterCapper = (line: string): string | null => {
    const stripped = line.replace(/^[^\w]+/, "").trim();
    for (const name of sortedNames) {
      const words = name.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      if (words.length === 0) continue;
      const body = words.join("[\\s._-]+");
      const lead = new RegExp(`^${body}(?=[\\s:.,-]|$)[\\s:.,-]*(.*)$`, "i").exec(stripped);
      const trail = lead ? null : new RegExp(`^(.*?)[\\s:.,-]+${body}$`, "i").exec(stripped);
      if (!lead && !trail) continue;
      const rest = (lead?.[1] ?? trail?.[1] ?? "").trim();
      if (!rest || hasBetContent(rest) || isBoilerplateLabel(rest)) return null;
      if (isTeamPhrase(name, feedTeams) || isRosterPlayer(name)) return null;
      if (classifyTeamSide(rest) !== "team") return null;
      return `${name} ${rest}`;
    }
    return null;
  };

  // Exactly one team named: a league's team (one nickname found) or a name shared by
  // several leagues (the ambiguity flow asks which). "Marlins Royals" names two.
  const isExactlyOneTeam = (text: string): boolean => {
    const sportName = detectSport(text).sportName;
    if (sportName) return findTeamNicknames(text, sportName).length === 1;
    return findAmbiguousNickname(text) !== undefined;
  };

  // The generic "unrecognized line -> capper name" read.
  const readAsCapperHeader = (line: string) => {
    const name = line.replace(/^[^\w]+/, "").trim();
    if (!name) return;
    const existingMatch = savedCapper(name, knownCapperNames);
    if (!existingMatch && options?.acceptNewHeader && !options.acceptNewHeader(name)) {
      guardNewHeader(name, line);
      return;
    }
    currentCapper = existingMatch ?? name;
    section = null;
    if (!existingMatch && looksPickLikeHeader(line)) {
      droppedAsHeaders.push({ text: line, capperName: trustedCapper });
      droppedHeaderValue = currentCapper;
    }
  };

  // A line that is a league code and then a capper's name ("NBA Source", "🏀 NBA: Source"), or null. The text after the
  // code is read as the line would be read without it:
  //   - a saved capper's name, alone or with a section label ("NBA Source Best Bets"), is that capper's header
  //     whatever else it looks like (saved: true), the same as the name on its own line;
  //   - any other name with no bet content heads a block (the no-bet-content rule, still holding with a code in front)
  //     only where a block opens - the paste's first line or one after a blank line - and only when nothing in it
  //     reads as a team, a player, a market or a section label ("NBA Picks", "NFL Sunday Plays"). Read through
  //     readAsCapperHeader (saved: false), so an automated import's capper-name guard still decides on it, and a name
  //     the account owner has set to a saved capper is filed under it afterwards, as it is without the code.
  // A team after the code ("NBA Lakers") is not a name: it keeps its moneyline reading, as does every other line.
  const codedCapperHeader = (line: string, opensBlock: boolean, index: number): { name: string; saved: boolean } | null => {
    const stripped = stripLeadingSymbols(line);
    const name = withoutLeadingLeagueCode(stripped).replace(/^[\s:.-]+/, "").trim();
    if (!name || name === stripped || name.startsWith("*")) return null;
    const saved =
      savedCapper(name, knownCapperNames) ??
      sortedNames.find(
        (n) =>
          name.toLowerCase().startsWith(n.toLowerCase()) && isBoilerplateLabel(name.slice(n.length).replace(/^[\s:.-]+/, ""))
      );
    if (saved) return { name: saved, saved: true };
    if (hasBetContent(name)) return null;
    if (!opensBlock || !BARE_NAME_SHAPE.test(name) || CODED_LABEL_WORD.test(name) || isBoilerplateLabel(name)) return null;
    if (hasBetSignal(name) || startsWithTeam(name, feedTeams)) return null;
    // A player's name over a line that is only the market ("NFL James Cook" / "Anytime TD") is that prop's subject.
    const next = rawLines[index + 1];
    if (next && !/\d/.test(next)) {
      const joined = `${name} ${next}`;
      const prop = parseNflNhlPlayerProp(joined) ?? parseSupportedMlbProp(joined) ?? parseSupportedNbaProp(joined)?.prop ?? null;
      if (prop && normalizeName(prop.playerName) === normalizeName(name)) return null;
    }
    return { name, saved: false };
  };

  // Marks the pick the previous line's bare-team read produced (if it produced one).
  let pendingBare: number | null = null;
  let pendingBareRaw = "";
  const flushBare = () => {
    if (pendingBare !== null && results.length > pendingBare) {
      results[pendingBare].fromBareTeamLine = true;
      // The line as typed, so the preview can find it in the pasted text.
      results[pendingBare].raw = pendingBareRaw;
    }
    pendingBare = null;
  };
  // The slip whose leg lines are being read, and what the lists held before the current line (see settleSlipLeg).
  const slips: ParsedSlip[] = [];
  let openSlip: ParsedSlip | null = null;
  let slipProbe: { results: number; unresolved: number } | null = null;
  // After a line under an open slip: one new pick or unresolved line for the slip's capper is its next leg. A line
  // that added nothing (a name joined to the next line) is passed over; anything else - a pick for another capper, a
  // new capper header - ends the slip with the legs it has. Runs after flushBare, so a bare-team pick's raw is final.
  // An MLP's first leg names its capper when the line did ("SHARP: Chargers +14 + Cowboys +7 MLP").
  // An open MLP's leg lines still to read, and the capper to restore once they are read (a leg line must never leave a
  // capper header behind it).
  let mlpLinesLeft = 0;
  // The open MLP's leg picks (indexes into results).
  let mlpLegResults: number[] = [];
  const settleSlipLeg = () => {
    const probe = slipProbe;
    slipProbe = null;
    if (!openSlip || !probe) return;
    const newPicks = results.length - probe.results;
    const newUnresolved = unresolved.length - probe.unresolved;
    if (openSlip.mlp) {
      // Every pick or unresolved line a leg line made is that leg (none = a leg the import screen asks about, through
      // the leg count). The MLP is one capper's bet: the first leg names the capper when the line did.
      const legPicks = results.slice(results.length - newPicks);
      for (let k = results.length - newPicks; k < results.length; k++) mlpLegResults.push(k);
      if (openSlip.legs.length === 0 && legPicks.length > 0) openSlip.capperName = legPicks[0].capperName;
      else if (openSlip.legs.length === 0 && newUnresolved > 0) openSlip.capperName = unresolvedCapperNames[unresolvedCapperNames.length - newUnresolved];
      for (const p of legPicks) {
        p.capperName = openSlip.capperName;
        openSlip.legs.push(p.raw);
      }
      for (let k = unresolved.length - newUnresolved; k < unresolved.length; k++) {
        unresolvedCapperNames[k] = openSlip.capperName;
        openSlip.legs.push(unresolved[k]);
      }
      mlpLinesLeft--;
      if (mlpLinesLeft <= 0) {
        // A leg whose team name is shared by two leagues ("Lions +12.5" next to "Lions/Bills o47") takes the league
        // of the MLP's other legs when exactly one of its options is in one of them; otherwise it is asked.
        const sure = new Set(mlpLegResults.filter((k) => !results[k].ambiguous).map((k) => results[k].sportName));
        for (const k of mlpLegResults) {
          const options = results[k].ambiguous;
          if (!options) continue;
          const inLeague = options.filter((o) => sure.has(o.sport));
          if (inLeague.length === 1) results[k] = resolveAmbiguousPick(results[k], inLeague[0]);
        }
        mlpLegResults = [];
        currentCapper = openSlip.capperName;
        openSlip = null;
      }
      return;
    }
    if (newPicks + newUnresolved > 1) {
      openSlip = null;
      return;
    }
    if (newPicks === 1 && results[results.length - 1].capperName === openSlip.capperName) {
      openSlip.legs.push(results[results.length - 1].raw);
    } else if (newUnresolved === 1 && unresolvedCapperNames[unresolvedCapperNames.length - 1] === openSlip.capperName) {
      openSlip.legs.push(unresolved[unresolved.length - 1]);
    } else if (newPicks + newUnresolved === 1 || currentCapper !== openSlip.capperName) {
      openSlip = null;
      return;
    }
    if (openSlip.legs.length >= openSlip.size) openSlip = null;
  };
  for (let i = 0; i < rawLines.length; i++) {
    flushBare();
    settleSlipLeg();
    let line = rawLines[i];
    if (currentCapper !== droppedHeaderValue) trustedCapper = currentCapper;
    // Any line that changed the active capper (a "Name - pick" line, a tagline) ended its section.
    if (section && section.capper !== currentCapper) section = null;
    // An MLP line's header (see mlpHeaders): opens the MLP; its legs are the lines after it.
    const mlpHeader = mlpHeaders.get(i);
    if (mlpHeader) {
      precededByBlank = false;
      openSlip = {
        capperName: currentCapper,
        size: mlpHeader.legs.length,
        units: mlpHeader.units,
        legs: [],
        source: mlpHeader.source,
        mlp: true,
        odds: mlpHeader.odds,
      };
      slips.push(openSlip);
      mlpLinesLeft = mlpHeader.legs.length;
      continue;
    }
    if (!line) {
      precededByBlank = true;
      continue;
    }
    let afterBlank = precededByBlank;
    precededByBlank = false;

    // "2 leg parlay": a bet slip's header. Never a capper name and never a pick; the lines under it are its legs.
    const slipHeader = parseSlipHeader(line.replace(/^-\s*/, ""));
    if (slipHeader) {
      openSlip = { capperName: currentCapper, size: slipHeader.size, units: slipHeader.units, legs: [] };
      slips.push(openSlip);
      continue;
    }
    if (openSlip) slipProbe = { results: results.length, unresolved: unresolved.length };

    // "*Name" always forces this line to be read as a capper name, no matter
    // what words it contains - the explicit escape hatch for names that
    // happen to contain a real team nickname (e.g. "*Tigers Kitchen").
    if (line.startsWith("*")) {
      const forcedName = line.slice(1).replace(/^[\s:.-]+/, "").trim();
      if (forcedName) {
        const existingMatch = savedCapper(forcedName, knownCapperNames);
        currentCapper = existingMatch ?? guardNewHeader(forcedName, line);
        section = null;
      }
      continue;
    }

    // A section header ("CBB", "College Football Picks") opens that league's
    // section for the active capper. Read before the capper-header rule below,
    // which would otherwise take it for a capper's name; the active capper is
    // left as it was. Ends a bare "NBA" / "NHL" sub-header like any other code.
    const headerSport = sectionHeaderSport(line);
    if (headerSport) {
      section = { sport: headerSport, capper: currentCapper };
      blockLeague = null;
      continue;
    }

    // A league code in front of a capper's name ("NBA Source"): a reader that writes the league on every line puts it
    // on the capper's line too. See codedCapperHeader. Without this the line read as an NBA moneyline on a team called
    // "Source" with no capper, and every pick under it had no capper unless the name was written "*Source".
    const codedCapper = codedCapperHeader(line, afterBlank, i);
    if (codedCapper !== null) {
      if (codedCapper.saved) {
        currentCapper = codedCapper.name;
        section = null;
      } else readAsCapperHeader(codedCapper.name);
      continue;
    }

    // A line with no bet content is a capper's header (see hasBetContent),
    // checked before any roster, team or sport lookup: "Brad Thomas", "Josh
    // Allen", "Memphis" and "Chiefs" alone each head a block. A moneyline is
    // written with ML. Two kinds of line without bet content are not names and
    // keep their own handling below: a boilerplate label ("Full Card") and a
    // league code ("NBA" as a sub-header, "BAMBINO - NFL").
    // (A CBB / CFB alias doesn't count as a league code here: "Five Star CBB" is still that capper's header.)
    const cappedTeam = hasBetContent(line) ? null : teamOnlyAfterCapper(line);
    if (cappedTeam) line = cappedTeam;
    // A line that is just one team, with a capper already active: that capper's
    // moneyline, not a new capper named like the team. A saved capper's own name
    // still wins (checked first), as do league codes and boilerplate labels.
    // Read through the saved-capper path below with the active capper as the owner.
    let bareTeamOwner: string | undefined;
    if (
      !cappedTeam && currentCapper && !hasBetContent(line) && !isBoilerplateLabel(line.replace(/^-\s*/, "").trim()) &&
      !detectSport(line, false, false).sportName &&
      !knownCapperNames.some((n) => normalizeName(n) === normalizeName(line)) &&
      !line.startsWith("*") && classifyTeamSide(line.replace(/^[^\w]+/, "").trim()) === "team" &&
      isExactlyOneTeam(line.replace(/^[^\w]+/, "").trim())
    ) {
      bareTeamOwner = currentCapper;
      pendingBareRaw = line;
      line = `${currentCapper} ${line.replace(/^[^\w]+/, "").trim()}`;
      pendingBare = results.length;
    }
    if (!cappedTeam && !bareTeamOwner && !hasBetContent(line) && !isBoilerplateLabel(line.replace(/^-\s*/, "").trim()) && !detectSport(line, false, false).sportName) {
      // The one exception: a bare name directly above a line that is only a
      // market ("James Cook" / "Touchdown", "Anytime TD") is that prop's
      // subject, and the two are read as one line. A next line with a number
      // or a subject of its own is a complete pick, so the name is its header.
      const player = line.replace(/^[^\w]+/, "").trim();
      const next = rawLines[i + 1];
      if (next && BARE_NAME_SHAPE.test(player) && !/\d/.test(next)) {
        const joined = `${player} ${next}`;
        const joinedProp = parseNflNhlPlayerProp(joined) ?? parseSupportedMlbProp(joined) ?? parseSupportedNbaProp(joined)?.prop ?? null;
        if (joinedProp && normalizeName(joinedProp.playerName) === normalizeName(player)) {
          rawLines[i + 1] = joined;
          continue;
        }
      }
      // A saved capper's name plus a section label ("SHARP Best Bets") is
      // that capper's header.
      const labelled = sortedNames.find(
        (name) => line.toLowerCase().startsWith(name.toLowerCase()) && isBoilerplateLabel(line.slice(name.length).replace(/^[\s:.-]+/, ""))
      );
      if (labelled) {
        currentCapper = labelled;
        section = null;
      } else readAsCapperHeader(line);
      continue;
    }

    // A line that is exactly a SAVED capper's name is that capper's header
    // even when the name carries bet content ("Over Achievers").
    const savedNameMatch = savedCapper(line, knownCapperNames);
    if (savedNameMatch) {
      currentCapper = savedNameMatch;
      section = null;
      continue;
    }

    // "Lightning locks - Anaheim vs Montreal Over 6.5 Goals": an unsaved label in
    // front of a line that names its whole matchup itself. The label is dropped so
    // a team word in it ("Lightning") is not read as one of the sides.
    if (!bareTeamOwner && !sortedNames.some((name) => line.toLowerCase().startsWith(name.toLowerCase()))) {
      const rest = matchupAfterLabel(line);
      if (rest) line = rest;
    }

    const lower = line.toLowerCase();
    const savedPrefix = (bareTeamOwner ? [...sortedNames, bareTeamOwner] : sortedNames).find((name) => {
      const nameLower = name.toLowerCase();
      return lower === nameLower || (lower.startsWith(nameLower) && /[\s:.-]/.test(line[name.length] ?? " "));
    });

    // What a saved capper's name at the start of a line means depends on the
    // name and on what follows it:
    //   - the name is itself a team or a roster player ("Tampa Bay Rays
    //     Moneyline", "UNC +21.5"): the line is that team's / player's bet
    //     whenever it reads as one, and belongs to the capper already active;
    //   - nothing bet-like follows ("Sharp University" with SHARP saved): the
    //     whole line is a different, longer capper name;
    //   - otherwise it is that capper's pick, as before.
    let inlineMatch = savedPrefix;
    let subjectNamed = false;
    if (savedPrefix) {
      const following = line.slice(savedPrefix.length).replace(/^[\s:.-]+/, "").trim();
      const nameIsTeam = isTeamPhrase(savedPrefix, feedTeams);
      subjectNamed = nameIsTeam || isRosterPlayer(savedPrefix);
      if (following && subjectNamed && subjectLeadsBet(line, savedPrefix, nameIsTeam)) {
        inlineMatch = undefined;
        afterBlank = false;
      } else if (following && isBoilerplateLabel(following)) {
        currentCapper = savedPrefix;
        section = null;
        continue;
      } else if (following && !hasBetSignal(following)) {
        readAsCapperHeader(line);
        continue;
      }
    }

    if (inlineMatch) {
      // An unresolved line under a capper named like a team or player stays
      // with the capper already active - the name was more likely the bet's subject.
      const inlineOwner = subjectNamed ? currentCapper : inlineMatch;
      const rawRemainder = line.slice(inlineMatch.length).replace(/^[\s:.-]+/, "").trim();
      const { gameNumber: inlineGameNumber, rest: remainder } = extractGameNumber(rawRemainder);
      if (!remainder) {
        currentCapper = inlineMatch;
        section = null;
        continue;
      }
      // An MLB/NHL player-prop line can't be imported yet - surface it instead
      // of letting it be classified as a game total/moneyline or dropped.
      // (A supported NHL prop with no sport named is still parked in `unresolved`
      // here - not silently dropped - for the NHL-roster recovery pass. NFL props
      // are unchanged: they never took this branch.)
      if (
        isSidelessOverUnder(remainder) ||
        detectUnsupportedPropLine(remainder) ||
        (!parsePlayerProp(remainder) && parseNhlPlayerProp(remainder) && !detectSport(remainder).sportName) ||
        (parseSupportedMlbProp(remainder) && !detectSport(remainder).sportName) ||
        // An NBA prop naming a player but no team: parked for the roster pass.
        parseSupportedNbaProp(remainder)?.subject === "person"
      ) {
        unresolved.push(line);
        unresolvedCapperNames.push(inlineOwner);
        if (blockLeague && blockLeague.capper === currentCapper) unresolvedLeagues[unresolved.length - 1] = blockLeague.league;
        continue;
      }
      const inlineCode = codedPlayerPropLeague(remainder);
      if (inlineCode) {
        unresolved.push(line);
        unresolvedCapperNames.push(inlineOwner);
        unresolvedCodes[unresolved.length - 1] = inlineCode;
        continue;
      }
      const inlineDetected = withFeedSport(remainder, detectSport(remainder));
      const inlineTrailing = trailingCollegeBet(inlineDetected);
      const inlineSectioned = applySection(remainder, inlineTrailing ? { ...inlineDetected, rest: inlineTrailing } : inlineDetected, inlineMatch);
      let detected = inlineSectioned.detected;
      let inlineQuarterHint = false;
      if (isNcaabQuarterLine(detected.sportName, remainder)) {
        // Never inside a parlay or MLP: a leg is not checked or held on its own, so it keeps the old drop to manual
        // review, and the slip that names it is held whole (lib/slip-import.ts slipMissingLeg).
        const asFootball = openSlip ? null : ncaabQuarterAsFootball(detected);
        if (!asFootball) {
          unresolved.push(line);
          unresolvedCapperNames.push(inlineOwner);
          continue;
        }
        detected = asFootball;
        inlineQuarterHint = true;
      }
      if (!detected.sportName) {
        const pairResolved = resolveAmbiguousPair(remainder);
        const found = pairResolved?.question ?? (pairResolved ? undefined : findAmbiguousNickname(remainder, rosterFullNames));
        if (pairResolved && !pairResolved.question) {
          const parsed = parsePickText(remainder, pairResolved.sportName);
          results.push({
            capperName: inlineMatch,
            sportName: pairResolved.sportName,
            description: withGameNumberSuffix(parsed.cleanDescription, inlineGameNumber),
            betType: parsed.betType,
            odds: parsed.odds ?? -110,
            hasExplicitOdds: parsed.odds !== null,
            totalSide: parsed.totalSide,
            units: parsed.units,
            period: parsed.period,
            raw: line,
            teamNicknames: pairResolved.teamNicknames,
            gameNumber: inlineGameNumber,
          });
          continue;
        }

        if (found) {
          const forPlausibility = lineForPlausibility(remainder);
          results.push({
            capperName: inlineMatch,
            sportName: "",
            description: withGameNumberSuffix(remainder, inlineGameNumber),
            betType: "SPREAD",
            odds: -110,
            hasExplicitOdds: false,
            units: 1,
            period: "FULL_GAME",
            raw: line,
            ambiguous: found.options,
            ambiguousKey: found.key,
            ambiguousBetType: forPlausibility.betType,
            ambiguousLine: forPlausibility.line,
            ambiguousPartialGame: forPlausibility.partialGame,
            teamNicknames: [],
            gameNumber: inlineGameNumber,
          });
          continue;
        }

        const inlineAliasPick = collegeAliasPick(remainder, inlineMatch, line, inlineGameNumber);
        if (inlineAliasPick) {
          results.push(inlineAliasPick);
          continue;
        }

        const matchupPick = findMatchupPlayerPick(remainder);
        if (matchupPick) {
          const parsed = parsePickText(remainder, "MMA");
          results.push({
            capperName: inlineMatch,
            sportName: "MMA",
            description: withGameNumberSuffix(parsed.cleanDescription, inlineGameNumber),
            betType: parsed.betType,
            odds: parsed.odds ?? -110,
            hasExplicitOdds: parsed.odds !== null,
            totalSide: parsed.totalSide,
            units: parsed.units,
            period: parsed.period,
            raw: line,
            teamNicknames: matchupPick.playerKeys,
            gameNumber: inlineGameNumber,
          });
          continue;
        }

        const playerPick = findPlayerPick(remainder, rosterFullNames);
        if (playerPick) {
          const parsed = parsePickText(remainder, "ATP");
          results.push({
            capperName: inlineMatch,
            sportName: "ATP",
            description: withGameNumberSuffix(parsed.cleanDescription, inlineGameNumber),
            betType: parsed.betType,
            odds: parsed.odds ?? -110,
            hasExplicitOdds: parsed.odds !== null,
            totalSide: parsed.totalSide,
            units: parsed.units,
            period: parsed.period,
            raw: line,
            teamNicknames: [playerPick.playerKey],
            gameNumber: inlineGameNumber,
          });
        } else {
          const sharedMascot = sharedMascotPick(remainder, inlineMatch, line, inlineGameNumber);
          if (sharedMascot) {
            results.push(sharedMascot);
            continue;
          }
          // Nothing resolved: surfaced for manual review, never discarded. A
          // bare line/market after an abbreviation-shaped name ("KC -3") is
          // more likely that team's bet than that capper's, so it stays with
          // the active capper and the live-schedule recovery pass can place it.
          const teamShaped = !/\s/.test(inlineMatch) && looksLikeTeamAbbreviation(inlineMatch) && hasNoSubject(remainder);
          unresolved.push(line);
          unresolvedCapperNames.push(teamShaped ? currentCapper : inlineOwner);
        }
        continue;
      }
      const parsed = parsePickText(detected.rest, detected.sportName);
      results.push({
        capperName: inlineMatch,
        sportName: detected.sportName,
        description: withGameNumberSuffix(parsed.cleanDescription, inlineGameNumber),
        betType: parsed.betType,
        odds: parsed.odds ?? -110,
        hasExplicitOdds: parsed.odds !== null,
        totalSide: parsed.totalSide,
        units: parsed.units,
        period: parsed.period,
        raw: line,
        teamNicknames: nicknamesFor(detected.rest, detected.sportName),
        gameNumber: inlineGameNumber,
        ...(inlineQuarterHint ? { leagueHint: "NCAAB" } : inlineSectioned.fromHeader ? { sportExplicit: true } : {}),
      });
      continue;
    }

    const strippedText = line.replace(/^-\s*/, "").trim();

    // A boilerplate section label ("Full Card") - not a capper name, not a
    // pick. Skip entirely: currentCapper is left exactly as it was.
    if (isBoilerplateLabel(strippedText)) {
      continue;
    }

    // Extracted from strippedText (before sport detection), so `raw` below
    // keeps the pick's full original text while every parsing call
    // (detectSport, parsePickText, findTeamNicknames, ...) only ever sees
    // pickText - the game-number token removed.
    const { gameNumber: headerGameNumber, rest: pickText } = extractGameNumber(strippedText);

    // MLB/NHL player-prop lines (with or without a sport prefix / matchup) are
    // not importable yet. Routed straight to `unresolved` BEFORE any sport/
    // team/tennis resolution so they can't become a game TOTAL/MONEYLINE, an
    // ATP pick, or a capper-name header. See unsupported-prop-vocab.ts.
    // An "o/u 6.5" with no side chosen can't be graded either way: left for
    // manual entry, never given a side (see isSidelessOverUnder).
    if (isSidelessOverUnder(pickText) || detectUnsupportedPropLine(pickText)) {
      unresolved.push(strippedText);
      unresolvedCapperNames.push(currentCapper);
      continue;
    }
    // An NBA prop naming a player but no team ("Jokic o10.5 reb", "NBA Brunson 25+
    // points", "Connor McDavid over 1.5 points" - points and assists are hockey
    // words too). Parked here, before any sport / team / tennis resolution, for
    // the roster pass, which finds the player's team and settles NBA vs NHL.
    if (parseSupportedNbaProp(pickText)?.subject === "person") {
      unresolved.push(strippedText);
      unresolvedCapperNames.push(currentCapper);
      if (blockLeague && blockLeague.capper === currentCapper) unresolvedLeagues[unresolved.length - 1] = blockLeague.league;
      continue;
    }
    // A player prop with its league's code first and no team: parked for the roster pass with the code
    // (codedPlayerPropLeague), where the same line without the code would have gone.
    const lineCode = codedPlayerPropLeague(pickText);
    if (lineCode) {
      unresolved.push(strippedText);
      unresolvedCapperNames.push(currentCapper);
      unresolvedCodes[unresolved.length - 1] = lineCode;
      continue;
    }
    // Every line here has bet content or a league code - a header never gets
    // this far - so team nicknames are read whatever line precedes it.
    const sectioned = applySection(pickText, withFeedSport(pickText, detectSport(pickText)), currentCapper);
    let detected = sectioned.detected;
    let quarterHint = false;
    if (isNcaabQuarterLine(detected.sportName, pickText)) {
      // Not inside a parlay or MLP (see the inline branch above).
      const asFootball = openSlip ? null : ncaabQuarterAsFootball(detected);
      if (!asFootball) {
        unresolved.push(strippedText);
        unresolvedCapperNames.push(currentCapper);
        continue;
      }
      detected = asFootball;
      quarterHint = true;
    }

    // A brand-new capper's first-ever line, written as "Name - pick" with an
    // explicit trailing/inline league code ("BAMBINO - Juwan Johnson
    // touchdown NFL") - the same inline shorthand the KNOWN-capper
    // `inlineMatch` branch above already handles, just for a name this app
    // has never saved before, so `sortedNames.find` above couldn't match it.
    // Without this, detectSport's explicit-code loop keeps only the text
    // AFTER the code match and silently discards everything before it
    // (`detected.leadingText`) - so the name is lost outright and the
    // resulting pick attaches to whatever capper was active from an earlier
    // block, or "Unknown", with no error and no skip-list entry (see the
    // BAMBINO/NFL investigation).
    //
    // Gated to `afterBlank` (this line opens a new block) for the same
    // reason every other fallback below already requires it: once a header
    // line is processed, the NEXT line always has `afterBlank === false` (it
    // reset the flag), so this can only ever fire on the FIRST line of a
    // block - an established capper's own later pick lines (no name prefix)
    // are never affected. Splits on the first " - " or ":" in the leading
    // text; a name-shaped part before it (not itself pick-shaped - guards a
    // line like "Kent +52.5 - anytime TD NFL" from being misread as a
    // capper named "Kent +52.5") is registered as `currentCapper` the exact
    // same way the `*Name` hatch and the final name-fallback below do
    // (known-name lookup first, else the literal text) - not a separate
    // "create a capper" step, since parseCatalog is DB-free; this is what
    // makes bulkImportPicksAction's resolveOrCreateCapperId actually create
    // a new Capper row for it downstream, and what makes any LATER
    // unresolved line in this same block correctly carry "Bambino" (not the
    // prior capper, not "Unknown") in `unresolvedCapperNames`.
    let effectiveRest = detected.rest;
    let namedCapper = false;
    if (afterBlank && detected.sportName && detected.leadingText) {
      const sep = detected.leadingText.match(/\s-\s|:\s*/);
      if (sep && sep.index !== undefined) {
        const namePart = detected.leadingText.slice(0, sep.index).trim();
        if (namePart && !looksLikePick(namePart)) {
          const pickPart = detected.leadingText.slice(sep.index + sep[0].length).trim();
          const normalized = normalizeName(namePart);
          const existingMatch = knownCapperNames.find((n) => normalizeName(n) === normalized);
          currentCapper = existingMatch ?? guardNewHeader(namePart, line);
          namedCapper = true;
          const restClean = detected.rest.replace(/^[\s:.-]+/, "").trim();
          effectiveRest = [pickPart, restClean].filter(Boolean).join(" ").trim();
        }
      }
    }

    // A bare sport/league code with nothing else on the line ("KBO" as its
    // own sub-header under a capper's name) - detectSport found a code but
    // there's no team/bet-type info left in `rest` to build a real pick
    // from. Same treatment as a boilerplate label: skip entirely rather than
    // push a placeholder pick or (if the code fails to resolve here at all)
    // fall through and get misread as a fake capper name - confirmed against
    // a real "Porter Picks" / "KBO" / "Doosan Bears ML" catalog, where the
    // bare "KBO" sub-header wrongly overwrote "Porter Picks" as the active
    // capper before this check existed. Also covers a new-capper header
    // with nothing but a league code ("BAMBINO - NFL") once the block above
    // has already registered the capper - nothing left to build a pick from.
    // A supported MLB prop with the league code TRAILING ("Chris Sale o5.5 K MLB"): detectSport leaves
    // everything before the code in leadingText and nothing in rest, which the bare-sub-header skip below
    // would swallow - a silent drop. Before MLB props were supported this shape was parked in
    // `unresolved` by the unsupported-prop check above, so it must not regress. (The same pre-existing
    // gap for trailing "NHL"/"NFL" codes is deliberately left alone.)
    if (detected.sportName === "MLB" && !effectiveRest.trim() && detected.leadingText?.trim() && parseSupportedMlbProp(pickText)) {
      effectiveRest = detected.leadingText.trim();
    }
    // The same for a trailing college code ("Duke -4.5 NCAAB", "Duke -4.5 CBB").
    const trailingBet = namedCapper ? null : trailingCollegeBet(detected);
    if (trailingBet) effectiveRest = trailingBet;

    if (detected.sportName && !effectiveRest.trim()) {
      // A bare "NBA" / "NHL" sub-header under a capper: remembered for that
      // capper's following lines (see unresolvedLeagues). Any other bare code
      // ends it.
      blockLeague =
        (detected.sportName === "NBA" || detected.sportName === "NHL") && !detected.leadingText?.trim()
          ? { league: detected.sportName, capper: currentCapper }
          : null;
      // A different bare code ends a college section; a new capper's "BAMBINO - NCAAB" opens one.
      section =
        namedCapper && (detected.sportName === "NCAAB" || detected.sportName === "NCAAF")
          ? { sport: detected.sportName, capper: currentCapper }
          : null;
      continue;
    }

    if (detected.sportName) {
      const parsed = parsePickText(effectiveRest, detected.sportName);
      results.push({
        capperName: currentCapper,
        sportName: detected.sportName,
        description: withGameNumberSuffix(parsed.cleanDescription, headerGameNumber),
        betType: parsed.betType,
        odds: parsed.odds ?? -110,
        hasExplicitOdds: parsed.odds !== null,
        totalSide: parsed.totalSide,
        units: parsed.units,
        period: parsed.period,
        raw: strippedText,
        teamNicknames: nicknamesFor(effectiveRest, detected.sportName),
        gameNumber: headerGameNumber,
        ...(quarterHint ? { leagueHint: "NCAAB" } : sectioned.fromHeader ? { sportExplicit: true } : {}),
      });
      continue;
    }

    // A line with bet content that names a team pair, an ambiguous nickname, a
    // matchup or a tennis player.
    const pairResolved = resolveAmbiguousPair(pickText);
    const found = pairResolved?.question ?? (pairResolved ? undefined : findAmbiguousNickname(pickText, rosterFullNames));
    if (pairResolved && !pairResolved.question) {
      const parsed = parsePickText(pickText, pairResolved.sportName);
      results.push({
        capperName: currentCapper,
        sportName: pairResolved.sportName,
        description: withGameNumberSuffix(parsed.cleanDescription, headerGameNumber),
        betType: parsed.betType,
        odds: parsed.odds ?? -110,
        hasExplicitOdds: parsed.odds !== null,
        totalSide: parsed.totalSide,
        units: parsed.units,
        period: parsed.period,
        raw: strippedText,
        teamNicknames: pairResolved.teamNicknames,
        gameNumber: headerGameNumber,
      });
      continue;
    }

    if (found) {
      const forPlausibility = lineForPlausibility(pickText);
      results.push({
        capperName: currentCapper,
        sportName: "",
        description: withGameNumberSuffix(pickText, headerGameNumber),
        betType: "SPREAD",
        odds: -110,
        hasExplicitOdds: false,
        units: 1,
        period: "FULL_GAME",
        raw: strippedText,
        ambiguous: found.options,
        ambiguousKey: found.key,
        ambiguousBetType: forPlausibility.betType,
        ambiguousLine: forPlausibility.line,
        ambiguousPartialGame: forPlausibility.partialGame,
        teamNicknames: [],
        gameNumber: headerGameNumber,
      });
      continue;
    }

    const headerAliasPick = collegeAliasPick(pickText, currentCapper, strippedText, headerGameNumber);
    if (headerAliasPick) {
      results.push(headerAliasPick);
      continue;
    }

    const matchupPick = findMatchupPlayerPick(pickText);
    if (matchupPick) {
      const parsed = parsePickText(pickText, "MMA");
      results.push({
        capperName: currentCapper,
        sportName: "MMA",
        description: withGameNumberSuffix(parsed.cleanDescription, headerGameNumber),
        betType: parsed.betType,
        odds: parsed.odds ?? -110,
        hasExplicitOdds: parsed.odds !== null,
        totalSide: parsed.totalSide,
        units: parsed.units,
        period: parsed.period,
        raw: strippedText,
        teamNicknames: matchupPick.playerKeys,
        gameNumber: headerGameNumber,
      });
      continue;
    }

    const playerPick = findPlayerPick(pickText, rosterFullNames);
    if (playerPick) {
      const parsed = parsePickText(pickText, "ATP");
      results.push({
        capperName: currentCapper,
        sportName: "ATP",
        description: withGameNumberSuffix(parsed.cleanDescription, headerGameNumber),
        betType: parsed.betType,
        odds: parsed.odds ?? -110,
        hasExplicitOdds: parsed.odds !== null,
        totalSide: parsed.totalSide,
        units: parsed.units,
        period: parsed.period,
        raw: strippedText,
        teamNicknames: [playerPick.playerKey],
        gameNumber: headerGameNumber,
      });
      continue;
    }

    // A line with bet content that nothing above could place is never a
    // capper name (see the comment on `unresolved` above for why that is
    // actively harmful), UNLESS it is a capper announcing their own record
    // ("Bambino 19-0 NRFI Run" - see extractCapperNameFromTagline). Anything
    // else is surfaced for manual review.
    const taglineName = extractCapperNameFromTagline(strippedText);
    if (taglineName) {
      const normalized = normalizeName(taglineName);
      const existingMatch = knownCapperNames.find((n) => normalizeName(n) === normalized);
      currentCapper = existingMatch ?? guardNewHeader(taglineName, strippedText);
      continue;
    }

    const sharedMascot = sharedMascotPick(pickText, currentCapper, strippedText, headerGameNumber);
    if (sharedMascot) {
      results.push(sharedMascot);
      continue;
    }

    unresolved.push(strippedText);
    unresolvedCapperNames.push(currentCapper);
  }

  // Hockey 3-way moneyline: an NHL moneyline worded as a regulation-time bet
  // is its own market (lib/nhl-three-way.ts). Done here, once, because the
  // period is read from the text before the line's sport is known.
  for (const pick of results) pick.period = withRegulationPeriod(pick);

  flushBare();
  settleSlipLeg();

  // UFC is the app's MMA sport (the Sport row is "MMA", its league "UFC"). A line coded "UFC" reads as MMA, and an
  // MMA line that names no fighter the parser could pin ("UFC Pereira ML") is handed to the recovery pass, which
  // matches the name against the fights on ESPN's UFC card (lib/ufc-fights.ts matchFighterLine).
  const placed: ParsedPick[] = [];
  for (const pick of results) {
    if (pick.sportName === "UFC") pick.sportName = "MMA";
    if (pick.sportName === "MMA" && pick.teamNicknames.length === 0 && !pick.ambiguous) {
      unresolved.push(pick.raw);
      unresolvedCapperNames.push(pick.capperName);
      continue;
    }
    placed.push(pick);
  }

  return {
    picks: placed,
    unresolved,
    unresolvedCapperNames,
    unresolvedLeagues,
    unresolvedCodes,
    droppedAsHeaders,
    rejectedHeaders,
    // An MLP is kept even with no leg read: the import screen asks about it (its legs are never imported as singles).
    slips: slips.filter((slip) => slip.mlp || slip.legs.length > 0),
  };
}
