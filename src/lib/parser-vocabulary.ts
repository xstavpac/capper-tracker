// The words the Catalog Import parser reads beyond the per-market format list (lib/supported-pick-formats.ts):
// league codes, period tokens, stake and odds forms, day words and the opponent note. The Bot Guide's parser section
// and its "paste into your bot" instructions (lib/bot-guide-content.ts) are built from this file and from
// SUPPORTED_PICK_FORMATS, so they list what the parser really reads.
//
// parser-vocabulary-acceptance-test.ts runs every example here through the real parsers (parse-catalog.ts,
// bet-line.ts), so an entry can't drift from what the import does.
//
// Pure and client-safe: no parser code is imported here.

// The league codes a line can start with ("NFL Giants +6.5"). `aliases` are other spellings cappers use.
export const LEAGUE_CODES: { code: string; aliases: string[]; when: string }[] = [
  { code: "NFL", aliases: [], when: "A name the NFL shares with another league (Giants, Cardinals, Panthers, Jets), or a prop with no team." },
  { code: "NBA", aliases: [], when: "A name the NBA shares (Kings), or a points or assists prop that could be hockey." },
  { code: "MLB", aliases: [], when: "A name MLB shares (Giants, Cardinals, Rangers, Tigers, Twins), or a prop with no team." },
  { code: "NHL", aliases: [], when: "A name the NHL shares (Jets, Kings, Rangers, Panthers). Needed for 1P to mean the first period." },
  { code: "WNBA", aliases: [], when: "A bare Liberty could be the college team." },
  { code: "NCAAF", aliases: ["CFB"], when: "Every college football pick: schools share names with basketball." },
  { code: "NCAAB", aliases: ["CBB", "NCAAM"], when: "Every college basketball pick." },
];

// A line that is only a college league's name heads that league's picks in Catalog Import.
export const SECTION_HEADER_EXAMPLES: { line: string; league: "NCAAB" | "NCAAF" }[] = [
  { line: "CBB", league: "NCAAB" },
  { line: "🏀 CBB Picks 🏀", league: "NCAAB" },
  { line: "College Basketball", league: "NCAAB" },
  { line: "CFB", league: "NCAAF" },
  { line: "College Football Plays", league: "NCAAF" },
];

// Part-of-game tokens, written after the bet. `sport` is the league the test reads the token for.
export const PERIOD_TOKENS: { part: string; tokens: string[]; sport?: string; scope: string }[] = [
  { part: "First half / first five innings", tokens: ["1H", "1st half", "first half", "H1", "FH", "F5", "1st 5", "first five"], scope: "FIRST_HALF" },
  { part: "Second half", tokens: ["2H", "2nd half", "second half"], scope: "SECOND_HALF" },
  { part: "First quarter (2Q to 4Q the same way)", tokens: ["1Q", "Q1", "1st quarter", "1 qtr"], scope: "FIRST_QUARTER" },
  { part: "First period, NHL (P2, P3 the same way)", tokens: ["P1", "1st period", "period 1", "1P"], sport: "NHL", scope: "FIRST_PERIOD" },
];

// Stake forms: what each one is read as, in units.
export const STAKE_FORMS: { example: string; units: number }[] = [
  { example: "Yankees ML 2u", units: 2 },
  { example: "Yankees ML 1.5 units", units: 1.5 },
  { example: "Yankees ML (2u)", units: 2 },
  { example: "Yankees ML 3*", units: 3 },
  { example: "Yankees ML ★★★", units: 3 },
  { example: "Yankees ML MAX", units: 5 },
];

// Odds forms: American odds after the bet.
export const ODDS_FORMS: { example: string; odds: number }[] = [
  { example: "Yankees ML -132", odds: -132 },
  { example: "Yankees ML (-132)", odds: -132 },
  { example: "Giants +6.5 -110", odds: -110 },
  { example: "Dodgers u 8.5 +105", odds: 105 },
];

// Day words a pick can carry (matched to that day's game; see DAY_RULES in bot-guide-content.ts).
export const DAY_WORDS = ["today", "tonight", "tomorrow", "Thursday", "Thurs", "Thu", "11/27", "11/27/26"];

// The opponent note: it settles the league, the game and the side.
export const OPPONENT_NOTE_EXAMPLE = "NCAAB Gonzaga +1.5 (vs Michigan State Spartans 12/20)";

// Messy post lines and the clean line a bot should send for each. Written by hand; the clean side is checked against
// the parser by the acceptance test (it must parse to one pick).
export const CLEANUP_EXAMPLES: { post: string; send: string | null; why?: string }[] = [
  { post: "🔥🔥 LOCK OF THE DAY 🔥🔥 Celtics -4 (-110) 3u 💰", send: "NBA Celtics -4 -110 3u" },
  { post: "🏀 CBB 🏀 / Duke -4.5", send: "NCAAB Duke -4.5" },
  { post: "Giants +6.5 & Bears ML (under an NFL heading)", send: "NFL Giants +6.5", why: "and a second pick: NFL Bears ML" },
  { post: "Gibbs 2+ tds 🎯 +210", send: "Jahmyr Gibbs 2+ TDs +210" },
  { post: "Yanks F5 ML ⭐⭐", send: "MLB Yankees F5 ML 2u" },
  { post: "✅ Lakers -3 WINNER", send: null, why: "A graded recap, not a new pick." },
  { post: "Chiefs ML + Bills ML MLP", send: null, why: "Parlays come in through Catalog Import, not a bot." },
];
