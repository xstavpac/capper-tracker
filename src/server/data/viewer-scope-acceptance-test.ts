// Private-client live reads (viewer-scope.ts): who gets the source's rows, the SQL and Prisma filters, and the cache
// tags. Part A is pure. Part B runs the filters against a real database when DATABASE_URL is set (CI's postgres
// service, or a local throwaway one) and reports SKIP otherwise.
//   npx tsx --require ./scripts/server-only-stub.cjs src/server/data/viewer-scope-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import {
  capperScopeSql,
  capperScopeWhere,
  isSharedRow,
  ownScope,
  pickScopeSql,
  pickScopeWhere,
  PRIVATE_CLIENT_LIVE_READS_FLAG_KEY,
  resolveViewerScope,
  scopeKeyPart,
  scopeTags,
  type ViewerScope,
} from "@/server/data/viewer-scope";
import type { PrivateClientEntry } from "@/server/data/private-clients";
import { cacheKeys } from "@/lib/cache-keys";
import { easternDayStart } from "@/lib/dates";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}

const DAY = 86_400_000;
const NOW = new Date("2026-12-21T20:00:00.000Z");
const entry = (over: Partial<PrivateClientEntry> = {}): PrivateClientEntry => ({
  email: "client@example.com",
  userId: "CLIENT",
  status: "ACTIVE",
  historyFromKey: "2026-11-21",
  accessUntilMs: NOW.getTime() + 10 * DAY,
  setUp: true,
  ...over,
});
const flagOn = (userIds: string[] = ["CLIENT"], enabled = false) => [{ key: PRIVATE_CLIENT_LIVE_READS_FLAG_KEY, enabled, enabledUserIds: userIds }];
const base = { viewerId: "CLIENT", directory: [entry()], flags: flagOn(), sourceUserId: "SRC", now: NOW };

// ---------------------------------------------------------------- A. the rule
{
  const s = resolveViewerScope(base);
  check("active client with the flag on reads the source", s.shared?.sourceUserId === "SRC");
  check("window starts at the Eastern start of historyFrom", s.shared?.from.getTime() === easternDayStart("2026-11-21").getTime());
  check("flag on globally also counts", resolveViewerScope({ ...base, flags: flagOn([], true) }).shared !== null);
  check("flag off: own rows only", resolveViewerScope({ ...base, flags: [] }).shared === null);
  check("flag on for someone else: own rows only", resolveViewerScope({ ...base, flags: flagOn(["OTHER"]) }).shared === null);
  check("paused client: own rows only", resolveViewerScope({ ...base, directory: [entry({ status: "PAUSED" })] }).shared === null);
  check("expired client: own rows only", resolveViewerScope({ ...base, directory: [entry({ accessUntilMs: NOW.getTime() - 1 })] }).shared === null);
  check("not a client (Maria, any member): own rows only", resolveViewerScope({ ...base, viewerId: "MARIA", flags: flagOn(["MARIA"]) }).shared === null);
  check("client row not linked to an account yet: own rows only", resolveViewerScope({ ...base, directory: [entry({ userId: null })] }).shared === null);
  check("no source account: own rows only", resolveViewerScope({ ...base, sourceUserId: null }).shared === null);
  check("the source itself: own rows only", resolveViewerScope({ ...base, viewerId: "SRC", directory: [entry({ userId: "SRC" })], flags: flagOn(["SRC"]) }).shared === null);
  check("the source's email: own rows only", resolveViewerScope({ ...base, viewerEmail: "XSTAVPAC@gmail.com" }).shared === null);
}

