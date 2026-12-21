// Private-client live reads on the import side (PR 5): a client's import that repeats a pick the source already gave
// them is skipped; a live-read client gets no copies from the fan-out; setup and a resume copy nothing for them.
// Part A reads the wiring; part B runs against a database when DATABASE_URL is set (SKIP otherwise).
//   npx tsx --require ./scripts/server-only-stub.cjs src/server/data/viewer-scope-import-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PRIVATE_CLIENT_LIVE_READS_FLAG_KEY, PRIVATE_CLIENT_SOURCE_EMAIL } from "@/lib/private-client";
import type { DedupPickRow } from "@/server/data/pick-dedup";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

// ---------------------------------------------------------------- A. wiring
{
  const dedup = read("src/server/data/pick-dedup.ts");
  check("dedupe: a fan-out copy never runs the source check (recipientCopy)", dedup.includes("const scope = recipientCopy ? null : await getViewerScope(userId);"));
  check("dedupe: the source's picks are read only inside the client's window, never copies", dedup.includes("{ isRecipientCopy: false, gameTime: { gte: scope.shared.from } }"));
  const clients = read("src/server/data/private-clients.ts");
  check("setup: live reads link the account and copy nothing", /if \(await liveReadsOnFor\(user\.id\)\) \{[\s\S]{0,200}setupAt: now[\s\S]{0,80}return \{ ok: true, setUp: true \};/.test(clients));
  check("resume / extend: no gap copy under live reads", clients.includes("if (await liveReadsOnFor(before.userId)) return null;"));
  check("earlier history date: no extra copy under live reads", clients.includes("!(await liveReadsOnFor(before.userId))"));
  check("fan-out leaves live-read clients out", read("src/server/data/pick-recipients.ts").includes(".filter((id) => !live.has(id))"));
}

// ---------------------------------------------------------------- B. database
async function partB() {
  if (!process.env.DATABASE_URL) {
    console.log("SKIP: part B (no DATABASE_URL)");
    return;
  }
  const { prisma } = await import("@/lib/prisma");
  if (await prisma.user.findFirst({ where: { email: { equals: PRIVATE_CLIENT_SOURCE_EMAIL, mode: "insensitive" } }, select: { id: true } })) {
    console.log("SKIP: part B (this database already has the source account; the test creates its own)");
    await prisma.$disconnect();
    return;
  }
  const { insertPicksDeduped } = await import("@/server/data/pick-dedup");
  const { getActiveRecipientIds } = await import("@/server/data/pick-recipients");
  const tag = `vsi${Date.now().toString(36)}`;
  const src = `${tag}_src`;
  const cli = `${tag}_cli`;
  const game = new Date(Date.now() + 2 * 86_400_000);
  let createdFlag = false;
  let createdSport: string | null = null;
  try {
    await prisma.user.create({ data: { id: src, supabaseId: `${src}_sb`, email: PRIVATE_CLIENT_SOURCE_EMAIL } });
    await prisma.user.create({ data: { id: cli, supabaseId: `${cli}_sb`, email: `${cli}@example.test` } });
    let sport = await prisma.sport.findFirst({ where: { name: "NCAAF" } });
    if (!sport) {
      sport = await prisma.sport.create({ data: { name: "NCAAF" } });
      createdSport = sport.id;
    }
    const srcCapper = await prisma.capper.create({ data: { userId: src, name: "Ben Burns", source: "OTHER" } });
    await prisma.pick.create({
      data: {
        userId: src,
        capperId: srcCapper.id,
        sportId: sport.id,
        homeTeam: "Liberty Flames",
        awayTeam: "Jacksonville State Gamecocks",
        betType: "SPREAD",
        betDetail: "Liberty -6.5",
        line: -6.5,
        pickedSide: "HOME",
        odds: -110,
        units: 1,
        gameTime: game,
      },
    });
    const historyFrom = new Date(Date.UTC(game.getUTCFullYear(), game.getUTCMonth(), game.getUTCDate() - 30));
    await prisma.privateClient.create({
      data: { email: `${cli}@example.test`, userId: cli, historyFrom, accessUntil: new Date(Date.now() + 14 * 86_400_000), setupAt: new Date() },
    });
    await prisma.pickRecipient.create({ data: { sourceUserId: src, recipientUserId: cli } });
    if (!(await prisma.featureFlag.findUnique({ where: { key: PRIVATE_CLIENT_LIVE_READS_FLAG_KEY } }))) {
      await prisma.featureFlag.create({ data: { key: PRIVATE_CLIENT_LIVE_READS_FLAG_KEY } });
      createdFlag = true;
    }

    const row = (over: Partial<DedupPickRow>): DedupPickRow =>
      ({
        capperName: "ben burns",
        sportName: "NCAAF",
        homeTeam: "Liberty Flames",
        awayTeam: "Jacksonville State Gamecocks",
        betType: "SPREAD",
        betDetail: "Liberty -6.5",
        line: -6.5,
        pickedSide: "HOME",
        odds: -110,
        oddsSource: "STATED",
        period: "FULL_GAME",
        units: 1,
        gameTime: game,
        mlFavoredSide: null,
        ...over,
      }) as DedupPickRow;

    // Flag off: the client is an ordinary recipient, nothing changes.
    check("B: flag off, the client still gets copies", (await getActiveRecipientIds(src)).includes(cli));

    await prisma.featureFlagUserOverride.create({ data: { flagKey: PRIVATE_CLIENT_LIVE_READS_FLAG_KEY, userId: cli } });
    check("B: flag on, the fan-out leaves the client out", !(await getActiveRecipientIds(src)).includes(cli));

    const made = (r: Awaited<ReturnType<typeof insertPicksDeduped>>) => (r.allowed ? r.created.length : -1);
    const dup = await insertPicksDeduped(cli, [row({})]);
    check("B: a pick the source already gave them is skipped", made(dup) === 0 && dup.skippedDuplicates.length === 1, JSON.stringify({ c: made(dup), s: dup.skippedDuplicates.length }));
    const other = await insertPicksDeduped(cli, [row({ betDetail: "Jacksonville State +6.5", line: 6.5, pickedSide: "AWAY" })]);
    check("B: a different bet on the same game goes in, under the client's own capper", made(other) === 1);
    const ownCapper = await prisma.capper.findFirst({ where: { userId: cli }, select: { id: true } });
    check("B: the client's pick is filed under their own capper, never the source's", !!ownCapper && ownCapper.id !== srcCapper.id);
    const otherCapper = await insertPicksDeduped(cli, [row({ capperName: "Someone Else" })]);
    check("B: the same bet from a capper the source does not have goes in", made(otherCapper) === 1);
  } finally {
    await prisma.featureFlagUserOverride.deleteMany({ where: { userId: { in: [src, cli] } } });
    if (createdFlag) await prisma.featureFlag.deleteMany({ where: { key: PRIVATE_CLIENT_LIVE_READS_FLAG_KEY } });
    await prisma.pickRecipient.deleteMany({ where: { sourceUserId: src } });
    await prisma.privateClient.deleteMany({ where: { userId: cli } });
    await prisma.importSkippedLine.deleteMany({ where: { userId: { in: [src, cli] } } });
    await prisma.importRun.deleteMany({ where: { userId: { in: [src, cli] } } });
    await prisma.pick.deleteMany({ where: { userId: { in: [src, cli] } } });
    await prisma.capper.deleteMany({ where: { userId: { in: [src, cli] } } });
    await prisma.user.deleteMany({ where: { id: { in: [src, cli] } } });
    if (createdSport) await prisma.sport.deleteMany({ where: { id: createdSport } });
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
