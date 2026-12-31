import type { OddsGame } from "@/server/data/odds";

// The Live tab's results meter: how today's finished games on the board went against the line the
// board showed for them. Pure, from the board's own odds (first book carrying each market, the same
// read the game tiles use, lib/grid-tile-odds.ts) and the final scores, so it costs no read.
//   - over / under: the final total against the game's total; landing on it is a push.
//   - favCovered / dogCovered: against the spread (puck line / run line in the NHL / MLB). The
//     favorite is the side laying points; a pick'em (0) or a game with no spread counts for neither.
//   - dogWon: the underdog won outright (favorite by the spread, else by the moneyline).
//   - pushes: totals pushes plus spread pushes.
// A game with no total counts for neither over nor under. `games` counts every finished game.
export type ResultsMeter = {
  games: number;
  over: number;
  under: number;
  favCovered: number;
  dogCovered: number;
  dogWon: number;
  pushes: number;
};

export type MeterGame = { game: OddsGame; homeScore: number; awayScore: number };

type Lines = { spreadHome: number | null; total: number | null; mlHome: number | null; mlAway: number | null };

function firstMarket(game: OddsGame, key: string) {
  for (const b of game.bookmakers ?? []) {
    const m = b?.markets?.find((x) => x.key === key);
    if (m) return m;
  }
  return undefined;
}

export function meterLines(game: OddsGame): Lines {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const spreads = firstMarket(game, "spreads");
  const home = num(spreads?.outcomes.find((o) => o.name === game.homeTeam)?.point);
  const away = num(spreads?.outcomes.find((o) => o.name === game.awayTeam)?.point);
  const h2h = firstMarket(game, "h2h");
  return {
    spreadHome: home ?? (away !== null ? -away : null),
    total: num(firstMarket(game, "totals")?.outcomes.find((o) => o.name === "Over")?.point),
    mlHome: num(h2h?.outcomes.find((o) => o.name === game.homeTeam)?.price),
    mlAway: num(h2h?.outcomes.find((o) => o.name === game.awayTeam)?.price),
  };
}

// "home" / "away" / null (no favorite: a pick'em with even or missing moneylines).
function favoriteSide(l: Lines): "home" | "away" | null {
  if (l.spreadHome !== null && l.spreadHome !== 0) return l.spreadHome < 0 ? "home" : "away";
  if (l.mlHome !== null && l.mlAway !== null && l.mlHome !== l.mlAway) return l.mlHome < l.mlAway ? "home" : "away";
  return null;
}

export function resultsMeter(games: MeterGame[]): ResultsMeter {
  const m: ResultsMeter = { games: 0, over: 0, under: 0, favCovered: 0, dogCovered: 0, dogWon: 0, pushes: 0 };
  for (const { game, homeScore, awayScore } of games) {
    if (!Number.isFinite(homeScore) || !Number.isFinite(awayScore)) continue;
    m.games++;
    const l = meterLines(game);
    if (l.total !== null) {
      const sum = homeScore + awayScore;
      if (sum > l.total) m.over++;
      else if (sum < l.total) m.under++;
      else m.pushes++;
    }
    const margin = homeScore - awayScore;
    if (l.spreadHome !== null && l.spreadHome !== 0) {
      const ats = margin + l.spreadHome;
      if (ats === 0) m.pushes++;
      else if (ats > 0 === l.spreadHome < 0) m.favCovered++;
      else m.dogCovered++;
    }
    const fav = favoriteSide(l);
    if (fav && margin !== 0 && (margin > 0 ? "home" : "away") !== fav) m.dogWon++;
  }
  return m;
}
