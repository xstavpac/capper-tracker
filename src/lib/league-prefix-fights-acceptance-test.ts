// A league code written first on a line, for fights and for team games. The Telegram reader writes "ufc" before every
// fighter line ("ufc Green ML"); on Dec 12 2026 those lines were placed on the Packers and on Johnson C. Smith because
// "Green" and "Johnson" also name teams on the slate. A UFC / MMA code now means the line is read against the fight
// card only. Team leagues ("NFL Chiefs -3") already read their code; the bracket and bar forms are covered here too.
// Pure: no network, no database.
import { parseCatalog, withCollegeCandidates, type ParsedPick } from "@/lib/parse-catalog";
import { recoverUnresolvedLines, UFC_LINE_NO_FIGHT_REASON, UFC_NO_CARD_REASON } from "@/lib/recover-unresolved-lines";
import { filterPicksByLeague, parseAllowedLeagues } from "@/lib/ingest-filters";
import { matchFighterLine, type FightOnSlate } from "@/lib/ufc-fights";

let failures = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const T = "2026-12-13T03:00Z";
const FIGHTS: [string, string][] = [
  ["Jared Gordon", "King Green"],
  ["Charles Johnson", "Brandon Moreno"],
  ["Tom Johnson", "Sam Hughes"],
  ["Jacqueline Cavalcanti", "Michelle Montague"],
  ["Charles Oliveira", "Diego Lopes"],
  ["Jon Jones", "Tom Aspinall"],
];
const FIGHT_SLATE = FIGHTS.flatMap(([a, b]) => [
  { sport: "MMA", name: a, opponent: b, commenceTime: T },
  { sport: "MMA", name: b, opponent: a, commenceTime: T },
]);
const TEAMS = [
  { sport: "NFL", name: "Green Bay Packers", opponent: "Buffalo Bills", commenceTime: "2026-12-14T01:20Z" },
  { sport: "NFL", name: "Buffalo Bills", opponent: "Green Bay Packers", commenceTime: "2026-12-14T01:20Z" },
  { sport: "NCAAB", name: "Johnson C. Smith Golden Bulls", opponent: "Charlotte 49ers", commenceTime: "2026-12-13T20:00Z" },
  { sport: "NCAAB", name: "Charlotte 49ers", opponent: "Johnson C. Smith Golden Bulls", commenceTime: "2026-12-13T20:00Z" },
];

// The import's two passes over one capper's lines, the way the Telegram ingest runs them.
function run(lines: string[], live = [...FIGHT_SLATE, ...TEAMS]) {
  const parsed = parseCatalog(["Capper", ...lines].join("\n"), []);
  const rec = recoverUnresolvedLines(parsed.unresolved, parsed.unresolvedCapperNames, live, [], parsed.picks, [], [], [], [], parsed.unresolvedLeagues, undefined, parsed.unresolvedCodes);
  return { picks: [...withCollegeCandidates(parsed.picks), ...rec.recovered], still: rec.stillUnresolved, reasons: rec.reasons };
}
const show = (p: ParsedPick) =>
  p.ambiguous ? "ask:" + p.ambiguous.map((a) => a.label).join(" / ") : [p.sportName, p.betType, p.description, p.teamNicknames.join(" v ")].join("|");
const one = (line: string, live?: typeof FIGHT_SLATE) => {
  const r = run([line], live);
  return r.picks.length === 1 ? show(r.picks[0]) : "still:" + (r.reasons[r.still[0]] ?? r.still.join(";"));
};

// ---- The lines the Telegram reader sent on Dec 12 ----
eq("'ufc Green ML' is fighter King Green, not the Packers", one("ufc Green ML"), "MMA|MONEYLINE|Green ML|king green v jared gordon");
eq("'ufc Johnson ML' asks which Johnson fighter, never Johnson C. Smith", one("ufc Johnson ML"), "ask:Charles Johnson (vs Brandon Moreno) / Tom Johnson (vs Sam Hughes)");
eq("'ufc Gordon vs Green under 2.5 rounds' is that fight's round total", one("ufc Gordon vs Green under 2.5 rounds"), "MMA|TOTAL|Jared Gordon vs King Green Under 2.5 rounds|jared gordon v king green");
eq("'ufc Charles Johnson +3.5' is not a bet we track: left out with a UFC reason", one("ufc Charles Johnson +3.5"), "still:" + UFC_LINE_NO_FIGHT_REASON);
eq("'ufc Charles Oliveira by submission' (method of victory) is left out with the UFC reason", one("ufc Charles Oliveira by submission"), "still:" + UFC_LINE_NO_FIGHT_REASON);
eq("'UFC Green ML' with no card on the schedule is never a Packers pick", one("UFC Green ML", TEAMS as typeof FIGHT_SLATE), "still:" + UFC_NO_CARD_REASON);
eq("without the code, 'Green ML' is still the Packers when they are on the slate", one("Green ML"), "NFL|MONEYLINE|Green ML|green bay packers");

// ---- A UFC code before a fighter, like other leagues ----
eq("'UFC Jon Jones ML'", one("UFC Jon Jones ML"), "MMA|MONEYLINE|Jon Jones ML|jon jones v tom aspinall");
eq("'UFC Jones vs Aspinall Over 1.5 rounds'", one("UFC Jones vs Aspinall Over 1.5 rounds"), "MMA|TOTAL|Jon Jones vs Tom Aspinall Over 1.5 rounds|jon jones v tom aspinall");
eq("'(UFC) Jones ML'", one("(UFC) Jones ML"), "MMA|MONEYLINE|Jones ML|jon jones v tom aspinall");
eq("'MMA: Jones ML -300'", one("MMA: Jones ML -300"), "MMA|MONEYLINE|Jones ML|jon jones v tom aspinall");
eq("'ufc Oliveira vs Lopes goes the distance'", one("ufc Oliveira vs Lopes goes the distance"), "MMA|TOTAL|Charles Oliveira vs Diego Lopes goes the distance|charles oliveira v diego lopes");

