// Admin stretch readout's query (getUniqueHourlyNet) against the Today view's app-code Unique rule
// (momentum.ts uniqueMomentumEvents) on the SAME fixture picks in a real database:
//   - each settle hour's net equals the TS rule's events summed into that hour;
//   - hand-worked hours: duplicate losses count once (averaged), majority result wins, a tie or a PUSH
//     majority moves nothing, a bet lands at the EARLIEST grade of its winning copies, PENDING is ignored,
//     picks graded before `since` and other users' picks are excluded.
//
// Everything runs inside one interactive transaction that is rolled back - no row survives the test.
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/momentum-stretches-acceptance-test.ts
//   (DATABASE_URL must be localhost; npm test runs it the same way)
import type { Prisma } from "@prisma/client";
import { uniqueMomentumEvents, type UniqueMomentumPick } from "@/lib/momentum";
import { withUniqueKey } from "@/lib/pick-unique-key";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const close = (a: number, b: number) => Math.abs(a - b) < 1e-6;

function isLocal(url: string | undefined): boolean {
  try {
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url ?? "").hostname);
  } catch {
    return false;
  }
}

const PREFIX = "__MomStretch__";
const H = 3600000;
const MIN = 60000;
const BASE = Date.UTC(2026, 10, 20, 0); // hour 0 of the fixtures
const SINCE = new Date(BASE);
const hr = (h: number, min = 0) => new Date(BASE + h * H + min * MIN);

type Status = "WIN" | "LOSS" | "PUSH" | "PENDING";
type Fx = {
  who: "A" | "B" | "C" | "OTHER";
  homeTeam: string;
  awayTeam: string;
  betType: "MONEYLINE" | "SPREAD" | "TOTAL";
  betDetail: string;
  pickedSide?: "HOME" | "AWAY";
  line?: number;
  status: Status;
  units: number;
  odds: number;
  graded?: Date; // when it settled
};

const LAL = { homeTeam: "Los Angeles Lakers", awayTeam: "Boston Celtics" };
const NYK = { homeTeam: "New York Knicks", awayTeam: "Miami Heat" };
const GAME = new Date(BASE - 2 * H); // every fixture game starts before hour 0

const FIXTURES: Fx[] = [
  // hour 1: three copies of one losing ML -> ONE bet, (-1 -2 -1)/3
  { who: "A", ...LAL, betType: "MONEYLINE", betDetail: "Lakers ML", pickedSide: "HOME", status: "LOSS", units: 1, odds: -110, graded: hr(1, 10) },
  { who: "B", ...LAL, betType: "MONEYLINE", betDetail: "Lakers ML", pickedSide: "HOME", status: "LOSS", units: 2, odds: -120, graded: hr(1, 20) },
  { who: "C", ...LAL, betType: "MONEYLINE", betDetail: "Lakers ML", pickedSide: "HOME", status: "LOSS", units: 1, odds: 105, graded: hr(1, 30) },
  // majority WIN, its earliest WIN copy settles in hour 2 (the LOSS copy's hour 1 grade doesn't count):
  // (0.90909 + 2.4) / 2
  { who: "C", ...NYK, betType: "TOTAL", betDetail: "Over 220.5", line: 220.5, status: "LOSS", units: 1, odds: -110, graded: hr(1, 5) },
  { who: "A", ...NYK, betType: "TOTAL", betDetail: "Over 220.5", line: 220.5, status: "WIN", units: 1, odds: -110, graded: hr(2, 40) },
  { who: "B", ...NYK, betType: "TOTAL", betDetail: "Over 220.5", line: 220.5, status: "WIN", units: 2, odds: 120, graded: hr(5) },
  // hour 3: tie -> nothing; PUSH majority -> nothing; a distinct spread win 2u at +150 = +3
  { who: "A", ...NYK, betType: "MONEYLINE", betDetail: "Heat ML", pickedSide: "AWAY", status: "WIN", units: 1, odds: -110, graded: hr(3) },
  { who: "B", ...NYK, betType: "MONEYLINE", betDetail: "Heat ML", pickedSide: "AWAY", status: "LOSS", units: 1, odds: -110, graded: hr(3) },
  { who: "A", ...NYK, betType: "SPREAD", betDetail: "Heat +4.5", pickedSide: "AWAY", line: 4.5, status: "PUSH", units: 1, odds: -110, graded: hr(3) },
  { who: "B", ...NYK, betType: "SPREAD", betDetail: "Heat +4.5", pickedSide: "AWAY", line: 4.5, status: "PUSH", units: 1, odds: -110, graded: hr(3) },
  { who: "C", ...NYK, betType: "SPREAD", betDetail: "Heat +4.5", pickedSide: "AWAY", line: 4.5, status: "WIN", units: 1, odds: -110, graded: hr(3) },
  { who: "A", ...LAL, betType: "SPREAD", betDetail: "Lakers -3.5", pickedSide: "HOME", line: -3.5, status: "WIN", units: 2, odds: 150, graded: hr(3, 59) },
  // PENDING is ignored
  { who: "A", ...NYK, betType: "MONEYLINE", betDetail: "Knicks ML", pickedSide: "HOME", status: "PENDING", units: 1, odds: -110 },
  // graded before `since` -> excluded
  { who: "A", ...LAL, betType: "TOTAL", betDetail: "Under 230.5", line: 230.5, status: "LOSS", units: 5, odds: -110, graded: new Date(BASE - 30 * MIN) },
  // another user's pick -> excluded
  { who: "OTHER", ...LAL, betType: "MONEYLINE", betDetail: "Lakers ML", pickedSide: "HOME", status: "WIN", units: 10, odds: -110, graded: hr(1) },
];

