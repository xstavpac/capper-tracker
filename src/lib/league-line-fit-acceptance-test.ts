// The import's league check, pure parts: the fit tolerances, the decision rule (approved 2026-12-08), the parser fixes
// that feed it (UTSA written out never reads as the Spurs, a "cbb" quarter on a football school), the paired-league
// lookup, the review question's round trip, and the slash-matchup opponent check. The import-path replays with real
// received dates are in src/server/data/league-line-fit-import-acceptance-test.ts. Run with:
//   npx tsx src/lib/league-line-fit-acceptance-test.ts
import {
  decideLeague,
  isPossibleInLeague,
  leagueCodeIn,
  lineFit,
  lineMatchesExactly,
  totalFitTolerance,
  type LeagueCandidate,
  type LeagueFitBet,
} from "@/lib/league-line-fit";
import { asLeagueQuestion, leagueCounterpart, leagueSignalsOf } from "@/lib/league-counterpart";
import { slashOpponentMismatch, slashSides } from "@/lib/slash-matchup";
import { effectiveSlipChoice, matchSlipLegs, mlpSupport, slipParlaySupport } from "@/lib/slip-import";
import { filterPlausibleCandidates } from "@/lib/ambiguous-line-plausibility";
import { parseCatalog, resolveAmbiguousPick, withCollegeCandidates, type ParsedPick } from "@/lib/parse-catalog";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const spread = (line: number | null, period = "FULL_GAME"): LeagueFitBet => ({ betType: "SPREAD", period, line });
const total = (line: number | null, period = "FULL_GAME"): LeagueFitBet => ({ betType: "TOTAL", period, line });
const teamTotal = (line: number): LeagueFitBet => ({ betType: "TEAM_TOTAL", period: "FULL_GAME", line });
const ml: LeagueFitBet = { betType: "MONEYLINE", period: "FULL_GAME", line: null };
const posted = (p: { spread?: number; spreadMagnitude?: number; total?: number }) => ({ spread: p.spread ?? null, spreadMagnitude: p.spreadMagnitude ?? null, total: p.total ?? null });
const cand = (sport: string, fit: LeagueCandidate["fit"], hasGame = true): LeagueCandidate => ({ sport, hasGame, fit });

// ---- tolerances ----
expect("total tolerance: 7 points under ~117", totalFitTolerance(61.5), 7);
expect("total tolerance: 6% of a 151.5 total", Number(totalFitTolerance(151.5).toFixed(2)), 9.09);
expect("spread: UCLA +14.5 fits a posted +14", lineFit("NCAAF", spread(14.5), posted({ spread: 14 })), "fit");
expect("spread: UCLA +16 fits a posted +14 (alternate line, 2 points)", lineFit("NCAAF", spread(16), posted({ spread: 14 })), "fit");
expect("spread: +18 is 4 points off a posted +14 -> no", lineFit("NCAAF", spread(18), posted({ spread: 14 })), "no");
expect("spread: UCLA +14.5 against UCLA -1.5 -> no (16 points)", lineFit("NCAAB", spread(14.5), posted({ spread: -1.5 })), "no");
expect("spread read from the pick's side: -14.5 against +14 -> no", lineFit("NCAAF", spread(-14.5), posted({ spread: 14 })), "no");
expect("spread, side unknown: magnitude 6.5 against 6.75 -> fit", lineFit("NCAAF", spread(-6.5), posted({ spreadMagnitude: 6.75 })), "fit");
expect("total: 62.5 fits a posted 61.5", lineFit("NCAAF", total(62.5), posted({ total: 61.5 })), "fit");
expect("total: 55.5 fits a posted 61.5 (6 points, an alternate line)", lineFit("NCAAF", total(55.5), posted({ total: 61.5 })), "fit");
expect("total: 62.5 against a basketball 150 -> no (also impossible for NCAAB)", lineFit("NCAAB", total(62.5), posted({ total: 150 })), "no");
expect("total: 151.5 fits a posted 145 (6.5 <= 9.09)", lineFit("NCAAB", total(151.5), posted({ total: 145 })), "fit");
expect("no posted line -> unknown", lineFit("NCAAF", total(45.5), null), "unknown");
expect("no posted total in the market -> unknown", lineFit("NCAAF", total(45.5), posted({ spread: 3 })), "unknown");
expect("a 1H total is never compared to the full-game line", lineFit("NCAAB", total(70.5, "FIRST_HALF"), posted({ total: 150 })), "unknown");
expect("a team total is never compared to the game total", lineFit("NCAAB", teamTotal(75.5), posted({ total: 150 })), "unknown");

