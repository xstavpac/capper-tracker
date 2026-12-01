// League code written first on a pick line ("NHL Tim Stützle Anytime Goal Scorer +209", "nba: Lakers ML",
// "NCAAM Indiana -4"), for team picks and player props, typed or from the screenshot reader. Pure: no network, no
// database (fixture rosters, a mocked model reply).
import { NCAAB_LISTED_TEAMS } from "@/lib/college-teams";
import { parseCatalog, withCollegeCandidates, type ParsedPick } from "@/lib/parse-catalog";
import { recoverUnresolvedLines } from "@/lib/recover-unresolved-lines";
import { matchSlipLegs } from "@/lib/slip-import";
import { buildBlocks, validateReading, type ScreenshotBet } from "@/lib/screenshot-structured";
import { readScreenshotForUser, type ScreenshotUsageStore } from "@/server/data/screenshot-read";
import type { RosterPlayer } from "@/server/data/nfl-roster";

let failures = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const player = (name: string, team: string, position: string, id: string): RosterPlayer => {
  const [firstName, ...rest] = name.split(" ");
  return { playerName: name, firstName, lastName: rest.join(" "), team, position, externalPlayerId: id };
};
const NFL = [player("Josh Allen", "Buffalo Bills", "QB", "1"), player("James Cook", "Buffalo Bills", "RB", "2")];
const NHL = [
  player("Tim Stützle", "Ottawa Senators", "C", "3"),
  player("William Nylander", "Toronto Maple Leafs", "RW", "4"),
  player("Auston Matthews", "Toronto Maple Leafs", "C", "5"),
];
const MLB = [player("Chris Sale", "Atlanta Braves", "P", "6")];

// The parser's pass and the roster pass, the way the import screen runs them (feed teams include the NCAAB list,
// and the shared-school step runs over the parse). Each placed pick as
// "capper|sport|description|betType|odds|teams"; lines neither pass could place in `still`.
const summary = (p: ParsedPick) => [p.capperName, p.sportName, p.description, p.betType, p.odds, p.teamNicknames.join("/")].join("|");
function importText(text: string) {
  const parsed = parseCatalog(text, [], undefined, [...NCAAB_LISTED_TEAMS]);
  const rec = recoverUnresolvedLines(parsed.unresolved, parsed.unresolvedCapperNames, [], NFL, parsed.picks, NHL, MLB, [], [], parsed.unresolvedLeagues, undefined, parsed.unresolvedCodes);
  const picks = [...withCollegeCandidates(parsed.picks), ...rec.recovered];
  return { parsed, picks, placed: picks.map(summary), still: rec.stillUnresolved };
}
// One pick line under a capper: its sport, description and teams (or the reason it was not placed).
function one(line: string): string {
  const r = importText("Vegas John\n" + line);
  if (r.picks.length !== 1) return "picks=" + r.picks.length + " still=" + r.still.join(";");
  const p = r.picks[0];
  if (p.ambiguous) return "ambiguous:" + p.ambiguous.map((a) => a.label).join("/");
  return [p.sportName, p.description, p.betType, p.teamNicknames.join("/")].join("|");
}

