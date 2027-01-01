// Men's Division I basketball schools for catalog import, built from the
// generated ESPN list (scripts/generate-college-teams.mjs). Pure and static: no
// network, no DB, nothing read at parse time.
//
// A school falls in one of two groups, by ESPN team id:
//   - football: null - basketball-only ("Gonzaga -5"). The line is NCAAB.
//   - football: "FBS" | "FCS" - shared with NCAAF ("Duke -4.5", "Grambling ML").
//     Which league it means is the disambiguation hierarchy's question, see
//     promoteSharedCollegePick in parse-catalog.ts.
// FCS schools count as shared even though NCAAF_SCHOOLS doesn't list them:
// they play on the NCAAF feed (feed-teams.ts), so a September "Grambling +14" is
// football and must keep resolving that way.
//
// Same rule as NCAAF_SCHOOLS: keyed by SCHOOL, never by bare mascot. Twenty
// schools are the Wildcats, and "Bulls" / "Kings" / "Hawks" already read as pro
// teams.
import { NCAAB_D1_TEAMS, type GeneratedCollegeTeam } from "@/lib/generated/college-teams.generated";
import type { FeedTeam } from "@/lib/feed-teams";

// Shorthand a capper types for one school, keyed by ESPN `location`. Only spellings
// keyRegex doesn't already cover: "State" also reads "St" / "St.", a trailing
// period and an apostrophe are optional, and ESPN's own short form is always a key.
// Anything naming more than one school belongs in NCAAB_ALIAS_CONFLICTS instead.
const NCAAB_ALIASES: Record<string, string[]> = {
  // Basketball-only
  "American University": ["american u"],
  "Boston University": ["boston univ"],
  "Cal State Bakersfield": ["csub"],
  "Cal State Fullerton": ["csuf", "cs fullerton"],
  "Cal State Northridge": ["csun", "northridge", "cs northridge"],
  "California Baptist": ["cal baptist", "cbu"],
  Charleston: ["college of charleston", "cofc"],
  "Detroit Mercy": ["udm"],
  "George Mason": ["gmu"],
  "George Washington": ["gw", "gwu", "g. washington"],
  Gonzaga: ["zags"],
  // ESPN calls the mascot "Lopes"; the full "Antelopes" is how the Telegram bot's model writes it.
  "Grand Canyon": ["gcu", "grand canyon antelopes"],
  // "Wisconsin-Green Bay" otherwise reads as two teams, Wisconsin and Green Bay.
  "Green Bay": ["uw green bay", "uwgb", "wisconsin green bay"],
  "IU Indianapolis": ["iupui", "iu indianapolis"],
  "Kansas City": ["umkc"],
  "La Salle": ["lasalle"],
  "Le Moyne": ["lemoyne"],
  "Little Rock": ["ualr", "arkansas little rock"],
  "Long Beach State": ["lbsu", "long beach"],
  "Long Island University": ["liu"],
  "Loyola Chicago": ["loyola il", "loyola (il)", "loyola-chicago"],
  "Loyola Maryland": ["loyola (md)"],
  "Loyola Marymount": ["loyola-marymount"],
  "LSU New Orleans": ["new orleans", "uno"],
  "Maryland Eastern Shore": ["umes"],
  Milwaukee: ["uw milwaukee", "uwm"],
  "Mount St. Mary's": ["mt st mary's", "mt. st. mary's", "mount saint mary's"],
  "North Florida": ["unf"],
  "Northern Kentucky": ["nku"],
  Omaha: ["nebraska omaha"],
  "Oral Roberts": ["oru"],
  "Purdue Fort Wayne": ["pfw", "ipfw"],
  "Saint Joseph's": ["st. joseph's", "st joe's", "saint joe's", "st. joes"],
  "Saint Louis": ["st. louis", "st louis", "slu"],
  "Saint Mary's": ["st. mary's", "st mary's", "smc"],
  "Saint Peter's": ["st. peter's", "st peter's"],
  // "Seattle Redhawks" is how the Telegram bot's model writes it. Bare "Seattle" stays the pro teams' city.
  "Seattle U": ["seattle university", "seattle redhawks"],
  "South Carolina Upstate": ["usc upstate"],
  "Southern Indiana": ["usi"],
  "St. Bonaventure": ["saint bonaventure", "bonnies"],
  "St. John's": ["saint john's"],
  "Texas A&M-Corpus Christi": ["corpus christi", "a&m corpus christi", "tamucc"],
  "UC Irvine": ["uci"],
  "UC Riverside": ["ucr"],
  "UC San Diego": ["ucsd"],
  "UC Santa Barbara": ["ucsb"],
  UIC: ["illinois chicago"],
  "UMass Lowell": ["umass-lowell"],
  "UNC Asheville": ["unca"],
  "UNC Greensboro": ["uncg"],
  "UNC Wilmington": ["uncw"],
  // Not "uta": that is the Utah Jazz everywhere else in this app.
  "UT Arlington": [],
  "Utah Valley": ["uvu"],
  VCU: ["virginia commonwealth"],
  Vermont: ["uvm"],
  "Wichita State": ["wichita"],

  // FCS football, so shared with NCAAF
  "Arkansas-Pine Bluff": ["uapb", "arkansas pine bluff"],
  "Austin Peay": ["apsu"],
  "Central Arkansas": ["uca"],
  "Central Connecticut": ["ccsu"],
  "Eastern Illinois": ["eiu"],
  "Eastern Kentucky": ["eku"],
  "Eastern Washington": ["ewu"],
  // ESPN's mascot is "Runnin' Bulldogs"; the bot's model writes just "Bulldogs".
  "Gardner-Webb": ["gardner-webb bulldogs"],
  "Florida A&M": ["famu"],
  Georgetown: ["gtown", "g'town"],
  Grambling: ["grambling state"],
  "Incarnate Word": ["uiw"],
  McNeese: ["mcneese state"],
  "Mississippi Valley State": ["mvsu", "mississippi valley"],
  Nicholls: ["nicholls state"],
  "North Carolina A&T": ["ncat"],
  "North Carolina Central": ["nccu"],
  "Northern Arizona": ["nau"],
  "Northern Colorado": ["unco"],
  "Northern Iowa": ["uni"],
  "Prairie View A&M": ["pvamu"],
  "Rhode Island": ["uri"],
  "Robert Morris": ["rmu"],
  "SE Louisiana": ["southeastern louisiana", "sela"],
  // "SE Missouri State" otherwise reads as Missouri State.
  "Southeast Missouri State": ["semo", "se missouri state"],
  "Southern Illinois": ["siu"],
  "Southern Utah": ["suu"],
  "Stephen F. Austin": ["sfa"],
  "Tarleton State": ["tarleton"],
  "The Citadel": ["citadel"],
  UAlbany: ["albany"],
  "UT Martin": ["tennessee martin"],
  "UT Rio Grande Valley": ["utrgv", "rio grande valley"],
  Valparaiso: ["valpo"],
  Villanova: ["nova"],
  "William & Mary": ["william and mary", "w&m"],

  // FBS, spellings NCAAF_SCHOOLS doesn't carry
  UCF: ["central florida"],
  BYU: ["brigham young"],
  // The bot's model writes the Hurricanes as "Miami Florida", which otherwise reads as two schools, Miami and Florida.
  Miami: ["miami florida", "miami fl", "miami fla", "miami (fl)", "miami (fla)"],
  // The bot's model writes Ole Miss by its formal state name, "Mississippi Rebels". Bare "Mississippi" stays a question
  // (Ole Miss or Mississippi State); only the Rebels mascot settles it.
  "Ole Miss": ["mississippi rebels"],
  // The formal name of SMU, as the bot's model writes it ("Southern Methodist Mustangs").
  SMU: ["southern methodist"],
  UAB: ["alabama birmingham"],
  // ESPN's mascot is "Blue Hens"; the bot's model writes the full "Fightin' Blue Hens".
  Delaware: ["delaware fightin' blue hens"],
  // The formal name. Longer than "North Carolina", so it no longer reads as the Tar Heels plus a stray "State".
  "NC State": ["north carolina state", "n.c. state"],
  // "UNC Charlotte" is the old formal name; without it "UNC" reads as North Carolina and the line names two teams.
  Charlotte: ["unc charlotte"],
  "North Carolina": ["n. carolina", "n carolina"],
  // South Dakota State is the other SDSU. It writes out its name or "S Dakota St".
  "San Diego State": ["sdsu"],
  "South Carolina": ["s. carolina", "s carolina"],
  "West Virginia": ["west va"],
};