// ---- what is possible with no market ----
expect("NCAAB full-game total 62.5: impossible", isPossibleInLeague("NCAAB", total(62.5)), false);
expect("NCAAF full-game total 62.5: possible", isPossibleInLeague("NCAAF", total(62.5)), true);
expect("NCAAB 1H total 70.5: possible", isPossibleInLeague("NCAAB", total(70.5, "FIRST_HALF")), true);
expect("NCAAB team total 75.5: possible", isPossibleInLeague("NCAAB", teamTotal(75.5)), true);
expect("NCAAF team total 75.5: impossible (over 65)", isPossibleInLeague("NCAAF", teamTotal(75.5)), false);
expect("NCAAB has no quarters", isPossibleInLeague("NCAAB", total(9.5, "FIRST_QUARTER")), false);
expect("NCAAF quarter total 9.5: possible", isPossibleInLeague("NCAAF", total(9.5, "FIRST_QUARTER")), true);
expect("NCAAB spread -40.5: possible now (cap 50)", isPossibleInLeague("NCAAB", spread(-40.5)), true);
expect("NCAAB spread -51: impossible", isPossibleInLeague("NCAAB", spread(-51)), false);
expect("NFL total 224.5: impossible", isPossibleInLeague("NFL", total(224.5)), false);
expect("a moneyline is possible anywhere", isPossibleInLeague("NCAAB", ml), true);
expect(
  "plausibility filter keeps NCAAB for Texas -40.5 (cap raised 40 -> 50)",
  filterPlausibleCandidates([{ label: "a", sport: "NCAAF", nickname: "x" }, { label: "b", sport: "NCAAB", nickname: "x" }], "SPREAD", -40.5).map((o) => o.sport),
  ["NCAAF", "NCAAB"]
);

