// The server-side duplicate check: the one place that decides whether a pick
// is inserted.
//
// Duplicate detection used to exist only as a preview the import review screen
// asked for (checkDuplicatePicksAction); bulkImportPicksAction inserted
// whatever it was sent, and the manual pick form never checked at all. Anything
// that kept the preview from raising a flag - Import clicked before it
// returned, the check throwing, a second tab - saved the pick twice. Production
// had whole pastes stored twice 70 minutes apart.
//
// Now every Pick insert goes through insertPicksDeduped, in ONE transaction:
//
//   1. pg_advisory_xact_lock on the user - two imports for the same user run
//      one after the other, so the second one's check sees the first one's rows.
//   2. the duplicate check, against this user's logged picks AND the earlier
//      rows of the same request, with the same definition the preview uses
//      (isSameBet, duplicate-pick-detection.ts).
//   3. the pick-limit gate and the insert (insertPicksInTransaction), for the
//      rows that survived.
//
// A duplicate is inserted only when its row carries overrideDuplicate - the
// review screen's explicit per-pick "Import anyway". Every override is written
// to import_skipped_lines as DUPLICATE_OVERRIDDEN, and every duplicate the
// server refused as DUPLICATE_SKIPPED.
//
// If the check itself fails, the transaction throws and nothing is inserted.
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { normalizeName } from "@/lib/fuzzy-match";
import { dedupCategory, isComparableBet, isSameBet, type BetIdentity } from "@/lib/duplicate-pick-detection";
import { pickCategory } from "@/server/data/stats";
import { MAX_GAME_TIME_DRIFT_MS } from "@/server/data/grading";
import { LIVE_SPORTS } from "@/server/data/odds";
import {
  EXISTING_PICK_SELECT,
  existingBetIdentity,
  existingPickLabel,
  existingPicksWhere,
  findDbDuplicate,
  sportIdsByLowerName,
  type DbDupCandidate,
  type ExistingPickRow,
} from "@/server/data/duplicate-db-match";
import { resolveImportRefs, type PendingPickInsert, type ResolveStats } from "@/server/data/import-refs";
import { readCappersByNormalizedNames } from "@/server/data/capper-find-or-create";
import {
  ENTITLEMENT_TX_OPTIONS,
  insertPicksInTransaction,
  type AtomicCreateResult,
  type PickInsertData,
} from "@/server/data/subscriptions";
import { recordImportSkippedLines, type SkippedLineEntry } from "@/server/data/import-skipped-lines";
import { getViewerScope } from "@/server/data/viewer-scope";

// A pick queued for insert. The catalog import names its capper and sport
// (found or created inside the transaction); the manual form already holds
// their ids and passes them too, so its capper is never re-resolved by name.
export type DedupPickRow = PendingPickInsert & {
  capperId?: string;
  sportId?: string;
  // The review screen's explicit "Import anyway" for THIS pick.
  overrideDuplicate?: boolean;
  // The exact pasted line, for the log only. Falls back to betDetail.
  raw?: string;
};

export type DuplicateHit = {
  index: number; // position in the rows passed in
  capperName: string;
  label: string; // this row's own bet text
  // What it duplicates: a logged pick, or an earlier row of the same request.
  existingPickId: string | null;
  earlierIndex: number | null;
  existingLabel: string;
};

export type DedupInsertResult =
  | {
      allowed: true;
      created: { id: string }[];
      insertedIndexes: number[]; // created[k] is rows[insertedIndexes[k]]
      skippedDuplicates: DuplicateHit[]; // refused - not inserted
      overridden: DuplicateHit[]; // duplicates inserted on an explicit override
      // Cappers this insert added to the user's roster (0 when every row named an existing capper or carried a
      // capperId). The caller revalidates the cached roster only when this is > 0.
      cappersAdded: number;
    }
  | (Extract<AtomicCreateResult, { allowed: false }> & { skippedDuplicates: DuplicateHit[] });

