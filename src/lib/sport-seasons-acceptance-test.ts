// Proof for sport-seasons' Odds API key selection - run with:
//   npx tsx src/lib/sport-seasons-acceptance-test.ts
//
// No test framework in this repo (see parse-catalog-acceptance-test.ts's
// header). console.logs PASS/FAIL, exits non-zero on any failure.
//
// Focus: oddsApiRequestKeys, and specifically the NFL preseason ->
// regular-season handoff. NFL preseason odds live under a separate Odds API
// key; the last preseason game is ~2026-08-29 but Week 1 is 2026-09-09, and
// for that ~10-day gap the preseason key is already empty while the regular
// key already carries Week 1 lines. The old date-only cutoff routed the whole
// gap to the empty preseason key (the "NFL odds board blank early September"
// bug). The fix queries BOTH keys for the whole pre-regular-season window and
// merges, so no SPORT_SEASON_CONFIG date has to line up exactly with the day
// preseason ends. NHL was wired up the same way after PR #108 confirmed
// "icehockey_nhl_preseason" is also a real, separate, active Odds API key -
// see the NHL section below, which mirrors every NFL check above it against
// NHL's own dates (no NFL-style "bug boundary" gap for NHL since its
// regularSeasonStart was set from ESPN's actual confirmed puck-drop date,
// not carried over from a stale guess).
import { oddsApiRequestKeys, isSportInSeason, isSportLabelInSeason, isPreseasonGame, orderLeaguesInSeasonFirst } from "./sport-seasons";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const d = (iso: string) => new Date(iso + "T16:00:00Z"); // mid-day UTC -> unambiguous Eastern date

const NFL = "americanfootball_nfl";
const NFL_PRE = "americanfootball_nfl_preseason";
const NHL = "icehockey_nhl";
const NHL_PRE = "icehockey_nhl_preseason";
const NBA = "basketball_nba";
const NBA_PRE = "basketball_nba_preseason";

// --- NFL: deep offseason, before the preseason window even opens ---
check("2026-07-01 (offseason): NFL -> regular key only", oddsApiRequestKeys(NFL, d("2026-07-01")), [NFL]);

// --- NFL: real preseason (games under the preseason key) ---
check("2026-08-15 (mid-preseason): NFL -> [regular, preseason] merged", oddsApiRequestKeys(NFL, d("2026-08-15")), [NFL, NFL_PRE]);
check("2026-08-06 (seasonStart, first day of window): both keys", oddsApiRequestKeys(NFL, d("2026-08-06")), [NFL, NFL_PRE]);

// --- NFL: THE BUG BOUNDARY - preseason games done (~Aug 29), Week 1 not yet
// (Sep 9). The regular key must be queried here or Week 1 lines are invisible. ---
check("2026-09-01 (gap: preseason done, Week 1 pending): both keys, so Week 1 lines ARE fetched", oddsApiRequestKeys(NFL, d("2026-09-01")), [NFL, NFL_PRE]);
check("2026-09-05 (the actual date the blank-board bug was caught): both keys", oddsApiRequestKeys(NFL, d("2026-09-05")), [NFL, NFL_PRE]);
check("2026-09-08 (day before Week 1): still both keys", oddsApiRequestKeys(NFL, d("2026-09-08")), [NFL, NFL_PRE]);

// --- NFL: regular season - preseason key no longer queried at all ---
check("2026-09-09 (regularSeasonStart, Week 1): regular key only", oddsApiRequestKeys(NFL, d("2026-09-09")), [NFL]);
check("2026-11-15 (mid-season): regular key only", oddsApiRequestKeys(NFL, d("2026-11-15")), [NFL]);
check("2027-01-20 (playoffs): regular key only", oddsApiRequestKeys(NFL, d("2027-01-20")), [NFL]);

// --- Element 0 is always the authoritative (regular-season / real) key ---
check("during the merge window, element 0 is the real sportKey (authoritative)", oddsApiRequestKeys(NFL, d("2026-09-05"))[0], NFL);

// --- Sports with no preseason-specific key are always a plain single element ---
for (const [key, date] of [
  ["baseball_mlb", "2026-07-01"],
  ["basketball_nba", "2026-11-01"],
  ["basketball_wnba", "2026-07-01"],
  ["americanfootball_ncaaf", "2026-09-05"],
] as [string, string][]) {
  check(`${key} on ${date}: single key, no preseason handling`, oddsApiRequestKeys(key, d(date)), [key]);
}
// icehockey_nhl is NOT in this list anymore - see the dedicated NHL section
// below, which now has a preseason-specific key just like NFL. basketball_nba
// stays in it for a date past its regularSeasonStart, where it is a plain
// single key again; its own preseason window is the NBA section below.
check("icehockey_nhl on 2027-01-20 (well past regularSeasonStart): single key, no preseason handling", oddsApiRequestKeys(NHL, d("2027-01-20")), [NHL]);