// Shorthand that honestly names more than one school, by ESPN `location`. Never
// guessed: the line becomes a question between these schools.
//
// An alias NCAAF_SCHOOLS already claims keeps that meaning for football
// (promoteSharedCollegePick): "USF" stays South Florida, and only a
// basketball-only school is added as a further candidate, which falls away on its
// own outside basketball season. Listing an FCS school there would prompt on
// September lines that resolve cleanly today, so those are not added.
//
// Deliberately absent, because the bare word keeps its existing meaning:
//   - "miami" is Hurricanes and the Miami pro teams. Miami (OH) needs its "(OH)".
//   - "usc" is Southern California, whose own key it is. "sdsu" is San Diego State.
//   - "carolina" reads as the pro teams, "north carolina" / "south carolina" as
//     those schools. "N. Carolina A&T" matches whole.
//   - "st. mary's" is Saint Mary's. "Mount St. Mary's" matches whole.
export const NCAAB_ALIAS_CONFLICTS: Record<string, string[]> = {
  loyola: ["Loyola Chicago", "Loyola Maryland", "Loyola Marymount"],
  usf: ["South Florida", "San Francisco"],
  csu: ["Colorado State", "Cleveland State", "Chicago State", "Charleston Southern"],
  msu: ["Michigan State", "Mississippi State", "Morgan State", "Murray State", "Morehead State", "Montana State", "Missouri State"],
  asu: ["Arizona State", "Arkansas State", "App State", "Alabama State", "Alcorn State"],
  osu: ["Ohio State", "Oklahoma State", "Oregon State"],
  fsu: ["Florida State", "Fresno State"],
  wsu: ["Washington State", "Wichita State", "Weber State", "Wright State"],
  ksu: ["Kansas State", "Kennesaw State", "Kent State"],
  ttu: ["Texas Tech", "Tennessee Tech"],
  bu: ["Boston University", "Butler", "Baylor", "Bucknell"],
};

