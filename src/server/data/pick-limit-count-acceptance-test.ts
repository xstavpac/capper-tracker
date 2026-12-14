// The Free-plan pick-limit check counts at most FREE_PICK_LIMIT + 1 picks (countPicksForLimit), and an unlimited
// plan counts none. Limit enforcement must read exactly as it did when every caller ran prisma.pick.count().
//
// Real-database test, run with DATABASE_URL set:
//   npx tsx src/server/data/pick-limit-count-acceptance-test.ts
// Exits non-zero on any failed assertion.
//
// For a Free user holding limit - 1, limit, limit + 1 and limit + 5 picks (the last two only an admin grant can
// produce), against the answer the old exact count gives:
//   1. canTrackPick(1): allowed at limit - 1 only; the refusal carries the exact pickCount, remaining and message.
//   2. canTrackPick(2): at limit - 1 the second pick no longer fits.
//   3. insertPicksWithEntitlementCheck (the write gate): allowed at limit - 1 (the pick lands), refused at the limit
//      and over it with the exact pickCount in the message, and a refusal inserts nothing.
//   4. getPickPlanStatus: pickCount exact, atLimit true from the limit up.
//   5. A PRO user over the limit: allowed everywhere, pickCount null, atLimit false, and no count statement is sent
//      by getPickPlanStatus or canTrackPick.
//   6. The capped read sends one statement, and it never asks for more than limit + 1 rows.
import { prisma } from "@/lib/prisma";
import { FREE_PICK_LIMIT } from "@/lib/entitlements";
import { countPicksForLimit, canTrackPick, createPicksWithEntitlementCheck, type PickInsertData } from "@/server/data/subscriptions";
import { getPickPlanStatus } from "@/server/data/picks";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}

const TAG = `plc-${Date.now()}`;
const GAME = new Date("2026-06-01T17:00:00.000Z");

async function makeUser(label: string, plan: "FREE" | "PRO") {
  return prisma.user.create({
    data: {
      supabaseId: `${TAG}-${label}`,
      email: `${TAG}-${label}@example.test`,
      subscription: {
        create: { plan, status: "active", currentPeriodEnd: plan === "FREE" ? null : new Date(Date.now() + 30 * 86400000) },
      },
    },
  });
}

async function seed(userId: string, sportId: string, n: number) {
  const capper = await prisma.capper.create({ data: { userId, name: "Limit Capper", source: "OTHER" }, select: { id: true } });
  if (n > 0) {
    await prisma.pick.createMany({
      data: Array.from({ length: n }, (_, i) => ({
        id: `${TAG}-${userId}-${i}`,
        userId,
        capperId: capper.id,
        sportId,
        homeTeam: "H" + i,
        awayTeam: "A" + i,
        betType: "MONEYLINE" as const,
        odds: -110,
        units: 1,
        gameTime: new Date(GAME.getTime() - i * 3600000),
      })),
    });
  }
  return capper.id;
}

const oneRow = (capperId: string, sportId: string, tag: string): PickInsertData => ({
  capperId,
  sportId,
  homeTeam: "New H " + tag,
  awayTeam: "New A " + tag,
  betType: "MONEYLINE",
  odds: -110,
  units: 1,
  gameTime: GAME,
  pickedSide: "HOME",
  mlFavoredSide: "HOME",
});

// What the old exact count says, for the same account.
const exactCount = (userId: string) => prisma.pick.count({ where: { userId } });

