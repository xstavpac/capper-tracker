// A team's betting records from its finished games' closing lines - the math behind team_profile_snapshots'
// ats* / ou* / ml* columns. Pure (no DB, no network); team-profiles.ts feeds it team_game_lines rows.
//
// Every line is stored from the HOME team's perspective (closeSpreadHome -1.5 = home lays 1.5). For the team
// being profiled:
//   spread   teamSpread = home ? closeSpreadHome : -closeSpreadHome; teamMargin = teamScore - oppScore.
//            cover (W) when teamMargin + teamSpread > 0, L when < 0, push (P) when exactly 0 - a push is an
//            exact landing on the number. Same rule for the NHL puck line and the MLB run line.
//   total    homeScore + awayScore vs closeTotal: O when above, U when below, P when exactly on it.
//   moneyline  this team is the favourite when its closing price is shorter than the opponent's
//            (team ML < opp ML: -150 vs +130, or -115 vs -105); an even pair (pick'em) counts as neither.
//            W/L is the straight-up result; a tied game (NFL) counts in neither column.
// A game without the number in question (no spread, no total, no ML) is left out of that record only.
// Last 10 = the team's 10 most recent finished games by date, whatever lines they have.
// ESPN's spreadWinner / moneylineWinner flags are never used (they are always false).

export type LineGame = {
  espnEventId?: string; // read by the profiles step's NHL overtime check
  gameDate: Date;
  homeEspnId: string;
  awayEspnId: string;
  homeScore: number;
  awayScore: number;
  closeSpreadHome: number | null;
  closeTotal: number | null;
  closeMlHome: number | null;
  closeMlAway: number | null;
};

export type WLP = { w: number; l: number; p: number };
export type OUP = { o: number; u: number; p: number };

export type TeamBettingRecords = {
  ats: { all: WLP; home: WLP; away: WLP; last10: WLP };
  ou: { all: OUP; home: OUP; away: OUP; last10: OUP };
  ml: { fav: { w: number; l: number }; dog: { w: number; l: number } };
};

export type CoverResult = "W" | "L" | "P";
export type TotalResult = "O" | "U" | "P";

// Compared in hundredths so a float line (-1.5, 220.5) can never miss an exact landing by rounding error.
const cents = (x: number) => Math.round(x * 100);

export function coverResult(teamMargin: number, teamSpread: number): CoverResult {
  const d = cents(teamMargin) + cents(teamSpread);
  return d > 0 ? "W" : d < 0 ? "L" : "P";
}

export function totalResult(combinedScore: number, total: number): TotalResult {
  const d = cents(combinedScore) - cents(total);
  return d > 0 ? "O" : d < 0 ? "U" : "P";
}

// This team's view of one game: null when the team didn't play in it.
export function teamView(espnId: string, g: LineGame) {
  const home = g.homeEspnId === espnId;
  if (!home && g.awayEspnId !== espnId) return null;
  const teamScore = home ? g.homeScore : g.awayScore;
  const oppScore = home ? g.awayScore : g.homeScore;
  return {
    home,
    margin: teamScore - oppScore,
    spread: g.closeSpreadHome === null ? null : home ? g.closeSpreadHome : -g.closeSpreadHome,
    ml: home ? g.closeMlHome : g.closeMlAway,
    oppMl: home ? g.closeMlAway : g.closeMlHome,
  };
}

const wlp = (): WLP => ({ w: 0, l: 0, p: 0 });
const oup = (): OUP => ({ o: 0, u: 0, p: 0 });
const addCover = (r: WLP, c: CoverResult) => (c === "W" ? r.w++ : c === "L" ? r.l++ : r.p++);
const addTotal = (r: OUP, t: TotalResult) => (t === "O" ? r.o++ : t === "U" ? r.u++ : r.p++);