// An unknown sportKey is returned untouched as its own single element.
check("unknown sport key: passthrough", oddsApiRequestKeys("handball_bundesliga", d("2026-09-05")), ["handball_bundesliga"]);

// --- Sanity: the merge window sits entirely inside the season window, so
// isSportInSeason is true throughout it (getOddsForSportUncached gates on
// that before ever calling oddsApiRequestKeys). ---
check("NFL in season on 2026-09-05 (so the fetch path is actually reached)", isSportInSeason(NFL, d("2026-09-05")), true);

// --- isPreseasonGame: the NFL preseason window [seasonStart, regularSeasonStart) ---
check("NFL 2026-08-06 (seasonStart / first preseason day): preseason", isPreseasonGame(NFL, d("2026-08-06")), true);
check("NFL 2026-08-20 (mid-preseason): preseason", isPreseasonGame(NFL, d("2026-08-20")), true);
check("NFL 2026-09-08 (day before Week 1, still the gap): preseason", isPreseasonGame(NFL, d("2026-09-08")), true);
check("NFL 2026-09-09 (regularSeasonStart / Week 1): NOT preseason", isPreseasonGame(NFL, d("2026-09-09")), false);
check("NFL 2026-11-15 (mid regular season): NOT preseason", isPreseasonGame(NFL, d("2026-11-15")), false);
check("NFL 2027-01-20 (playoffs): NOT preseason", isPreseasonGame(NFL, d("2027-01-20")), false);
check("NFL 2026-07-01 (deep offseason, before the window opens): NOT preseason", isPreseasonGame(NFL, d("2026-07-01")), false);
check("NFL 2026-01-10 (LAST season's playoffs, well before this seasonStart): NOT preseason", isPreseasonGame(NFL, d("2026-01-10")), false);

// --- NHL: the second sport (after NFL) with BOTH a real preseason window -
// [seasonStart 2026-09-15, regularSeasonStart 2026-09-29) - AND its own
// Odds-API preseason key ("icehockey_nhl_preseason"), wired up the same way
// as NFL's. Mirrors every NFL oddsApiRequestKeys check above, on NHL's own
// dates. ---
check("2026-07-01 (offseason): NHL -> regular key only", oddsApiRequestKeys(NHL, d("2026-07-01")), [NHL]);
check("2026-09-15 (seasonStart, first day of window): both keys", oddsApiRequestKeys(NHL, d("2026-09-15")), [NHL, NHL_PRE]);
check("2026-09-20 (mid-preseason): NHL -> [regular, preseason] merged", oddsApiRequestKeys(NHL, d("2026-09-20")), [NHL, NHL_PRE]);
check("2026-09-28 (day before puck-drop, still preseason): both keys", oddsApiRequestKeys(NHL, d("2026-09-28")), [NHL, NHL_PRE]);
check("2026-09-29 (regularSeasonStart, puck-drop): regular key only - preseason key stops being requested", oddsApiRequestKeys(NHL, d("2026-09-29")), [NHL]);
check("2026-11-15 (mid-season): regular key only", oddsApiRequestKeys(NHL, d("2026-11-15")), [NHL]);
check("2027-01-20 (well into the season): regular key only", oddsApiRequestKeys(NHL, d("2027-01-20")), [NHL]);
check("during NHL's merge window, element 0 is the real sportKey (authoritative)", oddsApiRequestKeys(NHL, d("2026-09-20"))[0], NHL);

check("NHL 2026-09-15 (seasonStart / first preseason day): preseason", isPreseasonGame("icehockey_nhl", d("2026-09-15")), true);
check("NHL 2026-09-25 (mid-preseason): preseason", isPreseasonGame("icehockey_nhl", d("2026-09-25")), true);
check("NHL 2026-09-28 (day before puck-drop, still preseason): preseason", isPreseasonGame("icehockey_nhl", d("2026-09-28")), true);
check("NHL 2026-09-29 (regularSeasonStart / puck-drop): NOT preseason", isPreseasonGame("icehockey_nhl", d("2026-09-29")), false);
check("NHL 2027-01-20 (mid regular season): NOT preseason", isPreseasonGame("icehockey_nhl", d("2027-01-20")), false);
check("NHL 2026-07-01 (deep offseason, before the window opens): NOT preseason", isPreseasonGame("icehockey_nhl", d("2026-07-01")), false);
check("NHL in season on 2026-09-20 (so the fetch path is actually reached)", isSportInSeason("icehockey_nhl", d("2026-09-20")), true);

