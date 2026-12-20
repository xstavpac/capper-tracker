// Closing lines ingest: the team-data cron's "lines" step. Fills team_game_lines with every regular-season game
// of the current season for the five pro leagues and NCAAF / NCAAB, from ESPN's core API, and keeps it current
// nightly.
//
// One code path does both the backfill and the nightly top-up. Per league, each run:
//   1. reads the league's current season year and that season's regular-season window (ESPN);
//   2. resumes from its own progress: the latest FINAL game it has stored for that season, minus
//      RESUME_OVERLAP_DAYS (one aggregate read). Nothing stored yet -> the season's first day;
//   3. walks ET game days forward from there to min(today, season end), one day at a time, in order. For each
//      day: list the day's events (1 ESPN read), look up which of them are already stored (1 narrow DB read),
//      skip the ones that are done (final with a line, or final and older than ODDS_SETTLE_DAYS - ESPN won't
//      add odds to an old game), and for the rest read the event, its status, both scores and its odds
//      (5 ESPN reads per game, at most ESPN_CONCURRENCY in flight across the whole run) and upsert the row;
//   4. stops at the run's deadline. A day that throws stops that league for this run (never skipping past a
//      gap), so the resume point is always gap-free; the next run picks it up.
// Future games are not stored; games that have started but aren't final are stored and revisited.
//
// College leagues differ in one place: a day's games are listed from ESPN's site scoreboard, once per ESPN group
// (FBS, FCS / Division I), with no `limit` (see getEspnScoresForDate in odds.ts for why), because the core API's
// day listing holds every division. A game whose two sides aren't both seeded teams (an FCS team's game against
// a Division II school, a D1 team's exhibition) is dropped right there, before any per-game read. Everything
// after that - the per-game reads, the row, the resume point - is the pro path unchanged.
//
// Only regular-season events (ESPN season type 2) of the current season are written. GameResult and every
// existing query are untouched. ESPN's spreadWinner / moneylineWinner flags are never read.

import { prisma } from "@/lib/prisma";
import { TEAM_LEAGUES, type ProTeamLeague } from "@/lib/team-identity";
import { espnCoreJson, refId } from "@/server/data/espn-core";

export const REGULAR_SEASON_TYPE = 2;
// ESPN competition types (competitions[0].type.slug) of season-type-2 games that don't count in the standings:
// the NBA Cup and WNBA Commissioner's Cup championships ("commissioners-cup") and All-Star games ("allstar").
// Ordinary games - NBA Cup group/knockout games, neutral-site and international games included - are "standard".
export const NON_STANDINGS_COMPETITION_TYPES: ReadonlySet<string> = new Set(["commissioners-cup", "allstar"]);
export const RESUME_OVERLAP_DAYS = 2;
export const ODDS_SETTLE_DAYS = 3;
export const ESPN_CONCURRENCY = 8;
const DAY_MS = 24 * 60 * 60 * 1000;

export type TeamGameLineRow = {
  sportKey: string;
  espnEventId: string;
  season: number;
  seasonType: number;
  gameDate: Date;
  homeEspnId: string;
  awayEspnId: string;
  homeScore: number | null;
  awayScore: number | null;
  status: string;
  closeSpreadHome: number | null;
  closeTotal: number | null;
  closeMlHome: number | null;
  closeMlAway: number | null;
  provider: string | null;
};

export type ClosingLine = Pick<TeamGameLineRow, "closeSpreadHome" | "closeTotal" | "closeMlHome" | "closeMlAway" | "provider">;

const NO_LINE: ClosingLine = { closeSpreadHome: null, closeTotal: null, closeMlHome: null, closeMlAway: null, provider: null };

// ---------------------------------------------------------------------------
// Pure parsing
// ---------------------------------------------------------------------------

// "+1.5" -> 1.5, "-4.5" -> -4.5, "PK" / "EVEN" -> 0 (a pick'em spread), a number passes through.
export function parsePoints(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const s = v.trim().toUpperCase();
  if (s === "PK" || s === "EVEN" || s === "PICK") return 0;
  const n = Number(s.replace(/^\+/, ""));
  return s !== "" && Number.isFinite(n) ? n : null;
}