// ---- A first-name initial ----
const SLATE: FightOnSlate[] = FIGHTS.flatMap(([a, b]) => [{ fighter: a, opponent: b }, { fighter: b, opponent: a }]);
eq("'J. Cavalcanti ML' -> Jacqueline Cavalcanti", matchFighterLine("J. Cavalcanti ML", SLATE), { status: "resolved", fighter: "Jacqueline Cavalcanti", opponent: "Michelle Montague" });
eq("'C Oliveira ML' -> Charles Oliveira", matchFighterLine("C Oliveira ML", SLATE), { status: "resolved", fighter: "Charles Oliveira", opponent: "Diego Lopes" });
eq("'T. Johnson ML' settles which Johnson", matchFighterLine("T. Johnson ML", SLATE), { status: "resolved", fighter: "Tom Johnson", opponent: "Sam Hughes" });
eq("'R. Cavalcanti ML' (wrong initial) is not that fighter", matchFighterLine("R. Cavalcanti ML", SLATE).status, "none");
eq("'ufc J. Cavalcanti ML' through the import", one("ufc J. Cavalcanti ML"), "MMA|MONEYLINE|J. Cavalcanti ML|jacqueline cavalcanti v michelle montague");

// ---- A league code before a team game ----
const teamCases: [string, string][] = [
  ["NFL Chiefs vs Bills Over 47.5", "NFL|TOTAL|Chiefs vs Bills Over 47.5|chiefs v bills"],
  ["NFL Chiefs -3", "NFL|SPREAD|Chiefs -3|chiefs"],
  ["nfl: Chiefs -3", "NFL|SPREAD|Chiefs -3|chiefs"],
  ["NFL - Chiefs -3", "NFL|SPREAD|Chiefs -3|chiefs"],
  ["(NFL) Chiefs -3", "NFL|SPREAD|Chiefs -3|chiefs"],
  ["[NFL] Chiefs -3", "NFL|SPREAD|Chiefs -3|chiefs"],
  ["NFL | Chiefs -3", "NFL|SPREAD|Chiefs -3|chiefs"],
  ["NFL Seahawks -8", "NFL|SPREAD|Seahawks -8|seahawks"],
  ["NBA Lakers vs Celtics Over 220.5", "NBA|TOTAL|Lakers vs Celtics Over 220.5|celtics v lakers"],
  ["(NBA) Lakers ML", "NBA|MONEYLINE|Lakers ML|lakers"],
  ["NHL Bruins ML", "NHL|MONEYLINE|Bruins ML|bruins"],
  ["MLB Yankees -1.5", "MLB|SPREAD|Yankees -1.5|yankees"],
  ["NCAAF Alabama -7", "NCAAF|SPREAD|Alabama -7|alabama"],
];
for (const [line, want] of teamCases) eq("'" + line + "'", one(line, []), want);

// A league code with a nickname two leagues share (Dec 12 2026: "NFL bears ML" on the import page kept no team).
const sharedCases: [string, string][] = [
  ["NFL bears ML", "NFL|MONEYLINE|bears ML|chicago bears"],
  ["NFL Cardinals ML", "NFL|MONEYLINE|Cardinals ML|arizona cardinals"],
  ["MLB Cardinals ML", "MLB|MONEYLINE|Cardinals ML|st. louis cardinals"],
  ["NFL Giants +3", "NFL|SPREAD|Giants +3|new york giants"],
  ["(NFL) Panthers +7", "NFL|SPREAD|Panthers +7|carolina panthers"],
  ["NHL Rangers ML", "NHL|MONEYLINE|Rangers ML|new york rangers"],
  ["NBA Kings -4", "NBA|SPREAD|Kings -4|sacramento kings"],
  ["NFL Lions vs Bears over 44.5", "NFL|TOTAL|Lions vs Bears over 44.5|detroit lions v chicago bears"],
];
for (const [line, want] of sharedCases) eq("'" + line + "'", one(line, []), want);
eq("without a code, 'bears ML' still asks NFL or KBO", one("bears ML", []), "ask:Chicago Bears (NFL) / Doosan Bears (KBO)");

// ---- The allowlist takes UFC or MMA ----
const allowed = parseAllowedLeagues("NFL,NBA,UFC");
eq("an allowlist that lists UFC lets the MMA sport row in", allowed.has("MMA"), true);
eq("an allowlist that lists MMA lets UFC in too", parseAllowedLeagues("MMA").has("UFC"), true);
const fightPick = run(["ufc Jon Jones ML"]).picks[0];
eq("a UFC pick passes an allowlist that lists UFC", filterPicksByLeague(allowed, [fightPick]).keep.length, 1);
eq("a skipped UFC pick says UFC in its reason", filterPicksByLeague(parseAllowedLeagues("NFL"), [fightPick]).skipped[0]?.reason, "League UFC is not in INGEST_ALLOWED_LEAGUES");

if (failures > 0) {
  console.log(failures + " check(s) failed");
  process.exit(1);
}
console.log("All league-prefix fight and team checks passed");
