// Private-client live reads, PR 4: a client's favorite marks on the source's cappers (client_capper_favorites), the
// favorites-only filters, the parlay slip and My Parlays leg statuses. Members' statements stay byte-for-byte the same.
// Part A is pure; part B runs against a database when DATABASE_URL is set, SKIP otherwise.
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/viewer-scope-favorites-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import { favoriteCapperIdsSql, ownScope, rosterCteSql, type ViewerScope } from "@/server/data/viewer-scope";
import { scoreboardWindowTotalsSelect } from "@/server/data/scoreboard-fragments";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const client: ViewerScope = { viewerId: "CLIENT", shared: { sourceUserId: "SRC", from: new Date("2026-11-21T05:00:00.000Z") } };

// ---------------------------------------------------------------- A. statements
{
  check("favorites for an own scope: the old subquery", favoriteCapperIdsSql(ownScope("U1")).text === `SELECT id FROM cappers WHERE "userId" = $1 AND "isFavorite"`);
  check("favorites for a client: own marks plus their stars on the source's cappers", favoriteCapperIdsSql(client).text.includes("client_capper_favorites"));
  const plain = scoreboardWindowTotalsSelect({ userId: "U1", favoritesOnly: true, pooled: true });
  check("favorites-only totals for a member: unchanged text", plain.text === scoreboardWindowTotalsSelect({ userId: "U1", viewer: ownScope("U1"), favoritesOnly: true, pooled: true }).text);
  check("client roster: a source capper is a favorite only when the client starred it", rosterCteSql(client).text.includes(`FROM client_capper_favorites scope_f WHERE scope_f."userId" = `));
  const migration = read("prisma/migrations/20261223030000_add_client_capper_favorites/migration.sql");
  check("migration: RLS on, cascades from capper and account", migration.includes(`ENABLE ROW LEVEL SECURITY`) && (migration.match(/ON DELETE CASCADE/g) ?? []).length === 2);
  const cappers = read("src/server/data/cappers.ts");
  check("a star on a source capper writes the client's own row, never the source's capper", cappers.includes("prisma.clientCapperFavorite.upsert") && cappers.includes("capperScopeWhere(viewer)"));
}