async function main() {
  const userIds: string[] = [];
  try {
    const sport = await prisma.sport.create({ data: { name: `${TAG}-NBA` }, select: { id: true } });

    for (const n of [FREE_PICK_LIMIT - 1, FREE_PICK_LIMIT, FREE_PICK_LIMIT + 1, FREE_PICK_LIMIT + 5]) {
      const user = await makeUser(`free${n}`, "FREE");
      userIds.push(user.id);
      const capperId = await seed(user.id, sport.id, n);
      const exact = await exactCount(user.id);
      check(`${n}: seeded ${n} picks`, exact === n, String(exact));

      // The helper is exact up to the limit and for an account over it.
      check(`${n}: countPicksForLimit equals the exact count`, (await countPicksForLimit(prisma, user.id)) === n);

      // 1. canTrackPick(1)
      const one = await canTrackPick(user.id, 1);
      const fits = n + 1 <= FREE_PICK_LIMIT;
      check(`${n}: canTrackPick(1).allowed = ${fits}`, one.allowed === fits);
      if (!one.allowed) {
        const remaining = Math.max(0, FREE_PICK_LIMIT - n);
        check(`${n}: refusal carries the exact pickCount / limit / remaining`, one.pickCount === n && one.limit === FREE_PICK_LIMIT && one.remaining === remaining, JSON.stringify(one));
        check(`${n}: refusal message names "You have ${n}"`, one.message.includes(`You have ${n} and ${remaining} slot`), one.message);
      }

      // 2. canTrackPick(2)
      const two = await canTrackPick(user.id, 2);
      check(`${n}: canTrackPick(2).allowed = ${n + 2 <= FREE_PICK_LIMIT}`, two.allowed === (n + 2 <= FREE_PICK_LIMIT));

      // 4. getPickPlanStatus
      const plan = await getPickPlanStatus(user.id);
      check(`${n}: plan status pickCount exact, limit ${FREE_PICK_LIMIT}`, plan.pickCount === n && plan.pickLimit === FREE_PICK_LIMIT && plan.unlimited === false, JSON.stringify(plan));
      check(`${n}: atLimit = ${n >= FREE_PICK_LIMIT}`, plan.atLimit === (n >= FREE_PICK_LIMIT));

      // 3. The write gate, last: it changes the count at limit - 1.
      const result = await createPicksWithEntitlementCheck(user.id, [oneRow(capperId, sport.id, String(n))]);
      const after = await exactCount(user.id);
      if (fits) {
        check(`${n}: the write gate lets the pick in`, result.allowed === true && result.created.length === 1 && after === n + 1, JSON.stringify(result));
      } else {
        check(`${n}: the write gate refuses and inserts nothing`, result.allowed === false && after === n);
        if (!result.allowed) {
          check(
            `${n}: gate refusal carries the exact pickCount in its fields`,
            result.pickCount === n && result.limit === FREE_PICK_LIMIT && result.remaining === Math.max(0, FREE_PICK_LIMIT - n) && result.tier === "FREE",
            JSON.stringify(result)
          );
          check(`${n}: gate refusal message is the single-pick one`, result.message === `Free plan is limited to ${FREE_PICK_LIMIT} tracked picks. Upgrade to Basic for unlimited tracking.`, result.message);
        }
      }
    }

    // The bulk message prints the exact used count.
    {
      const user = await makeUser("bulk", "FREE");
      userIds.push(user.id);
      const capperId = await seed(user.id, sport.id, FREE_PICK_LIMIT - 1);
      const result = await createPicksWithEntitlementCheck(user.id, [oneRow(capperId, sport.id, "b1"), oneRow(capperId, sport.id, "b2"), oneRow(capperId, sport.id, "b3")]);
      check(
        "limit - 1, 3 rows: refused with the exact slots and used count",
        !result.allowed && result.pickCount === FREE_PICK_LIMIT - 1 && result.remaining === 1 && result.message.includes(`(${FREE_PICK_LIMIT - 1}/${FREE_PICK_LIMIT} used)`) && result.message.includes("only has 1 slot left"),
        JSON.stringify(result)
      );
      check("limit - 1, 3 rows: nothing inserted", (await exactCount(user.id)) === FREE_PICK_LIMIT - 1);
    }

    // 5 + 6. Statements sent.
    const sent: string[] = [];
    const original = prisma.$queryRaw.bind(prisma);
    (prisma as unknown as { $queryRaw: unknown }).$queryRaw = (...args: unknown[]) => {
      const strings = args[0] as TemplateStringsArray | undefined;
      sent.push(Array.isArray(strings) ? strings.join("?") : String(strings));
      return (original as (...a: unknown[]) => unknown)(...args);
    };
    try {
      const pro = await makeUser("pro", "PRO");
      userIds.push(pro.id);
      await seed(pro.id, sport.id, FREE_PICK_LIMIT + 3);
      sent.length = 0;
      const proPlan = await getPickPlanStatus(pro.id);
      const proCan = await canTrackPick(pro.id, 5);
      check("5 PRO over the limit: plan status unlimited, pickCount null, atLimit false", proPlan.unlimited === true && proPlan.pickCount === null && proPlan.atLimit === false && proPlan.pickLimit === null, JSON.stringify(proPlan));
      check("5 PRO over the limit: canTrackPick allowed", proCan.allowed === true);
      check("5 PRO: no pick count statement was sent", sent.filter((q) => q.includes("FROM picks")).length === 0, sent.join(" | "));

      const free = await prisma.user.findFirstOrThrow({ where: { supabaseId: `${TAG}-free${FREE_PICK_LIMIT}` }, select: { id: true } });
      sent.length = 0;
      await getPickPlanStatus(free.id);
      const counts = sent.filter((q) => q.includes("FROM picks"));
      check("6 Free at the limit: exactly one capped count statement", counts.length === 1 && /LIMIT \?::int\) c$/.test(counts[0].trim()), counts.join(" | "));
    } finally {
      (prisma as unknown as { $queryRaw: unknown }).$queryRaw = original;
    }
  } finally {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.sport.deleteMany({ where: { name: { startsWith: TAG } } });
    await prisma.$disconnect();
  }

  if (failures > 0) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log("\nAll passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
