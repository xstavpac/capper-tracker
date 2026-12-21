// Built-in logo lookup for the five pro leagues, by team name. The score feed
// only covers yesterday..tomorrow, so a game further out has no `team.logo` to
// show; this answers for it (see scoreLogos in lib/team-logo.ts, where a feed
// logo still wins). College is not covered.
//
// Names and abbreviations are ESPN's own team lists (the same read as
// server/data/__fixtures__/espn-pro-teams.ts, 2026-12-03). The URL is the one
// the score feed and the teams table already use. No network or DB read.

import { normalizeTeamName } from "@/lib/team-name-match";

type League = { path: string; teams: Record<string, string> };

// sportKey -> ESPN logo folder + team name -> ESPN abbreviation. Matched on the
// whole name (never a bare nickname: "Rangers", "Kings" and "Panthers" repeat).
const LEAGUES: Record<string, League> = {
  americanfootball_nfl: {
    path: "nfl",
    teams: {
      "Arizona Cardinals": "ari",
      "Atlanta Falcons": "atl",
      "Baltimore Ravens": "bal",
      "Buffalo Bills": "buf",
      "Carolina Panthers": "car",
      "Chicago Bears": "chi",
      "Cincinnati Bengals": "cin",
      "Cleveland Browns": "cle",
      "Dallas Cowboys": "dal",
      "Denver Broncos": "den",
      "Detroit Lions": "det",
      "Green Bay Packers": "gb",
      "Houston Texans": "hou",
      "Indianapolis Colts": "ind",
      "Jacksonville Jaguars": "jax",
      "Kansas City Chiefs": "kc",
      "Las Vegas Raiders": "lv",
      "Los Angeles Chargers": "lac",
      "Los Angeles Rams": "lar",
      "Miami Dolphins": "mia",
      "Minnesota Vikings": "min",
      "New England Patriots": "ne",
      "New Orleans Saints": "no",
      "New York Giants": "nyg",
      "New York Jets": "nyj",
      "Philadelphia Eagles": "phi",
      "Pittsburgh Steelers": "pit",
      "San Francisco 49ers": "sf",
      "Seattle Seahawks": "sea",
      "Tampa Bay Buccaneers": "tb",
      "Tennessee Titans": "ten",
      "Washington Commanders": "wsh",
    },
  },
  basketball_nba: {
    path: "nba",
    teams: {
      "Atlanta Hawks": "atl",
      "Boston Celtics": "bos",
      "Brooklyn Nets": "bkn",
      "Charlotte Hornets": "cha",
      "Chicago Bulls": "chi",
      "Cleveland Cavaliers": "cle",
      "Dallas Mavericks": "dal",
      "Denver Nuggets": "den",
      "Detroit Pistons": "det",
      "Golden State Warriors": "gs",
      "Houston Rockets": "hou",
      "Indiana Pacers": "ind",
      "LA Clippers": "lac",
      "Los Angeles Clippers": "lac", // the odds feed's spelling
      "Los Angeles Lakers": "lal",
      "Memphis Grizzlies": "mem",
      "Miami Heat": "mia",
      "Milwaukee Bucks": "mil",
      "Minnesota Timberwolves": "min",
      "New Orleans Pelicans": "no",
      "New York Knicks": "ny",
      "Oklahoma City Thunder": "okc",
      "Orlando Magic": "orl",
      "Philadelphia 76ers": "phi",
      "Phoenix Suns": "phx",
      "Portland Trail Blazers": "por",
      "Sacramento Kings": "sac",
      "San Antonio Spurs": "sa",
      "Toronto Raptors": "tor",
      "Utah Jazz": "utah",
      "Washington Wizards": "wsh",
    },
  },
  icehockey_nhl: {
    path: "nhl",
    teams: {
      "Anaheim Ducks": "ana",
      "Boston Bruins": "bos",
      "Buffalo Sabres": "buf",
      "Calgary Flames": "cgy",
      "Carolina Hurricanes": "car",
      "Chicago Blackhawks": "chi",
      "Colorado Avalanche": "col",
      "Columbus Blue Jackets": "cbj",
      "Dallas Stars": "dal",
      "Detroit Red Wings": "det",
      "Edmonton Oilers": "edm",
      "Florida Panthers": "fla",
      "Los Angeles Kings": "la",
      "Minnesota Wild": "min",
      "Montreal Canadiens": "mtl",
      "Nashville Predators": "nsh",
      "New Jersey Devils": "nj",
      "New York Islanders": "nyi",
      "New York Rangers": "nyr",
      "Ottawa Senators": "ott",
      "Philadelphia Flyers": "phi",
      "Pittsburgh Penguins": "pit",
      "San Jose Sharks": "sj",
      "Seattle Kraken": "sea",
      "St. Louis Blues": "stl",
      "Tampa Bay Lightning": "tb",
      "Toronto Maple Leafs": "tor",
      "Utah Mammoth": "uta",
      "Utah Hockey Club": "uta", // former name
      "Vancouver Canucks": "van",
      "Vegas Golden Knights": "vgk",
      "Washington Capitals": "wsh",
      "Winnipeg Jets": "wpg",
    },
  },
  baseball_mlb: {
    path: "mlb",
    teams: {
      "Arizona Diamondbacks": "ari",
      Athletics: "ath",
      "Oakland Athletics": "ath", // former name
      "Atlanta Braves": "atl",
      "Baltimore Orioles": "bal",
      "Boston Red Sox": "bos",
      "Chicago Cubs": "chc",
      "Chicago White Sox": "chw",
      "Cincinnati Reds": "cin",
      "Cleveland Guardians": "cle",
      "Colorado Rockies": "col",
      "Detroit Tigers": "det",
      "Houston Astros": "hou",
      "Kansas City Royals": "kc",
      "Los Angeles Angels": "laa",
      "Los Angeles Dodgers": "lad",
      "Miami Marlins": "mia",
      "Milwaukee Brewers": "mil",
      "Minnesota Twins": "min",
      "New York Mets": "nym",
      "New York Yankees": "nyy",
      "Philadelphia Phillies": "phi",
      "Pittsburgh Pirates": "pit",
      "San Diego Padres": "sd",
      "San Francisco Giants": "sf",
      "Seattle Mariners": "sea",
      "St. Louis Cardinals": "stl",
      "Tampa Bay Rays": "tb",
      "Texas Rangers": "tex",
      "Toronto Blue Jays": "tor",
      "Washington Nationals": "wsh",
    },
  },
  basketball_wnba: {
    path: "wnba",
    teams: {
      "Atlanta Dream": "atl",
      "Chicago Sky": "chi",
      "Connecticut Sun": "con",
      "Dallas Wings": "dal",
      "Golden State Valkyries": "gs",
      "Indiana Fever": "ind",
      "Las Vegas Aces": "lv",
      "Los Angeles Sparks": "la",
      "Minnesota Lynx": "min",
      "New York Liberty": "ny",
      "Phoenix Mercury": "phx",
      "Portland Fire": "por",
      "Seattle Storm": "sea",
      "Toronto Tempo": "tor",
      "Washington Mystics": "wsh",
    },
  },
};