// `games` may include other teams' games and be in any order; only this team's finished games count.
export function computeTeamBettingRecords(espnId: string, games: readonly LineGame[]): TeamBettingRecords {
  const out: TeamBettingRecords = {
    ats: { all: wlp(), home: wlp(), away: wlp(), last10: wlp() },
    ou: { all: oup(), home: oup(), away: oup(), last10: oup() },
    ml: { fav: { w: 0, l: 0 }, dog: { w: 0, l: 0 } },
  };
  const mine = games
    .map((g) => ({ g, v: teamView(espnId, g) }))
    .filter((x): x is { g: LineGame; v: NonNullable<ReturnType<typeof teamView>> } => x.v !== null)
    .sort((a, b) => b.g.gameDate.getTime() - a.g.gameDate.getTime());
  mine.forEach(({ g, v }, i) => {
    const last10 = i < 10;
    if (v.spread !== null) {
      const c = coverResult(v.margin, v.spread);
      addCover(out.ats.all, c);
      addCover(v.home ? out.ats.home : out.ats.away, c);
      if (last10) addCover(out.ats.last10, c);
    }
    if (g.closeTotal !== null) {
      const t = totalResult(g.homeScore + g.awayScore, g.closeTotal);
      addTotal(out.ou.all, t);
      addTotal(v.home ? out.ou.home : out.ou.away, t);
      if (last10) addTotal(out.ou.last10, t);
    }
    if (v.ml !== null && v.oppMl !== null && v.ml !== v.oppMl && v.margin !== 0) {
      const bucket = v.ml < v.oppMl ? out.ml.fav : out.ml.dog;
      if (v.margin > 0) bucket.w++;
      else bucket.l++;
    }
  });
  return out;
}

// The team's last 10 finished games as one letter each, OLDEST first: W win, L loss, T tie (NFL), O a loss in
// overtime or a shootout (NHL only - `isOvertimeLoss` is asked about a loss by one goal, the only kind an OT/SO
// loss can be). "" with no games.
export function lastTenResults(espnId: string, games: readonly LineGame[], isOvertimeLoss?: (g: LineGame) => boolean): string {
  return games
    .map((g) => ({ g, v: teamView(espnId, g) }))
    .filter((x): x is { g: LineGame; v: NonNullable<ReturnType<typeof teamView>> } => x.v !== null)
    .sort((a, b) => b.g.gameDate.getTime() - a.g.gameDate.getTime())
    .slice(0, 10)
    .reverse()
    .map(({ g, v }) => (v.margin > 0 ? "W" : v.margin === 0 ? "T" : v.margin === -1 && isOvertimeLoss?.(g) ? "O" : "L"))
    .join("");
}

// The team's last-10 games that need an overtime check (NHL): its one-goal losses.
export function lastTenOneGoalLosses(espnId: string, games: readonly LineGame[]): LineGame[] {
  return games
    .map((g) => ({ g, v: teamView(espnId, g) }))
    .filter((x) => x.v !== null)
    .sort((a, b) => b.g.gameDate.getTime() - a.g.gameDate.getTime())
    .slice(0, 10)
    .filter((x) => x.v!.margin === -1)
    .map((x) => x.g);
}

// Straight-up W-L(-T) of the team's last 10 finished games - only for a league whose ESPN record has no
// last-ten split (the NFL). Ties are shown only when there is one.
export function lastTenStraightUp(espnId: string, games: readonly LineGame[]): string {
  const views = games
    .map((g) => ({ g, v: teamView(espnId, g) }))
    .filter((x) => x.v !== null)
    .sort((a, b) => b.g.gameDate.getTime() - a.g.gameDate.getTime())
    .slice(0, 10);
  const w = views.filter((x) => x.v!.margin > 0).length;
  const l = views.filter((x) => x.v!.margin < 0).length;
  const t = views.length - w - l;
  return t > 0 ? `${w}-${l}-${t}` : `${w}-${l}`;
}

// Straight-up W-L(-T) of the team's finished home (home = true) or away games - only where ESPN's record has no
// home / road split (some college records). "0-0" with no games.
export function homeAwayStraightUp(espnId: string, games: readonly LineGame[], home: boolean): string {
  const views = games.map((g) => teamView(espnId, g)).filter((v): v is NonNullable<ReturnType<typeof teamView>> => v !== null && v.home === home);
  const w = views.filter((v) => v.margin > 0).length;
  const l = views.filter((v) => v.margin < 0).length;
  const t = views.length - w - l;
  return t > 0 ? `${w}-${l}-${t}` : `${w}-${l}`;
}