// ---------------------------------------------------------------- A. fragments
const own = ownScope("U1");
const client: ViewerScope = { viewerId: "CLIENT", shared: { sourceUserId: "SRC", from: new Date("2026-11-21T05:00:00.000Z") } };
{
  const o = pickScopeSql(own);
  check("own-only pick condition is the old one", o.text === `(p."userId" = $1)` && o.values[0] === "U1", o.text);
  const c = pickScopeSql(client, "pk");
  check("client pick condition: own non-copies OR source since the window", c.text.includes(`pk."userId" = $1 AND NOT pk."isRecipientCopy"`) && c.text.includes(`pk."userId" = $2 AND pk."gameTime" >= $3 AND NOT pk."isRecipientCopy"`), c.text);
  check("client pick condition binds viewer, source and the window start", c.values[0] === "CLIENT" && c.values[1] === "SRC" && (c.values[2] as Date).getTime() === client.shared!.from.getTime());
  check("own-only capper condition is the old one", capperScopeSql(own).text === `(c."userId" = $1)`);
  const cc = capperScopeSql(client);
  check("client capper condition: own OR source non-test capper with a pick in the window", cc.text.includes(`c."userId" = $1 OR (c."userId" = $2 AND NOT c."isTest" AND EXISTS`) && cc.text.includes(`scope_p."capperId" = c."id"`), cc.text);
  let threw = false;
  try {
    pickScopeSql(own, `p"; DROP TABLE picks; --`);
  } catch {
    threw = true;
  }
  check("an alias that is not a plain identifier is refused", threw);
  check("own-only Prisma filter is the old one", JSON.stringify(pickScopeWhere(own)) === JSON.stringify({ userId: "U1" }));
  const w = pickScopeWhere(client) as { OR: Prisma.PickWhereInput[] };
  check("client Prisma filter has the two branches", w.OR.length === 2 && w.OR[0].userId === "CLIENT" && w.OR[0].isRecipientCopy === false && w.OR[1].userId === "SRC");
  check("own-only capper Prisma filter is the old one", JSON.stringify(capperScopeWhere(own)) === JSON.stringify({ userId: "U1" }));
  check("shared row: the source's", isSharedRow(client, "SRC") && !isSharedRow(client, "CLIENT"));
}

// ---------------------------------------------------------------- A. cache tags and keys
{
  check("own-only tags unchanged", JSON.stringify(scopeTags(own, cacheKeys.dashboard)) === JSON.stringify([cacheKeys.dashboard("U1")]));
  const t = scopeTags(client, cacheKeys.picksTag, cacheKeys.dashboard);
  check("client entries carry the source's tags too", t.includes(cacheKeys.dashboard("SRC")) && t.includes(cacheKeys.picksTag("SRC")) && t.includes(cacheKeys.dashboard("CLIENT")));
  check("own-only key part is empty (keys unchanged)", scopeKeyPart(own) === "");
  check("client key part changes with the window", scopeKeyPart(client) !== scopeKeyPart({ ...client, shared: { ...client.shared!, from: new Date(0) } }));
}