export type DedupInsertOptions = {
  // The read of this user's logged picks. Replaceable so a test can make the
  // check fail (or stall) - the default is the transaction's own findMany.
  readExistingPicks?: (tx: Prisma.TransactionClient, where: Prisma.PickWhereInput) => Promise<ExistingPickRow[]>;
  // Delivery of a recipient copy (pick-recipients.ts): skips the Free-plan limit and does not write the recipient's
  // refused duplicates to import_skipped_lines (they are not the recipient's imports, and would read as noise in the ops
  // console). The duplicate check itself still runs, against the recipient's own picks.
  recipientCopy?: boolean;
};

// The Odds API sport key for a sport label - what turns on a league's
// cross-feed team aliases. Undefined for a sport with no live feed.
export function sportKeyForName(sportName: string): string | undefined {
  return LIVE_SPORTS.find((s) => s.label.toUpperCase() === sportName.toUpperCase())?.key;
}

// A queued row as isSameBet sees it.
export function rowBetIdentity(row: DedupPickRow): BetIdentity {
  const period = row.period ?? "FULL_GAME";
  const category = pickCategory({
    betType: row.betType,
    period,
    betDetail: row.betDetail ?? null,
    odds: row.odds,
    line: row.line ?? null,
    sportName: row.sportName,
    pickedSide: row.pickedSide ?? null,
    mlFavoredSide: row.mlFavoredSide ?? null,
    oddsSource: row.oddsSource ?? null,
    propMarket: row.propMarket ?? null,
  });
  const knownPlayerProp = row.propMarket && row.playerName ? { propMarket: row.propMarket, playerName: row.playerName } : null;
  return {
    homeTeam: row.homeTeam,
    awayTeam: row.awayTeam,
    gameTimeMs: row.gameTime.getTime(),
    sportKey: sportKeyForName(row.sportName),
    period,
    betType: row.betType,
    category: category ? dedupCategory(category, row.betType, row.betDetail ?? null, row.pickedSide ?? null, knownPlayerProp, row.sportName) : null,
    pickedSide: row.pickedSide ?? null,
  };
}

const defaultReadExistingPicks: NonNullable<DedupInsertOptions["readExistingPicks"]> = (tx, where) =>
  tx.pick.findMany({ where, select: EXISTING_PICK_SELECT, orderBy: { id: "asc" } });