// American odds: "+164" -> 164, "-198" -> -198, "EVEN" -> 100. Zero and |x| < 100 are not American prices.
export function parseAmerican(v: unknown): number | null {
  if (typeof v === "string" && v.trim().toUpperCase() === "EVEN") return 100;
  const n = parsePoints(v);
  if (n === null || Math.abs(n) < 100) return null;
  return Math.round(n);
}

/* eslint-disable @typescript-eslint/no-explicit-any */
// ESPN status document -> "final" for a completed game, else the status name lowercased without its prefix
// ("STATUS_SCHEDULED" -> "scheduled", "STATUS_IN_PROGRESS" -> "in_progress", "STATUS_POSTPONED" -> "postponed").
export function statusOf(doc: any): string {
  const t = doc?.type;
  if (t?.completed === true && t?.state === "post") return "final";
  const name = typeof t?.name === "string" ? t.name : "";
  return name ? name.replace(/^STATUS_/, "").toLowerCase() : "unknown";
}

// The closing line from an event's /odds collection. DraftKings (provider 100) when listed, else the
// highest-priority provider that has team odds. Close values, falling back to "current" (identical to close
// once a game has started) and then to the item's top-level numbers. Home perspective throughout; if ESPN
// ever lists the teams the other way round (homeTeamOdds.team is the away team), the sides are swapped.
export function parseClosingLine(oddsDoc: any, homeEspnId: string, awayEspnId: string): ClosingLine {
  const items: any[] = Array.isArray(oddsDoc?.items) ? oddsDoc.items.filter((i: any) => i?.homeTeamOdds && i?.awayTeamOdds) : [];
  if (items.length === 0) return NO_LINE;
  const item =
    items.find((i) => String(i?.provider?.id) === "100") ??
    [...items].sort((a, b) => (Number(a?.provider?.priority) || 99) - (Number(b?.provider?.priority) || 99))[0];

  let home = item.homeTeamOdds;
  let away = item.awayTeamOdds;
  const listedHome = refId(home?.team, "teams");
  const swapped = listedHome !== null && listedHome === awayEspnId && refId(away?.team, "teams") === homeEspnId;
  if (swapped) [home, away] = [away, home];

  const homeSpread =
    parsePoints(home?.close?.pointSpread?.american) ??
    parsePoints(home?.current?.pointSpread?.american) ??
    (typeof item.spread === "number" && !swapped ? item.spread : null);
  const total = parsePoints(item.close?.total?.american) ?? parsePoints(item.current?.total?.american) ?? parsePoints(item.overUnder);
  const mlHome = parseAmerican(home?.close?.moneyLine?.american) ?? parseAmerican(home?.current?.moneyLine?.american) ?? parseAmerican(home?.moneyLine);
  const mlAway = parseAmerican(away?.close?.moneyLine?.american) ?? parseAmerican(away?.current?.moneyLine?.american) ?? parseAmerican(away?.moneyLine);

  const id = String(item?.provider?.id ?? "");
  const name = typeof item?.provider?.name === "string" ? item.provider.name.trim() : null;
  return {
    closeSpreadHome: homeSpread,
    closeTotal: total !== null && total > 0 ? total : null,
    closeMlHome: mlHome,
    closeMlAway: mlAway,
    provider: id === "100" ? "DraftKings" : name,
  };
}

export function hasLine(row: Pick<TeamGameLineRow, "closeSpreadHome" | "closeTotal" | "closeMlHome">): boolean {
  return row.closeSpreadHome !== null || row.closeTotal !== null || row.closeMlHome !== null;
}

// ---------------------------------------------------------------------------
// ET calendar days
// ---------------------------------------------------------------------------

const ET_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

