// A capper's MLP stored and graded as ONE pick (lib/mlp.ts): server-side rules. Pure - the prisma singleton's methods
// are swapped for in-memory fakes over picks / legs / pick_recipients. Run with:
//   npx tsx src/server/data/mlp-pick-acceptance-test.ts
//
//   1. Storage: the insert writes the pick row WITHOUT its legs, then the legs with the new pick's id (one INSERT),
//      each with its own league; a recipient copy row carries the same legs. parlay_bets is never touched.
//   2. The pick row (mlpPickRow): price stated else combined, earliest leg's time, FIRST leg's league, placeholders.
//   3. Grading a leg settles the MLP: one loss = LOSS; a push drops out and the win is repriced; waiting legs keep it
//      PENDING; a pass never overwrites an MLP already settled.
//   4. A fuzzy correction re-settles a settled MLP (and reprices back), unless the user graded the pick by hand.
//   5. A manual leg grade re-settles even after the MLP settled, and carries to recipient copies' same leg.
//   6. A leg's game line is graded with its stored side (legOutcome -> resolveOutcome).
//   7. The singles pass never takes an MLP; the slip / generator read never returns one; league records exclude it,
//      the overall record keeps it; its category is in no chip set.
import { prisma } from "@/lib/prisma";
import { insertPicksInTransaction, type MlpLegInsert } from "@/server/data/subscriptions";
import { mlpPickRow } from "@/server/data/mlp-import";
import { legOutcome, recomputeMlpPick } from "@/server/data/parlay-grading";
import { updateLegStatus } from "@/server/data/parlays";
import { dueCandidateSql } from "@/server/data/grading";
import { getOwnedSlipPickRows } from "@/server/data/parlay-slip-picks";
import { windowTotalsSelect } from "@/server/data/capper-list-aggregates";
import { ALL_CATEGORY_KEYS, chipSetForLeague, pickCategory } from "@/server/data/stats";
import { loadMlpLegs } from "@/server/data/picks-ledger-rows";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

function patch(path: string, fn: unknown) {
  const [model, method] = path.split(".");
  ((prisma as unknown as Record<string, Record<string, unknown>>)[model] as Record<string, unknown>)[method] = fn;
}

type PickRow = {
  id: string;
  userId: string;
  betType: string;
  status: string;
  odds: number;
  oddsSource: string | null;
  gradedAt: Date | null;
  gradedViaFuzzyMatch: boolean | null;
  isRecipientCopy: boolean;
  sourcePickId: string | null;
};
type LegRow = { id: string; pickId: string | null; parlayBetId: string | null; legIndex: number; status: string; odds: number | null; gradedViaFuzzyMatch: boolean | null; gradedAt: Date | null };

let picks: PickRow[] = [];
let legs: LegRow[] = [];
let recipients: { sourceUserId: string; recipientUserId: string }[] = [];
const parlayCalls: string[] = [];

const pick = (id: string, over: Partial<PickRow> = {}): PickRow => ({
  id,
  userId: "u1",
  betType: "MLP",
  status: "PENDING",
  odds: 264,
  oddsSource: "MARKET",
  gradedAt: null,
  gradedViaFuzzyMatch: null,
  isRecipientCopy: false,
  sourcePickId: null,
  ...over,
});
const leg = (id: string, pickId: string, legIndex: number, status: string, odds: number | null): LegRow => ({
  id,
  pickId,
  parlayBetId: null,
  legIndex,
  status,
  odds,
  gradedViaFuzzyMatch: null,
  gradedAt: null,
});

const matches = (row: Record<string, unknown>, where: Record<string, unknown>): boolean =>
  Object.entries(where).every(([k, v]) => {
    if (k === "OR") return (v as Record<string, unknown>[]).some((w) => matches(row, w));
    if (v && typeof v === "object" && !(v instanceof Date)) {
      const o = v as Record<string, unknown>;
      if ("in" in o) return (o.in as unknown[]).includes(row[k]);
      if ("not" in o) return row[k] !== o.not;
      if (k === "pick") return picks.some((p) => p.id === row.pickId && matches(p, o));
      if (k === "parlayBet") return false;
      return false;
    }
    return row[k] === v;
  });

