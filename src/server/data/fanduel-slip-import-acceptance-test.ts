// Sportsbook bet-slip screenshots and multi-leg parlays on Catalog Import - the real failures, end to end, no network
// and no database. Run:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/fanduel-slip-import-acceptance-test.ts
//
//   A. Chilly Bets' FanDuel "2 leg parlay" (+10140, Bet Protect+): Alperen Sengun 25+ REB + AST +1500, Jayson Tatum
//      20+ REB + AST +540. Was read as ONE line ending in the slip's total (+10140) - "Read 1 pick", 0 parsed. Now: the
//      structured reply becomes "2 leg parlay" and one line per leg at its own odds, no total anywhere; the legs parse
//      as Over 24.5 / Over 19.5 Reb+Ast props; the slip is offered as singles (parlays with props aren't supported yet)
//      and its total is computed from the legs.
//   B. A one-leg FanDuel slip: a straight pick at its stated odds, no slip.
//   C. Sharp Picks Consultants: "LINDENWOOD/MIZZ ST O140.5 -110". The old free-text reply leaked the model's reasoning
//      and "corrected" Mizz St to Mizzou. Now: the text is built from the structured reply only; the exact name parses
//      and matches Lindenwood @ Missouri State, where "Mizzou" would have named a different team.
//   D. "N+" = at least N = Over N-0.5: parsed and graded that way for a combined stat (exactly N wins).
//   E. Typed MLPs: any MLP line becomes ONE MLP slip with every leg kept (lib/mlp.ts; it used to read
//      as ONE moneyline on its first two teams); a two-leg game-line MLP is unchanged.
import fs from "node:fs";
import path from "node:path";
import { parseCatalog, TEAM_NICKNAME_CANONICAL, type ParsedPick } from "@/lib/parse-catalog";
import { recoverUnresolvedLines } from "@/lib/recover-unresolved-lines";
import { addBlocksToText } from "@/lib/screenshot-import";
import { readCountText, type ScreenshotBet } from "@/lib/screenshot-structured";
import {
  PARLAY_PROP_REASON,
  PARLAY_TOO_MANY_LEGS_REASON,
  effectiveSlipChoice,
  matchSlipLegs,
  parseSlipHeader,
  mlpSupport,
  slipParlaySupport,
  slipTotalOdds,
} from "@/lib/slip-import";
import { parseNbaProp } from "@/lib/nba-prop";
import { parsePlayerPropLine } from "@/lib/bet-line";
import { buildFeedTeams } from "@/lib/feed-teams";
import { readScreenshotForUser, type ScreenshotUsageStore } from "@/server/data/screenshot-read";
import { resolveScheduleGameFromFeeds, type ScoreGame } from "@/server/data/odds";
import { extractNbaBoxScore } from "@/server/data/nba-boxscore";
import { gradeNbaPlayerProp } from "@/server/data/nba-prop-grading";
import type { RosterPlayer } from "@/server/data/nfl-roster";

let failures = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const fx = (name: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "__fixtures__", name), "utf8"));
const NBA: RosterPlayer[] = fx("nba-league-roster-2026-10-13.json");
const NHL: RosterPlayer[] = fx("nhl-league-roster-2026-10-13.json");

