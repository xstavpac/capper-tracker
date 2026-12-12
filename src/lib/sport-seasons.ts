import { easternDateKey } from "@/lib/dates";

// One entry per sport whose Odds-API/score fetches should be suppressed
// outside its active window. `seasonEnd` intentionally covers through that
// sport's postseason, not just its regular season - a bare "regular season"
// cutoff would incorrectly gate out real, heavily-bet playoff/finals games.
// Update these once a year when each league announces its new schedule;
// there's no live schedule feed reliable enough across all five sports to
// derive this automatically, so a plain config is the deliberate choice
// here (see the NFL Odds API investigation for the same tradeoff reasoned
// through in more depth for NFL specifically).
export type SportSeasonWindow = {
  seasonStart: string;
  seasonEnd: string;
  // Only set for a sport whose Odds API listing splits its preseason into a
  // wholly separate sport key from its regular-season one (confirmed live:
  // NFL preseason odds live under "americanfootball_nfl_preseason", not
  // "americanfootball_nfl", NHL preseason odds live under
  // "icehockey_nhl_preseason", not "icehockey_nhl", and NBA preseason odds
  // live under "basketball_nba_preseason", not "basketball_nba" - same split,
  // confirmed the same way, each still treated as one continuous season everywhere
  // else in this app - one entry in LIVE_SPORTS, one seasonStart/seasonEnd
  // window, one set of grading rules). Before regularSeasonStart,
  // getOddsForSport (odds.ts) also queries oddsApiPreseasonKey and merges it
  // in; on/after it, only the sport's own key is used, exactly as it always
  // has been. Every other sport has neither field - they're absent, so
  // oddsApiRequestKeys below returns a plain [sportKey] for them.
  regularSeasonStart?: string;
  oddsApiPreseasonKey?: string;
};

export const SPORT_SEASON_CONFIG: Record<string, SportSeasonWindow> = {
  // seasonStart is ESPN's own preseason start for 2026 (confirmed live against
  // their scoreboard: season.startDate = 2026-08-06T07:00Z, Hall of Fame
  // Weekend), not the regular-season opener (Seahawks @ Patriots, 2026-09-09) -
  // deliberately widened to cover preseason too, so real preseason games can
  // exercise the same odds/scores/grading pipeline the regular season uses,
  // no separate "preseason mode." seasonEnd covers through Super Bowl LXI
  // (early-mid Feb 2027). regularSeasonStart/oddsApiPreseasonKey handle the
  // one place preseason genuinely does need different sourcing - see the
  // type comment above and oddsApiSportKey below; confirmed live that
  // americanfootball_nfl_preseason actually has real odds data before wiring
  // this in (16 games, full h2h/spreads/totals, 9 books). regularSeasonStart
  // is the real Week 1 date; the ~10-day gap between the last preseason game
  // and it is bridged by oddsApiRequestKeys querying both keys, not by
  // fudging this date - see that function.
  americanfootball_nfl: {
    seasonStart: "2026-08-06",
    seasonEnd: "2027-02-15",
    regularSeasonStart: "2026-09-09",
    oddsApiPreseasonKey: "americanfootball_nfl_preseason",
  },
  // Same NFL/NHL pattern: seasonStart is ESPN's own preseason start for
  // 2026-27 (confirmed live against their scoreboard on 2026-10-13: league
  // season.startDate = 2026-09-30T07:00Z), not the regular-season opener, so
  // preseason games run the same odds/scores/grading pipeline.
  // regularSeasonStart is the first date ESPN's scoreboard carries
  // event.season.slug === "regular-season" (2026-10-20: BOS @ DET, PHI @ NY,
  // OKC @ SA); every event before it is slug "preseason". oddsApiPreseasonKey:
  // confirmed live the same day that "basketball_nba_preseason" is its own
  // active Odds API key (5 events, 8 books, h2h/spreads/totals) while
  // "basketball_nba" already lists the regular season from 10-20 on.
  // seasonEnd covers through the Finals (mid-to-late June 2027).
  basketball_nba: {
    seasonStart: "2026-09-30",
    seasonEnd: "2027-06-25",
    regularSeasonStart: "2026-10-20",
    oddsApiPreseasonKey: "basketball_nba_preseason",
  },
  // 2026 Opening Day ~late March; seasonEnd covers through the World Series
  // (early Nov 2026).
  baseball_mlb: { seasonStart: "2026-03-15", seasonEnd: "2026-11-05" },
  // seasonStart is ESPN's own preseason start for 2026-27 (confirmed live
  // against their scoreboard: league season.startDate = 2026-09-15T07:00Z,
  // 4 days ahead of the first actual preseason game on 2026-09-19), not the
  // regular-season opener - same NFL pattern above, deliberately widened to
  // cover preseason too. regularSeasonStart is confirmed live against ESPN's
  // scoreboard as the first date carrying event.season.slug ===
  // "regular-season" (2026-09-29: FLA @ CAR, MTL @ TOR, NYR @ BOS, VAN @ EDM,
  // CHI @ VGK) - NOT "early Oct" as this entry previously guessed (and not
  // 2026-10-07, which was floated before this was checked live); that guess
  // was off by more than a week; games from 9/29 on are real regular-season
  // games, not preseason, and would be wrongly flagged isPreseason: true by
  // isPreseasonGame() below if regularSeasonStart were left at a later date.
  // seasonEnd covers through the Stanley Cup Final (mid-to-late June 2027).
  // oddsApiPreseasonKey mirrors NFL exactly: confirmed live against the free
  // /v4/sports listing that "icehockey_nhl_preseason" exists as its own
  // active Odds API sport key, separate from "icehockey_nhl" - same split as
  // NFL's americanfootball_nfl/americanfootball_nfl_preseason. Without this,
  // oddsApiRequestKeys would only ever query the regular-season key during
  // NHL's preseason window, which (per that same NFL precedent) is likely to
  // come back empty.
  icehockey_nhl: {
    seasonStart: "2026-09-15",
    seasonEnd: "2027-06-20",
    regularSeasonStart: "2026-09-29",
    oddsApiPreseasonKey: "icehockey_nhl_preseason",
  },
  // 2026 season tips off mid-May; seasonEnd covers through the WNBA Finals.
  // ESPN's posted 2026 Finals run Oct 17 to a possible Game 7 on Oct 31 (ET),
  // later than usual, so the window stays open through Nov 1.
  basketball_wnba: { seasonStart: "2026-05-15", seasonEnd: "2026-11-01" },
  // FBS Week 0 is confirmed live for 2026-08-29 (matches the Odds API's own
  // posted slate, checked live during the NCAAF ecosystem investigation);
  // seasonStart is a few days earlier as a buffer, same reasoning as NFL's
  // own preseason buffer above. seasonEnd covers through the 12-team CFP
  // National Championship, confirmed for 2027-01-25, plus a buffer past it.
  americanfootball_ncaaf: { seasonStart: "2026-08-25", seasonEnd: "2027-02-01" },
  // First regular-season games are 2026-11-01 (confirmed live against ESPN's
  // mens-college-basketball scoreboard: nothing on 10-24/10-30/10-31, two
  // events on 11-01, every event season.slug "regular-season"; its calendar
  // starts the same day). ESPN's league season runs to 2027-04-07 and the
  // national championship is ~04-05/06; seasonEnd 2027-04-10 leaves a buffer.
  basketball_ncaab: { seasonStart: "2026-11-01", seasonEnd: "2027-04-10" },
  // UFC fights all year (no season). The Odds API is still only asked on a UFC card day: that check is
  // ufcCardToday in server/data/odds.ts, made where the request is, because a card date is only known from ESPN.
  mma_mixed_martial_arts: { seasonStart: "2026-12-01", seasonEnd: "9999-12-31" },
};