const canonicalOf = (t: GeneratedCollegeTeam): string => t.name.toLowerCase();

const TEAM_BY_CANONICAL = new Map(NCAAB_D1_TEAMS.map((t) => [canonicalOf(t), t]));
const TEAM_BY_LOCATION = new Map(NCAAB_D1_TEAMS.map((t) => [t.location, t]));

// The ESPN display name for a lowercased canonical ("Duke Blue Devils").
export function ncaabDisplayName(canonical: string): string | undefined {
  return TEAM_BY_CANONICAL.get(canonical)?.name;
}

// ESPN's short school name for a Division I basketball team's full name ("UMBC Retrievers" -> "UMBC"), or undefined.
export function ncaabShortName(fullName: string): string | undefined {
  return TEAM_BY_CANONICAL.get(fullName.toLowerCase())?.short;
}

// "FBS" / "FCS" for a school that also plays football, null for a basketball-only
// school, undefined for a name that isn't a Division I basketball school at all.
export function ncaabFootballLevel(canonical: string): GeneratedCollegeTeam["football"] | undefined {
  const team = TEAM_BY_CANONICAL.get(canonical);
  return team ? team.football : undefined;
}

// ---- Generated aliases (2026-12-02) ----
// Spellings derived from the generated ESPN data by rule, on top of the curated
// NCAAB_ALIASES. Static, like the list: no fetch and no DB read at parse time.
// Hyphen / space / no-space forms need no rows here: the matcher joins a key's
// words any of those ways (feed-teams.ts keyRegex), and "State" / "St" likewise.

// The "UT X" schools: which state the UT is, as cappers and the Odds API spell it
// ("Tennessee-Martin", "Tenn-Martin", "Texas-Arlington").
const UT_SYSTEM_STATE: Record<string, string[]> = {
  "UT Martin": ["tennessee", "tenn"],
  "UT Arlington": ["texas"],
  "UT Rio Grande Valley": ["texas"],
};

// Spellings no rule produces, by ESPN location.
const EXTRA_VARIANTS: Record<string, string[]> = {
  Chattanooga: ["ut chattanooga", "tennessee chattanooga", "tenn chattanooga"],
  "Miami (OH)": ["miami oh", "miami ohio", "miami of ohio"],
  "UL Monroe": ["louisiana monroe"],
  "SIU Edwardsville": ["southern illinois edwardsville"],
  "Texas A&M-Corpus Christi": ["texas a&m cc"],
};

