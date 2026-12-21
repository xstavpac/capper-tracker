// checkAndRepairScoreboard (capper-day-records.ts), the nightly scoreboard check, on REAL Postgres (local dev DB, or
// CI's): with nothing wrong it reports no drift and only clears all-zero rows; after the scoreboard is damaged every
// way it can be (a counter off, a row missing, an extra row, a zero row) it reports the drift, repairs it, and the
// scoreboard then equals the recount again. Runs over the whole table, so only against localhost.
// Run: npx tsx src/server/data/scoreboard-check-db-acceptance-test.ts
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { checkAndRepairScoreboard, findScoreboardDrift } from "./capper-day-records";

const env = process.env as Record<string, string | undefined>;
for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
  const raw = env[name];
  if (!raw) continue;
  const host = new URL(raw).hostname;
  if (host !== "localhost" && host !== "127.0.0.1") {
    console.error(`REFUSING to run: ${name} is not localhost`);
    process.exit(2);
  }
}

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`PASS: ${label}`);
  else {
    failures++;
    console.log(`FAIL: ${label}  ${JSON.stringify(detail ?? null)}`);
  }
}

const TAG = "sbc" + Date.now().toString(36);
let userId = "";
const createdSports: string[] = [];

async function main() {
  // Start from a scoreboard that matches (other tests may have left damage behind on this local DB).
  await checkAndRepairScoreboard();

  const found = await prisma.sport.findUnique({ where: { name: "NFL" }, select: { id: true } });
  const sportId = found?.id ?? (await prisma.sport.create({ data: { name: "NFL" }, select: { id: true } })).id;
  if (!found) createdSports.push(sportId);
  userId = (await prisma.user.create({ data: { supabaseId: TAG, email: TAG + "@example.test" }, select: { id: true } })).id;
  const capperId = (await prisma.capper.create({ data: { userId, name: TAG, source: "OTHER" }, select: { id: true } })).id;
  const statuses = ["WIN", "LOSS", "PUSH", "PENDING"] as const;
  await prisma.pick.createMany({
    data: Array.from({ length: 40 }, (_, i) => {
      const gameTime = new Date(Date.UTC(2026, 10, 1 + (i % 10), 18));
      return {
        id: `${TAG}-${i}`, userId, capperId, sportId, homeTeam: "H", awayTeam: "A",
        betType: i % 2 ? ("SPREAD" as const) : ("MONEYLINE" as const), odds: i % 2 ? -110 : 120, units: 1 + (i % 3),
        gameTime, datePosted: gameTime, status: statuses[i % 4],
        gradedAt: statuses[i % 4] === "PENDING" ? null : new Date(gameTime.getTime() + 3 * 3600_000),
      };
    }),
  });
  // A pick moved to another day leaves its old rows at all zeros (a stake of 9: alone on its key).
  await prisma.pick.create({ data: { id: `${TAG}-solo`, userId, capperId, sportId, homeTeam: "H", awayTeam: "A", betType: "SPREAD", odds: -110, units: 9,
    gameTime: new Date(Date.UTC(2026, 10, 3, 18)), datePosted: new Date(Date.UTC(2026, 10, 3, 18)), status: "WIN", gradedAt: new Date(Date.UTC(2026, 10, 3, 22)) } });
  await prisma.pick.update({ where: { id: `${TAG}-solo` }, data: { gameTime: new Date(Date.UTC(2026, 10, 20, 18)), datePosted: new Date(Date.UTC(2026, 10, 20, 18)) } });
  const zeroRows = async () =>
    (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM capper_day_records WHERE "userId" = ${userId} AND picks = 0 AND "postedPicks" = 0`)[0].n;
  check("setup: the moved pick left all-zero rows", (await zeroRows()) > 0);

  const clean = await checkAndRepairScoreboard();
  check("no drift: ok, nothing repaired", clean.ok && clean.driftKeys === 0 && clean.rowsRepaired === 0 && clean.rowsDeleted === 0, clean);
  check("no drift: all-zero rows cleared", clean.zeroRowsRemoved > 0 && (await zeroRows()) === 0, clean);

  // Damage the scoreboard four ways, with the triggers' work bypassed.
  await prisma.$executeRaw`UPDATE capper_day_records SET wins = wins + 1, "unitsWon" = "unitsWon" + 0.5 WHERE ctid = (SELECT ctid FROM capper_day_records WHERE "userId" = ${userId} AND wins > 0 LIMIT 1)`;
  await prisma.$executeRaw`DELETE FROM capper_day_records WHERE ctid = (SELECT ctid FROM capper_day_records WHERE "userId" = ${userId} AND losses > 0 LIMIT 1)`;
  await prisma.$executeRaw`INSERT INTO capper_day_records ("userId","capperId","day","sportId","category","propMarket","betType","period","stake","isMax", picks, wins)
    VALUES (${userId}, ${capperId}, '2026-12-25', ${sportId}, '', '', 'SPREAD', 'FULL_GAME', 1, false, 1, 1)`;
  await prisma.$executeRaw`INSERT INTO capper_day_records ("userId","capperId","day","sportId","category","propMarket","betType","period","stake","isMax")
    VALUES (${userId}, ${capperId}, '2026-12-26', ${sportId}, '', '', 'SPREAD', 'FULL_GAME', 1, false)`;
  const before = await findScoreboardDrift({ userId });
  check("damage: 3 keys drift (the zero row is not drift)", before.count === 3, before);

  const fixed = await checkAndRepairScoreboard();
  check("repair: reports the drift as not ok", !fixed.ok && fixed.driftKeys === 3, fixed);
  check("repair: rows repaired and deleted", fixed.rowsRepaired >= 2 && fixed.rowsDeleted >= 2, fixed);
  const after = await findScoreboardDrift({ userId });
  check("repair: the scoreboard equals the recount again", after.count === 0, after);
  const leftover = (await prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM capper_day_records WHERE "userId" = ${userId} AND day IN ('2026-12-25', '2026-12-26')`))[0].n;
  check("repair: the extra and the zero row are gone", leftover === 0, { leftover });

  // Triggers still work after a repair.
  await prisma.pick.update({ where: { id: `${TAG}-3` }, data: { status: "WIN", gradedAt: new Date() } });
  check("after repair: a new grade still lands through the triggers", (await findScoreboardDrift({ userId })).count === 0);
  const again = await checkAndRepairScoreboard();
  check("second run: clean", again.ok && again.driftKeys === 0, again);
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(async () => {
    if (userId) {
      await prisma.user.delete({ where: { id: userId } }).catch(() => {});
      await prisma.$executeRaw`DELETE FROM capper_day_records WHERE "userId" = ${userId}`;
    }
    if (createdSports.length) await prisma.sport.deleteMany({ where: { id: { in: createdSports } } });
    await prisma.$disconnect();
    console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
    process.exit(failures ? 1 : 0);
  });
