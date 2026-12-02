// One same-day game rule for every entry path, and Telegram's finished-game hold (2026-12-02; third report of a late
// pick matched to the team's NEXT game: Cubs in Sept (#105), Ottawa Senators ML 11-30, Army ML 12-02).
//
// The Army case: Telegram, "This Girl BETZ" "cbb Army ML", received 2026-12-02 19:12:43Z (1:12 PM CT). Army played
// UMBC at 16:00Z (11 AM ET), final. #447's excludeFinal (real-time ingest never matches a finished game) dropped that
// game, so the line fell through to the stored schedule's Army @ UAlbany on Sat Dec 5 and was held as "3 days away",
// with "Yes, this game" as the only answer.
//
// The rule now (odds.ts resolveTokenDayGameFromFeeds, every path):
//   - a named day -> that day's game
//   - else the team's game on the Eastern day the pick arrived - upcoming, live or FINAL - never a later one
//   - else its next game
//   - midnight ET rollover; between midnight and 6 AM ET a previous-day game still LIVE is the game
// Telegram only (bulk-import-core telegramFinalHold): a FINAL game is held for review (today's final first, Best
// match), unless the line names both of that game's teams. Paste / screenshots / bot API log it.
//
// Pinned:
//   (a) Army ML 1:12 PM CT 12-02 -> UMBC @ Army (401912233); Telegram holds it on that game
//   (b) Ottawa Senators ML after a same-day final -> that day's game
//   (c) no game that day -> next game
//   (d) a named-day pick -> that day's game
//   (e) after midnight ET -> the next slate day; Lakers LIVE at 12:30 AM ET -> the live game; once final -> next game
//   (f) the Army review row: today's Final game first, Best match; the Dec 5 game after it
//   Telegram: "Army ML vs UMBC" after the final -> logged (no hold); "Army ML vs Albany" -> held, both games offered;
//   a live game -> logged. Paste on a final same-day game -> logged. A recap line -> the result-post note. Same capper
//   + same pick + same game -> the shared duplicate rule (DUPLICATE_SKIPPED). Every entry path reaches the one rule.
//
// No DB, no network. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/same-day-final-resolver-acceptance-test.ts
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  resolveTokenDayGameFromFeeds,
  teamCandidateGamesFromFeeds,
  teamFinalOnDayFromScores,
  type OddsGame,
  type ScoreGame,
  type TeamCandidateGame,
} from "@/server/data/odds";
import { canonicalNicknames, telegramFinalHold } from "@/server/data/bulk-import-core";
import { buildGameChoiceOptions, type StoredItem } from "@/server/data/review-game-choices";
import { teamNameEndsWith } from "@/lib/team-name-match";
import { easternDateKey } from "@/lib/dates";
import { namedPickDay } from "@/lib/ingest-line-outcome";
import { looksLikeResultPost, RESULT_POST_NOTE } from "@/lib/result-post";
import { isSameBet } from "@/lib/duplicate-pick-detection";
import type { DedupPickRow } from "@/server/data/pick-dedup";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const score = (id: string, home: string, away: string, commenceTime: string, status: ScoreGame["status"]): ScoreGame => ({
  id,
  homeTeam: home,
  awayTeam: away,
  status,
  scores: null,
  commenceTime,
  inningHalf: null,
  inningOrdinal: null,
  innings: null,
});
const odds = (id: string, home: string, away: string, commenceTime: string): OddsGame =>
  ({ id, sportKey: "x", homeTeam: home, awayTeam: away, commenceTime, bookmakers: [] }) as unknown as OddsGame;
const team = (sportKey: string, nickname: string) => (g: { homeTeam: string; awayTeam: string }) =>
  teamNameEndsWith(g.homeTeam, nickname, sportKey) || teamNameEndsWith(g.awayTeam, nickname, sportKey);
const dayRule = (at: Date, text = "") => {
  const requestDay = easternDateKey(at);
  return { requestDay, namedDay: namedPickDay(text, requestDay) };
};
const id = (r: { game: { id: string } | null }) => r.game?.id ?? null;

const NCAAB = "basketball_ncaab";
const NHL = "icehockey_nhl";
const NBA = "basketball_nba";