patch("pick.findUnique", async ({ where }: { where: { id: string } }) => picks.find((p) => p.id === where.id) ?? null);
patch("pick.findMany", async ({ where }: { where: Record<string, unknown> }) => picks.filter((p) => matches(p, where)));
patch("pick.updateMany", async ({ where, data }: { where: Record<string, unknown>; data: Partial<PickRow> }) => {
  const hit = picks.filter((p) => matches(p, where));
  for (const p of hit) Object.assign(p, data);
  return { count: hit.length };
});
patch("leg.findMany", async ({ where }: { where: Record<string, unknown> }) =>
  legs.filter((l) => matches(l, where)).sort((a, b) => a.legIndex - b.legIndex)
);
patch("leg.findFirst", async ({ where }: { where: Record<string, unknown> }) => legs.find((l) => matches(l, where)) ?? null);
patch("leg.update", async ({ where, data }: { where: { id: string }; data: Partial<LegRow> }) => Object.assign(legs.find((l) => l.id === where.id)!, data));
patch("leg.updateMany", async ({ where, data }: { where: Record<string, unknown>; data: Partial<LegRow> }) => {
  const hit = legs.filter((l) => matches(l, where));
  for (const l of hit) Object.assign(l, data);
  return { count: hit.length };
});
patch("pickRecipient.findMany", async ({ where }: { where: { sourceUserId: string } }) => recipients.filter((r) => r.sourceUserId === where.sourceUserId));
for (const m of ["findUnique", "findMany", "updateMany", "create"]) patch("parlayBet." + m, async () => (parlayCalls.push(m), m === "findMany" ? [] : null));

const T1 = new Date("2026-10-30T23:00:00Z");
const T2 = new Date("2026-10-30T23:30:00Z");
const legInsert = (sportName: string, gameTime: Date, odds: number | null, over: Partial<MlpLegInsert> = {}): MlpLegInsert => ({
  sportName,
  homeTeam: "Home",
  awayTeam: "Away",
  betType: "MONEYLINE",
  betDetail: "Home ML",
  odds,
  line: null,
  period: "FULL_GAME",
  gameTime,
  pickedSide: "HOME",
  playerName: null,
  propMarket: null,
  gameNumber: null,
  ...over,
});

