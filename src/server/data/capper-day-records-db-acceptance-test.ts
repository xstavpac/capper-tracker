// The daily scoreboard (capper_day_records) against REAL Postgres (local dev DB, or CI's): the two triggers on picks
// keep it equal to a full recount from the picks through every kind of pick write the app (or a hand-run SQL fix)
// makes. Equality is checked with findScoreboardDrift, the same check the nightly job will run.
//   - inserts (createMany, as insertPicksInTransaction does; one raw INSERT..SELECT, as the private-client copy does)
//   - grading PENDING -> WIN / LOSS with gradedAt, a manual regrade back to PENDING (gradedAt kept), a PUSH
//   - an MLP settle (status + odds), a units / gameTime edit, a category restamp, a league fix, a prop market change,
//     an oddsSource change, a maxStake flag, a capper merge (capperId moves)
//   - updates that must NOT touch the scoreboard: a no-op status write, an EV column write
//   - deletes: one pick, a capper (cascade), and the account (cascade)
// Also pins two exact values: a -110 win of 1u adds 0.909090909 units won, and the posted-day row is separate from the
// game-day row when a pick is posted the day before its game.
// Rows are created under a unique tag; the account delete at the end cascades them away, and the test then removes
// the account's (all-zero) scoreboard rows.
// Refuses to run unless DATABASE_URL and DIRECT_URL point at localhost.
// Run: npx tsx src/server/data/capper-day-records-db-acceptance-test.ts
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { findScoreboardDrift } from "./capper-day-records";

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
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const TAG = "cdr" + Date.now().toString(36);
const created: { sports: string[] } = { sports: [] };
let userId = "";

async function sportId(name: string): Promise<string> {
  const found = await prisma.sport.findUnique({ where: { name }, select: { id: true } });
  if (found) return found.id;
  const s = await prisma.sport.create({ data: { name }, select: { id: true } });
  created.sports.push(s.id);
  return s.id;
}

async function drift(label: string) {
  const d = await findScoreboardDrift({ userId });
  expect(`${label}: scoreboard equals a full recount`, d.count, 0);
  if (d.count) console.log("  drifted keys:", JSON.stringify(d.keys));
}

