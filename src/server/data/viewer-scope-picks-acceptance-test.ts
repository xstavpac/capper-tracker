// Private-client live reads on the picks side (PR 2): the ledger shows the source's rows read-only, the older-picks
// filter, Market Pulse's statement, the capper labels, and the live-snapshots cron writing a row for a client who has
// no picks of their own. Part A is pure; part B runs against a database when DATABASE_URL is set, SKIP otherwise.
//   npx tsx --require ./scripts/server-only-stub.cjs src/server/data/viewer-scope-picks-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import { labelCapperNames, OWN_CAPPER_SUFFIX, pickScopeWhere, type ViewerScope, ownScope } from "@/server/data/viewer-scope";
import { olderPicksWhere } from "@/server/data/picks-older";
import { livePulseRowsQuery } from "@/server/data/live-pulse-rows";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const FROM = new Date("2026-11-21T05:00:00.000Z");
const client: ViewerScope = { viewerId: "CLIENT", shared: { sourceUserId: "SRC", from: FROM } };

// ---------------------------------------------------------------- A. ledger rows
{
  const rows = read("src/server/data/picks-ledger-rows.ts");
  check("ledger row is read-only when it is not the viewer's", rows.includes("lp.source.userId !== ctx.viewerId"));
  const ledger = read("src/components/picks/pick-ledger.tsx");
  check("read-only row gets no row menu", ledger.includes("row.readOnly ? <span aria-hidden /> : <RowMenu"));
  check("read-only MLP legs get no grade buttons", ledger.includes("readOnly ? (") && ledger.includes("readOnly={row.readOnly}"));
  const page = read("src/app/(app)/picks/(ledger)/page.tsx");
  check("/picks passes the viewer to the row builder", page.includes("viewerId: user.id"));
  check("older picks pass the viewer too", read("src/server/data/picks-older.ts").includes("viewerId: userId"));
  const picksSrc = read("src/server/data/picks.ts");
  check("a client's ledger rows carry userId; a member's select is unchanged", picksSrc.includes("CLIENT_FILTERED_PICK_SELECT = { ...FILTERED_PICK_SELECT, userId: true }") && picksSrc.includes("select: scope.shared ? CLIENT_FILTERED_PICK_SELECT : FILTERED_PICK_SELECT,"));
  check("a member's row (no userId read) is never read-only", rows.includes("lp.source.userId !== undefined && lp.source.userId !== ctx.viewerId"));
}

// ---------------------------------------------------------------- A. older picks filter
{
  const cutoff = new Date("2026-12-01T00:00:00.000Z");
  const plain = olderPicksWhere("U1", {} as never, cutoff, null);
  check("older picks without a scope: the user's own, as before", (plain as { userId?: string }).userId === "U1");
  const scoped = olderPicksWhere("CLIENT", {} as never, cutoff, null, pickScopeWhere(client)) as Prisma.PickWhereInput;
  check("older picks with a client scope: no bare userId", scoped.userId === undefined);
  check("older picks with a client scope: the scope is one of the ANDed parts", Array.isArray(scoped.AND) && JSON.stringify(scoped.AND).includes('"SRC"'));
}

// ---------------------------------------------------------------- A. Market Pulse
{
  const s = new Date("2026-12-21T05:00:00.000Z");
  const e = new Date("2026-12-22T05:00:00.000Z");
  const plain = livePulseRowsQuery("U1", s, e);
  check("Market Pulse without a scope: same statement as before", plain.text.includes(`WHERE p."userId" = $1 AND p."gameTime" >=`));
  const scoped = livePulseRowsQuery("CLIENT", s, e, client);
  check("Market Pulse for a client: own non-copies OR the source's window", scoped.text.includes(`NOT p."isRecipientCopy") OR (p."userId" =`) && scoped.values.includes("SRC"));
  check("Market Pulse for an own-only scope: the old condition", livePulseRowsQuery("U1", s, e, ownScope("U1")).text === plain.text);
}