// Fails closed, not open: a sportKey with no entry here is treated as
// out-of-season rather than always-in-season. The credit-leak bug this
// fixes (a sport silently fetched year-round because nobody added a season
// check) only stays fixed if adding a new sport to LIVE_SPORTS/
// RESOLVABLE_SPORT_KEYS forces a conscious decision about its season
// window, instead of defaulting to "fetch always" until someone notices.
export function isSportInSeason(sportKey: string, referenceDate: Date = new Date()): boolean {
  const window = SPORT_SEASON_CONFIG[sportKey];
  if (!window) return false;
  const today = easternDateKey(referenceDate);
  return today >= window.seasonStart && today <= window.seasonEnd;
}

// The Live page's league pills, in-season leagues first (in their given order), then the
// out-of-season ones (also in their given order). "In season" is isSportInSeason - the same
// SPORT_SEASON_CONFIG window that gates odds/score fetches - so the order changes only when a
// season starts or ends, not day to day with the slate. A league with no config entry counts as
// out of season (isSportInSeason fails closed) and goes to the end until its window is added.
// Pure: no database read, no API call.
export function orderLeaguesInSeasonFirst<T extends { key: string }>(leagues: readonly T[], referenceDate: Date = new Date()): T[] {
  const inSeason: T[] = [];
  const outOfSeason: T[] = [];
  for (const l of leagues) (isSportInSeason(l.key, referenceDate) ? inSeason : outOfSeason).push(l);
  return [...inSeason, ...outOfSeason];
}