async function main() {
  console.log("---- 1. storage ----");
  {
    const calls: { createMany?: unknown[]; legs?: unknown[]; parlay: number } = { parlay: 0 };
    const sports = [
      { id: "s-nba", name: "NBA" },
      { id: "s-ncaaf", name: "NCAAF" },
    ];
    const tx = {
      $queryRaw: async () => [],
      sport: {
        findMany: async () => sports,
        findFirst: async ({ where }: { where: { name: { equals: string } } }) => sports.find((s) => s.name === where.name.equals) ?? null,
      },
      pick: { createManyAndReturn: async ({ data }: { data: unknown[] }) => ((calls.createMany = data), data.map((_, i) => ({ id: "new" + i }))) },
      leg: { createMany: async ({ data }: { data: unknown[] }) => ((calls.legs = data), { count: data.length }) },
      parlayBet: { create: async () => (calls.parlay++, null) },
    };
    const legRows = [legInsert("NBA", T1, -150), legInsert("NBA", T2, 120), legInsert("NCAAF", T2, -300)];
    const row = mlpPickRow({ capperName: "Cap", units: 1, lineText: "Hornets ML + Knicks ML + Baylor ML MLP", statedOdds: null, legs: [] }, legRows)!;
    const { capperName: _c, sportName: _s, overrideDuplicate: _o, raw: _r, ...rest } = row;
    const res = await insertPicksInTransaction(
      tx as never,
      "u1",
      2,
      async () => [
        { ...rest, capperId: "c1", sportId: "s-nba" },
        { ...rest, capperId: "c1", sportId: "s-nba", isRecipientCopy: true, sourcePickId: "new0" },
      ],
      { bypassPickLimit: true }
    );
    expect("two pick rows created", res.allowed && res.created.length, 2);
    const created = calls.createMany as Record<string, unknown>[];
    expect("the pick rows carry no legs field", created.map((r) => "mlpLegs" in r), [false, false]);
    expect("the pick rows are MLP, category MLP", created.map((r) => [r.betType, r.category]), [
      ["MLP", "MLP"],
      ["MLP", "MLP"],
    ]);
    const written = calls.legs as Record<string, unknown>[];
    expect(
      "legs written with their pick's id, in order, each with its own league",
      written.map((l) => [l.pickId, l.legIndex, l.sportId]),
      [
        ["new0", 0, "s-nba"],
        ["new0", 1, "s-nba"],
        ["new0", 2, "s-ncaaf"],
        ["new1", 0, "s-nba"],
        ["new1", 1, "s-nba"],
        ["new1", 2, "s-ncaaf"],
      ]
    );
    expect("no leg row carries a league name or a parlay", written.some((l) => "sportName" in l || l.parlayBetId), false);
    expect("parlay_bets never touched", calls.parlay, 0);
  }

  console.log("---- 2. the pick row ----");
  {
    const legRows = [legInsert("NFL", T2, -110), legInsert("NBA", T1, -110)];
    const row = mlpPickRow({ capperName: "Cap", units: 2, lineText: "49ers +10.5 + Over 42.5 MLP", statedOdds: null, legs: [] }, legRows)!;
    expect("combined price, first leg's league, earliest leg's time, placeholders, units", [row.odds, row.oddsSource, row.sportName, row.gameTime.toISOString(), row.homeTeam, row.awayTeam, row.units, row.betDetail], [264, "MARKET", "NFL", T1.toISOString(), "2-leg MLP", "-", 2, "49ers +10.5 + Over 42.5 MLP"]);
    const stated = mlpPickRow({ capperName: "Cap", units: 1, lineText: "A + B MLP +250", statedOdds: 250, legs: [] }, legRows)!;
    expect("stated price kept", [stated.odds, stated.oddsSource], [250, "STATED"]);
    expect("an unusable written price: no row", mlpPickRow({ capperName: "Cap", units: 1, lineText: "x", statedOdds: 50, legs: [] }, legRows), null);
    // A leg with no price recorded at its exact line and side (Leg.odds NULL).
    const unpriced = [legInsert("NFL", T1, null), legInsert("NFL", T1, -105)];
    const statedWithNull = mlpPickRow({ capperName: "Cap", units: 1, lineText: "Lions +12.5 + Over 47.5 MLP -118", statedOdds: -118, legs: [] }, unpriced)!;
    expect("unpriced leg + written price: the written price, STATED, the leg stays NULL", [statedWithNull.odds, statedWithNull.oddsSource, statedWithNull.mlpLegs?.map((l) => l.odds)], [-118, "STATED", [null, -105]]);
    const noPrice = mlpPickRow({ capperName: "Cap", units: 1, lineText: "Lions +12.5 + Over 47.5 MLP", statedOdds: null, legs: [] }, unpriced)!;
    expect("unpriced leg, no written price: imported at the -110 placeholder marked DEFAULTED (as an unpriced single)", [noPrice.odds, noPrice.oddsSource], [-110, "DEFAULTED"]);
  }

  console.log("---- 2b. storage keeps a NULL leg price ----");
  {
    let written: Record<string, unknown>[] = [];
    const tx = {
      $queryRaw: async () => [],
      sport: { findMany: async () => [{ id: "s-nfl", name: "NFL" }], findFirst: async () => ({ id: "s-nfl", name: "NFL" }) },
      pick: { createManyAndReturn: async ({ data }: { data: unknown[] }) => data.map((_, i) => ({ id: "n" + i })) },
      leg: { createMany: async ({ data }: { data: Record<string, unknown>[] }) => ((written = data), { count: data.length }) },
    };
    const row = mlpPickRow({ capperName: "Cap", units: 1, lineText: "A + B MLP -118", statedOdds: -118, legs: [] }, [legInsert("NFL", T1, null), legInsert("NFL", T1, -105)])!;
    const { capperName: _c, sportName: _s, overrideDuplicate: _o, raw: _r, ...rest } = row;
    await insertPicksInTransaction(tx as never, "u1", 1, async () => [{ ...rest, capperId: "c1", sportId: "s-nfl" }], { bypassPickLimit: true });
    expect("the leg rows are written with odds NULL / the recorded price", written.map((l) => l.odds), [null, -105]);
  }

  console.log("---- 3. grading settles ----");
  picks = [pick("m1")];
  legs = [leg("a", "m1", 0, "WIN", -110), leg("b", "m1", 1, "PENDING", -110)];
  expect("one leg still pending: nothing written", await recomputeMlpPick("m1", "grade"), null);
  expect("still PENDING", picks[0].status, "PENDING");
  legs[1].status = "LOSS";
  expect("one loss = LOSS (user returned)", await recomputeMlpPick("m1", "grade"), "u1");
  expect("LOSS, graded, price unchanged", [picks[0].status, picks[0].gradedAt !== null, picks[0].odds], ["LOSS", true, 264]);
  legs[1].status = "WIN";
  expect("a pass never overwrites a settled MLP", [await recomputeMlpPick("m1", "grade"), picks[0].status], [null, "LOSS"]);

  picks = [pick("m2", { odds: 1004 })];
  legs = [leg("a", "m2", 0, "WIN", 150), leg("b", "m2", 1, "PUSH", -110), leg("c", "m2", 2, "WIN", 100)];
  await recomputeMlpPick("m2", "grade");
  expect("a push drops out: WIN repriced to the winners (+150 x +100 = +400)", [picks[0].status, picks[0].odds], ["WIN", 400]);
  picks = [pick("m3", { odds: 250, oddsSource: "STATED" })];
  legs = [leg("a", "m3", 0, "PUSH", -110), leg("b", "m3", 1, "PUSH", -110)];
  await recomputeMlpPick("m3", "grade");
  expect("every leg pushed = PUSH, price stands", [picks[0].status, picks[0].odds], ["PUSH", 250]);

  console.log("---- 3b. a push with an unpriced leg keeps the stated price ----");
  picks = [pick("m6", { odds: -118, oddsSource: "STATED" })];
  legs = [leg("a", "m6", 0, "WIN", null), leg("b", "m6", 1, "PUSH", -110), leg("c", "m6", 2, "WIN", 150)];
  await recomputeMlpPick("m6", "grade");
  expect("WIN, not repriced: the stated -118 stands", [picks[0].status, picks[0].odds], ["WIN", -118]);
  picks = [pick("m7", { odds: -110, oddsSource: "DEFAULTED" })];
  legs = [leg("a", "m7", 0, "LOSS", null), leg("b", "m7", 1, "WIN", -105)];
  await recomputeMlpPick("m7", "grade");
  expect("an unpriced (DEFAULTED) MLP settles; its price is not made up from part of the legs", [picks[0].status, picks[0].odds], ["LOSS", -110]);

  console.log("---- 4. fuzzy correction re-settles ----");
  picks = [pick("m4", { status: "WIN", odds: 400, gradedAt: T1 })];
  legs = [leg("a", "m4", 0, "WIN", 150), leg("b", "m4", 1, "WIN", -110), leg("c", "m4", 2, "WIN", 100)];
  expect("a corrected push leg (now WIN) re-settles and reprices from every leg (+150 x -110 x +100 = +855)", [await recomputeMlpPick("m4", "correction"), picks[0].status, picks[0].odds], ["u1", "WIN", 855]);
  legs[1].status = "LOSS";
  await recomputeMlpPick("m4", "correction");
  expect("a corrected leg turns a settled WIN into LOSS, gradedAt kept", [picks[0].status, picks[0].gradedAt?.toISOString()], ["LOSS", T1.toISOString()]);
  picks = [pick("m5", { status: "WIN", gradedAt: T1, gradedViaFuzzyMatch: false })];
  legs = [leg("a", "m5", 0, "LOSS", -110), leg("b", "m5", 1, "WIN", -110)];
  expect("a pick the user graded by hand is left alone by a correction", [await recomputeMlpPick("m5", "correction"), picks[0].status], [null, "WIN"]);

  console.log("---- 5. manual leg grade ----");
  picks = [
    pick("src", { status: "WIN", gradedAt: T1 }),
    pick("copy", { userId: "u2", status: "PENDING", isRecipientCopy: true, sourcePickId: "src" }),
    pick("other", { userId: "u3" }),
  ];
  legs = [
    leg("s0", "src", 0, "WIN", -110),
    leg("s1", "src", 1, "WIN", -110),
    leg("c0", "copy", 0, "WIN", -110),
    leg("c1", "copy", 1, "PENDING", -110),
    leg("o0", "other", 0, "PENDING", -110),
  ];
  recipients = [{ sourceUserId: "u1", recipientUserId: "u2" }];
  const changed = await updateLegStatus("u1", "s1", "LOSS");
  expect("source re-settled after it was settled", [picks[0].status, legs[1].status, legs[1].gradedViaFuzzyMatch], ["LOSS", "LOSS", false]);
  expect("the copy's same leg carried, the copy settled", [legs[3].status, picks[1].status], ["LOSS", "LOSS"]);
  expect("users to refresh", changed.sort(), ["u1", "u2"]);
  let refused = "";
  await updateLegStatus("u1", "o0", "WIN").catch((e: Error) => (refused = e.message));
  expect("another user's leg is refused", refused, "Leg not found.");
  await updateLegStatus("u1", "s1", "PENDING");
  expect("a leg back to PENDING reopens the MLP", [picks[0].status, picks[0].gradedAt], ["PENDING", null]);
  expect("parlay_bets never touched by MLP grading", parlayCalls, []);

  console.log("---- 6. leg outcome ----");
  const game = { homeTeam: "Wizards", awayTeam: "Hornets", homeScore: 95, awayScore: 79, firstFiveHomeScore: null, firstFiveAwayScore: null, firstInningHomeScore: null, firstInningAwayScore: null, linescoreJson: null, externalId: "x" };
  const hornets = { pickId: "m", betType: "MONEYLINE" as const, betDetail: "Hornets ML", homeTeam: "Wizards", awayTeam: "Hornets", period: "FULL_GAME" as const, line: null, pickedSide: "AWAY" as const, playerName: null, propMarket: null };
  expect("Hornets ML (away) lost 79-95", await legOutcome(hornets, game, "NBA"), "LOSS");
  expect("the stored side decides it", await legOutcome({ ...hornets, pickedSide: "HOME", betDetail: "Wizards ML" }, game, "NBA"), "WIN");

  console.log("---- 6b. /picks shows an unpriced leg as a dash ----");
  {
    patch("leg.findMany", async () => [
      { id: "l0", pickId: "p", homeTeam: "Buffalo Bills", awayTeam: "Detroit Lions", betType: "SPREAD", betDetail: "Lions +12.5", line: 12.5, period: "FULL_GAME", pickedSide: "AWAY", odds: null, status: "WIN", gameTime: T1, sport: { name: "NFL" } },
      { id: "l1", pickId: "p", homeTeam: "Buffalo Bills", awayTeam: "Detroit Lions", betType: "TOTAL", betDetail: "Over 47.5", line: 47.5, period: "FULL_GAME", pickedSide: null, odds: -118, status: "WIN", gameTime: T1, sport: { name: "NFL" } },
    ]);
    const byPick = await loadMlpLegs([{ id: "p", betType: "MLP" }]);
    expect("leg prices on the row: a dash for no recorded price", byPick.get("p")?.map((l) => l.oddsText), ["—", "-118"]);
  }

  console.log("---- 7. exclusions ----");
  expect("singles pass skips MLP", dueCandidateSql(T1).strings.join("?").includes(`p."betType" <> 'MLP'`), true);
  let slipWhere: unknown = null;
  patch("pick.findMany", async (args: { where: unknown }) => ((slipWhere = args.where), []));
  await getOwnedSlipPickRows("u1", ["p1"]);
  expect("slip / generator read never returns an MLP", (slipWhere as { betType: unknown }).betType, { not: "MLP" });
  const sqlText = (s: { strings: readonly string[] }) => s.strings.join("?");
  expect("a league record excludes MLP", sqlText(windowTotalsSelect({ userId: "u1", sportName: "NBA" })).includes(`"betType" <> 'MLP'`), true);
  expect("a per-league breakdown excludes MLP", sqlText(windowTotalsSelect({ userId: "u1", groupBySport: true })).includes(`"betType" <> 'MLP'`), true);
  expect("the overall record keeps MLP", sqlText(windowTotalsSelect({ userId: "u1" })).includes("MLP"), false);
  expect(
    "category MLP, in no chip set and no category key list",
    [
      pickCategory({ betType: "MLP", period: "FULL_GAME", betDetail: "x", odds: 264, line: null, sportName: "NBA", pickedSide: null, mlFavoredSide: null, oddsSource: null, propMarket: null }),
      ["NBA", "NFL", "MLB", "NHL", "NCAAF", "NCAAB"].some((s) => chipSetForLeague(s).includes("MLP")),
      ALL_CATEGORY_KEYS.includes("MLP"),
    ],
    ["MLP", false, false]
  );

  console.log(`\n${failures === 0 ? "ALL PASS" : failures + " FAILURE(S)"}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
