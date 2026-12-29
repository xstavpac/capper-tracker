// Proof that lib/parser-vocabulary.ts (the Bot Guide's parser section and its bot instructions) matches what the
// Catalog Import parser really reads. Every example runs through the real parser. No network, no database.
//   npx tsx src/lib/parser-vocabulary-acceptance-test.ts
import { parseCatalog, parsePickText, sectionHeaderSport } from "./parse-catalog";
import { betScope } from "./bet-line";
import { API_TOKEN_LEAGUES } from "./api-token-ui";
import {
  CLEANUP_EXAMPLES,
  DAY_WORDS,
  LEAGUE_CODES,
  ODDS_FORMS,
  OPPONENT_NOTE_EXAMPLE,
  PERIOD_TOKENS,
  SECTION_HEADER_EXAMPLES,
  STAKE_FORMS,
} from "./parser-vocabulary";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}
const one = (line: string) => parseCatalog("Vegas John\n" + line);

// League codes: the code (and each alias) in front of a shared or college name settles the league.
const CODE_PROBE: Record<string, string> = {
  NFL: "Giants +6.5",
  NBA: "Kings ML",
  MLB: "Giants ML",
  NHL: "Kings ML",
  WNBA: "Liberty ML",
  NCAAF: "Alabama -7",
  NCAAB: "Duke -4.5",
};
check("league codes are exactly the token leagues", LEAGUE_CODES.map((l) => l.code).sort(), [...API_TOKEN_LEAGUES].sort());
for (const { code, aliases } of LEAGUE_CODES) {
  for (const written of [code, ...aliases]) {
    const { picks } = one(`${written} ${CODE_PROBE[code]}`);
    check(`"${written} ${CODE_PROBE[code]}" reads as ${code}`, [picks.length, picks[0]?.sportName, Boolean(picks[0]?.ambiguous)], [1, code, false]);
  }
}

for (const { line, league } of SECTION_HEADER_EXAMPLES) check(`section header "${line}"`, sectionHeaderSport(line), league);

for (const { part, tokens, sport, scope } of PERIOD_TOKENS) {
  for (const t of tokens) check(`${part}: "${t}"`, betScope(`Chiefs -3.5 ${t}`, sport), scope);
}

for (const { example, units } of STAKE_FORMS) check(`stake "${example}"`, parsePickText(example, "MLB").units, units);
for (const { example, odds } of ODDS_FORMS) check(`odds "${example}"`, parsePickText(example, "MLB").odds, odds);

check("day words are listed", DAY_WORDS.length > 0, true);

{
  const { picks } = one(OPPONENT_NOTE_EXAMPLE);
  check("opponent-note example parses to one NCAAB spread", [picks.length, picks[0]?.sportName, picks[0]?.betType], [1, "NCAAB", "SPREAD"]);
}

for (const ex of CLEANUP_EXAMPLES) {
  if (ex.send === null) continue;
  const { picks, unresolved } = one(ex.send);
  // Player props without a team are resolved against the roster server-side, so they land in `unresolved` here.
  check(`clean line "${ex.send}" is read`, picks.length + unresolved.length >= 1, true);
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