function ruleVariants(location: string): string[] {
  const out: string[] = [];
  const ut = /^UT (.+)$/.exec(location);
  if (ut) for (const state of UT_SYSTEM_STATE[location] ?? []) out.push(`${state} ${ut[1]}`);
  const unc = /^UNC (.+)$/.exec(location);
  if (unc) out.push(`north carolina ${unc[1]}`);
  const calState = /^Cal State (.+)$/.exec(location);
  if (calState) out.push(`cs ${calState[1]}`, `csu ${calState[1]}`);
  return [...out, ...(EXTRA_VARIANTS[location] ?? [])].map((k) => k.toLowerCase());
}

// ESPN abbreviations that pass the rules below but still read as something else:
// a pro team's city code (JAX, CLT, NOLA, UTA is the Jazz), a word (MISS, MOST,
// HALL, LAS), money (USD), or another school just as often (ISU, PSU, SHU, SJU,
// SBU, DSU, USA, LEM).
const ABBREVIATION_DENYLIST = new Set(["jax", "clt", "nola", "uta", "miss", "most", "hall", "las", "usd", "isu", "psu", "shu", "sju", "sbu", "dsu", "usa", "lem"]);

const ABBREVIATION_COUNT = NCAAB_D1_TEAMS.reduce(
  (m, t) => m.set(t.abbreviation.toLowerCase(), (m.get(t.abbreviation.toLowerCase()) ?? 0) + 1),
  new Map<string, number>()
);
const CURATED_KEYS = new Set(
  NCAAB_D1_TEAMS.flatMap((t) => [t.location, t.short, ...(NCAAB_ALIASES[t.location] ?? [])].map((k) => k.toLowerCase()))
);

// ESPN's abbreviation as a key, only when it is safe: 3-5 letters, an initialism
// rather than the front of the school's first word (TENN, HOU, CLE and FOR are
// cities, pro teams and words; UTM, UNCW, SIUE, BGSU are what cappers type), one
// school's alone, not a conflict key, not already a key, not denylisted.
function safeAbbreviation(t: GeneratedCollegeTeam): string | null {
  const a = t.abbreviation.toLowerCase();
  if (!/^[a-z]{3,5}$/.test(a)) return null;
  const firstWord = t.location.toLowerCase().split(/[\s-]+/)[0].replace(/[^a-z0-9]/g, "");
  if (firstWord.startsWith(a)) return null;
  if ((ABBREVIATION_COUNT.get(a) ?? 0) > 1 || NCAAB_ALIAS_CONFLICTS[a] || CURATED_KEYS.has(a) || ABBREVIATION_DENYLIST.has(a)) return null;
  return a;
}

// Every alias of a school beyond its location and short name: curated, then generated.
function schoolAliases(t: GeneratedCollegeTeam): string[] {
  const own = new Set([t.location.toLowerCase(), t.short.toLowerCase()]);
  const abbr = safeAbbreviation(t);
  const all = [...(NCAAB_ALIASES[t.location] ?? []).map((k) => k.toLowerCase()), ...ruleVariants(t.location), ...(abbr ? [abbr] : [])];
  return [...new Set(all)].filter((k) => !own.has(k));
}

// The generated aliases alone, by ESPN location (tests and review).
export const NCAAB_GENERATED_ALIASES: Record<string, string[]> = Object.fromEntries(
  NCAAB_D1_TEAMS.flatMap((t) => {
    const curated = new Set((NCAAB_ALIASES[t.location] ?? []).map((k) => k.toLowerCase()));
    const generated = schoolAliases(t).filter((k) => !curated.has(k));
    return generated.length > 0 ? [[t.location, generated]] : [];
  })
);

// Every [key, canonical] a capper might type for an NCAAB school, structured like
// NCAAF_SCHOOLS: several keys per school, the canonical being the name the score
// feed returns, lowercased.
export const NCAAB_SCHOOLS: [string, string][] = NCAAB_D1_TEAMS.flatMap((t) => {
  const keys = new Set([t.location.toLowerCase(), t.short.toLowerCase(), ...schoolAliases(t)]);
  return [...keys].map((key): [string, string] => [key, canonicalOf(t)]);
});