// Serializes every pick insert for one user for the length of the calling
// transaction. Released automatically at commit or rollback.
export async function lockUserPickInserts(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"pick-insert:" + userId}, 0))`;
}

function hitText(hit: DuplicateHit): string {
  return hit.existingPickId
    ? 'same bet as logged pick ' + hit.existingPickId + ' ("' + hit.existingLabel + '")'
    : 'same bet as "' + hit.existingLabel + '" earlier in the same import';
}

export async function insertPicksDeduped(
  userId: string,
  rows: DedupPickRow[],
  { readExistingPicks = defaultReadExistingPicks, recipientCopy = false }: DedupInsertOptions = {}
): Promise<DedupInsertResult> {
  if (rows.length === 0) return { allowed: true, created: [], insertedIndexes: [], skippedDuplicates: [], overridden: [], cappersAdded: 0 };

  const result = await prisma.$transaction(async (tx): Promise<DedupInsertResult> => {
    await lockUserPickInserts(tx, userId);

    // Which existing capper / sport each row refers to. A capper or sport that
    // does not exist yet cannot have a logged pick, so those rows are only
    // compared with the earlier rows of this request.
    // Only the cappers this request names, never the whole roster: this runs once
    // per ingested message / recipient copy, and the roster read was the app's
    // largest row consumer (one full read per call, ~200+ rows each). A row that
    // already carries both ids (the manual form) names nothing; any other row's
    // capper name is looked up here or by resolveImportRefs below, both of which
    // match by normalizeName, so this set is all either of them can ever match.
    const existingCappers = await readCappersByNormalizedNames(
      tx,
      userId,
      rows.filter((r) => !(r.capperId && r.sportId)).map((r) => r.capperName)
    );
    const capperIdByNormalizedName = new Map<string, string>();
    for (const c of existingCappers) {
      const key = normalizeName(c.name);
      if (key !== "" && !capperIdByNormalizedName.has(key)) capperIdByNormalizedName.set(key, c.id);
    }
    const sportNames = Array.from(new Set(rows.filter((r) => !r.sportId).map((r) => r.sportName.toLowerCase())));
    const sportIdByLowerName =
      sportNames.length === 0
        ? new Map<string, string>()
        : sportIdsByLowerName(
            await tx.sport.findMany({
              where: { OR: sportNames.map((name) => ({ name: { equals: name, mode: "insensitive" as const } })) },
              select: { id: true, name: true },
              orderBy: { id: "asc" },
            })
          );

    const prepared = rows.map((row, index) => {
      const normalized = normalizeName(row.capperName);
      const capperId = row.capperId ?? (normalized === "" ? undefined : capperIdByNormalizedName.get(normalized)) ?? null;
      const capperKey = capperId ?? "new:" + (normalized === "" ? "raw:" + row.capperName.trim().toLowerCase() : normalized);
      const sportId = row.sportId ?? sportIdByLowerName.get(row.sportName.toLowerCase()) ?? null;
      const identity = rowBetIdentity(row);
      const candidate: DbDupCandidate | null =
        capperId && sportId && isComparableBet(identity)
          ? {
              capperId,
              sportId,
              sportName: row.sportName,
              homeTeam: identity.homeTeam,
              awayTeam: identity.awayTeam,
              gameTimeMs: identity.gameTimeMs,
              period: identity.period,
              dedupKey: identity.category,
              sportKey: identity.sportKey,
              betType: row.betType,
              pickedSide: identity.pickedSide,
            }
          : null;
      return { row, index, capperKey, identity, candidate, sportId };
    });

    const where = existingPicksWhere(
      userId,
      prepared.flatMap((p) => (p.candidate ? [p.candidate] : [])),
      MAX_GAME_TIME_DRIFT_MS
    );
    const existingPicks = where ? await readExistingPicks(tx, where) : [];

    // A private client reading the source live (viewer-scope.ts): a pick the source already gave them - the same bet
    // from the source's capper of the same name, in the client's window - is a duplicate too. Matched by capper NAME,
    // since the client's capper and the source's are different rows. Two small reads, only for such a client.
    const sharedCandidates = new Map<number, DbDupCandidate>();
    let sharedPicks: ExistingPickRow[] = [];
    const scope = recipientCopy ? null : await getViewerScope(userId);
    if (scope?.shared) {
      const src = scope.shared.sourceUserId;
      const sourceCappers = await readCappersByNormalizedNames(tx, src, rows.map((r) => r.capperName));
      const sourceIdByName = new Map<string, string>();
      for (const c of sourceCappers) {
        const key = normalizeName(c.name);
        if (key !== "" && !sourceIdByName.has(key)) sourceIdByName.set(key, c.id);
      }
      for (const p of prepared) {
        const srcCapperId = sourceIdByName.get(normalizeName(p.row.capperName));
        if (!srcCapperId || !p.sportId || !isComparableBet(p.identity)) continue;
        sharedCandidates.set(p.index, {
          capperId: srcCapperId,
          sportId: p.sportId,
          sportName: p.row.sportName,
          homeTeam: p.identity.homeTeam,
          awayTeam: p.identity.awayTeam,
          gameTimeMs: p.identity.gameTimeMs,
          period: p.identity.period,
          dedupKey: p.identity.category,
          sportKey: p.identity.sportKey,
          betType: p.row.betType,
          pickedSide: p.identity.pickedSide,
        });
      }
      const sourceWhere = existingPicksWhere(src, Array.from(sharedCandidates.values()), MAX_GAME_TIME_DRIFT_MS);
      if (sourceWhere) {
        sharedPicks = await readExistingPicks(tx, { AND: [sourceWhere, { isRecipientCopy: false, gameTime: { gte: scope.shared.from } }] });
      }
    }

    // In input order, "first one wins": a logged pick is checked first, then
    // the earlier rows of this request - every one of them, whether it was
    // itself kept or refused, so a third copy still matches the first.
    const skippedDuplicates: DuplicateHit[] = [];
    const overridden: DuplicateHit[] = [];
    const survivors: typeof prepared = [];
    const seen: typeof prepared = [];
    for (const p of prepared) {
      const label = p.row.betDetail || p.row.betType;
      let hit: DuplicateHit | null = null;
      const shared = sharedCandidates.get(p.index);
      const logged =
        (p.candidate ? findDbDuplicate(existingPicks, p.candidate, MAX_GAME_TIME_DRIFT_MS) : null) ??
        (shared ? findDbDuplicate(sharedPicks, shared, MAX_GAME_TIME_DRIFT_MS) : null);
      if (logged) {
        hit = {
          index: p.index,
          capperName: p.row.capperName,
          label,
          existingPickId: logged.id,
          earlierIndex: null,
          existingLabel: existingPickLabel(logged),
        };
      } else if (isComparableBet(p.identity)) {
        const earlier = seen.find(
          (e) => e.capperKey === p.capperKey && isSameBet(e.identity, p.identity, MAX_GAME_TIME_DRIFT_MS)
        );
        if (earlier) {
          hit = {
            index: p.index,
            capperName: p.row.capperName,
            label,
            existingPickId: null,
            earlierIndex: earlier.index,
            existingLabel: earlier.row.betDetail || earlier.row.betType,
          };
        }
      }
      seen.push(p);
      if (hit && !p.row.overrideDuplicate) {
        skippedDuplicates.push(hit);
        continue;
      }
      if (hit) overridden.push(hit);
      survivors.push(p);
    }

    const resolveStats: ResolveStats = { cappersAdded: 0 };
    const inserted = await insertPicksInTransaction(tx, userId, survivors.length, async (db) => {
      resolveStats.cappersAdded = 0;
      // Rows that already carry ids (the manual form) are used as they are;
      // the rest have their capper and sport found or created here, inside the
      // transaction, exactly as before.
      const strip = ({ overrideDuplicate: _o, raw: _r, capperId: _c, sportId: _s, ...rest }: DedupPickRow) => rest;
      const needRefs = survivors.filter((p) => !(p.row.capperId && p.row.sportId));
      // The targeted capper read at the top of this transaction (same lock) is passed on, not read again.
      const resolved = await resolveImportRefs(db, userId, needRefs.map((p) => strip(p.row)), existingCappers, resolveStats);
      const resolvedByIndex = new Map(needRefs.map((p, k) => [p.index, resolved[k]]));
      return survivors.map((p): PickInsertData => {
        const fromRefs = resolvedByIndex.get(p.index);
        if (fromRefs) return fromRefs;
        const { capperName: _n, sportName: _sn, ...rest } = strip(p.row);
        return { ...rest, capperId: p.row.capperId as string, sportId: p.row.sportId as string };
      });
    }, { bypassPickLimit: recipientCopy });

    if (!inserted.allowed) return { ...inserted, skippedDuplicates };
    return {
      allowed: true,
      created: inserted.created,
      insertedIndexes: survivors.map((p) => p.index),
      skippedDuplicates,
      overridden,
      cappersAdded: resolveStats.cappersAdded,
    };
  }, ENTITLEMENT_TX_OPTIONS);

  // After the commit, and never able to fail the import (see
  // recordImportSkippedLines). An override is only logged once its pick is
  // really in the table; a refused duplicate is logged either way.
  const entry = (hit: DuplicateHit, stage: SkippedLineEntry["stage"], prefix: string): SkippedLineEntry => {
    const row = rows[hit.index];
    return {
      stage,
      capperName: row.capperName,
      rawText: row.raw ?? row.betDetail ?? row.betType,
      guessedSport: row.sportName,
      reason: prefix + hitText(hit),
    };
  };
  if (recipientCopy) return result;
  await recordImportSkippedLines(userId, [
    ...result.skippedDuplicates.map((hit) => entry(hit, "DUPLICATE_SKIPPED", "Refused by the server-side duplicate check: ")),
    ...(result.allowed ? result.overridden.map((hit) => entry(hit, "DUPLICATE_OVERRIDDEN", "Imported anyway on an explicit override: ")) : []),
  ]);

  return result;
}

// ---- capper merge ----

// A pick of either capper being merged, with what decides which copy of a
// shared bet survives (status: graded beats pending; createdAt: earlier wins).
export type MergePickRow = ExistingPickRow & { sport: { name: string }; status: string; createdAt: Date };

// One pick the merge removes because the surviving capper ends up holding the
// same bet twice: `dropPickId` goes, `keepPickId` (the copy kept) takes over
// anything that pointed at it (recipient copies, My Parlays legs).
export type MergeDrop = { dropPickId: string; keepPickId: string };

// Which copy of a shared bet survives: a graded pick over a pending one (it
// already carries the result), then the earlier-saved one, then the lower id
// so the choice never depends on read order.
function survivorRank(p: MergePickRow): [number, number, string] {
  return [p.status === "PENDING" ? 1 : 0, p.createdAt.getTime(), p.id];
}

function beats(a: MergePickRow, b: MergePickRow): boolean {
  const [as, at, ai] = survivorRank(a);
  const [bs, bt, bi] = survivorRank(b);
  if (as !== bs) return as < bs;
  if (at !== bt) return at < bt;
  return ai < bi;
}

// The picks a merge removes. Each pick of the capper being merged away is
// matched against the surviving capper's picks with the import duplicate
// check's own definition (isSameBet, same sport, first match by id); every
// group of a kept pick and the moved picks that match it keeps ONE pick
// (survivorRank) and drops the rest. A moved pick that matches nothing is
// simply moved. Pure - mergeCappers does the deletes.
export function planMergeDrops(keptPicks: MergePickRow[], movedPicks: MergePickRow[]): MergeDrop[] {
  const identify = (p: MergePickRow) => ({ p, identity: existingBetIdentity(p, p.sport.name, sportKeyForName(p.sport.name)) });
  const keptBySport = new Map<string, ReturnType<typeof identify>[]>();
  for (const p of keptPicks) {
    const entry = identify(p);
    if (!isComparableBet(entry.identity)) continue;
    const list = keptBySport.get(p.sportId);
    if (list) list.push(entry);
    else keptBySport.set(p.sportId, [entry]);
  }
  // kept pick id -> the group: the kept pick, then every moved pick that matched it.
  const groups = new Map<string, MergePickRow[]>();
  for (const p of movedPicks) {
    const moved = identify(p);
    if (!isComparableBet(moved.identity)) continue;
    const kept = (keptBySport.get(p.sportId) ?? []).find((k) => isSameBet(k.identity, moved.identity, MAX_GAME_TIME_DRIFT_MS));
    if (!kept) continue;
    const group = groups.get(kept.p.id);
    if (group) group.push(p);
    else groups.set(kept.p.id, [kept.p, p]);
  }
  const out: MergeDrop[] = [];
  for (const group of Array.from(groups.values())) {
    let survivor = group[0];
    for (const p of group) if (beats(p, survivor)) survivor = p;
    for (const p of group) if (p.id !== survivor.id) out.push({ dropPickId: p.id, keepPickId: survivor.id });
  }
  return out;
}