// ---- the Army feeds as they were at 19:12:43Z 2026-12-02 ----
const ARMY_AT = new Date("2026-12-02T19:12:43Z");
const UMBC_GAME = score("401912233", "Army Black Knights", "UMBC Retrievers", "2026-12-02T16:00Z", "final");
const ALBANY_LISTING = score("401912234", "UAlbany Great Danes", "Army Black Knights", "2026-12-06T00:00Z", "preview");
const armyNick = canonicalNicknames({ teamNicknames: ["army"] })[0];
const umbcNick = canonicalNicknames({ teamNicknames: ["umbc retrievers"] })[0];
const albanyNick = canonicalNicknames({ teamNicknames: ["ualbany great danes"] })[0];
const armyScores = [UMBC_GAME];
const findFinal = async (_sk: string, nickname: string, day: string, at: Date) => teamFinalOnDayFromScores(armyScores, team(NCAAB, nickname), day, at);

async function main() {
  // ---- (a) Army ML ----
  {
    const r = resolveTokenDayGameFromFeeds(armyScores, [], team(NCAAB, armyNick), ARMY_AT, null, dayRule(ARMY_AT, "Army ML"), [ALBANY_LISTING], NCAAB);
    expect("(a) Army ML at 1:12 PM CT 12-02 -> UMBC @ Army 401912233 (today's FINAL, not Sat's game)", id(r), "401912233");
    expect("(a) the matched game is same-day and FINAL in the score feed at receipt", [r.game?.status, r.game && easternDateKey(new Date(r.game.commenceTime))], ["final", "2026-12-02"]);
    // The hold comes from the matched game's own status: the per-team lookup (only for a match on another day) is
    // never asked here.
    let lookups = 0;
    const countingFind = async (...a: Parameters<typeof findFinal>) => (lookups++, findFinal(...a));
    const hold = await telegramFinalHold(NCAAB, [armyNick], r.game, "2026-12-02", ARMY_AT, countingFind);
    expect("(a) Telegram: held, on today's final game", hold && { nickname: hold.nickname, game: hold.game.id }, { nickname: armyNick, game: "401912233" });
    expect("(a) ...decided by the matched game's status, no extra lookup", lookups, 0);
    const coreSrc = readFileSync(path.join(__dirname, "bulk-import-core.ts"), "utf8");
    expect(
      "(a) a final hold goes to Needs review (issue 'finished') and skips the insert",
      /if \(finalHold && onFarFutureHeld\) \{[\s\S]{0,400}?onFarFutureHeld\(i, row, \{ issue: "finished"[\s\S]{0,120}?continue;/.test(coreSrc),
      true
    );
  }

  // ---- Telegram: the opponent named ----
  {
    const both = (a: string, b: string) => (g: { homeTeam: string; awayTeam: string }) =>
      (teamNameEndsWith(g.homeTeam, a, NCAAB) && teamNameEndsWith(g.awayTeam, b, NCAAB)) ||
      (teamNameEndsWith(g.homeTeam, b, NCAAB) && teamNameEndsWith(g.awayTeam, a, NCAAB));
    const vsUmbc = resolveTokenDayGameFromFeeds(armyScores, [], both(armyNick, umbcNick), ARMY_AT, null, dayRule(ARMY_AT, "Army ML vs UMBC"), [ALBANY_LISTING], NCAAB);
    expect("'Army ML vs UMBC' after the final -> 401912233", id(vsUmbc), "401912233");
    expect(
      "'Army ML vs UMBC' after the final: NOT held (the line names that game's teams) - auto-logged",
      await telegramFinalHold(NCAAB, [armyNick, umbcNick], vsUmbc.game, "2026-12-02", ARMY_AT, findFinal),
      null
    );
    const vsAlbany = resolveTokenDayGameFromFeeds(armyScores, [], both(armyNick, albanyNick), ARMY_AT, null, dayRule(ARMY_AT, "Army ML vs Albany"), [ALBANY_LISTING], NCAAB);
    expect("'Army ML vs Albany' matches the Dec 5 game by teams", id(vsAlbany), "401912234");
    const held = await telegramFinalHold(NCAAB, [armyNick, albanyNick], vsAlbany.game, "2026-12-02", ARMY_AT, findFinal);
    expect("'Army ML vs Albany' after the final: held, re-targeted to today's final (mismatched opponent)", held && held.game.id, "401912233");
  }

  // ---- Telegram: a live game is logged ----
  {
    const live = score("L", "Army Black Knights", "UMBC Retrievers", "2026-12-02T18:00Z", "live");
    const r = resolveTokenDayGameFromFeeds([live], [], team(NCAAB, armyNick), ARMY_AT, null, dayRule(ARMY_AT), [], NCAAB);
    const noFinal = async () => null;
    expect("Telegram pick on a LIVE game: matched to it", id(r), "L");
    expect("Telegram pick on a LIVE game: not held - auto-logged", await telegramFinalHold(NCAAB, [armyNick], r.game, "2026-12-02", ARMY_AT, noFinal), null);
  }

  // ---- paste: a final same-day game is logged (no hold outside real-time ingest) ----
  {
    const r = resolveTokenDayGameFromFeeds(armyScores, [], team(NCAAB, armyNick), ARMY_AT, null, dayRule(ARMY_AT), [ALBANY_LISTING], NCAAB);
    expect("paste on a final same-day game: matched to it", id(r), "401912233");
    const src = readFileSync(path.join(__dirname, "bulk-import-core.ts"), "utf8");
    expect("paste: the hold runs only for real-time ingest (Telegram)", /if \(realTimeIngest && !forceGame\) \{\s*const hold = await telegramFinalHold/.test(src), true);
    expect("only telegram-ingest.ts turns realTimeIngest on", /realTimeIngest: true/.test(readFileSync(path.join(__dirname, "telegram-ingest.ts"), "utf8")), true);
  }

  // ---- (b) Ottawa Senators ML after a same-day final ----
  {
    const at = new Date("2026-11-30T20:53:50Z"); // 3:53 PM ET
    const todayFinal = score("OTT1130", "Ottawa Senators", "Buffalo Sabres", "2026-11-30T17:00Z", "final");
    const thu = odds("OTT1203", "Ottawa Senators", "New Jersey Devils", "2026-12-04T00:00Z");
    const r = resolveTokenDayGameFromFeeds([todayFinal], [thu], team(NHL, "senators"), at, null, dayRule(at, "Ottawa Senators ML"), [], NHL);
    expect("(b) Ottawa Senators ML late after a same-day final -> that day's game (not Thu Dec 3)", id(r), "OTT1130");
  }

  // ---- (c) no game that day -> next game ----
  {
    const at = new Date("2026-12-01T17:00Z"); // Tue
    const sun = odds("NFL-SUN", "Kansas City Chiefs", "Denver Broncos", "2026-12-06T18:00Z");
    const r = resolveTokenDayGameFromFeeds([], [sun], team("americanfootball_nfl", "chiefs"), at, null, dayRule(at, "Chiefs ML"), [], "americanfootball_nfl");
    expect("(c) NFL pick on Tuesday, no game that day -> Sunday's game", id(r), "NFL-SUN");
  }

  // ---- (d) named day ----
  {
    const at = new Date("2026-12-01T17:00Z"); // Tue 12-01
    const tue = score("TUE", "Boston Celtics", "Miami Heat", "2026-12-02T00:30Z", "preview");
    const thu = odds("THU", "Boston Celtics", "New York Knicks", "2026-12-04T00:30Z");
    const r = resolveTokenDayGameFromFeeds([tue], [thu], team(NBA, "celtics"), at, null, dayRule(at, "Thursday Celtics ML"), [], NBA);
    expect("(d) 'Thursday Celtics ML' on Tuesday -> Thursday's game", id(r), "THU");
  }

  // ---- (e) midnight ET rollover + the late-night live exception ----
  {
    const monFinal = score("MON", "Boston Celtics", "Miami Heat", "2026-12-01T00:30Z", "final"); // Mon 7:30 PM ET
    const tueGame = score("TUE", "Boston Celtics", "Atlanta Hawks", "2026-12-02T00:30Z", "preview"); // Tue
    const at = new Date("2026-12-01T05:30Z"); // 12:30 AM ET Tue
    const r = resolveTokenDayGameFromFeeds([monFinal, tueGame], [], team(NBA, "celtics"), at, null, dayRule(at), [], NBA);
    expect("(e) pick at 12:30 AM ET -> the new slate day's game (Monday's final is not it)", id(r), "TUE");

    const lakersLive = score("LAL-LIVE", "Los Angeles Lakers", "Utah Jazz", "2026-12-02T03:30Z", "live"); // Tue 10:30 PM ET
    const lakersNext = score("LAL-THU", "Los Angeles Lakers", "Denver Nuggets", "2026-12-04T03:30Z", "preview");
    const late = new Date("2026-12-02T05:30Z"); // 12:30 AM ET Wed
    expect("(e) Lakers LIVE at 12:30 AM ET -> the live game (previous slate day)", id(resolveTokenDayGameFromFeeds([lakersLive, lakersNext], [], team(NBA, "lakers"), late, null, dayRule(late), [], NBA)), "LAL-LIVE");
    const lakersDone = { ...lakersLive, status: "final" as const };
    const later = new Date("2026-12-02T06:15Z"); // 1:15 AM ET Wed, game over
    expect("(e) same pick after that game went final -> next game", id(resolveTokenDayGameFromFeeds([lakersDone, lakersNext], [], team(NBA, "lakers"), later, null, dayRule(later), [], NBA)), "LAL-THU");
    const morning = new Date("2026-12-02T12:00Z"); // 7 AM ET: past the window, a live-looking old game is not it
    expect("(e) the live exception ends at 6 AM ET", id(resolveTokenDayGameFromFeeds([lakersLive, lakersNext], [], team(NBA, "lakers"), morning, null, dayRule(morning), [], NBA)), "LAL-THU");
  }

  // ---- (f) the Army review row ----
  {
    const all = teamCandidateGamesFromFeeds(armyScores, [], [ALBANY_LISTING], team(NCAAB, armyNick), "2026-12-02", new Date("2026-12-10T00:00Z"), NCAAB);
    expect("candidates: every Army game from the received day on, oldest first", all.map((g) => [g.id, g.status]), [["401912233", "final"], ["401912234", "preview"]]);
    const heldRow = (game: TeamCandidateGame): DedupPickRow =>
      ({
        capperName: "This Girl BETZ",
        sportName: "NCAAB",
        homeTeam: game.homeTeam,
        awayTeam: game.awayTeam,
        betType: "MONEYLINE",
        betDetail: "Army ML",
        odds: -110,
        oddsSource: "DEFAULTED",
        line: null,
        period: "FULL_GAME",
        units: 1,
        gameTime: new Date(game.commenceTime),
        pickedSide: game.homeTeam.startsWith("Army") ? "HOME" : "AWAY",
        mlFavoredSide: null,
        gameNumber: null,
        raw: "cbb Army ML",
      }) as unknown as DedupPickRow;
    const item: StoredItem = {
      capperName: "This Girl BETZ",
      sportName: "NCAAB",
      description: "Army ML",
      betType: "MONEYLINE",
      odds: -110,
      hasExplicitOdds: false,
      teamNicknames: ["army"],
      units: 1,
      period: "FULL_GAME",
      gameNumber: null,
      raw: "cbb Army ML",
    };
    const priced: string[] = [];
    const resolve = async (_i: unknown, g?: ScoreGame) => {
      priced.push(g?.id ?? "");
      return { ok: true as const, row: heldRow({ id: g!.id, homeTeam: g!.homeTeam, awayTeam: g!.awayTeam, commenceTime: g!.commenceTime, status: "preview" }) };
    };
    const opts = await buildGameChoiceOptions({
      item,
      heldRow: heldRow(all[0]),
      hold: { issue: "finished", nickname: armyNick, matchedGameId: "401912233" },
      receivedAt: ARMY_AT,
      resolve,
      listCandidates: async () => all,
    });
    expect("(f) new Telegram hold: today's Final game first, Best match", opts.game.candidates.map((c) => [c.id, c.status, c.best]), [["401912233", "final", true], ["401912234", "preview", false]]);
    expect("(f) chip names + side: 'vs UMBC' (Army home), '@ UAlbany' (Army away)", opts.game.candidates.map((c) => [c.teamSide, c.homeShort, c.awayShort]), [["HOME", "Army", "UMBC"], ["AWAY", "UAlbany", "Army"]]);
    expect("(f) one choice per chip, ids game:<id>; the held row is the best chip's pick (not re-priced)", [opts.choices.map((c) => c.id), priced], [["game:401912233", "game:401912234"], ["401912234"]]);
    expect("(f) issue: finished", opts.game.issue, "finished");

    // A row held BEFORE the fix (the two real Army items): one stored choice on Sat's game. The chips are built once;
    // the best match is recomputed - the received day's game, 401912233 - with Sat's game after it.
    const legacy = await buildGameChoiceOptions({
      item,
      heldRow: heldRow(all[1]),
      hold: { issue: "far_future", nickname: null, matchedGameId: null },
      receivedAt: ARMY_AT,
      resolve,
      legacy: true,
      listCandidates: async () => all,
    });
    expect("(f) pre-fix Army row: UMBC @ Army (401912233) first, Best match, Final", legacy.game.candidates.map((c) => [c.id, c.best]), [["401912233", true], ["401912234", false]]);
    expect("(f) pre-fix Army row: issue becomes 'finished' (its best match is final)", legacy.game.issue, "finished");
  }

  // ---- recap lines ----
  {
    expect(
      "result markers read as a result post",
      ["✅ Army ML", "Army ML ❌", "Army ML W", "Army ML (L)", "Army ML cashed", "Army ML winner", "Army ML +1.2u", "Army ML -2 units"].map(looksLikeResultPost),
      [true, true, true, true, true, true, true, true]
    );
    expect("ordinary picks do not", ["Army ML", "Army ML -110", "Army +3.5 2u", "Celtics 1H ML", "Over 220.5", "1P Under 1.5"].map(looksLikeResultPost), [false, false, false, false, false, false]);
    const all = teamCandidateGamesFromFeeds(armyScores, [], [ALBANY_LISTING], team(NCAAB, armyNick), "2026-12-02", new Date("2026-12-10T00:00Z"), NCAAB);
    const recap = await buildGameChoiceOptions({
      item: { capperName: "X", sportName: "NCAAB", description: "Army ML", betType: "MONEYLINE", odds: -110, hasExplicitOdds: false, teamNicknames: ["army"], units: 1, period: "FULL_GAME", gameNumber: null, raw: "✅ Army ML" },
      heldRow: { capperName: "X", sportName: "NCAAB", homeTeam: "Army Black Knights", awayTeam: "UMBC Retrievers", gameTime: new Date(UMBC_GAME.commenceTime), pickedSide: "HOME" } as unknown as DedupPickRow,
      hold: { issue: "finished", nickname: armyNick, matchedGameId: "401912233" },
      receivedAt: ARMY_AT,
      resolve: async () => ({ ok: false, reason: "n/a" }),
      listCandidates: async () => all,
    });
    expect("recap line on a finished game: held with the result-post note", [recap.game.issue, recap.game.notes], ["finished", [RESULT_POST_NOTE]]);
  }

  // ---- same capper + same pick + same game -> the shared duplicate rule ----
  {
    const bet = { homeTeam: "Army Black Knights", awayTeam: "UMBC Retrievers", gameTimeMs: Date.parse(UMBC_GAME.commenceTime), period: "FULL_GAME", betType: "MONEYLINE" as const, category: "ML:HOME", pickedSide: "HOME" as const, sportKey: NCAAB };
    expect("same pick on the same game is the same bet", isSameBet(bet, { ...bet }, 6 * 3600000), true);
    expect("the other side is not", isSameBet(bet, { ...bet, pickedSide: "AWAY", category: "ML:AWAY" }, 6 * 3600000), false);
    const dedup = readFileSync(path.join(__dirname, "pick-dedup.ts"), "utf8");
    expect("every insert (Telegram, bot API, review answers) logs a refused duplicate as DUPLICATE_SKIPPED", /skippedDuplicates\.map\(\(hit\) => entry\(hit, "DUPLICATE_SKIPPED"/.test(dedup), true);
  }

  // ---- every entry path reaches the one rule ----
  {
    const odds = readFileSync(path.join(__dirname, "odds.ts"), "utf8");
    const core = readFileSync(path.join(__dirname, "bulk-import-core.ts"), "utf8");
    expect("excludeFinal is gone", /excludeFinal\s*[=:?]/.test(odds + core), false);
    expect("resolveScheduleGame: every non-disambiguation lookup uses the day rule", /const day: TokenDayMatch = dayOpt \?\? \{ requestDay: easternDateKey\(referenceTime\), namedDay: null \};[\s\S]*?return resolveTokenDayGameFromFeeds\(/.test(odds), true);
    expect("resolveGameAndOdds always passes a day (request day + the line's named day)", /const dayMatch: TokenDayMatch = \{ requestDay, namedDay: namedPickDay\(/.test(core), true);
    const paths: [string, RegExp][] = [
      ["paste / Catalog Import + Telegram + bot API (importPicksForUser)", /resolveGameAndOdds\(item, loader, \{ retryOnMiss: false/],
      ["review choices + screenshots (createPickRowResolver)", /const r = await resolveGameAndOdds\(item, getOdds, \{\s*retryOnMiss: true/],
    ];
    for (const [label, re] of paths) expect("entry path through resolveGameAndOdds: " + label, re.test(core), true);
    expect("bot API passes its request day", /dayRule: \{ requestDay \}/.test(readFileSync(path.join(__dirname, "api-picks.ts"), "utf8")), true);
    expect("screenshots resolve through createPickRowResolver", /createPickRowResolver\(\)/.test(readFileSync(path.join(__dirname, "screenshot-review.ts"), "utf8")), true);
  }

  if (failures > 0) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log("\nAll passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