// ---------------------------------------------------------------- B. database
async function partB() {
  if (!process.env.DATABASE_URL) {
    console.log("SKIP: part B (no DATABASE_URL)");
    return;
  }
  const { prisma } = await import("@/lib/prisma");
  const { toggleFavoriteCapper, getViewableCapper } = await import("@/server/data/cappers");
  const { loadCapperRoster } = await import("@/server/data/capper-roster");
  const { getOwnedSlipPickRows } = await import("@/server/data/parlay-slip-picks");
  const { getLegPickStatuses } = await import("@/server/data/my-parlays");
  const { easternDateKey, easternDayStart } = await import("@/lib/dates");
  const tag = `vsf${Date.now().toString(36)}`;
  const ids = { src: `${tag}_src`, cli: `${tag}_cli`, other: `${tag}_oth` };
  const cap = { a: `${tag}_a`, b: `${tag}_b`, z: `${tag}_z`, o: `${tag}_o` };
  const now = new Date();
  const start = easternDayStart(easternDateKey(new Date(now.getTime() - 20 * 86_400_000)));
  const viewer: ViewerScope = { viewerId: ids.cli, shared: { sourceUserId: ids.src, from: start } };
  try {
    for (const id of Object.values(ids)) await prisma.user.create({ data: { id, supabaseId: `${id}_sb`, email: `${id}@example.test` } });
    const sport = await prisma.sport.upsert({ where: { name: "NBA" }, update: {}, create: { name: "NBA" } });
    await prisma.capper.create({ data: { id: cap.a, userId: ids.src, name: "Alpha", source: "TELEGRAM", isFavorite: true, colorTag: "#f00", notes: "src note" } });
    await prisma.capper.create({ data: { id: cap.b, userId: ids.src, name: "Bravo", source: "TELEGRAM" } });
    await prisma.capper.create({ data: { id: cap.z, userId: ids.cli, name: "Zulu", source: "TELEGRAM" } });
    await prisma.capper.create({ data: { id: cap.o, userId: ids.other, name: "Other", source: "TELEGRAM" } });
    const pick = (id: string, userId: string, capperId: string, daysIn: number, status: "WIN" | "LOSS" | "PENDING" = "WIN") =>
      prisma.pick.create({
        data: {
          id: `${tag}_${id}`,
          userId,
          capperId,
          sportId: sport.id,
          homeTeam: "A",
          awayTeam: "B",
          betType: "MONEYLINE",
          odds: -110,
          units: 1,
          gameTime: new Date(start.getTime() + daysIn * 86_400_000 + 18 * 3600_000),
          status,
          ...(status === "PENDING" ? {} : { gradedAt: new Date(start.getTime() + daysIn * 86_400_000 + 22 * 3600_000) }),
        },
      });
    await pick("a1", ids.src, cap.a, 1);
    await pick("a0", ids.src, cap.a, -3); // before the window
    await pick("b1", ids.src, cap.b, 2, "LOSS");
    await pick("z1", ids.cli, cap.z, 3);
    await pick("o1", ids.other, cap.o, 3);

    const r0 = await loadCapperRoster(ids.cli, viewer);
    check("B: the source's own favorite mark is not the client's", r0.find((r) => r.id === cap.a)?.isFavorite === false);
    check("B: a source capper shows no colour to the client", r0.find((r) => r.id === cap.a)?.colorTag === null);

    check("B: a client stars a source capper", (await toggleFavoriteCapper(ids.cli, cap.b, viewer)) === true);
    const src = await prisma.capper.findUnique({ where: { id: cap.b }, select: { isFavorite: true } });
    check("B: the source's capper itself is untouched", src?.isFavorite === false);
    const r1 = await loadCapperRoster(ids.cli, viewer);
    check("B: the starred source capper is a favorite on the client's roster, listed first", r1[0]?.id === cap.b && r1[0].isFavorite === true, JSON.stringify(r1));
    check("B: the capper page shows the client's star", (await getViewableCapper(viewer, cap.b))?.isFavorite === true);

    const fav = await prisma.$queryRaw<{ wins: number; losses: number }[]>(
      Prisma.sql`WITH w AS (SELECT 'ALL'::text AS win, NULL::timestamp AS wstart, NULL::timestamp AS wend) ${scoreboardWindowTotalsSelect({ userId: ids.cli, viewer, favoritesOnly: true, pooled: true })}`
    );
    check("B: favorites-only totals count the starred source capper's window", fav[0]?.losses === 1 && fav[0]?.wins === 0, JSON.stringify(fav));

    check("B: a second toggle takes the star off", (await toggleFavoriteCapper(ids.cli, cap.b, viewer)) === false);
    check("B: and leaves no row", (await prisma.clientCapperFavorite.count({ where: { userId: ids.cli } })) === 0);
    let refused = false;
    try {
      await toggleFavoriteCapper(ids.cli, cap.o, viewer);
    } catch {
      refused = true;
    }
    check("B: a client cannot star another account's capper", refused && (await prisma.clientCapperFavorite.count({ where: { userId: ids.cli } })) === 0);
    let refusedMember = false;
    try {
      await toggleFavoriteCapper(ids.other, cap.a, ownScope(ids.other));
    } catch {
      refusedMember = true;
    }
    check("B: a member still cannot star someone else's capper", refusedMember);
    check("B: a member's own toggle still flips Capper.isFavorite", (await toggleFavoriteCapper(ids.src, cap.b, ownScope(ids.src))) === true && (await prisma.capper.findUnique({ where: { id: cap.b } }))?.isFavorite === true);

    const slip = await getOwnedSlipPickRows(ids.cli, [`${tag}_a1`, `${tag}_a0`, `${tag}_z1`, `${tag}_o1`], viewer);
    const slipIds = slip.map((r) => r.id).sort();
    check("B: a client's slip reads the source's window picks and their own, nothing else", JSON.stringify(slipIds) === JSON.stringify([`${tag}_a1`, `${tag}_z1`].sort()), JSON.stringify(slipIds));
    const shared = slip.find((r) => r.id === `${tag}_a1`);
    check("B: a source pick on the slip carries the client's view of the capper", shared?.capper.isFavorite === false && shared.capper.notes === null && shared.capper.colorTag === null);
    const memberSlip = await getOwnedSlipPickRows(ids.other, [`${tag}_a1`, `${tag}_o1`], ownScope(ids.other));
    check("B: a member's slip is still their own picks only", memberSlip.length === 1 && memberSlip[0].id === `${tag}_o1`);

    const tickets = [{ legs: [{ pickId: `${tag}_a1` }, { pickId: `${tag}_b1` }, { pickId: `${tag}_o1` }] }] as never;
    const statuses = await getLegPickStatuses(ids.cli, tickets, viewer);
    check("B: My Parlays reads the status of a source pick sent as a leg", statuses[`${tag}_a1`] === "WIN" && statuses[`${tag}_b1`] === "LOSS" && statuses[`${tag}_o1`] === undefined, JSON.stringify(statuses));
  } finally {
    await prisma.clientCapperFavorite.deleteMany({ where: { userId: { in: Object.values(ids) } } });
    await prisma.pick.deleteMany({ where: { userId: { in: Object.values(ids) } } });
    await prisma.$executeRawUnsafe(`DELETE FROM capper_day_records WHERE "userId" = ANY($1)`, Object.values(ids));
    await prisma.capper.deleteMany({ where: { userId: { in: Object.values(ids) } } });
    await prisma.user.deleteMany({ where: { id: { in: Object.values(ids) } } });
    await prisma.$disconnect();
  }
}

partB()
  .catch((err) => {
    console.log("FAIL: part B threw", err);
    failures++;
  })
  .finally(() => {
    console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
    process.exit(failures === 0 ? 0 : 1);
  });
