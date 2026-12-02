// My Parlays' DB layer (server/data/my-parlays.ts) against a LOCAL migrated database:
//   - save: the user's next ticket number (#1, #2, ...), legs in send order with the bet read from the user's OWN pick
//     row (another user's pick id is left out), a Hybrid leg with no pick
//   - two saves racing for the same number both land, on different numbers
//   - read: tickets newest first, legs in order, dates as ISO strings, only the user's own
//   - pick statuses: SELECT id, status for the legs that take their pick's grade (not adjusted, not Hybrid)
//   - delete: owner only (another user's id deletes nothing); legs cascade
//   - a deleted pick leaves its leg with pickId null (SetNull)
// Writes fixtures under throwaway users and deletes them by id. Run with:
//   npx tsx src/server/data/my-parlays-acceptance-test.ts   (DATABASE_URL must be localhost)
import { prisma } from "@/lib/prisma";
import { deleteSentParlay, getLegOwnStatuses, getLegPickStatuses, readMyParlays, saveSentParlay } from "./my-parlays";
import type { SaveTicketInput } from "@/lib/parlay/my-parlays";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const TAG = "__MyParlays__" + Date.now();
const GAME = { eventId: "ev-" + TAG, leagueName: "NFL", homeTeam: "Chicago Bears", awayTeam: "Green Bay Packers", gameTime: "2099-01-01T18:00:00.000Z" };

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (!/localhost|127\.0\.0\.1/.test(url)) throw new Error("DATABASE_URL must point at a local database");

  const userIds: string[] = [];
  const createdSports: string[] = [];
  try {
    const mkUser = async (suffix: string) => {
      const u = await prisma.user.create({ data: { supabaseId: `${TAG}-${suffix}`, email: `${TAG}-${suffix}@example.test` } });
      userIds.push(u.id);
      const capper = await prisma.capper.create({ data: { userId: u.id, name: "cap-" + suffix, source: "OTHER" } });
      return { id: u.id, capperId: capper.id };
    };
    const existing = await prisma.sport.findFirst({ where: { name: "NFL" } });
    const sportId = existing?.id ?? (await prisma.sport.create({ data: { name: "NFL" } })).id;
    if (!existing) createdSports.push(sportId);

    const A = await mkUser("a");
    const B = await mkUser("b");
    const mkPick = (u: { id: string; capperId: string }, betType: "SPREAD" | "TOTAL" | "MONEYLINE", betDetail: string, line: number | null) =>
      prisma.pick.create({
        data: { userId: u.id, capperId: u.capperId, sportId, homeTeam: GAME.homeTeam, awayTeam: GAME.awayTeam, betType, betDetail, line, odds: -110, units: 1, gameTime: new Date(GAME.gameTime) },
        select: { id: true },
      });
    const a1 = await mkPick(A, "SPREAD", "Bears -3.5", -3.5);
    const a2 = await mkPick(A, "TOTAL", "Over 44.5", 44.5);
    const b1 = await mkPick(B, "MONEYLINE", "Packers ML", null);

    const pickLeg = (pickId: string, odds: number, sentLine: number | null = null) => ({ kind: "PICK" as const, ...GAME, pickId, odds, sentLine });
    const t1Input: SaveTicketInput = { mode: "STANDARD", legs: [pickLeg(a1.id, -105), pickLeg(a2.id, -112, 45.5), pickLeg(b1.id, 120)] };
    const t1 = await saveSentParlay(A.id, t1Input);
    expect("first ticket is #1", t1?.number, 1);
    const stored = await prisma.sentParlayLeg.findMany({ where: { sentParlayId: t1!.id }, orderBy: { legIndex: "asc" }, select: { pickId: true, betDetail: true, line: true, lineAdjusted: true, odds: true } });
    expect(
      "legs in order, bet from the user's own row, B's pick left out, adjusted line flagged",
      stored,
      [
        { pickId: a1.id, betDetail: "Bears -3.5", line: -3.5, lineAdjusted: false, odds: -105 },
        { pickId: a2.id, betDetail: "Over 44.5", line: 45.5, lineAdjusted: true, odds: -112 },
      ]
    );

    const hybrid: SaveTicketInput = { mode: "HYBRID", legs: [{ kind: "HYBRID", ...GAME, marketKey: "alternate_spreads", outcomeName: "Green Bay Packers", point: 6.5, odds: -150 }] };
    const [t2, t3] = await Promise.all([saveSentParlay(A.id, hybrid), saveSentParlay(A.id, { mode: "YOUR_PICKS", legs: [pickLeg(a1.id, -110)] })]);
    expect("two racing saves land on #2 and #3", [t2?.number, t3?.number].sort(), [2, 3]);
    expect("B's first ticket is B's #1", (await saveSentParlay(B.id, { mode: "STANDARD", legs: [pickLeg(b1.id, 120)] }))?.number, 1);
    expect("only someone else's picks -> nothing saved", await saveSentParlay(A.id, { mode: "STANDARD", legs: [pickLeg(b1.id, 120)] }), null);

    const { tickets: read, maxNumber } = await readMyParlays(A.id);
    expect("read: A's three tickets, newest first", read.map((t) => t.number), [3, 2, 1]);
    expect("read: the highest number", maxNumber, 3);
    expect("read: a user with no tickets has max 0", (await readMyParlays(TAG + "-nobody")).maxNumber, 0);
    const hyb = read.find((t) => t.mode === "HYBRID")!;
    expect("read: Hybrid leg has no pick, SPREAD +6.5", [hyb.legs[0].pickId, hyb.legs[0].betType, hyb.legs[0].betDetail], [null, "SPREAD", "Green Bay Packers +6.5"]);
    expect("read: gameTime is an ISO string", hyb.legs[0].gameTime, GAME.gameTime);
    await prisma.pick.update({ where: { id: a1.id }, data: { status: "WIN" } });
    expect("pick statuses: only a1 (a2's leg is adjusted, the Hybrid has no pick)", await getLegPickStatuses(A.id, read), { [a1.id]: "WIN" });
    expect("pick statuses are the reader's own only", await getLegPickStatuses(B.id, read), {});
    // The own-graded legs (a2's adjusted leg, the Hybrid leg): read by leg id, the reader's own tickets only.
    const adjLeg = read.find((t) => t.number === 1)!.legs[1];
    await prisma.sentParlayLeg.update({ where: { id: hyb.legs[0].id }, data: { status: "LOSS" } });
    // Key order follows DB row order, which is not fixed: compare sorted entries.
    const byKey = (o: Record<string, string>) => Object.entries(o).sort(([a], [b]) => a.localeCompare(b));
    expect("own statuses: the adjusted and Hybrid legs only", byKey(await getLegOwnStatuses(A.id, read)), byKey({ [hyb.legs[0].id]: "LOSS", [adjLeg.id]: "PENDING" }));
    expect("own statuses are the reader's own only", await getLegOwnStatuses(B.id, read), {});

    expect("B cannot delete A's ticket", await deleteSentParlay(B.id, t1!.id), false);
    expect("...it is still there", await prisma.sentParlay.count({ where: { id: t1!.id } }), 1);
    expect("A deletes its ticket", await deleteSentParlay(A.id, t1!.id), true);
    expect("its legs are gone too", await prisma.sentParlayLeg.count({ where: { sentParlayId: t1!.id } }), 0);

    await prisma.pick.delete({ where: { id: a1.id } });
    const t3Leg = await prisma.sentParlayLeg.findFirst({ where: { sentParlayId: t3!.id }, select: { pickId: true, betDetail: true } });
    expect("a deleted pick leaves its leg, pickId null, bet kept", t3Leg, { pickId: null, betDetail: "Bears -3.5" });
  } finally {
    if (userIds.length > 0) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    if (createdSports.length > 0) await prisma.sport.deleteMany({ where: { id: { in: createdSports } } });
  }
}

main()
  .then(() => {
    console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
    process.exitCode = failures === 0 ? 0 : 1;
  })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