// "YYYY-MM-DD" of the instant in US Eastern time - the day ESPN's ?dates= lists a game under.
export function etDay(d: Date): string {
  return ET_DAY.format(d);
}

export function addDays(day: string, n: number): string {
  const t = Date.parse(day + "T12:00:00Z") + n * DAY_MS;
  return new Date(t).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// ESPN reads (throttled)
// ---------------------------------------------------------------------------

// A counting semaphore: at most `n` ESPN requests in flight across the whole run.
export function createLimiter(n: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async function limited<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= n) await new Promise<void>((r) => queue.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}
type Limiter = ReturnType<typeof createLimiter>;

export type SeasonWindow = { year: number; firstDay: string; lastDay: string };

// The league's current season and its regular-season ET date range.
export async function fetchSeasonWindow(league: ProTeamLeague, limited: Limiter): Promise<SeasonWindow | null> {
  const doc = await limited(() => espnCoreJson<any>(league.espnPath));
  const year = doc?.season?.year;
  if (typeof year !== "number") return null;
  const type = await limited(() => espnCoreJson<any>(`${league.espnPath}/seasons/${year}/types/${REGULAR_SEASON_TYPE}`));
  const start = Date.parse(type?.startDate);
  const end = Date.parse(type?.endDate);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  // ESPN's bounds are 07:00Z / 06:59Z markers (midnight-ish ET), so the ET day of each is the season's first/last day.
  return { year, firstDay: etDay(new Date(start)), lastDay: etDay(new Date(end - 1)) };
}

export async function listEventIds(league: ProTeamLeague, day: string, limited: Limiter): Promise<string[]> {
  const doc = await limited(() => espnCoreJson<any>(`${league.espnPath}/events?dates=${day.replace(/-/g, "")}&limit=200`));
  const items: any[] = Array.isArray(doc?.items) ? doc.items : [];
  return [...new Set(items.map((i) => refId(i, "events")).filter((x): x is string => x !== null))];
}

export const ESPN_SITE_BASE = "https://site.api.espn.com/apis/site/v2/sports/";

// A college day's event ids from the site scoreboard, one read per group, merged. With `teamIds`, only games
// whose two competitors are both seeded teams are kept. A failed read throws (the league stops for this run, so
// the resume point never skips a day).
export async function listCollegeEventIds(league: ProTeamLeague, day: string, limited: Limiter, teamIds?: ReadonlySet<string>): Promise<string[]> {
  const college = league.college;
  if (!college) return [];
  const ids = new Set<string>();
  for (const group of college.groups) {
    const doc = await limited(() => espnCoreJson<any>(`${ESPN_SITE_BASE}${college.scoreboardPath}/scoreboard?dates=${day.replace(/-/g, "")}&groups=${group}`));
    for (const ev of Array.isArray(doc?.events) ? doc.events : []) {
      const id = ev?.id != null ? String(ev.id) : null;
      if (!id) continue;
      const sides: any[] = Array.isArray(ev?.competitions?.[0]?.competitors) ? ev.competitions[0].competitors : [];
      const sideIds = sides.map((c) => String(c?.team?.id ?? c?.id ?? ""));
      if (teamIds && !(sideIds.length === 2 && sideIds.every((t) => teamIds.has(t)))) continue;
      ids.add(id);
    }
  }
  return [...ids];
}

type GameFetch = { kind: "row"; row: TeamGameLineRow } | { kind: "skip"; reason: "not_regular_season" | "other_season" | "future" | "malformed" | "not_team_game" | "not_standings_game" };

// One event -> its row, or why it isn't stored. 1 read for the event, then status, both scores and the odds
// in parallel - skipped entirely for a game that hasn't started. With `teamIds`, a game whose sides aren't both
// real teams is skipped too: ESPN types the MLB and WNBA All-Star games as regular season (MLB: AL 31 vs NL 32).
export async function fetchGame(league: ProTeamLeague, season: number, eventId: string, limited: Limiter, now: Date, teamIds?: ReadonlySet<string>): Promise<GameFetch> {
  const base = `${league.espnPath}/events/${eventId}`;
  const ev = await limited(() => espnCoreJson<any>(base));
  const comp = ev?.competitions?.[0];
  if (!ev || !comp) return { kind: "skip", reason: "malformed" };
  if (refId(ev.seasonType, "types") !== String(REGULAR_SEASON_TYPE)) return { kind: "skip", reason: "not_regular_season" };
  if (refId(ev.season, "seasons") !== String(season)) return { kind: "skip", reason: "other_season" };
  if (NON_STANDINGS_COMPETITION_TYPES.has(String(comp.type?.slug ?? ""))) return { kind: "skip", reason: "not_standings_game" };
  const gameDate = new Date(ev.date ?? comp.date);
  if (!Number.isFinite(gameDate.getTime())) return { kind: "skip", reason: "malformed" };
  if (gameDate.getTime() > now.getTime()) return { kind: "skip", reason: "future" };
  const competitors: any[] = Array.isArray(comp.competitors) ? comp.competitors : [];
  const home = competitors.find((c) => c?.homeAway === "home");
  const away = competitors.find((c) => c?.homeAway === "away");
  const homeId = home?.id != null ? String(home.id) : null;
  const awayId = away?.id != null ? String(away.id) : null;
  if (!homeId || !awayId) return { kind: "skip", reason: "malformed" };
  if (teamIds && (!teamIds.has(homeId) || !teamIds.has(awayId))) return { kind: "skip", reason: "not_team_game" };

  const compBase = `${base}/competitions/${comp.id ?? eventId}`;
  const [status, homeScore, awayScore, odds] = await Promise.all([
    limited(() => espnCoreJson<any>(`${compBase}/status`)),
    limited(() => espnCoreJson<any>(`${compBase}/competitors/${homeId}/score`)),
    limited(() => espnCoreJson<any>(`${compBase}/competitors/${awayId}/score`)),
    limited(() => espnCoreJson<any>(`${compBase}/odds`)),
  ]);
  const score = (s: any) => (typeof s?.value === "number" && Number.isFinite(s.value) ? Math.round(s.value) : null);
  const st = statusOf(status);
  return {
    kind: "row",
    row: {
      sportKey: league.sportKey,
      espnEventId: String(ev.id ?? eventId),
      season,
      seasonType: REGULAR_SEASON_TYPE,
      gameDate,
      homeEspnId: homeId,
      awayEspnId: awayId,
      // A score before the final is a live score; keep it (the row is revisited), but only finals count anywhere.
      homeScore: score(homeScore),
      awayScore: score(awayScore),
      status: st,
      ...parseClosingLine(odds, homeId, awayId),
    },
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

type StoredState = { espnEventId: string; status: string; gameDate: Date; closeSpreadHome: number | null; closeTotal: number | null; closeMlHome: number | null };

// Whether a stored game needs no more reads.
export function isDone(s: StoredState, now: Date): boolean {
  if (s.status !== "final") return false;
  return hasLine(s) || now.getTime() - s.gameDate.getTime() > ODDS_SETTLE_DAYS * DAY_MS;
}

export type TeamLinesLeagueOutcome = {
  league: string;
  season: number | null;
  status: "complete" | "partial" | "failed" | "no_season";
  fromDay?: string;
  throughDay?: string; // the last ET day fully processed this run
  daysScanned: number;
  gamesWritten: number;
  finalsWritten: number;
  finalsWithoutLine: number; // final games written this run that ESPN has no odds for
  skippedDone: number;
  prunedNonTeam: number; // stored rows removed because a side isn't a real team (All-Star games)
  error?: string;
};

export async function ingestTeamLines(opts: { deadline: number; now?: Date; leagues?: readonly ProTeamLeague[] }): Promise<TeamLinesLeagueOutcome[]> {
  const now = opts.now ?? new Date();
  const limited = createLimiter(ESPN_CONCURRENCY);
  const outcomes: TeamLinesLeagueOutcome[] = [];
  for (const league of opts.leagues ?? TEAM_LEAGUES) {
    const out: TeamLinesLeagueOutcome = { league: league.label, season: null, status: "partial", daysScanned: 0, gamesWritten: 0, finalsWritten: 0, finalsWithoutLine: 0, skippedDone: 0, prunedNonTeam: 0 };
    outcomes.push(out);
    try {
      const win = await fetchSeasonWindow(league, limited);
      if (!win) {
        out.status = "no_season";
        continue;
      }
      out.season = win.year;
      const today = etDay(now);
      const through = win.lastDay < today ? win.lastDay : today;
      if (win.firstDay > through) {
        out.status = "complete"; // the regular season hasn't started
        continue;
      }
      // The league's real teams (~32 ids). Empty before the teams step has ever run: then nothing is filtered.
      const teamRows = await prisma.team.findMany({ where: { sportKey: league.sportKey }, select: { espnId: true } });
      const teamIds = teamRows.length > 0 ? new Set(teamRows.map((t) => t.espnId)) : undefined;
      if (teamIds) {
        // Rows stored before this filter existed: found by team ids, deleted by row id.
        const known = [...teamIds];
        const stray = await prisma.teamGameLine.findMany({
          where: { sportKey: league.sportKey, season: win.year, OR: [{ homeEspnId: { notIn: known } }, { awayEspnId: { notIn: known } }] },
          select: { id: true },
        });
        if (stray.length > 0) {
          await prisma.teamGameLine.deleteMany({ where: { id: { in: stray.map((r) => r.id) } } });
          out.prunedNonTeam = stray.length;
        }
      }
      const latest = await prisma.teamGameLine.aggregate({
        where: { sportKey: league.sportKey, season: win.year, status: "final" },
        _max: { gameDate: true },
      });
      const resumeFrom = latest._max.gameDate ? addDays(etDay(latest._max.gameDate), -RESUME_OVERLAP_DAYS) : win.firstDay;
      let day = resumeFrom > win.firstDay ? resumeFrom : win.firstDay;
      out.fromDay = day;
      for (; day <= through; day = addDays(day, 1)) {
        if (Date.now() > opts.deadline) break;
        await ingestDay(league, win.year, day, limited, now, out, teamIds);
        out.daysScanned++;
        out.throughDay = day;
      }
      out.status = out.throughDay === through ? "complete" : "partial";
    } catch (err) {
      out.status = "failed";
      out.error = (err instanceof Error ? err.message : String(err)).slice(0, 200);
    }
  }
  return outcomes;
}

async function ingestDay(league: ProTeamLeague, season: number, day: string, limited: Limiter, now: Date, out: TeamLinesLeagueOutcome, teamIds?: ReadonlySet<string>) {
  const ids = league.college ? await listCollegeEventIds(league, day, limited, teamIds) : await listEventIds(league, day, limited);
  if (ids.length === 0) return;
  const stored = await prisma.teamGameLine.findMany({
    where: { sportKey: league.sportKey, espnEventId: { in: ids } },
    select: { espnEventId: true, status: true, gameDate: true, closeSpreadHome: true, closeTotal: true, closeMlHome: true },
  });
  const done = new Set(stored.filter((s) => isDone(s, now)).map((s) => s.espnEventId));
  const todo = ids.filter((id) => !done.has(id));
  out.skippedDone += ids.length - todo.length;
  const fetched = await Promise.all(todo.map((id) => fetchGame(league, season, id, limited, now, teamIds)));
  for (const f of fetched) {
    if (f.kind !== "row") continue;
    const { sportKey, espnEventId, ...rest } = f.row;
    await prisma.teamGameLine.upsert({
      where: { sportKey_espnEventId: { sportKey, espnEventId } },
      create: f.row,
      update: rest,
      select: { id: true },
    });
    out.gamesWritten++;
    if (f.row.status === "final") {
      out.finalsWritten++;
      if (!hasLine(f.row)) out.finalsWithoutLine++;
    }
  }
}