// ---- The read, with the Anthropic API and the usage counter faked ----
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const usage: ScreenshotUsageStore = { reserve: async () => 1, refund: async () => {} };
const replyWith = (body: unknown) =>
  (async () =>
    new Response(
      JSON.stringify({
        type: "message",
        // A thinking block first: only the final text block is ever read.
        content: [{ type: "thinking", thinking: "The total is +10140. Wait, MIZZ ST is Mizzou?", signature: "" }, { type: "text", text: JSON.stringify(body) }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1500, output_tokens: 120 },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    )) as typeof fetch;
async function read(body: unknown) {
  const log = console.log;
  console.log = () => {};
  try {
    return await readScreenshotForUser("user-1", PNG, { usage, fetch: replyWith(body), apiKey: "test-key", now: new Date("2026-11-30T23:00:00Z") });
  } finally {
    console.log = log;
  }
}
const leg = (league: string, selection: string, bet: string, odds: string) => ({ league, selection, bet, odds });

// The paste, then the roster pass, as the import screen runs them.
function importText(text: string, feedTeams?: ReturnType<typeof buildFeedTeams>) {
  const parsed = parseCatalog(text, [], undefined, feedTeams);
  const rec = recoverUnresolvedLines(parsed.unresolved, parsed.unresolvedCapperNames, [], [], parsed.picks, NHL, [], [], NBA, parsed.unresolvedLeagues);
  const picks = [...parsed.picks, ...rec.recovered];
  return { parsed, picks, still: rec.stillUnresolved };
}
const propView = (p: ParsedPick) => {
  const nba = parseNbaProp(p.description);
  const line = parsePlayerPropLine(p.description);
  return [p.capperName, p.sportName, p.betType, nba?.playerName, nba?.propMarket, line?.direction, line?.line, p.odds, p.hasExplicitOdds, p.teamNicknames];
};

async function main() {
  console.log("########## A. Chilly Bets: FanDuel 2 leg parlay ##########");
  // What the model returns for the slip under the schema: the capper, one bet, two legs at their own odds.
  const chilly: { status: string; cappers: { name: string; bets: ScreenshotBet[] }[] } = {
    status: "ok",
    cappers: [
      {
        name: "Chilly Bets",
        bets: [{ units: "", legs: [leg("NBA", "Alperen Sengun", "25+ REB + AST", "+1500"), leg("NBA", "Jayson Tatum", "20+ REB + AST", "+540")] }],
      },
    ],
  };
  const a = await read(chilly);
  if (!a.ok) throw new Error("read failed");
  const aText = addBlocksToText("", a.blocks);
  eq("extracted text: header, one leg per line, each leg's own odds", aText, "Chilly Bets\n2 leg parlay\nNBA Alperen Sengun 25+ REB + AST +1500\nNBA Jayson Tatum 20+ REB + AST +540");
  eq("no +10140 anywhere", aText.includes("10140"), false);
  eq("counted as one parlay with two legs", [a.pickCount, a.parlayCount, a.legCount, readCountText(a)], [0, 1, 2, "Read 1 parlay (2 legs)"]);

  const A = importText(aText);
  eq("parse: both legs, nothing unresolved, the header is no capper", [A.picks.length, A.still, A.parsed.droppedAsHeaders], [2, [], []]);
  eq("leg 1: Sengun Reb+Ast OVER 24.5 at +1500, Rockets (roster)", propView(A.picks[0]), [
    "Chilly Bets", "NBA", "PLAYER_PROP", "Alperen Sengun", "REBOUNDS_ASSISTS", "OVER", 24.5, 1500, true, ["houston rockets"],
  ]);
  eq("leg 2: Tatum Reb+Ast OVER 19.5 at +540, Celtics (roster)", propView(A.picks[1]), [
    "Chilly Bets", "NBA", "PLAYER_PROP", "Jayson Tatum", "REBOUNDS_ASSISTS", "OVER", 19.5, 540, true, ["boston celtics"],
  ]);
  eq("the slip: Chilly Bets, 2 legs", A.parsed.slips.map((s) => [s.capperName, s.size, s.legs.length]), [["Chilly Bets", 2, 2]]);
  const aGroup = matchSlipLegs(A.parsed.slips, A.picks.map((p, idx) => ({ p, idx })))[0];
  const aLegs = aGroup.legIdx.map((i) => (i === null ? null : A.picks[i]));
  eq("its legs are those two picks, in slip order", aGroup.legIdx, [0, 1]);
  const aSupport = slipParlaySupport(aGroup.slip.size, aLegs);
  eq("parlay not offered: player props, with the reason", aSupport, { ok: false, reason: PARLAY_PROP_REASON });
  eq("so the slip defaults to singles, and a parlay choice can't override it", [effectiveSlipChoice(aSupport, undefined), effectiveSlipChoice(aSupport, "parlay")], ["singles", "singles"]);
  eq("the total is computed from the legs: 16 x 6.4 = 102.4 -> +10140", slipTotalOdds(aLegs), 10140);

  console.log("\n########## B. A one-leg FanDuel slip ##########");
  const b = await read({ status: "ok", cappers: [{ name: "Chilly Bets", bets: [{ units: "", legs: [leg("NBA", "Alperen Sengun", "25+ REB + AST", "+1500")] }] }] });
  if (!b.ok) throw new Error("read failed");
  const bText = addBlocksToText("", b.blocks);
  eq("a straight line at its stated odds, no slip header", [bText, readCountText(b)], ["Chilly Bets\nNBA Alperen Sengun 25+ REB + AST +1500", "Read 1 pick"]);
  const B = importText(bText);
  eq("parses as one straight Over 24.5 Reb+Ast pick at +1500, no slip", [B.picks.map(propView), B.parsed.slips], [
    [["Chilly Bets", "NBA", "PLAYER_PROP", "Alperen Sengun", "REBOUNDS_ASSISTS", "OVER", 24.5, 1500, true, ["houston rockets"]]],
    [],
  ]);

  console.log("\n########## C. Sharp Picks Consultants: LINDENWOOD/MIZZ ST O140.5 -110 ##########");
  const c = await read({ status: "ok", cappers: [{ name: "Sharp Picks Consultants", bets: [{ units: "", legs: [leg("NCAAB", "Lindenwood/Mizz St", "O140.5", "-110")] }] }] });
  if (!c.ok) throw new Error("read failed");
  const cText = addBlocksToText("", c.blocks);
  eq("extracted text: exactly the line, one pick", [cText, c.pickCount, readCountText(c)], ["Sharp Picks Consultants\nNCAAB Lindenwood/Mizz St Over 140.5 -110", 1, "Read 1 pick"]);
  eq("no reasoning text (the thinking block is never read)", /wait|correct|mizzou/i.test(cText), false);
  // The NCAAB feed that night, shaped like the real one: Lindenwood at Missouri State, and Missouri (Mizzou) elsewhere.
  const tip = "2026-12-01T00:00:00Z";
  const game = (id: string, away: [string, string, string], home: [string, string, string]): ScoreGame => ({
    id, homeTeam: home[0], awayTeam: away[0], status: "preview", scores: null, commenceTime: tip, inningHalf: null, inningOrdinal: null, innings: null,
    homeLocation: home[1], awayLocation: away[1], homeShortName: home[2], awayShortName: away[2],
  });
  const feed = [
    game("g1", ["Lindenwood Lions", "Lindenwood", "Lindenwood"], ["Missouri State Bears", "Missouri State", "Missouri St"]),
    game("g2", ["Kansas Jayhawks", "Kansas", "Kansas"], ["Missouri Tigers", "Missouri", "Missouri"]),
  ];
  const feedTeams = buildFeedTeams("NCAAB", feed);
  const matchGame = (p: ParsedPick): string | null => {
    const n = [...new Set(p.teamNicknames.map((x) => TEAM_NICKNAME_CANONICAL[x] ?? x))];
    if (n.length === 0) return null;
    const ends = (team: string, nick: string) => team.toLowerCase().endsWith(nick);
    const teamMatches =
      n.length >= 2
        ? (g: { homeTeam: string; awayTeam: string }) => (ends(g.homeTeam, n[0]) && ends(g.awayTeam, n[1])) || (ends(g.homeTeam, n[1]) && ends(g.awayTeam, n[0]))
        : (g: { homeTeam: string; awayTeam: string }) => ends(g.homeTeam, n[0]) || ends(g.awayTeam, n[0]);
    const g = resolveScheduleGameFromFeeds(feed, [], teamMatches, new Date("2026-11-30T23:00:00Z")).game;
    return g ? g.awayTeam + " @ " + g.homeTeam : null;
  };
  const C = importText(cText, feedTeams);
  eq("parse: one NCAAB total, Over 140.5 at -110, Sharp Picks Consultants", C.picks.map((p) => [p.capperName, p.sportName, p.betType, p.totalSide, p.odds, p.hasExplicitOdds]), [
    ["Sharp Picks Consultants", "NCAAB", "TOTAL", "over", -110, true],
  ]);
  eq("matches Lindenwood @ Missouri State", matchGame(C.picks[0]), "Lindenwood Lions @ Missouri State Bears");
  const leaked = importText("Sharp Picks Consultants\nNCAAB Lindenwood/Mizzou Over 140.5 -110", feedTeams);
  eq('the model\'s "Mizzou" would have named Missouri, a different team: no game', matchGame(leaked.picks[0]), null);

  console.log("\n########## D. N+ is Over N-0.5, combined stats included ##########");
  for (const [line, side, n] of [
    ["NBA Jalen Brunson 25+ Pts + Reb + Ast", "POINTS_REBOUNDS_ASSISTS", 24.5],
    ["NBA Jalen Brunson 25+ PRA", "POINTS_REBOUNDS_ASSISTS", 24.5],
    ["NBA Jalen Brunson 10+ Pts + Ast", "POINTS_ASSISTS", 9.5],
    ["NBA Jalen Brunson 3+ threes", "THREES_MADE", 2.5],
  ] as const) {
    const p = importText("Cap\n" + line).picks[0];
    eq(`"${line}" -> Over ${n} ${side}`, [parseNbaProp(p.description)?.propMarket, parsePlayerPropLine(p.description)], [side, { direction: "OVER", line: n }]);
  }
  // Graded against a real box score: Bennett Stirtz had 4 rebounds + 5 assists = 9 (OKC @ ATL, 2026-10-12).
  const box = extractNbaBoxScore(fx("nba-boxscore-401898402-okc-atl-players.json"))!;
  const grade = async (betDetail: string) =>
    (await gradeNbaPlayerProp({ playerName: null, propMarket: null, betDetail, homeTeam: "Atlanta Hawks", awayTeam: "Oklahoma City Thunder" }, "t", { fetchBox: async () => box, getRoster: async () => NBA })).outcome;
  const stored = (line: string) => importText("Cap\nNBA " + line).picks[0].description;
  eq("stored text: 9+ REB + AST -> Over 8.5", stored("Bennett Stirtz 9+ REB + AST"), "Bennett Stirtz Over 8.5 REB + AST");
  eq("exactly 9 on 9+ is a WIN (never 'over 9', which would PUSH)", [await grade(stored("Bennett Stirtz 9+ REB + AST")), await grade("Bennett Stirtz Over 9 REB + AST")], ["WIN", "PUSH"]);
  eq("9 on 10+ is a LOSS", await grade(stored("Bennett Stirtz 10+ REB + AST")), "LOSS");

  console.log("\n########## E. Typed multi-leg parlays ##########");
  const three = importText("Cap\nNBA Lakers ML + Celtics ML + Knicks ML mlp 2u");
  eq("3 legs: every leg is a pick, none dropped", three.picks.map((p) => [p.description, p.betType]), [["Lakers ML", "MONEYLINE"], ["Celtics ML", "MONEYLINE"], ["Knicks ML", "MONEYLINE"]]);
  eq("3 legs: one slip, the line as written, the parlay's units on the slip", three.parsed.slips.map((s) => [s.size, s.units, s.source]), [[3, 2, "NBA Lakers ML + Celtics ML + Knicks ML mlp 2u"]]);
  // An MLP is one pick (lib/mlp.ts): the slip is marked mlp and is ready as soon as every leg is matched.
  eq("3 legs: an MLP slip", three.parsed.slips.map((s) => s.mlp), [true]);
  const threeLegs = matchSlipLegs(three.parsed.slips, three.picks.map((p, idx) => ({ p, idx })))[0].legIdx.map((i) => three.picks[i!]);
  eq("3 legs: ready as one MLP pick", mlpSupport(three.parsed.slips[0], threeLegs), { ok: true });
  eq("a sportsbook slip of 3 is still not a parlay (reason unchanged)", slipParlaySupport(3, threeLegs), { ok: false, reason: PARLAY_TOO_MANY_LEGS_REASON });
  const four = importText("Cap\nNBA Lakers -4.5 + Celtics ML + Knicks ML + Heat +3 mlp");
  eq("4 legs: all four kept", [four.picks.map((p) => p.description), four.parsed.slips[0].legs.length], [["Lakers -4.5", "Celtics ML", "Knicks ML", "Heat +3"], 4]);
  const prop = importText("Cap\nNBA Jayson Tatum 20+ Reb + Ast + Celtics ML mlp");
  eq("2 legs with a prop: 'Reb + Ast' stays inside its leg", prop.picks.map((p) => p.description).sort(), ["Celtics ML", "Jayson Tatum Over 19.5 Reb + Ast"]);
  const propLegs = matchSlipLegs(prop.parsed.slips, prop.picks.map((p, idx) => ({ p, idx })))[0].legIdx.map((i) => prop.picks[i!]);
  eq("2 legs with a prop: ready as one MLP pick", mlpSupport(prop.parsed.slips[0], propLegs), { ok: true });
  eq("a sportsbook slip with a prop is still not a parlay (reason unchanged)", slipParlaySupport(2, propLegs), { ok: false, reason: PARLAY_PROP_REASON });
  const mlp = importText("Cap\nNBA Lakers ML + Celtics ML mlp");
  eq("2 game-line legs: one MLP slip, never a parlay", [mlp.parsed.slips.map((s) => [s.mlp, s.legs]), mlp.picks.length], [[[true, ["NBA Lakers ML", "NBA Celtics ML"]]], 2]);
  const gameSlip = importText("Cap\n2 leg parlay\nNBA Lakers ML -150\nNBA Celtics -3.5 -110");
  const gameLegs = matchSlipLegs(gameSlip.parsed.slips, gameSlip.picks.map((p, idx) => ({ p, idx })))[0].legIdx.map((i) => gameSlip.picks[i!]);
  eq("a 2-leg game-line slip: parlay offered and the default", [slipParlaySupport(2, gameLegs), effectiveSlipChoice(slipParlaySupport(2, gameLegs), undefined), slipTotalOdds(gameLegs)], [{ ok: true }, "parlay", 218]);
  eq("the user can still choose singles", effectiveSlipChoice({ ok: true }, "singles"), "singles");
  eq("slip header forms", ["2 leg parlay", "3-Leg Parlay:", "4 leg SGP", "2 leg parlay 2u", "1 leg parlay", "Parlay"].map((l) => parseSlipHeader(l)), [
    { size: 2, units: null }, { size: 3, units: null }, { size: 4, units: null }, { size: 2, units: 2 }, null, null,
  ]);
  const next = importText("Cap\n2 leg parlay\nNBA Lakers ML -150\n\nOther Guy\nDuke -4.5");
  eq("a slip stops at its size: the next capper's pick is not a leg", [next.parsed.slips[0].legs, next.picks.map((p) => p.capperName)], [["NBA Lakers ML -150"], ["Cap", "Other Guy"]]);

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
