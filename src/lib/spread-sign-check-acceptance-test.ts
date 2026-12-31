// spread-sign-check.ts: when an imported spread's sign is corrected, held, or left alone. Pure, no DB, no network.
// Cases are the real December 2026 picks that motivated it (scratch review of this month's spreads) plus the
// legitimate line moves the rule must NOT touch. Run with:
//   npx tsx src/lib/spread-sign-check-acceptance-test.ts
import {
  consensusSpreadPoint,
  flipSpreadSignInText,
  signDoubtNote,
  signSlipNote,
  spreadSignVerdict,
  textNamesTeam,
} from "./spread-sign-check";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

// ---- slips: corrected without asking ----
expect("A&M +34.5 vs market -36.5 is a slip, saved -34.5", spreadSignVerdict(34.5, -36.5), { kind: "slip", corrected: -34.5 });
expect("A&M +34.5 vs market -35.5 is a slip", spreadSignVerdict(34.5, -35.5), { kind: "slip", corrected: -34.5 });
expect("North Texas +12.5 vs market -11.5 is a slip", spreadSignVerdict(12.5, -11.5), { kind: "slip", corrected: -12.5 });
expect("a dog posted as a favorite: -9 vs market +8.5 is a slip", spreadSignVerdict(-9, 8.5), { kind: "slip", corrected: 9 });
expect("exactly at the 6-point floor: +6 vs -6 is a slip", spreadSignVerdict(6, -6), { kind: "slip", corrected: -6 });

// ---- doubts: opposite sign, not clearly a slip ----
expect("small flip, line could have moved: +5 vs -5 is a doubt", spreadSignVerdict(5, -5), { kind: "doubt" });
expect("teaser-sized number on a big favorite: +1.5 vs -7.5 is a doubt", spreadSignVerdict(1.5, -7.5), { kind: "doubt" });
expect("flipped far off a big line: +4.5 vs -11 is a doubt", spreadSignVerdict(4.5, -11), { kind: "doubt" });

// ---- left alone ----
expect("same sign: -34.5 vs -36.5", spreadSignVerdict(-34.5, -36.5), { kind: "ok" });
expect("same sign dog: +7 vs +7.5", spreadSignVerdict(7, 7.5), { kind: "ok" });
expect("line moved across zero by a point: +1.5 vs -1", spreadSignVerdict(1.5, -1), { kind: "ok" });
expect("+1 vs -1.5 (gap 2.5) is ok", spreadSignVerdict(1, -1.5), { kind: "ok" });
expect("pick'em posted", spreadSignVerdict(0, -3), { kind: "ok" });
expect("pick'em market", spreadSignVerdict(3, 0), { kind: "ok" });
expect("not a number", spreadSignVerdict(NaN, -3), { kind: "ok" });

// ---- consensus ----
expect("median, odd count", consensusSpreadPoint([-36.5, -35.5, -36.5]), -36.5);
expect("median, even count", consensusSpreadPoint([-35.5, -36.5]), -36);
expect("one odd book does not decide it", consensusSpreadPoint([-36.5, -36.5, -36.5, 36.5]), -36.5);
expect("no books", consensusSpreadPoint([]), null);

// ---- the text names the matched team ----
expect("A&M named", textNamesTeam("Texas A&M Aggies +34.5", "Texas A&M Aggies"), true);
expect("North Texas named by school", textNamesTeam("North Texas +12.5", "North Texas Mean Green"), true);
expect("mascot alone names it", textNamesTeam("Aggies -34.5", "Texas A&M Aggies"), true);
expect("LMU text does not name Wyoming (wrong side matched)", textNamesTeam("Loyola Marymount +7.5", "Wyoming Cowboys"), false);
expect("a shared word alone does not count", textNamesTeam("South Dakota +7", "South Alabama Jaguars"), false);

// ---- text ----
expect("flip +", flipSpreadSignInText("Texas A&M Aggies +34.5"), "Texas A&M Aggies -34.5");
expect("flip -", flipSpreadSignInText("Navy Midshipmen -2"), "Navy Midshipmen +2");
expect("only the first signed number", flipSpreadSignInText("Lakers +4 (-110)"), "Lakers -4 (-110)");
expect("keeps the doubleheader marker", flipSpreadSignInText("Cubs +1.5 (G2)"), "Cubs -1.5 (G2)");
expect("no signed number", flipSpreadSignInText("Lakers PK"), null);

expect(
  "slip note",
  signSlipNote("Texas A&M Aggies", 34.5, -34.5, -36.5),
  "Spread sign corrected at import: posted +34.5, saved -34.5 (the market had Texas A&M Aggies at -36.5)."
);
expect("doubt note", signDoubtNote("Lakers", 4, -2.5), "Posted +4, but the market has Lakers at -2.5. Check the sign before logging it.");

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nAll spread-sign-check tests passed");