// Whether `gameDate` falls in `sportKey`'s configured PRESEASON window - the
// gap between the widened `seasonStart` (which deliberately reaches back to
// cover preseason, so preseason games run the same odds/scores/grading
// pipeline) and the real `regularSeasonStart`. Only a sport with BOTH of
// those configured has a preseason window; today that is NFL, NHL and NBA (every
// other sport's `seasonStart` already sits at/after its regular-season
// opener - see SPORT_SEASON_CONFIG - so this returns false for them).
//
// The FALLBACK for persistFinalScores' GameResult.isPreseason stamp: the score
// feed's own season type (ScoreGame.preseason, ESPN) wins whenever it is there,
// so this decides only a game the feed didn't classify. It is evaluated against
// the CURRENTLY configured window, so it is wrong for a new season until
// regularSeasonStart is rolled forward.
export function isPreseasonGame(sportKey: string, gameDate: Date): boolean {
  const window = SPORT_SEASON_CONFIG[sportKey];
  if (!window?.regularSeasonStart) return false;
  const key = easternDateKey(gameDate);
  return key >= window.seasonStart && key < window.regularSeasonStart;
}

// Which Odds API sport key(s) to actually query for `sportKey` right now, in
// priority order - element 0 is authoritative. Only ever more than one entry,
// or different from `sportKey` itself, for a sport with a preseason-specific
// Odds API key configured (NFL, NHL and NBA today): their preseason odds live
// under "americanfootball_nfl_preseason"/"icehockey_nhl_preseason"/
// "basketball_nba_preseason", separate from each sport's regular-season key.
//
// Between the last preseason game and the Week 1 opener - roughly the first
// ~10 days of September - the preseason key is already empty while the
// regular-season key already carries Week 1 lines (books post ~a week ahead).
// A single hardcoded `regularSeasonStart` cutoff can't sit right for both
// ends of that gap: set it to the Week 1 date (as it is) and the ~10-day gap
// has NFL querying an empty preseason key (the 2026-09 "NFL board blank"
// bug); set it earlier and mid-preseason games route to the wrong key. So for
// the whole pre-regular-season window this returns BOTH keys and the caller
// merges the listings - whichever key currently has games contributes them,
// and neither SPORT_SEASON_CONFIG date has to line up precisely with the day
// preseason actually ends. Outside that window (the other ~11 months) it's a
// single-element list identical to just `[sportKey]`, so the established
// regular-season fetch path is completely untouched.
//
// The regular-season key (`sportKey`) is always element 0: a caller treats
// its failure as a hard failure ("missing beats wrong", don't cache) but a
// supplementary preseason-key failure as best-effort - see
// fetchMergedOddsListing in odds.ts. This app's own idea of the sport
// (LIVE_SPORTS, RESOLVABLE_SPORT_KEYS, SPORT_SEASON_CONFIG, grading) stays
// keyed on `sportKey` throughout - only which upstream listing(s) get fetched
// changes.
export function oddsApiRequestKeys(sportKey: string, referenceDate: Date = new Date()): string[] {
  const window = SPORT_SEASON_CONFIG[sportKey];
  if (!window?.oddsApiPreseasonKey || !window.regularSeasonStart) return [sportKey];
  const today = easternDateKey(referenceDate);
  if (today >= window.seasonStart && today < window.regularSeasonStart) {
    return [sportKey, window.oddsApiPreseasonKey];
  }
  return [sportKey];
}

// Maps the short display labels used by parse-catalog.ts's AMBIGUOUS_NICKNAMES
// (and LIVE_SPORTS' own labels) to the sportKey strings SPORT_SEASON_CONFIG is
// keyed by - kept here rather than importing LIVE_SPORTS from
// server/data/odds.ts, which pulls in prisma/fetch and can't be imported from
// a "use client" component.
export const SPORT_LABEL_TO_KEY: Record<string, string> = {
  NFL: "americanfootball_nfl",
  NBA: "basketball_nba",
  MLB: "baseball_mlb",
  NHL: "icehockey_nhl",
  WNBA: "basketball_wnba",
  NCAAF: "americanfootball_ncaaf",
  NCAAB: "basketball_ncaab",
  MMA: "mma_mixed_martial_arts",
};
// KBO / CFL / ATP are deliberately absent: they have no SPORT_SEASON_CONFIG
// entry, and mapping them here would flip isSportLabelInSeason from its
// fail-open default to a permanent `false` (isSportInSeason fails closed on a
// missing config), wrongly eliminating those candidates from every ambiguous
// nickname they appear in.

// Same idea as isSportInSeason, but for the AMBIGUOUS_NICKNAMES-style display
// label rather than a sportKey - used by the catalog-import disambiguation
// pipeline to narrow an ambiguous team name (e.g. "Cardinals") down to
// whichever of its candidate sports is actually in season. Fails open (an
// unmapped label doesn't get eliminated) rather than isSportInSeason's fail-
// closed default - here the risk of wrongly ruling out a real candidate
// outweighs the risk of not narrowing, unlike the credit-cost gate that
// function exists for.
export function isSportLabelInSeason(label: string, referenceDate: Date = new Date()): boolean {
  const key = SPORT_LABEL_TO_KEY[label];
  if (!key) return true;
  return isSportInSeason(key, referenceDate);
}
