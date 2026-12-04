// Every distinct homeTeam / awayTeam in production for the five pro leagues, read 2026-12-03 (read-only SQL):
// picks created in the last 180 days, keyed by the sport label (sports.name), and game_results created in the
// last 400 days, keyed by sportKey. Spelled exactly as stored (case, punctuation, the trailing space in
// "WHITE SOX " included). team-seed-acceptance-test.ts resolves every one against the seeded teams.
export const TEAM_NAMES_IN_USE: Record<string, string[]> = {
  americanfootball_nfl: [
    "Arizona Cardinals", "Atlanta Falcons", "Baltimore Ravens", "Buffalo Bills", "Carolina Panthers", "Chicago Bears",
    "Cincinnati Bengals", "Cleveland Browns", "Dallas Cowboys", "Denver Broncos", "Detroit Lions", "Green Bay Packers",
    "Houston Texans", "Indianapolis Colts", "Jacksonville Jaguars", "Kansas City Chiefs", "Las Vegas Raiders",
    "Los Angeles Chargers", "Los Angeles Rams", "Miami Dolphins", "Minnesota Vikings", "New England Patriots",
    "New Orleans Saints", "New York Giants", "New York Jets", "Philadelphia Eagles", "Pittsburgh Steelers",
    "San Francisco 49ers", "Seattle Seahawks", "Tampa Bay Buccaneers", "Tennessee Titans", "Washington Commanders",
  ],
  baseball_mlb: [
    "ANGELS", "Arizona Diamondbacks", "ASTROS", "Athletics", "ATHLETICS", "Atlanta Braves", "Baltimore Orioles", "Blue Jays",
    "BLUE JAYS", "Boston Red Sox", "BRAVES", "BREWERS", "CARDINALS", "Chicago Cubs", "Chicago White Sox", "Cincinnati Reds",
    "Cleveland Guardians", "Colorado Rockies", "CUBS", "Detroit Tigers", "DIAMONDBACKS", "DODGERS", "Giants", "GIANTS",
    "GUARDIANS", "Houston Astros", "Kansas City Royals", "Los Angeles Angels", "Los Angeles Dodgers", "MARINERS", "MARLINS",
    "METS", "Miami Marlins", "Milwaukee Brewers", "Minnesota Twins", "NATIONALS", "New York Mets", "New York Yankees",
    "ORIOLES", "PADRES", "Philadelphia Phillies", "PHILLIES", "PIRATES", "Pittsburgh Pirates", "RANGERS", "RAYS", "RED SOX",
    "REDS", "ROCKIES", "ROYALS", "San Diego Padres", "San Francisco Giants", "Seattle Mariners", "St. Louis Cardinals",
    "Tampa Bay Rays", "Texas Rangers", "TIGER", "TIGERS", "Toronto Blue Jays", "TWINS", "Washington Nationals", "WHITE SOX ",
    "YANKEES",
  ],
  basketball_nba: [
    "Atlanta Hawks", "Boston Celtics", "Brooklyn Nets", "Charlotte Hornets", "Chicago Bulls", "Cleveland Cavaliers",
    "Dallas Mavericks", "Denver Nuggets", "Detroit Pistons", "Golden State Warriors", "Houston Rockets", "Indiana Pacers",
    "LA Clippers", "London Lions", "Los Angeles Lakers", "Memphis Grizzlies", "Miami Heat", "Milwaukee Bucks",
    "Minnesota Timberwolves", "New Orleans Pelicans", "New York Knicks", "Oklahoma City Thunder", "Orlando Magic",
    "Philadelphia 76ers", "Phoenix Suns", "Portland Trail Blazers", "Sacramento Kings", "San Antonio Spurs", "Toronto Raptors",
    "Utah Jazz", "Washington Wizards",
  ],
  basketball_wnba: [
    "Atlanta Dream", "Chicago Sky", "Connecticut Sun", "Dallas Wings", "Golden State Valkyries", "Indiana Fever",
    "Las Vegas Aces", "Los Angeles Sparks", "Minnesota Lynx", "New York Liberty", "Phoenix Mercury", "Portland Fire",
    "Seattle Storm", "Toronto Tempo", "Washington Mystics",
  ],
  icehockey_nhl: [
    "Anaheim Ducks", "Boston Bruins", "Buffalo Sabres", "Calgary Flames", "Carolina Hurricanes", "Chicago Blackhawks",
    "Colorado Avalanche", "Columbus Blue Jackets", "Dallas Stars", "Detroit Red Wings", "Edmonton Oilers", "Florida Panthers",
    "Los Angeles Kings", "Minnesota Wild", "Montreal Canadiens", "Nashville Predators", "New Jersey Devils",
    "New York Islanders", "New York Rangers", "Ottawa Senators", "Philadelphia Flyers", "Pittsburgh Penguins",
    "San Jose Sharks", "Seattle Kraken", "St. Louis Blues", "Tampa Bay Lightning", "Toronto Maple Leafs", "Utah Mammoth",
    "Vancouver Canucks", "Vegas Golden Knights", "Washington Capitals", "Winnipeg Jets",
  ],
  MLB: [
    "-", "Arizona Diamondbacks", "Athletics", "Atlanta Braves", "Baltimore Orioles", "Boston Red Sox", "Cardinals moneyline",
    "Chicago Cubs", "Chicago White Sox", "Cincinnati Reds", "Cleveland Guardians", "Colorado Rockies", "Detroit Tigers",
    "Houston Astros", "Kansas City Royals", "Los Angeles Angels", "Los Angeles Dodgers", "Miami Marlins", "Milwaukee Brewers",
    "Minnesota Twins", "New York Mets", "New York Yankees", "NRFI", "Over 7.5", "Over 8.5", "Over 9.5", "Philadelphia Phillies",
    "Pittsburgh Pirates", "San Diego Padres", "San Francisco Giants", "Seattle Mariners", "St. Louis Cardinals", "Tampa Bay Rays",
    "Texas Rangers", "Toronto Blue Jays", "Under 35", "Under 7", "Under 7.5", "Washington Nationals",
  ],
  NBA: [
    "-", "2-leg MLP", "3-leg MLP", "Atlanta Hawks", "Boston Celtics", "Brooklyn Nets", "Charlotte Hornets", "Chicago Bulls",
    "Cleveland Cavaliers", "Dallas Mavericks", "Denver Nuggets", "Detroit Pistons", "Golden State Warriors", "Houston Rockets",
    "Indiana Pacers", "LA Clippers", "Los Angeles Lakers", "Memphis Grizzlies", "Miami Heat", "Milwaukee Bucks",
    "Minnesota Timberwolves", "New Orleans Pelicans", "New York Knicks", "Oklahoma City Thunder", "Orlando Magic",
    "Philadelphia 76ers", "Phoenix Suns", "Portland Trail Blazers", "Sacramento Kings", "San Antonio Spurs", "Toronto Raptors",
    "Utah Jazz", "Washington Wizards",
  ],
  NFL: [
    "-", "2-leg MLP", "Arizona Cardinals", "Arizona Cardinals -1.5", "Arizona Cardinals Moneyline", "Arizona Cardinals Under 9",
    "Atlanta Falcons", "Baltimore Ravens", "Buffalo Bills", "Cardinals vs. Raiders Over 40.5", "Carolina Panthers", "Chicago Bears",
    "Cincinnati Bengals", "Cleveland Browns", "Dallas Cowboys", "Denver Broncos", "Detroit Lions", "Detroit Lions +7",
    "Green Bay Packers", "Houston Texans", "Indianapolis Colts", "Indianapolis Colts -2.5", "Jacksonville Jaguars",
    "Kansas City Chiefs", "Las Vegas Raiders", "Los Angeles Chargers", "Los Angeles Rams", "Miami Dolphins", "Minnesota Vikings",
    "New England Patriots", "New Orleans Saints", "New York Giants", "New York Jets", "NFLAway0", "NFLAway1", "NFLAway2",
    "NFLAway3", "NFLAway4", "NFLAway5", "NFLHome0", "NFLHome1", "NFLHome2", "NFLHome3", "NFLHome4", "NFLHome5", "Panthers ML",
    "Philadelphia Eagles", "Pittsburgh Steelers", "San Francisco 49ers", "Seattle Seahawks", "Tampa Bay Buccaneers",
    "Tennessee Titans", "Washington Commanders",
  ],
  NHL: [
    "-", "Anaheim Ducks", "Boston Bruins", "Buffalo Sabres", "Calgary Flames", "Carolina Hurricanes", "Chicago Blackhawks",
    "Colorado Avalanche", "Columbus Blue Jackets", "Dallas Stars", "Detroit Red Wings", "Edmonton Oilers", "Florida Panthers",
    "Lightning Locks", "Los Angeles Kings", "Minnesota Wild", "Montreal Canadiens", "Nashville Predators", "New Jersey Devils",
    "New York Islanders", "New York Rangers", "Ottawa Senators", "Philadelphia Flyers", "Pittsburgh Penguins", "San Jose Sharks",
    "Seattle Kraken", "St. Louis Blues", "Tampa Bay Lightning", "Toronto Maple Leafs", "Utah Mammoth", "Vancouver Canucks",
    "Vegas Golden Knights", "Washington Capitals", "Winnipeg Jets",
  ],
  WNBA: [
    "-", "Atlanta Dream", "Chicago Sky", "Connecticut Sun", "Dallas Wings", "Golden State Valkyries", "Indiana Fever",
    "Las Vegas Aces", "Las Vegas Aces +1.5", "Las Vegas Aces ML", "Las Vegas Aces vs Indiana Fever Under 195.5",
    "Los Angeles Sparks", "Minnesota Lynx", "New York Liberty", "Phoenix Mercury", "Portland Fire", "Seattle Storm", "TCC Fever",
    "Toronto Tempo", "Washington Mystics",
  ],
};