// ---------------------------------------------------------------- A. wiring guard
{
  // No write path may take a scope: the source's rows are read-only to a client. These are the files that change picks
  // or cappers by id; each must keep its own userId ownership check and never import viewer-scope.
  const writers = [
    "src/server/data/picks.ts",
    "src/server/data/cappers.ts",
    "src/server/data/capper-find-or-create.ts",
    "src/server/data/pick-dedup.ts",
    "src/server/data/grading.ts",
    "src/server/actions/picks.ts",
    "src/server/actions/cappers.ts",
  ];
  for (const f of writers) {
    let text = "";
    try {
      text = readFileSync(join(process.cwd(), f), "utf8");
    } catch {
      continue;
    }
    const writes = /\.(update|updateMany|delete|deleteMany|upsert)\(/.test(text);
    const usesScopeInWrite = /(update|updateMany|delete|deleteMany|upsert)\(\{[^}]*(pickScopeWhere|capperScopeWhere)/.test(text);
    check(`${f}: no write takes a viewer scope`, !writes || !usesScopeInWrite);
  }
}

// ---------------------------------------------------------------- B. against a database
async function partB() {
  if (!process.env.DATABASE_URL) {
    console.log("SKIP: part B (no DATABASE_URL)");
    return;
  }
  const { prisma } = await import("@/lib/prisma");
  const tag = `vs${Date.now().toString(36)}`;
  const ids = { src: `${tag}_src`, cli: `${tag}_cli`, other: `${tag}_oth` };
  const from = new Date("2026-11-21T05:00:00.000Z");
  try {
    for (const [k, id] of Object.entries(ids)) {
      await prisma.user.create({ data: { id, supabaseId: `${id}_sb`, email: `${id}@example.test` } });
      void k;
    }
    const sport = await prisma.sport.upsert({ where: { name: "NBA" }, update: {}, create: { name: "NBA" } });
    const mkCapper = (id: string, userId: string, name: string, isTest = false) =>
      prisma.capper.create({ data: { id, userId, name, source: "TELEGRAM", isTest } });
    await mkCapper(`${tag}_c_src_zack`, ids.src, "Zack");
    await mkCapper(`${tag}_c_src_old`, ids.src, "Old only");
    await mkCapper(`${tag}_c_src_test`, ids.src, "Test", true);
    await mkCapper(`${tag}_c_cli_zack`, ids.cli, "Zack");
    await mkCapper(`${tag}_c_cli_copy`, ids.cli, "Copied");
    await mkCapper(`${tag}_c_oth`, ids.other, "Other");
    const mkPick = (id: string, userId: string, capperId: string, gameTime: Date, extra: Partial<Prisma.PickUncheckedCreateInput> = {}) =>
      prisma.pick.create({
        data: { id, userId, capperId, sportId: sport.id, homeTeam: "A", awayTeam: "B", betType: "MONEYLINE", odds: -110, units: 1, gameTime, ...extra },
      });
    const inWin = new Date(from.getTime() + DAY);
    const before = new Date(from.getTime() - DAY);
    await mkPick(`${tag}_p_src_in`, ids.src, `${tag}_c_src_zack`, inWin);
    await mkPick(`${tag}_p_src_edge`, ids.src, `${tag}_c_src_zack`, from);
    await mkPick(`${tag}_p_src_old`, ids.src, `${tag}_c_src_old`, before);
    await mkPick(`${tag}_p_src_test`, ids.src, `${tag}_c_src_test`, inWin);
    await mkPick(`${tag}_p_src_gotcopy`, ids.src, `${tag}_c_src_zack`, inWin, { isRecipientCopy: true, sourcePickId: "elsewhere" });
    await mkPick(`${tag}_p_cli_own`, ids.cli, `${tag}_c_cli_zack`, before);
    await mkPick(`${tag}_p_cli_copy`, ids.cli, `${tag}_c_cli_copy`, inWin, { isRecipientCopy: true, sourcePickId: `${tag}_p_src_in` });
    await mkPick(`${tag}_p_oth`, ids.other, `${tag}_c_oth`, inWin);

    const scope: ViewerScope = { viewerId: ids.cli, shared: { sourceUserId: ids.src, from } };
    const sqlIds = async (s: ViewerScope) =>
      (await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT p.id FROM picks p WHERE ${pickScopeSql(s)} ORDER BY p.id`)).map((r) => r.id);
    const prismaIds = async (s: ViewerScope) =>
      (await prisma.pick.findMany({ where: { AND: [pickScopeWhere(s), { sportId: sport.id }] }, select: { id: true }, orderBy: { id: "asc" } })).map((r) => r.id);
    // The test-capper pick is in the window: a client sees it on the picks side (as their copies did); test cappers
    // are left out of the capper lists, where they are already left out of every aggregate.
    const want = [`${tag}_p_cli_own`, `${tag}_p_src_edge`, `${tag}_p_src_in`, `${tag}_p_src_test`].sort();
    const got = await sqlIds(scope);
    check("B: client sees own picks + source picks from the window start, no copies either way, nobody else's", JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
    check("B: the Prisma filter selects the same rows", JSON.stringify(await prismaIds(scope)) === JSON.stringify(want));
    const ownGot = await sqlIds(ownScope(ids.cli));
    check("B: own-only scope is unchanged (copies included, as before)", JSON.stringify(ownGot) === JSON.stringify([`${tag}_p_cli_copy`, `${tag}_p_cli_own`].sort()));
    check("B: the source's own scope is unchanged", (await sqlIds(ownScope(ids.src))).length === 5);

    const capSql = (await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT c.id FROM cappers c WHERE ${capperScopeSql(scope)} ORDER BY c.id`)).map((r) => r.id);
    const capWant = [`${tag}_c_cli_copy`, `${tag}_c_cli_zack`, `${tag}_c_src_zack`].sort();
    check("B: cappers = own + source cappers with a pick in the window (not old-only, not test)", JSON.stringify(capSql) === JSON.stringify(capWant), JSON.stringify(capSql));
    const capPrisma = (await prisma.capper.findMany({ where: capperScopeWhere(scope), select: { id: true }, orderBy: { id: "asc" } })).map((r) => r.id);
    check("B: the Prisma capper filter selects the same rows", JSON.stringify(capPrisma) === JSON.stringify(capWant), JSON.stringify(capPrisma));
    check("B: same-name cappers stay two separate records", capSql.includes(`${tag}_c_cli_zack`) && capSql.includes(`${tag}_c_src_zack`));
  } finally {
    await prisma.pick.deleteMany({ where: { userId: { in: Object.values(ids) } } });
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
