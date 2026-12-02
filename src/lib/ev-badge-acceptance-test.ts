// Proof for ev-badge.ts (the +EV badge's view model) and, at source level, that every pick card renders the one shared
// EvBadge component and every page gets EV by adding columns to a select it already runs.
// Run: npx tsx src/lib/ev-badge-acceptance-test.ts
// Exits non-zero if any assertion fails.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EV_BADGE_SELECT, evBadgeData, evBadgeView, formatEvPct, type EvBadgeColumns } from "./ev-badge";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const cols = (over: Partial<EvBadgeColumns> = {}): EvBadgeColumns & { betType: string; line: number | null } => ({
  evStatus: "positive",
  evImportPct: 4.04,
  evCurrentPct: 4.04,
  evFairProb: 0.61,
  evSource: "consensus",
  evCheckedAt: new Date("2026-12-01T23:40:00Z"),
  evSharpLine: null,
  evSharpOdds: null,
  betType: "MONEYLINE",
  line: null,
  ...over,
});

// ---- formatting ----
check("+4.0%", formatEvPct(4.04) === "+4.0%");
check("real minus sign", formatEvPct(-1.24) === "−1.2%");
check("rounds to zero without a sign", formatEvPct(0.04) === "0.0%" && formatEvPct(-0.04) === "0.0%");

// ---- which statuses get a badge ----
check("negative -> no data, no badge", evBadgeData(cols({ evStatus: "negative", evCurrentPct: -2 })) === null);
check("unavailable -> no data", evBadgeData(cols({ evStatus: "unavailable", evCurrentPct: null, evImportPct: null })) === null);
check("no EV (null status) -> no data", evBadgeData(cols({ evStatus: null })) === null);
check("unknown status string -> no data", evBadgeData(cols({ evStatus: "weird" })) === null);
check("evBadgeView(null) -> null", evBadgeView(null) === null);

// ---- positive ----
{
  const d = evBadgeData(cols())!;
  check("checkedAt as ISO", d.checkedAt === "2026-12-01T23:40:00.000Z");
  const v = evBadgeView(d)!;
  check("positive text", v.status === "positive" && v.text === "+4.0%" && v.struck === null);
  check("fair probability line", v.fairText === "Fair probability 61.0%");
  check("consensus source line", v.sourceText === "Source: consensus of 3+ books");
  check("aria label", v.ariaLabel === "+4.0% expected value");
  const epoch = evBadgeData(cols({ evCheckedAt: Date.parse("2026-12-01T23:40:00Z") }))!;
  check("epoch-ms checkedAt (capper page json) -> ISO", epoch.checkedAt === "2026-12-01T23:40:00.000Z");
}

// ---- confirmed ----
{
  const v = evBadgeView(evBadgeData(cols({ evStatus: "confirmed", evCurrentPct: 3.1, evSource: "pinnacle", evSharpOdds: -150 })))!;
  check("confirmed shows the current number", v.status === "confirmed" && v.text === "+3.1%");
  check("pinnacle source line", v.sourceText === "Source: Pinnacle (no-vig)");
  check("confirmed: no moved line", v.movedText === null);
}

// ---- flipped ----
{
  const v = evBadgeView(evBadgeData(cols({ evStatus: "flipped", evImportPct: 4.0, evCurrentPct: -1.2, evSource: "pinnacle", evSharpOdds: -135 })))!;
  check("flipped: import struck, current shown", v.struck === "+4.0%" && v.text === "−1.2%");
  check("flipped ML: Pinnacle's new price", v.movedText === "Pinnacle now −135", String(v.movedText));
  const sp = evBadgeView(
    evBadgeData({ ...cols({ evStatus: "flipped", evImportPct: 2.5, evCurrentPct: -0.8, evSharpLine: -3.5, evSharpOdds: -110 }), betType: "SPREAD", line: -2.5 })
  )!;
  check("flipped spread with a moved line", sp.movedText === "Line moved to −3.5 (−110)", String(sp.movedText));
  const tot = evBadgeView(evBadgeData({ ...cols({ evStatus: "flipped", evImportPct: 1, evCurrentPct: -1, evSharpLine: 6.5, evSharpOdds: 105 }), betType: "TOTAL", line: 6.5 }))!;
  check("flipped total at the same line: price", tot.movedText === "Pinnacle now 6.5 +105", String(tot.movedText));
  const noImport = evBadgeView(evBadgeData(cols({ evStatus: "flipped", evImportPct: null, evCurrentPct: -1 })))!;
  check("flipped with no import number: nothing struck", noImport.struck === null && noImport.text === "−1.0%");
  check("flipped aria", v.ariaLabel.startsWith("No longer plus EV: was +4.0%"));
}