async function main() {
  const nfl = await sportId("NFL");
  const nba = await sportId("NBA");
  userId = (await prisma.user.create({ data: { supabaseId: TAG, email: TAG + "@example.test" }, select: { id: true } })).id;
  const capA = (await prisma.capper.create({ data: { userId, name: TAG + " A", source: "OTHER" }, select: { id: true } })).id;
  const capB = (await prisma.capper.create({ data: { userId, name: TAG + " B", source: "OTHER" }, select: { id: true } })).id;
  const capC = (await prisma.capper.create({ data: { userId, name: TAG + " C", source: "OTHER" }, select: { id: true } })).id;

  // 60 picks over ~10 days: every status, both leagues, a few categories, posted 0-20 hours before the game.
  const statuses = ["PENDING", "WIN", "LOSS", "PUSH", "CANCELLED", "WIN", "LOSS"] as const;
  const base = Date.UTC(2026, 10, 1, 17, 0, 0);
  const rows: Prisma.PickCreateManyInput[] = Array.from({ length: 60 }, (_, i) => {
    const status = statuses[i % statuses.length];
    const gameTime = new Date(base + i * 4 * 3600_000);
    return {
      id: `${TAG}-${i}`,
      userId,
      capperId: [capA, capB, capC][i % 3],
      sportId: i % 4 === 0 ? nba : nfl,
      homeTeam: "H",
      awayTeam: "A",
      betType: i % 5 === 0 ? "MONEYLINE" : "SPREAD",
      odds: i % 2 === 0 ? -110 - (i % 30) : 100 + i * 7,
      units: 1 + (i % 4) * 0.5,
      gameTime,
      datePosted: new Date(gameTime.getTime() - (i % 3) * 10 * 3600_000),
      status,
      gradedAt: status === "PENDING" ? null : gameTime,
      category: i % 3 === 0 ? null : i % 3 === 1 ? "SPREAD" : "FAV_ML",
    };
  });
  await prisma.pick.createMany({ data: rows });
  await drift("after createMany");

  // Exact values: a fresh pick, 1u WIN at -110, game on Nov 20 (Eastern) posted Nov 19 (Eastern).
  await prisma.pick.create({
    data: {
      id: `${TAG}-exact`, userId, capperId: capC, sportId: nfl, homeTeam: "H", awayTeam: "A", betType: "SPREAD", odds: -110, units: 1,
      gameTime: new Date(Date.UTC(2026, 10, 20, 18, 0)), datePosted: new Date(Date.UTC(2026, 10, 20, 2, 0)), status: "WIN",
      gradedAt: new Date(Date.UTC(2026, 10, 20, 21, 0)), category: "EXACT", oddsSource: "STATED",
    },
  });
  const exact = await prisma.$queryRaw<{ day: Date; wins: number; won: string; posted: number; be: string; pw: number }[]>`
    SELECT day, wins, "unitsWon"::text AS won, "postedPicks" AS posted, "breakEvenSum"::text AS be, "pricedWins" AS pw
    FROM capper_day_records WHERE "userId" = ${userId} AND category = 'EXACT' ORDER BY day`;
  expect("exact: posted-day row and game-day row are separate", exact.map((r) => r.day.toISOString().slice(0, 10)), ["2026-11-19", "2026-11-20"]);
  expect("exact: game-day row has the win and 0.909090909 units won", [exact[1]?.wins, exact[1]?.won, exact[1]?.posted], [1, "0.909090909", 0]);
  expect("exact: posted-day row counts the posted pick only", [exact[0]?.wins, exact[0]?.posted], [0, 1]);
  expect("exact: a stated -110 win is priced at break-even 0.523809524", [exact[1]?.pw, exact[1]?.be], [1, "0.523809524"]);

  // Grading, manual regrade back to PENDING (gradedAt kept, as updatePickStatus does), a push.
  await prisma.pick.updateMany({ where: { userId, status: "PENDING" }, data: { status: "WIN", gradedAt: new Date() } });
  await prisma.pick.updateMany({ where: { id: { in: [`${TAG}-1`, `${TAG}-2`] } }, data: { status: "PENDING" } });
  await prisma.pick.update({ where: { id: `${TAG}-3` }, data: { status: "PUSH" } });
  await drift("after grading and regrades");

  // MLP settle (status + odds), units + gameTime edit, category restamp, league fix, prop market, oddsSource, maxStake.
  await prisma.pick.update({ where: { id: `${TAG}-4` }, data: { betType: "MLP", odds: 450, status: "LOSS" } });
  await prisma.pick.update({ where: { id: `${TAG}-5` }, data: { units: 3, gameTime: new Date(base + 30 * 3600_000) } });
  await prisma.pick.updateMany({ where: { userId, category: "SPREAD" }, data: { category: "SPREAD_FAV" } });
  await prisma.pick.update({ where: { id: `${TAG}-6` }, data: { sportId: nba } });
  await prisma.pick.update({ where: { id: `${TAG}-7` }, data: { betType: "PLAYER_PROP", propMarket: "RUSH_YDS" } });
  await prisma.pick.update({ where: { id: `${TAG}-8` }, data: { oddsSource: "DEFAULTED" } });
  await prisma.pick.update({ where: { id: `${TAG}-9` }, data: { maxStake: true } });
  await drift("after edits");

  // Writes the scoreboard ignores must leave it unchanged (row count and contents).
  const before = await prisma.$queryRaw<{ h: string }[]>`SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS h FROM capper_day_records t WHERE "userId" = ${userId}`;
  await prisma.$executeRaw`UPDATE picks SET status = status WHERE "userId" = ${userId}`;
  await prisma.pick.updateMany({ where: { userId }, data: { evCheckedAt: new Date() } });
  const after = await prisma.$queryRaw<{ h: string }[]>`SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS h FROM capper_day_records t WHERE "userId" = ${userId}`;
  expect("no-op and EV writes leave the scoreboard as it was", after[0]?.h, before[0]?.h);

  // Capper merge (as cappers.ts mergeCappers: move picks, delete the duplicate), a single delete, a raw INSERT..SELECT copy.
  await prisma.pick.updateMany({ where: { userId, capperId: capB }, data: { capperId: capA } });
  await prisma.capper.delete({ where: { id: capB } });
  await prisma.pick.delete({ where: { id: `${TAG}-10` } });
  await prisma.$executeRaw`
    INSERT INTO picks (id, "userId", "capperId", "sportId", "homeTeam", "awayTeam", "betType", odds, units, "gameTime", "datePosted", status, "gradedAt", category, "updatedAt")
    SELECT id || '-copy', "userId", "capperId", "sportId", "homeTeam", "awayTeam", "betType", odds, units, "gameTime", "datePosted", status, "gradedAt", category, now()
    FROM picks WHERE "userId" = ${userId} AND "capperId" = ${capA}`;
  await drift("after merge, delete and copy");

  // Capper delete cascades to its picks.
  await prisma.capper.delete({ where: { id: capC } });
  await drift("after capper delete (cascade)");
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(async () => {
    if (userId) {
      await prisma.user.delete({ where: { id: userId } }).catch(() => {});
      const left = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM capper_day_records WHERE "userId" = ${userId}
          AND (picks <> 0 OR graded <> 0 OR wins <> 0 OR losses <> 0 OR pushes <> 0 OR "unitsRisked" <> 0 OR "postedPicks" <> 0 OR "breakEvenSum" <> 0)`;
      expect("account delete (cascade) takes every count back to 0", left[0]?.n, 0);
      await prisma.$executeRaw`DELETE FROM capper_day_records WHERE "userId" = ${userId}`;
    }
    if (created.sports.length) await prisma.sport.deleteMany({ where: { id: { in: created.sports } } });
    await prisma.$disconnect();
    console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
    process.exit(failures ? 1 : 0);
  });