// ---------------------------------------------------------------- A. capper labels
{
  const rows = [
    { id: "a", userId: "SRC", name: "Zack Cimini" },
    { id: "b", userId: "CLIENT", name: "zack cimini " },
    { id: "c", userId: "CLIENT", name: "Only mine" },
  ];
  const out = labelCapperNames(client, rows);
  check("client's own same-name capper is labeled", out[1].name === "zack cimini " + OWN_CAPPER_SUFFIX);
  check("the source's capper keeps its name", out[0].name === "Zack Cimini");
  check("a client capper with no match keeps its name", out[2].name === "Only mine");
  check("labels never mutate the input", rows[1].name === "zack cimini ");
  check("own-only scope: no labels", labelCapperNames(ownScope("CLIENT"), rows).every((r, i) => r.name === rows[i].name));
  const roster = read("src/server/data/capper-roster.ts");
  check("roster: the source's favorite marks are not a client's", roster.includes("r.userId === s.viewerId ? r.isFavorite : false"));
  check("the import page lists only the user's own cappers", read("src/app/(app)/picks/import/page.tsx").includes("getOwnCapperRoster(user.id)"));
}

// ---------------------------------------------------------------- A. write paths stay own-only
{
  const picks = read("src/server/data/picks.ts");
  check("deletePick stays by id + userId", picks.includes("prisma.pick.deleteMany({ where: { id: pickId, userId } })"));
  check("manual grade stays by id + userId", picks.includes("prisma.pick.findFirst({ where: { id: pickId, userId } })"));
  check("pending triage stays own-only", picks.includes(`where: { userId, status: "PENDING" },`));
}

// ---------------------------------------------------------------- B. database
async function partB() {
  if (!process.env.DATABASE_URL) {
    console.log("SKIP: part B (no DATABASE_URL)");
    return;
  }
  const { prisma } = await import("@/lib/prisma");
  const { writeSnapshots } = await import("@/server/data/live-snapshot-cron");
  const tag = `vsp${Date.now().toString(36)}`;
  const ids = { src: `${tag}_src`, cli: `${tag}_cli` };
  const now = new Date();
  const slateStart = new Date(now.getTime() - 6 * 3600_000);
  const slateEnd = new Date(now.getTime() + 6 * 3600_000);
  try {
    for (const id of Object.values(ids)) await prisma.user.create({ data: { id, supabaseId: `${id}_sb`, email: `${id}@example.test` } });
    const sport = await prisma.sport.upsert({ where: { name: "NBA" }, update: {}, create: { name: "NBA" } });
    await prisma.capper.create({ data: { id: `${tag}_c`, userId: ids.src, name: "Zack", source: "TELEGRAM" } });
    await prisma.pick.create({
      data: {
        id: `${tag}_p`,
        userId: ids.src,
        capperId: `${tag}_c`,
        sportId: sport.id,
        homeTeam: "A",
        awayTeam: "B",
        betType: "MONEYLINE",
        odds: -110,
        units: 1,
        gameTime: new Date(now.getTime() - 3 * 3600_000),
        status: "WIN",
        gradedAt: new Date(now.getTime() - 60_000),
      },
    });
    const base = {
      slateDate: now.toISOString().slice(0, 10),
      slateStart,
      slateEnd,
      now,
      liveSportIds: [],
      gradedSportIds: [sport.id],
      heldSportIds: [],
      keys: [],
      codes: [],
    };
    const without = await writeSnapshots(base);
    const withClient = await writeSnapshots({ ...base, clients: [{ viewerId: ids.cli, sourceUserId: ids.src, from: FROM }] });
    check("B: without clients the cron sees only the source (statement unchanged)", without.users >= 1);
    check("B: with a live-read client the cron also builds the client's row", withClient.users === without.users + 1, JSON.stringify({ without, withClient }));
    const outOfWindow = await writeSnapshots({ ...base, clients: [{ viewerId: ids.cli, sourceUserId: ids.src, from: new Date(now.getTime() + 86_400_000) }] });
    check("B: a client whose window starts after the pick gets no row from it", outOfWindow.users === without.users);
  } finally {
    await prisma.liveSnapshot.deleteMany({ where: { userId: { in: Object.values(ids) } } });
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