// "<sportKey>|<normalized name>" -> logo URL.
const BY_NAME = new Map<string, string>(
  Object.entries(LEAGUES).flatMap(([sportKey, { path, teams }]) =>
    Object.entries(teams).map(([name, abbr]): [string, string] => [
      sportKey + "|" + normalizeTeamName(name),
      `https://a.espncdn.com/i/teamlogos/${path}/500/${abbr}.png`,
    ])
  )
);

export function proTeamLogoUrl(sportKey: string, teamName: string): string | null {
  return BY_NAME.get(sportKey + "|" + normalizeTeamName(teamName)) ?? null;
}

// "<sportKey>|<normalized name>" -> ESPN's abbreviation, upper-cased ("KC", "NYY"): the text of a logo's
// fallback circle (Parlay Generator leg tiles, lib/parlay/leg-logos.ts). Same list, same matching.
const ABBR_BY_NAME = new Map<string, string>(
  Object.entries(LEAGUES).flatMap(([sportKey, { teams }]) =>
    Object.entries(teams).map(([name, abbr]): [string, string] => [sportKey + "|" + normalizeTeamName(name), abbr.toUpperCase()])
  )
);

export function proTeamAbbreviation(sportKey: string, teamName: string): string | null {
  return ABBR_BY_NAME.get(sportKey + "|" + normalizeTeamName(teamName)) ?? null;
}
