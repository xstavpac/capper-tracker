// My Parlays' settle stamp, 24-hour cleanup and Start fresh (server/data/sent-parlay-settle.ts, my-parlays.ts
// clearSentParlays) against a LOCAL migrated database:
//   - settledAt is stamped by either Settled path of lib/parlay/my-parlays.ts ticketState, and agrees with it on every
//     fixture: a LOSS leg, every leg graded, every game 6 h+ past; a pending / not-graded leg keeps it open
//   - settledAt = LEAST(now, last game + 6 h); a parlay stamped already keeps its stamp
//   - the cleanup runs only in the 6 AM CT hour; it deletes by id the parlays settled before the cutoff, legs cascade
//   - Start fresh deletes every one of the user's parlays and nobody else's; the next save is #1
// Note: the stamp is one UPDATE over every unsettled parlay in the database (as in the cron) - on a shared local DB it
// may stamp other fixtures' settled parlays too, which is what the cron would do to them.
// Writes fixtures under throwaway users and deletes them by id. Run with:
//   npx tsx src/server/data/sent-parlay-settle-acceptance-test.ts   (DATABASE_URL must be localhost)
import { prisma } from "@/lib/prisma";
import { ticketState, SETTLE_AFTER_MS, type Ticket } from "@/lib/parlay/my-parlays";
import type { Prisma } from "@prisma/client";