// The names above that are NOT a team and must stay unresolved: placeholders ("-"), whole bet texts stored in
// a team column ("Arizona Cardinals -1.5", "NRFI", "Over 7.5"), seeded test rows ("NFLHome0"), parlay labels
// ("2-leg MLP"), an exhibition opponent ("London Lions"), a capper name ("Lightning Locks", "TCC Fever"), and
// one typo ("TIGER"). Resolving these to a team would be a guess.
export const EXPECTED_UNRESOLVED: Record<string, string[]> = {
  baseball_mlb: ["TIGER"],
  basketball_nba: ["London Lions"],
  MLB: ["-", "Cardinals moneyline", "NRFI", "Over 7.5", "Over 8.5", "Over 9.5", "Under 35", "Under 7", "Under 7.5"],
  NBA: ["-", "2-leg MLP", "3-leg MLP"],
  NFL: [
    "-", "2-leg MLP", "Arizona Cardinals -1.5", "Arizona Cardinals Moneyline", "Arizona Cardinals Under 9",
    "Cardinals vs. Raiders Over 40.5", "Detroit Lions +7", "Indianapolis Colts -2.5", "NFLAway0", "NFLAway1", "NFLAway2",
    "NFLAway3", "NFLAway4", "NFLAway5", "NFLHome0", "NFLHome1", "NFLHome2", "NFLHome3", "NFLHome4", "NFLHome5", "Panthers ML",
  ],
  NHL: ["-", "Lightning Locks"],
  WNBA: ["-", "Las Vegas Aces +1.5", "Las Vegas Aces ML", "Las Vegas Aces vs Indiana Fever Under 195.5", "TCC Fever"],
};