// --- NBA: the third sport with a preseason window - [seasonStart 2026-09-30,
// regularSeasonStart 2026-10-20) - and its own Odds API preseason key
// ("basketball_nba_preseason"). Both dates are ESPN's own (league
// season.startDate, and the first event with season.slug "regular-season"),
// read live on 2026-10-13. TODAY below is that date: the day NBA preseason
// picks were already being posted while the old config (seasonStart
// 2026-10-20, no preseason key) still had NBA gated out. ---
const TODAY = d("2026-10-13");
check("NBA 2026-10-13 (today, mid-preseason): in season", isSportInSeason(NBA, TODAY), true);
check("NBA 2026-10-13: the 'NBA' label is in season (the ambiguity hierarchy's calendar step)", isSportLabelInSeason("NBA", TODAY), true);
check("NBA 2026-09-30 (seasonStart): in season", isSportInSeason(NBA, d("2026-09-30")), true);
check("NBA 2026-09-29 (day before seasonStart): NOT in season", isSportInSeason(NBA, d("2026-09-29")), false);
check("NBA 2027-06-25 (seasonEnd, Finals): in season", isSportInSeason(NBA, d("2027-06-25")), true);
check("NBA 2027-07-10 (offseason): NOT in season", isSportInSeason(NBA, d("2027-07-10")), false);

check("2026-09-29 (before the window): NBA -> regular key only", oddsApiRequestKeys(NBA, d("2026-09-29")), [NBA]);
check("2026-09-30 (seasonStart, first day of window): both keys", oddsApiRequestKeys(NBA, d("2026-09-30")), [NBA, NBA_PRE]);
check("2026-10-13 (today, mid-preseason): NBA -> [regular, preseason] merged", oddsApiRequestKeys(NBA, TODAY), [NBA, NBA_PRE]);
check("2026-10-19 (last preseason day, opening-night lines already posted): both keys", oddsApiRequestKeys(NBA, d("2026-10-19")), [NBA, NBA_PRE]);
check("2026-10-20 (regularSeasonStart, opening night): regular key only", oddsApiRequestKeys(NBA, d("2026-10-20")), [NBA]);
check("2027-01-20 (mid-season): regular key only", oddsApiRequestKeys(NBA, d("2027-01-20")), [NBA]);
check("during NBA's merge window, element 0 is the real sportKey (authoritative)", oddsApiRequestKeys(NBA, TODAY)[0], NBA);

check("NBA 2026-09-30 (seasonStart / first preseason day): preseason", isPreseasonGame(NBA, d("2026-09-30")), true);
check("NBA 2026-10-13 (today): preseason", isPreseasonGame(NBA, TODAY), true);
check("NBA 2026-10-19 (day before opening night): preseason", isPreseasonGame(NBA, d("2026-10-19")), true);
check("NBA 2026-10-20 (regularSeasonStart / opening night): NOT preseason", isPreseasonGame(NBA, d("2026-10-20")), false);
check("NBA 2026-10-21: NOT preseason", isPreseasonGame(NBA, d("2026-10-21")), false);
check("NBA 2027-05-20 (playoffs): NOT preseason", isPreseasonGame(NBA, d("2027-05-20")), false);
check("NBA 2026-09-29 (before the window opens): NOT preseason", isPreseasonGame(NBA, d("2026-09-29")), false);
// A late West Coast preseason tip is still the previous EASTERN day: 10:30pm ET
// on 10-19 is 2026-10-20T02:30Z, and must stay preseason.
check("NBA 2026-10-20T02:30Z (10:30pm ET on 10-19): preseason by Eastern date", isPreseasonGame(NBA, new Date("2026-10-20T02:30:00Z")), true);
// Opening night's first tip (BOS @ DET, 2026-10-20T19:00Z = 3pm ET) is regular season.
check("NBA 2026-10-20T19:00Z (opening night's first tip): NOT preseason", isPreseasonGame(NBA, new Date("2026-10-20T19:00:00Z")), false);

// --- Every other sport has no preseason window configured -> always false,
//     even on a date that IS that sport's real-world preseason. ---
check("MLB 2026-03-18 (spring training): NOT flagged - MLB has no regularSeasonStart configured", isPreseasonGame("baseball_mlb", d("2026-03-18")), false);
check("WNBA 2026-05-05 (WNBA preseason): NOT flagged", isPreseasonGame("basketball_wnba", d("2026-05-05")), false);
check("NCAAF 2026-08-26 (has no preseason concept): NOT flagged", isPreseasonGame("americanfootball_ncaaf", d("2026-08-26")), false);
check("unknown sport: NOT flagged", isPreseasonGame("handball_bundesliga", d("2026-09-05")), false);