const HAND: Map<number, number> = new Map([
  [BASE + 1 * H, -4 / 3],
  [BASE + 2 * H, (100 / 110 + 2.4) / 2],
  [BASE + 3 * H, 3],
]);

class Rollback extends Error {}

async function main() {
  if (!process.env.DATABASE_URL) {
    try {
      process.loadEnvFile(".env");
    } catch {
      /* no .env */
    }
  }
  if (!isLocal(process.env.DATABASE_URL)) {
    console.log("SKIP: DATABASE_URL is not a local database - this test writes (rolled-back) fixtures.");
    return;
  }
  const { prisma } = await import("@/lib/prisma");
  const { getUniqueHourlyNet } = await import("@/server/data/momentum-stretches");

  try {
    await prisma.$transaction(
      async (tx) => {
        const user = await tx.user.create({ data: { supabaseId: PREFIX + "u", email: PREFIX + "u@example.test" }, select: { id: true } });
        const other = await tx.user.create({ data: { supabaseId: PREFIX + "o", email: PREFIX + "o@example.test" }, select: { id: true } });
        const sport = await tx.sport.create({ data: { name: PREFIX + "S" }, select: { id: true } });
        const capper = async (userId: string, name: string) =>
          (await tx.capper.create({ data: { userId, name: PREFIX + name, source: "TWITTER" }, select: { id: true } })).id;
        const cappers = { A: await capper(user.id, "A"), B: await capper(user.id, "B"), C: await capper(user.id, "C"), OTHER: await capper(other.id, "O") };

        const mine: UniqueMomentumPick[] = [];
        for (const [i, f] of FIXTURES.entries()) {
          const keyed = withUniqueKey({
            homeTeam: f.homeTeam,
            awayTeam: f.awayTeam,
            gameTime: GAME,
            betType: f.betType,
            betDetail: f.betDetail,
            pickedSide: f.pickedSide ?? null,
            line: f.line ?? null,
          });
          const userId = f.who === "OTHER" ? other.id : user.id;
          const gradedAt = f.graded ?? null;
          const data = { ...keyed, userId, capperId: cappers[f.who], sportId: sport.id, status: f.status, units: f.units, odds: f.odds, gradedAt } as Prisma.PickUncheckedCreateInput;
          const created = await tx.pick.create({ data, select: { id: true, uniqueKey: true } });
          check(`fixture ${i} stored a uniqueKey`, created.uniqueKey === keyed.uniqueKey);
          if (userId !== user.id || (gradedAt && gradedAt < SINCE)) continue;
          mine.push({
            id: created.id,
            homeTeam: f.homeTeam,
            awayTeam: f.awayTeam,
            gameTime: GAME,
            gameNumber: null,
            betType: f.betType,
            period: "FULL_GAME",
            betDetail: f.betDetail,
            pickedSide: f.pickedSide ?? null,
            category: null,
            line: f.line ?? null,
            propMarket: null,
            playerName: null,
            status: f.status,
            units: f.units,
            odds: f.odds,
            gradedAt,
          });
        }

        const sql = await getUniqueHourlyNet(user.id, SINCE, tx);
        const sqlMap = new Map(sql.map((r) => [r.t, r.net]));

        // The TS rule's events, summed into their settle hour.
        const ts = new Map<number, number>();
        for (const e of uniqueMomentumEvents(mine).events) {
          const h = Math.floor(e.t / H) * H;
          ts.set(h, (ts.get(h) ?? 0) + e.d);
        }

        check("rows come back in hour order", sql.every((r, i) => i === 0 || sql[i - 1].t < r.t));
        check("same hours as the TS rule", JSON.stringify([...sqlMap.keys()].sort()) === JSON.stringify([...ts.keys()].sort()), JSON.stringify({ sql: [...sqlMap.keys()], ts: [...ts.keys()] }));
        ts.forEach((v, h) => check(`hour ${(h - BASE) / H}: SQL ${sqlMap.get(h)} = TS ${v}`, close(sqlMap.get(h) ?? NaN, v)));
        check("hand-worked hours", sql.length === HAND.size && [...HAND].every(([h, v]) => close(sqlMap.get(h) ?? NaN, v)), JSON.stringify(sql));

        throw new Rollback();
      },
      { timeout: 60000 }
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  const left = await prisma.user.count({ where: { supabaseId: { startsWith: PREFIX } } });
  check("rolled back: no fixture user left", left === 0, String(left));
  await prisma.$disconnect();

  if (failures) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log("\nAll momentum-stretches query checks passed.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