function stub(path: string, exports: Record<string, unknown>) {
  const resolved = require.resolve(path);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports } as unknown as NodeJS.Module;
}
const revalidated: string[] = [];
stub("next/cache", { revalidatePath: () => {}, revalidateTag: (t: string) => void revalidated.push(t), unstable_cache: <T>(fn: T) => fn });

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const TAG = "__SentParlaySettle__" + Date.now();
const H = 3600_000;

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (!/localhost|127\.0\.0\.1/.test(url)) throw new Error("DATABASE_URL must point at a local database");
  const { stampSettledParlays, cleanupSettledParlays, deleteSettledBefore, resolveSentParlayStatuses } = await import("./sent-parlay-settle");
  const { clearSentParlays, saveSentParlay } = await import("./my-parlays");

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

    // Whole seconds: the stamp is compared with JS dates below.
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    const at = (offsetMs: number) => new Date(now.getTime() + offsetMs);
    const mkPick = (status: "PENDING" | "WIN" | "LOSS", gameTime: Date) =>
      prisma.pick.create({
        data: { userId: A.id, capperId: A.capperId, sportId, homeTeam: "Chicago Bears", awayTeam: "Green Bay Packers", betType: "MONEYLINE", betDetail: "Bears ML", odds: -110, units: 1, gameTime, status },
        select: { id: true },
      });
    type LegSpec = { gameTime: Date; pickId?: string; lineAdjusted?: boolean; status?: "PENDING" | "WIN" | "LOSS" | "PUSH" | "CANCELLED" };
    let number = 100;
    const mkParlay = (userId: string, legs: LegSpec[], settledAt: Date | null = null) =>
      prisma.sentParlay.create({
        data: {
          userId,
          number: ++number,
          mode: "STANDARD",
          settledAt,
          legs: {
            create: legs.map((l, legIndex): Prisma.SentParlayLegUncheckedCreateWithoutSentParlayInput => ({
              legIndex,
              pickId: l.pickId ?? null,
              eventId: "ev-" + TAG,
              betKey: "k" + legIndex,
              leagueName: "NFL",
              homeTeam: "Chicago Bears",
              awayTeam: "Green Bay Packers",
              gameTime: l.gameTime,
              betType: "MONEYLINE",
              period: "FULL_GAME",
              betDetail: "Bears ML",
              odds: -110,
              lineAdjusted: l.lineAdjusted ?? false,
              status: l.status ?? "PENDING",
            })),
          },
        },
        select: { id: true },
      });

    const future = at(5 * H);
    const recent = at(-2 * H);
    const old = at(-10 * H);
    const pPending = await mkPick("PENDING", future);
    const pLoss = await mkPick("LOSS", recent);
    const pWin = await mkPick("WIN", recent);
    const pWinOld = await mkPick("WIN", old);

    const fx = {
      open: await mkParlay(A.id, [{ gameTime: future, pickId: pPending.id }, { gameTime: recent, pickId: pWin.id }]),
      lossEarly: await mkParlay(A.id, [{ gameTime: recent, pickId: pLoss.id }, { gameTime: future, pickId: pPending.id }]),
      allWon: await mkParlay(A.id, [{ gameTime: recent, pickId: pWin.id }, { gameTime: old, pickId: pWinOld.id }]),
      // A leg sent at another line takes its OWN status (PENDING), not its pick's WIN: still open.
      adjustedOpen: await mkParlay(A.id, [{ gameTime: recent, pickId: pWin.id, lineAdjusted: true }]),
      // A Hybrid leg (no pick) graded WIN on its own: settled.
      hybridWon: await mkParlay(A.id, [{ gameTime: recent, status: "WIN" }]),
      // Every game 6 h+ past with a leg not graded: settled by time, at the last game + 6 h.
      byTime: await mkParlay(A.id, [{ gameTime: old }, { gameTime: at(-8 * H) }]),
      // Ungraded, the last game only 2 h ago: open.
      recentUngraded: await mkParlay(A.id, [{ gameTime: old }, { gameTime: recent }]),
      stampedAlready: await mkParlay(A.id, [{ gameTime: old, pickId: pWinOld.id }], at(-30 * H)),
    };

    const stamped = await stampSettledParlays(now);
    expect("the stamp touched at least this test's 4 newly settled parlays", stamped >= 4, true);
    const rows = await prisma.sentParlay.findMany({ where: { id: { in: Object.values(fx).map((r) => r.id) } }, select: { id: true, settledAt: true } });
    const settledAt = (k: keyof typeof fx) => rows.find((r) => r.id === fx[k].id)?.settledAt?.toISOString() ?? null;
    expect("open (a pending pick): not stamped", settledAt("open"), null);
    expect("a LOSS leg settles it at once: stamped now", settledAt("lossEarly"), now.toISOString());
    expect("every leg won: stamped now (the last game + 6 h is later)", settledAt("allWon"), now.toISOString());
    expect("an adjusted leg's own PENDING keeps it open (not its pick's WIN)", settledAt("adjustedOpen"), null);
    expect("a Hybrid leg graded WIN on its own: stamped now", settledAt("hybridWon"), now.toISOString());
    expect("every game 6 h+ past: stamped at the last game + 6 h", settledAt("byTime"), at(-8 * H + SETTLE_AFTER_MS).toISOString());
    expect("a game 2 h ago not graded: open", settledAt("recentUngraded"), null);
    expect("stamped already: keeps its stamp", settledAt("stampedAlready"), at(-30 * H).toISOString());

    // Parity with the page's ticketState, on the same rows.
    const ticketRows = await prisma.sentParlay.findMany({
      where: { id: { in: Object.values(fx).map((r) => r.id) } },
      select: { id: true, number: true, sentAt: true, settledAt: true, legs: { select: { id: true, legIndex: true, pickId: true, lineAdjusted: true, gameTime: true, status: true } } },
    });
    const pickStatuses = Object.fromEntries((await prisma.pick.findMany({ where: { userId: A.id }, select: { id: true, status: true } })).map((p) => [p.id, p.status]));
    const ownStatuses = Object.fromEntries(ticketRows.flatMap((t) => t.legs.map((l) => [l.id, l.status])));
    const disagree = ticketRows
      .filter((t) => t.id !== fx.stampedAlready.id)
      .filter((t) => {
        const ticket = { legs: t.legs.map((l) => ({ ...l, gameTime: l.gameTime.toISOString() })) } as unknown as Pick<Ticket, "legs">;
        return ticketState(ticket, { pickStatuses, ownStatuses }, now).settled !== (t.settledAt !== null);
      })
      .map((t) => t.number);
    expect("the stamp agrees with ticketState's Settled on every fixture", disagree, []);

    // A second run stamps none of these again.
    await stampSettledParlays(at(1000));
    const again = await prisma.sentParlay.findUnique({ where: { id: fx.lossEarly.id }, select: { settledAt: true } });
    expect("a second run keeps the first stamp", again?.settledAt?.toISOString(), now.toISOString());

    // --- status: written once the legs decide the parlay (resolveParlayStatus), PENDING otherwise ---
    const pPush = await mkPick("WIN", recent);
    await prisma.pick.update({ where: { id: pPush.id }, data: { status: "PUSH" } });
    const allPushed = await mkParlay(A.id, [{ gameTime: recent, pickId: pPush.id }, { gameTime: recent, status: "CANCELLED" }]);
    await resolveSentParlayStatuses(now);
    const st = await prisma.sentParlay.findMany({ where: { id: { in: [...Object.values(fx).map((r) => r.id), allPushed.id] } }, select: { id: true, status: true, gradedAt: true } });
    const statusOf = (id: string) => st.find((r) => r.id === id)?.status;
    expect("status: a LOSS leg -> LOSS even with a leg pending", statusOf(fx.lossEarly.id), "LOSS");
    expect("status: every leg won -> WIN", statusOf(fx.allWon.id), "WIN");
    expect("status: a Hybrid leg graded WIN -> WIN", statusOf(fx.hybridWon.id), "WIN");
    expect("status: every leg push / void -> PUSH", statusOf(allPushed.id), "PUSH");
    expect("status: open, adjusted-open and clock-settled with legs not graded stay PENDING", [statusOf(fx.open.id), statusOf(fx.adjustedOpen.id), statusOf(fx.byTime.id)], ["PENDING", "PENDING", "PENDING"]);
    expect("status: gradedAt stamped with the status", st.find((r) => r.id === fx.lossEarly.id)?.gradedAt?.toISOString(), now.toISOString());

    // --- cleanup ---
    expect("cleanup outside the 6 AM CT hour does nothing", await cleanupSettledParlays(new Date("2026-12-02T18:00:00Z")), null);
    // Far-past stamps, so the cutoff below can't reach anyone else's rows in a shared local DB.
    const ancient = new Date("2000-01-01T00:00:00Z");
    const goneA = await mkParlay(A.id, [{ gameTime: old }], ancient);
    const goneB = await mkParlay(B.id, [{ gameTime: old }], ancient);
    const keep = await mkParlay(A.id, [{ gameTime: old }], new Date("2000-01-03T00:00:00Z"));
    revalidated.length = 0;
    const deleted = await deleteSettledBefore(new Date("2000-01-02T00:00:00Z"));
    const left = await prisma.sentParlay.findMany({ where: { id: { in: [goneA.id, goneB.id, keep.id] } }, select: { id: true } });
    expect("cleanup: deletes the 2 settled before the cutoff, keeps the later one", [deleted, left.map((r) => r.id)], [2, [keep.id]]);
    expect("cleanup: legs cascade", await prisma.sentParlayLeg.count({ where: { sentParlayId: { in: [goneA.id, goneB.id] } } }), 0);
    expect("cleanup: busts both owners' My Parlays cache", revalidated.sort(), [`my-parlays:${A.id}`, `my-parlays:${B.id}`].sort());
    expect("cleanup: nothing due deletes nothing", await deleteSettledBefore(new Date("2000-01-02T00:00:00Z")), 0);

    // --- Start fresh ---
    const bKeeps = await mkParlay(B.id, [{ gameTime: future }]);
    const aCount = await prisma.sentParlay.count({ where: { userId: A.id } });
    const cleared = await clearSentParlays(A.id);
    expect("Start fresh: deletes every one of A's parlays, open and settled", [cleared, await prisma.sentParlay.count({ where: { userId: A.id } })], [aCount, 0]);
    expect("Start fresh: B's parlay is untouched", await prisma.sentParlay.count({ where: { id: bKeeps.id } }), 1);
    expect("Start fresh: nothing left deletes nothing", await clearSentParlays(A.id), 0);
    const next = await saveSentParlay(A.id, {
      mode: "HYBRID",
      legs: [{ kind: "HYBRID", eventId: "ev-" + TAG, leagueName: "NFL", homeTeam: "Chicago Bears", awayTeam: "Green Bay Packers", gameTime: future.toISOString(), marketKey: "h2h", outcomeName: "Chicago Bears", point: null, odds: -110 }],
    });
    expect("Start fresh: the next parlay is #1", next?.number, 1);
  } finally {
    // By id only: the throwaway users (their cappers, picks and parlays cascade), and a sport this test made.
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    if (createdSports.length) await prisma.sport.deleteMany({ where: { id: { in: createdSports } } });
    await prisma.$disconnect();
  }
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