// ---- the decision rule ----
// Exactly one fits -> that game, even against the code.
expect("one fits (football), code says basketball -> switch", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", "no"), cand("NCAAF", "fit")], total(62.5)).kind, "switch");
expect("one fits (basketball), code says basketball -> keep", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", "fit"), cand("NCAAF", "no")], spread(-6.5)), { kind: "keep" });
// None fits -> review.
expect("none fits, no code -> review", decideLeague("NCAAB", null, [cand("NCAAB", "no"), cand("NCAAF", "no")], spread(30)).kind, "review");
// 2026-12-17: a code on the line stands unless the number fits only the other league's game.
expect("none fits, code -> the code's league", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", "no"), cand("NCAAF", "no")], spread(30)), { kind: "keep" });
// Both fit -> the code if there is one, otherwise review.
expect("both fit, code -> the code's league", decideLeague("NCAAF", "NCAAB", [cand("NCAAF", "fit"), cand("NCAAB", "fit")], spread(-3)), { kind: "switch", sport: "NCAAB", reason: "the line fits both games; the line's code names NCAAB" });
expect("both fit, no code -> review", decideLeague("NCAAF", null, [cand("NCAAF", "fit"), cand("NCAAB", "fit")], spread(-3)).kind, "review");
// No odds: keep the code if the number is possible, review if impossible.
expect("no odds, possible for the code -> keep", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", "unknown"), cand("NCAAF", "unknown")], spread(-6.5)), { kind: "keep" });
expect("no odds, impossible for the code -> review", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", "no"), cand("NCAAF", "unknown")], total(62.5)).kind, "review");
expect("no odds, only the code's league plays, impossible -> review", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", "no"), cand("NCAAF", "unknown", false)], total(62.5)).kind, "review");
expect("only the code's league plays, possible -> keep", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", "unknown"), cand("NCAAF", "unknown", false)], spread(-6.5)), { kind: "keep" });
expect(
  "only the other league plays and fits, impossible for the code -> switch",
  decideLeague("NCAAB", "NCAAB", [cand("NCAAB", "unknown", false), cand("NCAAF", "fit")], total(62.5)).kind,
  "switch"
);
// A code is a hint, not proof: one league fitting while the other has no market to rule out goes to review unless it
// is the code's league.
expect("fits the other league, code's league unknown -> review", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", "unknown"), cand("NCAAF", "fit")], spread(3.5)).kind, "review");
expect("fits the code's league, other unknown -> keep", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", "fit"), cand("NCAAF", "unknown")], spread(3.5)), { kind: "keep" });
// Moneylines.
expect("cbb UCLA ML with both games in the window -> NCAAB (the code)", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", "unknown"), cand("NCAAF", "unknown")], ml), { kind: "keep" });
expect("UCLA ML (no code) with both games in the window -> review", decideLeague("NCAAB", null, [cand("NCAAB", "unknown"), cand("NCAAF", "unknown")], ml).kind, "review");
expect("ncaaf Tulsa ML read as NCAAB, both games -> NCAAF (the code)", decideLeague("NCAAB", "NCAAF", [cand("NCAAB", "unknown"), cand("NCAAF", "unknown")], ml), { kind: "switch", sport: "NCAAF", reason: "the line's code names NCAAF and the line does not fit only the NCAAB game" });
// The 2026-12-15 rows: "ncaaf North Texas +12.5" (no fit on the football line, no basketball line yet) stays NCAAF;
// "cbb North Texas -11.5" and "cbb Kennesaw State +4" fit only the football line, so they are still asked.
expect("ncaaf North Texas +12.5: football line says no, no basketball line -> NCAAF", decideLeague("NCAAF", "NCAAF", [cand("NCAAF", "no"), cand("NCAAB", "unknown")], spread(12.5)), { kind: "keep" });
expect("cbb Kennesaw State +4: fits only the football line, no basketball line -> review", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", "unknown"), cand("NCAAF", "fit")], spread(4)).kind, "review");
// 2026-12-18 (TPD): the reader tagged two football picks "cbb"; each number IS the posted football line, and neither
// basketball game had a posted line. Moved, not asked. Within tolerance but not exact stays a question (Kennesaw above).
const exactCand = (sport: string, fit: LeagueCandidate["fit"], exact: boolean): LeagueCandidate => ({ sport, hasGame: true, fit, exact });
expect("exact: +4 is a posted +4", lineMatchesExactly(spread(4), posted({ spread: 4 })), true);
expect("exact: +4.5 is not a posted +4 (fits, not exact)", lineMatchesExactly(spread(4.5), posted({ spread: 4 })), false);
expect("exact: -4 is not a posted +4 (the pick's side)", lineMatchesExactly(spread(-4), posted({ spread: 4 })), false);
expect("exact: total 45.5 is a posted 45.5", lineMatchesExactly(total(45.5), posted({ total: 45.5 })), true);
expect("exact: nothing posted -> no", lineMatchesExactly(spread(4), null), false);
expect("exact: a 1H line is never the full-game line", lineMatchesExactly(spread(4, "FIRST_HALF"), posted({ spread: 4 })), false);
expect("exact: a moneyline has no number", lineMatchesExactly(ml, posted({ spread: 4 })), false);
expect(
  "cbb Iowa Hawkeyes +4: the football game's posted +4, no basketball line -> NCAAF",
  decideLeague("NCAAB", "NCAAB", [exactCand("NCAAB", "unknown", false), exactCand("NCAAF", "fit", true)], spread(4)),
  { kind: "switch", sport: "NCAAF", reason: "the line is the NCAAF game's posted line and the NCAAB game has none" }
);
expect(
  "cbb BYU Cougars +1.5: the football game's posted +1.5 -> NCAAF",
  decideLeague("NCAAB", "NCAAB", [exactCand("NCAAB", "unknown", false), exactCand("NCAAF", "fit", true)], spread(1.5)).kind,
  "switch"
);
expect(
  "exact on the other league but the code's game HAS a line it fits -> the code (both fit)",
  decideLeague("NCAAB", "NCAAB", [exactCand("NCAAB", "fit", false), exactCand("NCAAF", "fit", true)], spread(4)),
  { kind: "keep" }
);
expect(
  "no code, exact on the other league, parsed league has no line -> the other league",
  decideLeague("NCAAB", null, [exactCand("NCAAB", "unknown", false), exactCand("NCAAF", "fit", true)], spread(4)).kind,
  "switch"
);
expect(
  "no code, fits (not exact) the other league, parsed league has no line -> review as before",
  decideLeague("NCAAB", null, [exactCand("NCAAB", "unknown", false), exactCand("NCAAF", "fit", false)], spread(4)).kind,
  "review"
);
// 2026-12-18: the line names its day or its opponent (the Telegram reader's "(vs Opponent 12/19)").
const dayCand = (sport: string, onNamedDay: boolean): LeagueCandidate => ({ sport, hasGame: true, fit: "unknown", onNamedDay });
expect("named day: only the football game is on it -> NCAAF, whatever the code", decideLeague("NCAAB", "NCAAB", [dayCand("NCAAB", false), dayCand("NCAAF", true)], spread(4)).kind, "switch");
expect("named day: only the code's game is on it -> keep", decideLeague("NCAAB", "NCAAB", [dayCand("NCAAB", true), dayCand("NCAAF", false)], spread(4)), { kind: "keep" });
expect("named day: both games on it -> the usual rules (code)", decideLeague("NCAAB", "NCAAB", [dayCand("NCAAB", true), dayCand("NCAAF", true)], spread(4)), { kind: "keep" });
expect("named day: impossible number for that league -> not moved there", decideLeague("NCAAF", "NCAAF", [dayCand("NCAAF", false), dayCand("NCAAB", true)], total(44.5)).kind === "switch", false);
expect(
  "both teams named, only the football game between them -> NCAAF",
  decideLeague("NCAAB", "NCAAB", [{ sport: "NCAAB", hasGame: false, fit: "unknown", bothTeams: true }, { sport: "NCAAF", hasGame: true, fit: "unknown", bothTeams: true }], spread(4)).kind,
  "switch"
);
// 2026-12-20: the code's league with no game at all only ever refused the pick ("ncaaf Kentucky Wildcats -1", a
// basketball game). The other league's game is taken unless its posted line rules the number out.
expect(
  "one team named, only the football game, no line -> NCAAF (the code's league has no game)",
  decideLeague("NCAAB", "NCAAB", [{ sport: "NCAAB", hasGame: false, fit: "unknown" }, { sport: "NCAAF", hasGame: true, fit: "unknown" }], spread(4)).kind,
  "switch"
);
expect(
  "ncaaf Kentucky -1, no football game, fits the basketball line -> NCAAB",
  decideLeague("NCAAF", "NCAAF", [{ sport: "NCAAF", hasGame: false, fit: "unknown" }, { sport: "NCAAB", hasGame: true, fit: "fit" }], spread(-1)),
  { kind: "switch", sport: "NCAAB", reason: "the NCAAF team has no game, and the line fits the NCAAB game" }
);
expect(
  "no football game, the basketball line rules the number out -> the code stands (refused, as before)",
  decideLeague("NCAAF", "NCAAF", [{ sport: "NCAAF", hasGame: false, fit: "unknown" }, { sport: "NCAAB", hasGame: true, fit: "no" }], spread(-14.5)),
  { kind: "keep" }
);
expect(
  "no basketball game, a total impossible for football is not moved there",
  decideLeague("NCAAB", "NCAAB", [{ sport: "NCAAB", hasGame: false, fit: "unknown" }, { sport: "NCAAF", hasGame: true, fit: "unknown" }], total(145.5)).kind === "switch",
  false
);
expect("code's league fits, other says no -> the code's league", decideLeague("NCAAF", "NCAAF", [cand("NCAAF", "fit"), cand("NCAAB", "no")], spread(-6.5)), { kind: "keep" });
expect("UCLA ML with only the basketball game -> keep", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", "unknown"), cand("NCAAF", "unknown", false)], ml), { kind: "keep" });
// Partial game and team totals use the static ranges only.
expect("cbb UCLA 1H over 70.5, both games -> keep NCAAB", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", lineFit("NCAAB", total(70.5, "FIRST_HALF"), null)), cand("NCAAF", lineFit("NCAAF", total(70.5, "FIRST_HALF"), null))], total(70.5, "FIRST_HALF")), { kind: "keep" });
expect("cbb UCLA TT over 75.5, both games -> keep NCAAB", decideLeague("NCAAB", "NCAAB", [cand("NCAAB", lineFit("NCAAB", teamTotal(75.5), null)), cand("NCAAF", lineFit("NCAAF", teamTotal(75.5), null))], teamTotal(75.5)), { kind: "keep" });
expect("cbb quarter total, both games -> review (NCAAB has no quarters)", decideLeague("NCAAF", "NCAAB", [cand("NCAAF", lineFit("NCAAF", total(9.5, "FIRST_QUARTER"), null)), cand("NCAAB", lineFit("NCAAB", total(9.5, "FIRST_QUARTER"), null))], total(9.5, "FIRST_QUARTER")).kind, "review");

// ---- league codes ----
expect("codes: cbb / ncaab / ncaaf / cfb / nfl / nba / none", ["cbb Utah", "NCAAB x", "ncaaf x", "CFB x", "nfl x", "nba x", "Utah over"].map(leagueCodeIn), ["NCAAB", "NCAAB", "NCAAF", "NCAAF", "NFL", "NBA", null]);

// ---- parser: UTSA is never the Spurs; a "cbb" quarter on a football school ----
const feed = [
  { sport: "NCAAB", name: "UTSA Roadrunners", location: "UTSA" },
  { sport: "NCAAB", name: "Miami (OH) RedHawks", location: "Miami (OH)", shortName: "Miami OH" },
];
const parse = (text: string) => withCollegeCandidates(parseCatalog("Capper\n" + text, [], undefined, feed).picks);
for (const line of ["UT San Antonio Roadrunners -6.5", "UT San Antonio -7", "UTSA -7", "Texas-San Antonio -7"]) {
  const [p] = parse(line);
  expect(`"${line}": no pro-team option`, (p?.ambiguous ?? []).some((o) => o.sport === "NBA") || p?.sportName === "NBA", false);
  expect(`"${line}": asks football or basketball UTSA`, (p?.ambiguous ?? []).map((o) => o.sport + ":" + o.nickname), ["NCAAF:utsa roadrunners", "NCAAB:utsa roadrunners"]);
}
expect("San Antonio alone still offers the Spurs", (parse("San Antonio -7")[0]?.ambiguous ?? []).some((o) => o.sport === "NBA"), true);
{
  const out = parseCatalog("Capper\ncbb Miami Ohio RedHawks over 9.5 1Q", [], undefined, feed);
  const p = out.picks[0];
  expect("cbb Miami (OH) 1Q: read as the football pick, the code kept as a hint", p && [p.sportName, p.leagueHint, p.period, p.betType], ["NCAAF", "NCAAB", "FIRST_QUARTER", "TOTAL"]);
  expect("cbb Miami (OH) 1Q: not unresolved any more", out.unresolved.length, 0);
}
{
  const out = parseCatalog("Capper\ncbb Gonzaga over 30.5 1Q", [], undefined, [{ sport: "NCAAB", name: "Gonzaga Bulldogs", location: "Gonzaga" }]);
  expect("cbb quarter on a basketball-only school: still unresolved", out.unresolved.length, 1);
}

// ---- a "cbb" quarter inside a parlay or MLP: dropped as before, and the slip is held whole ----
{
  const slipFeed = [...feed, { sport: "NCAAB", name: "UCLA Bruins", location: "UCLA" }];
  const out = parseCatalog("Capper\n2 leg parlay\ncbb Miami Ohio RedHawks over 9.5 1Q\ncbb UCLA Bruins ML", [], undefined, slipFeed);
  expect("parlay leg: the quarter line goes to couldn't read, not a football pick", [out.unresolved, out.picks.map((p) => p.raw)], [["cbb Miami Ohio RedHawks over 9.5 1Q"], ["cbb UCLA Bruins ML"]]);
  expect("parlay: the slip still names both legs", out.slips.map((s) => [s.size, s.legs]), [[2, ["cbb Miami Ohio RedHawks over 9.5 1Q", "cbb UCLA Bruins ML"]]]);
  const [group] = matchSlipLegs(out.slips, out.picks.map((p, idx) => ({ p, idx })));
  const legs = group.legIdx.map((i) => (i === null ? null : out.picks[i]));
  const support = slipParlaySupport(group.slip.size, legs);
  expect("parlay with a leg missing: not importable as a parlay, marked missingLeg", [support.ok, !support.ok && support.missingLeg], [false, true]);
  expect("parlay with a leg missing: held by default - the readable leg is NOT saved on its own", effectiveSlipChoice(support, undefined), "held");
  expect("parlay with a leg missing: a parlay choice can't override the hold", effectiveSlipChoice(support, "parlay"), "held");
  expect("parlay with a leg missing: only an explicit singles choice splits it", effectiveSlipChoice(support, "singles"), "singles");
  expect("unanswered team question on a leg: held too", effectiveSlipChoice(slipParlaySupport(2, [legs[1], { ...legs[1]!, ambiguous: [] }]), undefined), "held");
  expect("an unsupported shape with every leg read (3 legs) still defaults to singles", effectiveSlipChoice(slipParlaySupport(3, [legs[1], legs[1], legs[1]]), undefined), "singles");
  expect("a complete 2-leg game-line slip still defaults to parlay", effectiveSlipChoice(slipParlaySupport(2, [legs[1], legs[1]]), undefined), "parlay");
}
{
  const slipFeed = [...feed, { sport: "NCAAB", name: "UCLA Bruins", location: "UCLA" }];
  const out = parseCatalog("Capper\ncbb Miami Ohio RedHawks over 9.5 1Q + cbb UCLA Bruins ML MLP", [], undefined, slipFeed);
  const mlp = out.slips.find((s) => s.mlp);
  expect("MLP leg: the quarter line goes to couldn't read, not a football pick", [Boolean(mlp), out.picks.some((p) => p.leagueHint), out.unresolved.some((u) => /9\.5 1Q/.test(u))], [true, false, true]);
  if (mlp) {
    const [group] = matchSlipLegs([mlp], out.picks.map((p, idx) => ({ p, idx })));
    const support = mlpSupport(mlp, group.legIdx.map((i) => (i === null ? null : out.picks[i])));
    expect("MLP with a leg missing: held whole, with why", support, { ok: false, reason: "Leg 1 isn't matched yet - see \"couldn't read\" below." });
  }
}

// ---- the paired league ----
const pick = (sportName: string, teamNicknames: string[], raw: string) => ({ sportName, teamNicknames, raw });
expect("UCLA (NCAAB) pairs with UCLA football", leagueCounterpart(pick("NCAAB", ["ucla"], "cbb UCLA ML")) && [leagueCounterpart(pick("NCAAB", ["ucla"], "cbb UCLA ML"))!.paired.sport, leagueCounterpart(pick("NCAAB", ["ucla"], "cbb UCLA ML"))!.pairedNicknames], ["NCAAF", ["ucla bruins"]]);
expect("Miami Ohio RedHawks (feed spelling) pairs", leagueCounterpart(pick("NCAAB", ["miami ohio redhawks"], "x"))?.pairedNicknames, ["miami (oh) redhawks"]);
expect("a basketball-only school has no pair", leagueCounterpart(pick("NCAAB", ["gonzaga"], "Gonzaga -5")), null);
expect("Philadelphia (city only, NFL) pairs with the 76ers", leagueCounterpart(pick("NFL", ["philadelphia eagles"], "Philadelphia -3.5"))?.pairedNicknames, ["philadelphia 76ers"]);
expect("Philadelphia Eagles (mascot written) has no pair", leagueCounterpart(pick("NFL", ["philadelphia eagles"], "Philadelphia Eagles -3.5")), null);
expect("an MLB pick has no pair", leagueCounterpart(pick("MLB", ["philadelphia phillies"], "Philadelphia -1.5")), null);

// ---- the review question round trip ----
{
  const base = parseCatalog("Capper\ncbb UCLA Bruins +14.5", [], undefined, [{ sport: "NCAAB", name: "UCLA Bruins", location: "UCLA" }]).picks[0] as ParsedPick;
  const cp = leagueCounterpart(base)!;
  const q = asLeagueQuestion(base, { key: cp.key, options: [cp.current, cp.paired] });
  expect("question: key and the two leagues", [q.ambiguousKey, q.ambiguous?.map((o) => o.sport)], ["ucla bruins", ["NCAAB", "NCAAF"]]);
  const answered = resolveAmbiguousPick(q, q.ambiguous![1]);
  expect("answered football: the parsed pick in NCAAF, marked as chosen", [answered.sportName, answered.description, answered.betType, answered.leagueChosen, answered.ambiguous], ["NCAAF", base.description, "SPREAD", true, undefined]);
  expect("signals sent with the answered pick", leagueSignalsOf(answered), { raw: "cbb UCLA Bruins +14.5", leagueChosen: true });
}

// ---- slash matchup ----
expect("sides of (Angels/Orioles)", slashSides("Over 9.5 (Angels/Orioles)"), ["angels", "orioles"]);
expect("o/u is not a matchup", slashSides("Lakers o/u 220.5"), null);
expect("written opponent matches -> fine", slashOpponentMismatch("Over 9.5 (Angels/Orioles)", "Los Angeles Angels", "Baltimore Orioles"), false);
expect("written opponent is someone else -> mismatch", slashOpponentMismatch("Over 9.5 (Angels/Orioles)", "Los Angeles Angels", "Seattle Mariners"), true);
expect("Yankees/Red Sox o8.5 against the Rays -> mismatch", slashOpponentMismatch("Yankees/Red Sox o8.5", "New York Yankees", "Tampa Bay Rays"), true);
expect("a short side (an abbreviation) is let through", slashOpponentMismatch("LAD/SF u7.5", "Los Angeles Dodgers", "Arizona Diamondbacks"), false);
expect("no slash -> nothing to check", slashOpponentMismatch("Angels over 9.5", "Los Angeles Angels", "Seattle Mariners"), false);

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nall passed");
