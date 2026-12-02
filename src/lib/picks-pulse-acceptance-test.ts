// Picks Pulse's series selection and empty-state switch (lib/picks-pulse.ts): the Momentum card's Live
// series rules - straight segments, a dotted tail only when the last point is more than 2 minutes old -
// plus green / red by the current net, the zero baseline and the count pills. Pure; no database.
// Run: npx tsx src/lib/picks-pulse-acceptance-test.ts
import { buildPulse, pulseCountPills, PULSE_CARD, PULSE_H, PULSE_W } from "@/lib/picks-pulse";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
function expect(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, a === e ? "" : `got ${a}, expected ${e}`);
}

const NOW = 10 * 3600_000;
const min = 60_000;
const pts = [
  { t: NOW - 60 * min, v: 0 },
  { t: NOW - 30 * min, v: 2 },
  { t: NOW - 1 * min, v: 1.5 },
];

expect("empty: nothing started today", buildPulse({ visible: false, points: pts, now: NOW, current: 1.5 }), null);
expect("empty: started but no point yet", buildPulse({ visible: true, points: [], now: NOW, current: 0 }), null);

const s = buildPulse({ visible: true, points: pts, now: NOW, current: 1.5 })!;
check("a line through every point, straight segments (M then L only)", /^M[\d. ]+ L[\d. ]+ L[\d. ]+$/.test(s.line), s.line);
expect("last point 1 min old: no tail", s.tail, null);
expect("green while the total is >= 0", s.tone, "green");
check("end dot is inside the art area", s.end.x >= 0 && s.end.x <= PULSE_W && s.end.y >= 0 && s.end.y <= PULSE_H);

const old = [
  { t: NOW - 60 * min, v: 0 },
  { t: NOW - 10 * min, v: 2 },
];
const t = buildPulse({ visible: true, points: old, now: NOW, current: -1 })!;
check("last point 10 min old: dotted tail to now at the current value", !!t.tail && t.tail.startsWith("M") && t.tail.includes(" L"), String(t.tail));
expect("red while the total is < 0", t.tone, "red");
check("the end dot sits at the tail's end (the current value, lower than the last point)", t.end.y > buildPulse({ visible: true, points: old, now: NOW, current: 2 })!.end.y);
check("zero baseline drawn when the range crosses 0", t.zeroY !== null);

const edge = buildPulse({ visible: true, points: [{ t: NOW - 2 * min, v: 1 }], now: NOW, current: 1 })!;
expect("exactly 2 minutes old: still no tail (more than 2 minutes only)", edge.tail, null);
const over = buildPulse({ visible: true, points: [{ t: NOW - 2 * min - 1, v: 1 }], now: NOW, current: 1 })!;
check("just over 2 minutes: tail", over.tail !== null);
const flat = buildPulse({ visible: true, points: [{ t: NOW - 5 * min, v: 0 }], now: NOW - 4 * min, current: 0 })!;
expect("a single flat point at 0 still plots (green)", flat.tone, "green");

// The desktop card's geometry: a zero line and a tinted area are always drawable.
const card = buildPulse({ visible: true, points: pts, now: NOW, current: 1.5 }, PULSE_CARD)!;
check("card: end dot inside the plot box", card.end.x >= 0 && card.end.x <= PULSE_CARD.w && card.end.y >= 0 && card.end.y <= PULSE_CARD.h);
check("card: line keeps padX in from the edges", /^M16 /.test(card.line), card.line);
check("card: all >= 0, so zero sits at the bottom edge (baseY = h - padY)", card.baseY === PULSE_CARD.h - PULSE_CARD.padY, String(card.baseY));
check("card: area closes down to the zero line", card.area.endsWith(" " + card.baseY + " Z") && card.area.startsWith(card.line.slice(0, 5)), card.area);
const neg = buildPulse({ visible: true, points: old, now: NOW, current: -1 }, PULSE_CARD)!;
expect("card: red while the total is below 0", neg.tone, "red");
expect("card: zero inside the range: baseY = zeroY", neg.baseY, neg.zeroY);
check("card: the area includes the dotted tail's end (closes at the end dot's x)", neg.area.includes("L" + neg.end.x + " " + neg.baseY), neg.area);

expect(
  "count pills: zeros left out, order winning / losing / pending",
  pulseCountPills({ winning: 5, losing: 1, tied: 0, pending: 6, awaitingGrade: 0, settled: 3 }).map((p) => p.label),
  ["5 winning", "1 losing", "6 pending"]
);
expect("count pills: all zero -> none", pulseCountPills({ winning: 0, losing: 0, tied: 0, pending: 0, awaitingGrade: 0, settled: 4 }), []);

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