async function main() {
  // ---- The reported screenshot text: NHL anytime-goal legs with and without the code ----
  const reported = "RBsSportsPlays\n2 leg parlay\nNHL Tim Stützle Anytime Goal Scorer +209\nNHL William Nylander Anytime Goal Scorer +264";
  const withCode = importText(reported);
  const withoutCode = importText(reported.replace(/NHL /g, ""));
  const expected = [
    "RBsSportsPlays|NHL|Tim Stützle Anytime Goal Scorer|PLAYER_PROP|209|ottawa senators",
    "RBsSportsPlays|NHL|William Nylander Anytime Goal Scorer|PLAYER_PROP|264|toronto maple leafs",
  ];
  eq("NHL-coded goal-scorer legs: placed on the player's team, the code off the description", withCode.placed, expected);
  eq("the same legs without the code: the same picks", withoutCode.placed, expected);
  eq("the coded lines went to the roster pass with their code", [withCode.parsed.picks.length, withCode.parsed.unresolvedCodes], [0, { 0: "NHL", 1: "NHL" }]);
  eq("nothing left unplaced", [withCode.still, withoutCode.still], [[], []]);
  eq(
    "the slip still finds both legs (raw keeps the line as written)",
    matchSlipLegs(withCode.parsed.slips, withCode.picks.map((p, idx) => ({ p, idx })))[0].legIdx,
    [0, 1]
  );

  // ---- Code spellings: case, colon, dash ----
  for (const line of ["nhl Tim Stützle Anytime Goal Scorer +209", "NHL: Tim Stützle Anytime Goal Scorer +209", "nhl - Tim Stützle Anytime Goal Scorer +209", "NHL – Tim Stützle Anytime Goal Scorer +209"]) {
    eq(`"${line}"`, one(line), "NHL|Tim Stützle Anytime Goal Scorer|PLAYER_PROP|ottawa senators");
  }
  eq("NHL shots on goal", one("NHL Auston Matthews over 3.5 shots on goal"), "NHL|Auston Matthews over 3.5 shots on goal|PLAYER_PROP|toronto maple leafs");

  // ---- Every prop league the roster pass knows ----
  eq("NFL passing yards", one("NFL Josh Allen over 250.5 passing yards"), "NFL|Josh Allen over 250.5 passing yards|PLAYER_PROP|buffalo bills");
  eq("nfl: anytime TD", one("nfl: James Cook anytime TD"), "NFL|James Cook anytime TD|PLAYER_PROP|buffalo bills");
  eq("MLB strikeouts", one("MLB Chris Sale over 5.5 strikeouts"), "MLB|Chris Sale over 5.5 strikeouts|PLAYER_PROP|atlanta braves");
  eq("without a code these resolve the same way", [one("Josh Allen over 250.5 passing yards"), one("Chris Sale over 5.5 strikeouts")], [
    "NFL|Josh Allen over 250.5 passing yards|PLAYER_PROP|buffalo bills",
    "MLB|Chris Sale over 5.5 strikeouts|PLAYER_PROP|atlanta braves",
  ]);
  eq("the code limits the roster: an NFL player under an NHL code is not placed", one("NHL Josh Allen anytime goal scorer"), "picks=0 still=NHL Josh Allen anytime goal scorer");
  eq("an NHL player under an NFL code is not placed either", one("NFL Tim Stützle anytime TD"), "picks=0 still=NFL Tim Stützle anytime TD");

  // ---- Team picks ----
  eq("NBA Celtics -4", one("NBA Celtics -4"), "NBA|Celtics -4|SPREAD|celtics");
  eq("nba: Lakers ML", one("nba: Lakers ML"), "NBA|Lakers ML|MONEYLINE|lakers");
  eq("NFL Giants +3 is the NFL", one("NFL Giants +3").split("|").slice(0, 3), ["NFL", "Giants +3", "SPREAD"]);
  eq("MLB Giants ML is MLB", one("MLB Giants ML").split("|").slice(0, 3), ["MLB", "Giants ML", "MONEYLINE"]);

  // ---- College aliases ----
  const cf = ["CFB Indiana -13", "NCAAF Indiana -13", "cfb: Indiana -13", "NCAAF - Indiana -13"].map(one);
  eq("CFB = NCAAF", cf, Array(4).fill("NCAAF|Indiana -13|SPREAD|indiana"));
  const cb = ["CBB Indiana -4", "NCAAB Indiana -4", "NCAAM Indiana -4", "ncaam: Indiana -4", "NCAAB - Indiana -4"].map(one);
  eq("CBB = NCAAB = NCAAM", cb, Array(5).fill("NCAAB|Indiana -4|SPREAD|indiana"));
  const underHeader = (header: string) => importText(`Vegas John\n${header}\nPurdue -6\nIndiana -4`).picks.map((p) => [p.sportName, p.description, p.ambiguous?.map((a) => a.label)]);
  eq("an NCAAM section header opens an NCAAB section", underHeader("NCAAM")[0], ["NCAAB", "Purdue -6", undefined]);
  eq("and reads every line exactly as a CBB / NCAAB header does", [underHeader("NCAAM"), underHeader("NCAAB")], [underHeader("CBB"), underHeader("CBB")]);

  // ---- What must not change ----
  eq("a bare name is a capper header", importText("Vegas John\nCeltics -4\nFive Star\nNHL Tim Stützle Anytime Goal Scorer").placed.map((s) => s.split("|")[0]), ["Vegas John", "Five Star"]);
  eq(
    "a new capper's block opened with a league code (BAMBINO - NCAAB)",
    importText("BAMBINO - NCAAB\nDuke -4.5").placed.map((s) => s.split("|").slice(0, 3).join("|")),
    ["BAMBINO|NCAAB|Duke -4.5"]
  );
  eq("a capper name containing CBB stays a header", importText("Five Star CBB\nDuke -4.5").placed.map((s) => s.split("|")[0]), ["Five Star CBB"]);
  eq("a capper name containing NCAAM stays a header", importText("Five Star NCAAM\nDuke -4.5").placed.map((s) => s.split("|")[0]), ["Five Star NCAAM"]);
  eq("a minus line right after a code is still a line", one("NHL -1.5 Maple Leafs").includes("-1.5"), true);
  eq("a prop that names its team keeps the ordinary path", importText("Vegas John\nNFL Bills Josh Allen over 250.5 passing yards").parsed.unresolvedCodes, {});

  // ---- Screenshot reader: header and summary rows never become lines ----
  const leg = (selection: string, bet = "", odds = "", league = ""): ScreenshotBet["legs"][number] => ({ league, selection, bet, odds });
  const modelReply = JSON.stringify({
    status: "ok",
    cappers: [
      {
        name: "RBsSportsPlays",
        bets: [
          {
            units: "",
            legs: [
              leg("4 leg parlay", "", "+7021"),
              leg("Tim Stützle", "Anytime Goal Scorer", "+209", "NHL"),
              leg("Parlay", "", "", "NHL"),
              leg("William Nylander", "Anytime Goal Scorer", "+264", "NHL"),
              leg("+7021"),
              leg("Profit Boost", "25%"),
              leg("Rewards", "250 points"),
              leg("250 points earned"),
              leg("Total odds", "+7021"),
            ],
          },
          { units: "", legs: [leg("SGP"), leg("Celtics", "-4", "-110", "NBA")] },
        ],
      },
    ],
  });
  const built = buildBlocks(validateReading(modelReply)!);
  eq("only real legs become lines, each with its league code; the slip line is built from the legs", built.blocks, [
    {
      capper: "RBsSportsPlays",
      picks: ["2 leg parlay", "NHL Tim Stützle Anytime Goal Scorer +209", "NHL William Nylander Anytime Goal Scorer +264", "NBA Celtics -4 -110"],
    },
  ]);
  eq("counts: one parlay of two legs, one straight pick", [built.pickCount, built.parlayCount, built.legCount], [1, 1, 2]);
  const fromShot = importText(["RBsSportsPlays", ...built.blocks[0].picks].join("\n"));
  eq("the reader's text imports: both NHL legs placed, the Celtics pick read", fromShot.placed, [
    "RBsSportsPlays|NBA|Celtics -4|SPREAD|-110|celtics",
    "RBsSportsPlays|NHL|Tim Stützle Anytime Goal Scorer|PLAYER_PROP|209|ottawa senators",
    "RBsSportsPlays|NHL|William Nylander Anytime Goal Scorer|PLAYER_PROP|264|toronto maple leafs",
  ]);
  eq("and the Parlay/Singles slip still groups the two legs", fromShot.parsed.slips.map((s) => [s.size, s.legs.length]), [[2, 2]]);

  // The same reply through the real read path, with the model call mocked.
  const usage: ScreenshotUsageStore = { async reserve() { return 1; }, async refund() {} };
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ type: "message", content: [{ type: "text", text: modelReply }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
  const log = console.log;
  console.log = () => {};
  let res: Awaited<ReturnType<typeof readScreenshotForUser>>;
  try {
    res = await readScreenshotForUser("user-1", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]), { usage, fetch: fetchImpl, apiKey: "k", now: new Date("2026-12-01T03:00:00.000Z") });
  } finally {
    console.log = log;
  }
  const lines = res.ok ? res.blocks.flatMap((b) => b.picks) : [];
  eq("read path: no header / total / boost / rewards line in the text", lines.filter((l) => /^(?:\d+ leg parlay$|parlay\b|sgp\b|\+7021|profit boost|rewards|250 points|total odds)/i.test(l) && l !== "2 leg parlay"), []);
  eq("read path: the same lines as buildBlocks", lines, built.blocks[0].picks);

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