const SCHOOL_KEYS = new Set(NCAAB_SCHOOLS.map(([key]) => key));

// True when the text is one of the spellings above of a Division I basketball school, and nothing else.
export function isNcaabSchoolKey(text: string): boolean {
  return SCHOOL_KEYS.has(text.trim().toLowerCase().replace(/\s+/g, " "));
}

// The school an ESPN abbreviation stands for ("DEN" -> "Denver") where the caller already knows both that the league
// is NCAAB and that the code names a school: one side of a matchup whose other side is a school. Wider than
// safeAbbreviation, which has to be safe on a bare line; a code two schools share, a conflict key and a denylisted
// code still answer nothing.
export function ncaabSchoolForMatchupCode(code: string): string | null {
  const a = code.trim().toLowerCase();
  if (!/^[a-z]{3,5}$/.test(a) || SCHOOL_KEYS.has(a) || NCAAB_ALIAS_CONFLICTS[a] || ABBREVIATION_DENYLIST.has(a)) return null;
  if (ABBREVIATION_COUNT.get(a) !== 1) return null;
  return NCAAB_D1_TEAMS.find((t) => t.abbreviation.toLowerCase() === a)?.location ?? null;
}

// The aliases of a school by its full feed name (any league's spelling ESPN uses), for the NCAAF feed teams.
const ALIASES_BY_CANONICAL = new Map(NCAAB_D1_TEAMS.map((t) => [canonicalOf(t), schoolAliases(t)]));
export function collegeSchoolAliases(feedName: string): string[] {
  return ALIASES_BY_CANONICAL.get(feedName.toLowerCase()) ?? [];
}

// Feed-built college teams (the NCAAF score feed's) with the same aliases their school has on the Division I list:
// it is the same ESPN school ("Tennessee-Martin", "UTM", "Miami-Ohio" read in football too).
export function withCollegeSchoolAliases(teams: FeedTeam[]): FeedTeam[] {
  return teams.map((t) => {
    const aliases = collegeSchoolAliases(t.name);
    return aliases.length > 0 ? { ...t, aliases: [...new Set([...(t.aliases ?? []), ...aliases])] } : t;
  });
}

// The list as FeedTeams, so it runs through the same matcher a live feed does
// (longest match wins, a school must stand alone next to bet words). Never asked
// to match a bare mascot: see `listed` in feed-teams.ts.
export const NCAAB_LISTED_TEAMS: FeedTeam[] = NCAAB_D1_TEAMS.map((t) => ({
  sport: "NCAAB",
  name: t.name,
  location: t.location,
  ...(t.short !== t.location ? { shortName: t.short } : {}),
  ...(schoolAliases(t).length ? { aliases: schoolAliases(t) } : {}),
  listed: true,
}));

export type CollegeAliasOption = { canonical: string; football: GeneratedCollegeTeam["football"] };

// The schools a conflicting alias could mean, or undefined for any other word.
export function collegeAliasSchools(alias: string): CollegeAliasOption[] | undefined {
  const locations = NCAAB_ALIAS_CONFLICTS[alias];
  if (!locations) return undefined;
  return locations.flatMap((location) => {
    const team = TEAM_BY_LOCATION.get(location);
    return team ? [{ canonical: canonicalOf(team), football: team.football }] : [];
  });
}

// Which conflicting alias, if any, a line is about. Whole-word only.
export function findCollegeAliasConflict(text: string): string | undefined {
  const lower = text.toLowerCase();
  return Object.keys(NCAAB_ALIAS_CONFLICTS).find((alias) => new RegExp("(?<![\\w&])" + alias + "(?![\\w&])").test(lower));
}

// Curated keys naming a location the generated list doesn't carry. Empty unless
// a rerun of the generator dropped a school: the acceptance test asserts it.
export const NCAAB_ALIASES_WITHOUT_A_SCHOOL: string[] = [
  ...Object.keys(NCAAB_ALIASES).filter((location) => !TEAM_BY_LOCATION.has(location) && NCAAB_ALIASES[location].length > 0),
  ...Object.values(NCAAB_ALIAS_CONFLICTS)
    .flat()
    .filter((location) => !TEAM_BY_LOCATION.has(location)),
];