// --- WNBA stays in season through the Finals (Game 7, if needed, is Oct 31 ET). ---
check("WNBA 2026-10-20 (Finals Game 2 night): in season", isSportInSeason("basketball_wnba", d("2026-10-20")), true);
check("WNBA 2026-10-25 (mid-Finals): in season", isSportInSeason("basketball_wnba", d("2026-10-25")), true);
check("WNBA 2026-11-01T00:30Z (Game 7 tip window, Oct 31 ET): in season", isSportInSeason("basketball_wnba", new Date("2026-11-01T00:30:00Z")), true);
check("WNBA 2026-11-01: last day in season", isSportLabelInSeason("WNBA", d("2026-11-01")), true);
check("WNBA 2026-11-02: over", isSportLabelInSeason("WNBA", d("2026-11-02")), false);

// --- NCAAB: 2026-11-01 (first regular-season games, ESPN) .. 2027-04-10 (title game ~04-05/06 + buffer).
//     No preseason key: ESPN carries nothing before 11-01. ---
const NCAAB = "basketball_ncaab";
check("NCAAB 2026-10-31 (day before the first games): out of season", isSportInSeason(NCAAB, d("2026-10-31")), false);
check("NCAAB 2026-11-01 (first day): in season", isSportInSeason(NCAAB, d("2026-11-01")), true);
check("NCAAB 2027-03-20 (tournament): in season", isSportInSeason(NCAAB, d("2027-03-20")), true);
check("NCAAB 2027-04-10 (last day): in season", isSportInSeason(NCAAB, d("2027-04-10")), true);
check("NCAAB 2027-04-11: out of season", isSportInSeason(NCAAB, d("2027-04-11")), false);
check("NCAAB label is in season mid-winter", isSportLabelInSeason("NCAAB", d("2027-01-15")), true);
check("NCAAB label is eliminated in September (so a school name can't be NCAAB then)", isSportLabelInSeason("NCAAB", d("2026-09-15")), false);
check("NCAAB label is eliminated after the title game", isSportLabelInSeason("NCAAB", d("2027-05-01")), false);
check("NCAAF label still in season in early November (the overlap is schedule-resolved, not season-resolved)", isSportLabelInSeason("NCAAF", d("2026-11-05")), true);
check("NCAAF label out in mid-February while NCAAB is in (NCAAB-only window)", [isSportLabelInSeason("NCAAF", d("2027-02-20")), isSportLabelInSeason("NCAAB", d("2027-02-20"))], [false, true]);
check("NCAAB sends a single Odds API key", oddsApiRequestKeys(NCAAB, d("2026-11-15")), [NCAAB]);
check("NCAAB has no preseason window", isPreseasonGame(NCAAB, d("2026-11-01")), false);


// --- orderLeaguesInSeasonFirst: the Live page's league pills ---
// LIVE_SPORTS' order, written out here (odds.ts pulls in prisma and can't load in this test).
const PILLS = [
  { key: "americanfootball_nfl", label: "NFL" },
  { key: "basketball_nba", label: "NBA" },
  { key: "baseball_mlb", label: "MLB" },
  { key: "icehockey_nhl", label: "NHL" },
  { key: "basketball_wnba", label: "WNBA" },
  { key: "americanfootball_ncaaf", label: "NCAAF" },
  { key: "basketball_ncaab", label: "NCAAB" },
];
const pillOrder = (iso: string, list: { key: string; label: string }[] = PILLS) => orderLeaguesInSeasonFirst(list, d(iso)).map((l) => l.label);
check("Dec 12: MLB and WNBA move to the end, the rest keep their order", pillOrder("2026-12-12"), ["NFL", "NBA", "NHL", "NCAAF", "NCAAB", "MLB", "WNBA"]);
check("Mar 1: NFL, NCAAF, MLB and WNBA out, in-season first", pillOrder("2027-03-01"), ["NBA", "NHL", "NCAAB", "NFL", "MLB", "WNBA", "NCAAF"]);
check("Sep 20, 2026: NBA and NCAAB out of season go last", pillOrder("2026-09-20"), ["NFL", "MLB", "NHL", "WNBA", "NCAAF", "NBA", "NCAAB"]);
check("a league with no season window goes to the end", pillOrder("2026-12-12", [{ key: "example_unconfigured_league", label: "NEW" }, ...PILLS]), ["NFL", "NBA", "NHL", "NCAAF", "NCAAB", "NEW", "MLB", "WNBA"]);
check("the input list is not changed", (() => { const copy = [...PILLS]; orderLeaguesInSeasonFirst(copy, d("2026-12-12")); return copy.map((l) => l.label); })(), PILLS.map((l) => l.label));
check("extra fields on each league are kept", orderLeaguesInSeasonFirst([{ key: "baseball_mlb", href: "/x" }], d("2026-12-12")), [{ key: "baseball_mlb", href: "/x" }]);



console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
if (failures > 0) process.exit(1);
