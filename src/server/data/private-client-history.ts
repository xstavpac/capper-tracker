// The private-client history copy: the source account's picks since `from` copied onto a client's account, results
// kept, so the client's capper records are populated from day one (lib/private-client.ts has the rules).
//
// Everything runs inside the database: per batch ONE INSERT ... SELECT (picks, and the legs of any MLP pick in the same
// statement). No pick rows travel to the app and back, nothing is re-graded, and no Odds API or ESPN call is made.
//   - What is copied: the source's own picks (not copies it received), not CANCELLED, not under a test capper, with a
//     game time since `from` - graded ones with their status / gradedAt / grade flags as they are, and pending ones
//     (today's and upcoming), which the grading cron then grades like any other pick.
//   - Each copy is an ordinary pick on the client's account under the client's own capper of the same name (cappers
//     are added first, copyCappersForRecipient), marked isRecipientCopy with sourcePickId - the same shape the live
//     fan-out (pick-recipients.ts) writes, so every page and every cross-user exclusion treats them the same way.
//   - Safe to run twice: picks_user_source_pick_key (one copy per source pick per account) is the ON CONFLICT target,
//     so a pick already on the account (an earlier run, or the live fan-out) is skipped, and only newly inserted
//     copies get legs. Each batch takes the same per-user advisory lock as every pick insert (pick-dedup.ts), so a
//     batch and a live delivery to the same account run one after the other.
//   - Batches: one day of game times each (about 300 picks for the source today), then one with no upper bound.
//
// Columns come from Prisma's DMMF, so a column added to Pick or Leg later is copied too, with no change here.
import { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { historyCopyWindows, type CopyWindow } from "@/lib/private-client";
import { capperKeySql, copyCappersForRecipient } from "@/server/data/capper-find-or-create";
import { revalidateUserPickCaches } from "@/server/data/pick-cache-invalidation";
import { revalidateCapperRoster } from "@/server/data/capper-roster";
import { revalidateLivePulse } from "@/server/data/live-pulse-invalidation";

// Columns the copy sets itself; every other scalar column is copied from the source row as it is.
export const PICK_COPY_SET_COLUMNS = ["id", "userId", "capperId", "isRecipientCopy", "sourcePickId", "createdAt", "updatedAt"] as const;
export const LEG_COPY_SET_COLUMNS = ["id", "pickId", "parlayBetId", "createdAt", "updatedAt"] as const;

function scalarColumns(model: string): string[] {
  const m = Prisma.dmmf.datamodel.models.find((x) => x.name === model);
  if (!m) throw new Error(`No ${model} model in the Prisma schema`);
  return m.fields.filter((f) => f.kind === "scalar" || f.kind === "enum").map((f) => f.dbName ?? f.name);
}

export function pickCopiedColumns(): string[] {
  const set = new Set<string>(PICK_COPY_SET_COLUMNS);
  return scalarColumns("Pick").filter((c) => !set.has(c));
}

export function legCopiedColumns(): string[] {
  const set = new Set<string>(LEG_COPY_SET_COLUMNS);
  return scalarColumns("Leg").filter((c) => !set.has(c));
}

const q = (c: string) => `"${c}"`;

// One batch's statement. Returns the counts of picks and legs it inserted.
export function buildPickCopyBatchSql(args: { sourceUserId: string; targetUserId: string; window: CopyWindow }): Prisma.Sql {
  const { sourceUserId, targetUserId, window } = args;
  const copied = pickCopiedColumns();
  const legCopied = legCopiedColumns();
  const insertCols = Prisma.raw([...PICK_COPY_SET_COLUMNS, ...copied].map(q).join(", "));
  const selectCopied = Prisma.raw(copied.map((c) => `src.${q(c)}`).join(", "));
  const legInsertCols = Prisma.raw([...LEG_COPY_SET_COLUMNS, ...legCopied].map(q).join(", "));
  const legSelectCopied = Prisma.raw(legCopied.map((c) => `l.${q(c)}`).join(", "));
  const hiClause = window.hi ? Prisma.sql`AND p."gameTime" < ${window.hi}` : Prisma.empty;
  return Prisma.sql`
    WITH src AS (
      SELECT p.*, ${capperKeySql("c.name")} AS ckey
      FROM picks p JOIN cappers c ON c.id = p."capperId"
      WHERE p."userId" = ${sourceUserId} AND NOT p."isRecipientCopy" AND p.status <> 'CANCELLED' AND NOT c."isTest"
        AND p."gameTime" >= ${window.lo} ${hiClause}
    ), tc AS (
      SELECT DISTINCT ON (${capperKeySql("t.name")}) ${capperKeySql("t.name")} AS ckey, t.id
      FROM cappers t WHERE t."userId" = ${targetUserId}
      ORDER BY ${capperKeySql("t.name")}, t."createdAt"
    ), ins AS (
      INSERT INTO picks (${insertCols})
      SELECT gen_random_uuid()::text, ${targetUserId}, tc.id, true, src.id, now(), now(), ${selectCopied}
      FROM src JOIN tc ON tc.ckey = src.ckey
      ON CONFLICT ("userId", "sourcePickId") WHERE "sourcePickId" IS NOT NULL DO NOTHING
      RETURNING id, "sourcePickId", "betType"
    ), legs_ins AS (
      INSERT INTO legs (${legInsertCols})
      SELECT gen_random_uuid()::text, ins.id, NULL, now(), now(), ${legSelectCopied}
      FROM legs l JOIN ins ON l."pickId" = ins."sourcePickId"
      WHERE ins."betType" = 'MLP'
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM ins)::int AS picks, (SELECT count(*) FROM legs_ins)::int AS legs`;
}

export type HistoryCopyResult = { cappersAdded: number; picksCopied: number; legsCopied: number; batches: number };

type Db = PrismaClient;

// Copies the source's picks with a game time since `from` onto the target account. Idempotent. Busts the target's
// pick and dashboard caches and its capper roster once at the end (no-ops outside a Next request).
export async function copySourceHistoryToClient(
  args: { sourceUserId: string; targetUserId: string; from: Date; now?: Date },
  db: Db = prisma
): Promise<HistoryCopyResult> {
  const { sourceUserId, targetUserId, from } = args;
  const now = args.now ?? new Date();
  if (sourceUserId === targetUserId) throw new Error("The source account can't receive copies of its own picks.");
  const result: HistoryCopyResult = { cappersAdded: 0, picksCopied: 0, legsCopied: 0, batches: 0 };
  result.cappersAdded = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"pick-insert:" + targetUserId}, 0))`;
    return copyCappersForRecipient(tx, { sourceUserId, targetUserId, from });
  });
  for (const window of historyCopyWindows(from, now)) {
    const [row] = await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"pick-insert:" + targetUserId}, 0))`;
        return tx.$queryRaw<{ picks: number; legs: number }[]>(buildPickCopyBatchSql({ sourceUserId, targetUserId, window }));
      },
      { timeout: 30_000, maxWait: 10_000 }
    );
    result.picksCopied += row?.picks ?? 0;
    result.legsCopied += row?.legs ?? 0;
    result.batches += 1;
  }
  if (result.picksCopied > 0 || result.cappersAdded > 0) revalidateUserPickCaches(targetUserId);
  // Outside a Next request (a script) these two throw; their TTLs cover it there.
  if (result.picksCopied > 0) {
    try {
      revalidateLivePulse(targetUserId);
    } catch {
      /* no Data Cache outside a request */
    }
  }
  if (result.cappersAdded > 0) {
    try {
      revalidateCapperRoster(targetUserId);
    } catch {
      /* no Data Cache outside a request */
    }
  }
  return result;
}