// ---- wiring: one shared component, columns added to existing selects only ----
{
  check("EV_BADGE_SELECT has the 8 columns", Object.keys(EV_BADGE_SELECT).length === 8);
  const picks = src("src/server/data/picks.ts");
  check("board select and /picks select spread EV_BADGE_SELECT", (picks.match(/\.\.\.EV_BADGE_SELECT/g) ?? []).length === 2);
  for (const f of [
    "src/components/live/pick-card.tsx",
    "src/components/picks/pick-ledger.tsx",
    "src/components/dashboard/recent-pick-row.tsx",
    // The game page list renders it through EvPickLine (checked below).
    "src/components/picks/ev-pick-line.tsx",
  ]) {
    check(`${f} renders the shared EvBadge`, /<EvBadge\b/.test(src(f)) && src(f).includes('from "@/components/picks/ev-badge"'));
  }
  const badge = src("src/components/picks/ev-badge.tsx");
  check("badge never wraps", badge.includes("whitespace-nowrap"));
  check("'EV' hidden below 500px", badge.includes("hidden min-[500px]:inline"));
  check("details are absolutely positioned (no height change)", /absolute left-0 top-full/.test(badge));
  check("no polling / no fetch in the badge", !/setInterval|fetch\(|useSafePoll/.test(badge));
  // Capper page recent row: icon-only below 400px, the number moved into the popover. Nobody else opts in.
  check("badge has the icon-only-below-400 mode", badge.includes("iconOnlyBelow400") && badge.includes("max-[399px]:hidden") && /min-\[400px\]:hidden/.test(badge));
  // Flipped below 500px: the current number only (struck import number hidden), and the popover says what it was.
  check("flipped: struck import number hidden below 500px", /<s className=\{wide \+ "opacity-70 max-\[499px\]:hidden"\}>\{view\.struck\}<\/s>/.test(badge));
  check("flipped: popover 'Was … at import' line below 500px only", /<span className="block min-\[500px\]:hidden">Was \{view\.struck\} at import<\/span>/.test(badge));
  check("flipped: popover first line no longer repeats the struck number", !/<s className="mr-1/.test(badge));
  check("recent row uses icon-only",src("src/components/dashboard/recent-pick-row.tsx").includes("<EvBadge ev={pick.ev} iconOnlyBelow400 />"));
  for (const f of ["src/components/live/pick-card.tsx", "src/components/picks/pick-ledger.tsx", "src/components/picks/ev-pick-line.tsx"]) {
    check(`${f} keeps the full badge`, !src(f).includes("iconOnlyBelow400"));
  }
  // Game page list: the badge-less row's markup is main's, and a badge row is sized by an invisible copy of it.
  const game = src("src/app/(app)/live/[gameId]/page.tsx");
  check("game page badge row uses EvPickLine", game.includes("<EvPickLine"));
  check(
    "game page badge-less row is main's markup",
    game.includes('<div className="mt-0.5 text-xs text-muted-foreground">\n                        {formatPickLabel(pick.betDetail, pick.betType, pick.line) ?? betTypeLabel(pick.betType)} -{" "}'.replace(/\n/g, game.includes("\r\n") ? "\r\n" : "\n"))
  );
  const line = src("src/components/picks/ev-pick-line.tsx");
  check("EvPickLine: invisible sizer + size-contained overlay", line.includes("invisible col-start-1 row-start-1") && line.includes("[container-type:size]"));
  const card = src("src/components/live/pick-card.tsx");
  check("card highlight classes unchanged", card.includes("border-[#86D5A4] bg-[#ECFAF1] ring-1 ring-[#86D5A4]/60"));
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
