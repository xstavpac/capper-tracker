// Private Clients: the table's reads and writes (rules in lib/private-client.ts).
//
// Egress: the list is a handful of short rows (email, status, two dates). The admin page reads it uncached. Every other
// reader (sign-in routing, the portal) goes through getPrivateClientDirectory(): ONE cached entry for the whole table,
// busted only by an admin write here - so a page load never queries this table.
import { revalidateTag } from "next/cache";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { cachedByTag } from "@/server/data/cached";
import { easternDayStart } from "@/lib/dates";
import { copySourceHistoryToClient, type HistoryCopyResult } from "@/server/data/private-client-history";
import { cacheKeys } from "@/lib/cache-keys";
import { FEATURE_FLAGS_CACHE_TTL_SECONDS, isEnabledInSnapshot, loadFeatureFlagSnapshot } from "@/server/data/feature-flags";
import {
  clientAccess,
  copyGapFrom,
  copyingStoppedAt,
  dateKeyToDbDate,
  dbDateToDateKey,
  defaultHistoryFromKey,
  extendedAccessUntil,
  isPlausibleEmail,
  normalizeClientEmail,
  parseHistoryFromKey,
  PRIVATE_CLIENT_LIVE_READS_FLAG_KEY,
  PRIVATE_CLIENT_SOURCE_EMAIL,
  trialAccessUntil,
  type PrivateClientStatusValue,
} from "@/lib/private-client";

export const PRIVATE_CLIENTS_TAG = "private-clients";
// Backstop only; every write busts the tag. Long, because nothing but an admin write changes the rows.
const DIRECTORY_TTL_SECONDS = 3600;

export type PrivateClientRow = {
  id: string;
  email: string;
  status: PrivateClientStatusValue;
  historyFromKey: string; // YYYY-MM-DD, Eastern slate day: the first day of history copied in at setup
  accessUntil: Date;
  note: string | null;
  createdAt: Date;
  userId: string | null;
  setupAt: Date | null;
  pausedAt: Date | null;
};

const SELECT = {
  id: true,
  email: true,
  status: true,
  historyFrom: true,
  accessUntil: true,
  note: true,
  createdAt: true,
  userId: true,
  setupAt: true,
  pausedAt: true,
} as const;

type DbRow = {
  id: string;
  email: string;
  status: PrivateClientStatusValue;
  historyFrom: Date;
  accessUntil: Date;
  note: string | null;
  createdAt: Date;
  userId: string | null;
  setupAt: Date | null;
  pausedAt: Date | null;
};

function toRow(r: DbRow): PrivateClientRow {
  return {
    id: r.id,
    email: r.email,
    status: r.status,
    historyFromKey: dbDateToDateKey(r.historyFrom),
    accessUntil: r.accessUntil,
    note: r.note,
    createdAt: r.createdAt,
    userId: r.userId,
    setupAt: r.setupAt,
    pausedAt: r.pausedAt,
  };
}

// Admin page: newest first, uncached so the page always shows the table as it is.
export async function listPrivateClients(): Promise<PrivateClientRow[]> {
  const rows = await prisma.privateClient.findMany({ select: SELECT, orderBy: { createdAt: "desc" } });
  return rows.map(toRow);
}

// The cached directory every non-admin reader uses. Dates travel as epoch ms (the Data Cache stores JSON).
// setUp: setup has run (they are a pick recipient and their history is copied in). userId: their linked account, null
// until setup links it (viewer-scope.ts reads it to decide whose picks a client sees).
export type PrivateClientEntry = {
  email: string;
  userId: string | null;
  status: PrivateClientStatusValue;
  historyFromKey: string;
  accessUntilMs: number;
  setUp: boolean;
};

export async function getPrivateClientDirectory(): Promise<PrivateClientEntry[]> {
  return cachedByTag(
    "private-clients-directory:v3",
    DIRECTORY_TTL_SECONDS,
    async () => {
      const rows = await prisma.privateClient.findMany({ select: { email: true, userId: true, status: true, historyFrom: true, accessUntil: true, setupAt: true } });
      return rows.map((r) => ({
        email: r.email,
        userId: r.userId,
        status: r.status,
        historyFromKey: dbDateToDateKey(r.historyFrom),
        accessUntilMs: r.accessUntil.getTime(),
        setUp: r.setupAt !== null,
      }));
    },
    [PRIVATE_CLIENTS_TAG]
  );
}

export async function findPrivateClientEntry(email: string | null | undefined): Promise<PrivateClientEntry | null> {
  if (!email) return null;
  const key = normalizeClientEmail(email);
  const directory = await getPrivateClientDirectory();
  return directory.find((c) => c.email === key) ?? null;
}

// No-op outside a Next request (bare scripts, tests): there is no Data Cache to clear there.
export function bustDirectory(): void {
  try {
    revalidateTag(PRIVATE_CLIENTS_TAG);
  } catch (err) {
    if (err instanceof Error && err.message.includes("static generation store missing")) return;
    throw err;
  }
}

export type PrivateClientMutation = { ok: true } | { ok: false; error: string };

export async function addPrivateClient(rawEmail: string, now: Date = new Date()): Promise<PrivateClientMutation> {
  const email = normalizeClientEmail(rawEmail);
  if (!isPlausibleEmail(email)) return { ok: false, error: "That doesn't look like an email address." };
  if (email === PRIVATE_CLIENT_SOURCE_EMAIL) return { ok: false, error: "That's your own account, whose picks clients see." };
  let id: string;
  try {
    const created = await prisma.privateClient.create({
      data: { email, historyFrom: dateKeyToDbDate(defaultHistoryFromKey(now)), accessUntil: trialAccessUntil(now) },
      select: { id: true },
    });
    id = created.id;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return { ok: false, error: "That email is already a private client." };
    throw err;
  }
  bustDirectory();
  // Someone who already has an account is set up now; anyone else on their first sign-in (ensurePrivateClientSetup).
  const setup = await setupPrivateClient(id, now);
  if (!setup.ok) return { ok: false, error: `Added, but setup didn't finish: ${setup.error} It runs again on their next sign-in.` };
  return { ok: true };
}

// Every write below is by id only (one row), never by email or any other match.
async function updateById(id: string, data: Prisma.PrivateClientUpdateInput): Promise<PrivateClientMutation> {
  const result = await prisma.privateClient.updateMany({ where: { id }, data });
  if (result.count === 0) return { ok: false, error: "Client not found." };
  bustDirectory();
  return { ok: true };
}

// Pausing stops new picks copying to them (the fan-out reads the client's status at every import). Their data stays.
export function pausePrivateClient(id: string, now: Date = new Date()): Promise<PrivateClientMutation> {
  return updateById(id, { status: "PAUSED", pausedAt: now });
}

export async function resumePrivateClient(id: string, now: Date = new Date()): Promise<PrivateClientMutation> {
  const before = await readClient(id);
  if (!before) return { ok: false, error: "Client not found." };
  const done = await updateById(id, { status: "ACTIVE" });
  if (done.ok) await fillGapIfCopyingResumed(before, { ...before, status: "ACTIVE" }, now);
  return done;
}

export async function extendPrivateClient(id: string, now: Date = new Date()): Promise<PrivateClientMutation> {
  const before = await readClient(id);
  if (!before) return { ok: false, error: "Client not found." };
  const accessUntil = extendedAccessUntil(before.accessUntil, now);
  const done = await updateById(id, { accessUntil });
  if (done.ok) await fillGapIfCopyingResumed(before, { ...before, accessUntil }, now);
  return done;
}

// Before setup it only moves where the history copy will start. After setup, an EARLIER date copies the extra days in
// now (the copy skips what is already there); a later one changes nothing already copied.
export async function setPrivateClientHistoryFrom(id: string, rawKey: string, now: Date = new Date()): Promise<PrivateClientMutation> {
  const key = parseHistoryFromKey(rawKey, now);
  if (!key) return { ok: false, error: "Pick a real date that isn't in the future." };
  const before = await readClient(id);
  if (!before) return { ok: false, error: "Client not found." };
  const done = await updateById(id, { historyFrom: dateKeyToDbDate(key) });
  // Live reads (viewer-scope.ts): the window moves with the date itself, so there is nothing to copy.
  if (done.ok && before.setupAt && before.userId && key < before.historyFromKey && !(await liveReadsOnFor(before.userId))) {
    const sourceUserId = await getSourceUserId();
    if (sourceUserId) await copySourceHistoryToClient({ sourceUserId, targetUserId: before.userId, from: easternDayStart(key), now });
  }
  return done;
}

// Removing stops the copying for good (their pick-recipient row goes too). Their account and picks stay.
export async function removePrivateClient(id: string): Promise<PrivateClientMutation> {
  const row = await readClient(id);
  if (!row) return { ok: false, error: "Client not found." };
  const sourceUserId = row.userId ? await getSourceUserId() : null;
  await prisma.$transaction(async (tx) => {
    if (row.userId && sourceUserId) {
      await tx.pickRecipient.deleteMany({ where: { sourceUserId, recipientUserId: row.userId } });
    }
    await tx.privateClient.deleteMany({ where: { id } });
  });
  bustDirectory();
  return { ok: true };
}

async function readClient(id: string): Promise<PrivateClientRow | null> {
  const row = await prisma.privateClient.findUnique({ where: { id }, select: SELECT });
  return row ? toRow(row) : null;
}

// The source account's id (the account whose picks clients receive). One indexed read; only admin writes, setup and
// payments call it, never a page render.
export async function getSourceUserId(): Promise<string | null> {
  const u = await prisma.user.findFirst({ where: { email: { equals: PRIVATE_CLIENT_SOURCE_EMAIL, mode: "insensitive" } }, select: { id: true } });
  return u?.id ?? null;
}

// Live reads (viewer-scope.ts) on for this account: their pages read the source's picks directly, so setup and a
// resume copy nothing and they are not made a pick recipient. The flag snapshot is a shared cached entry.
export async function liveReadsOnFor(userId: string): Promise<boolean> {
  const flags = await cachedByTag(cacheKeys.featureFlags(), FEATURE_FLAGS_CACHE_TTL_SECONDS, loadFeatureFlagSnapshot);
  return isEnabledInSnapshot(flags, PRIVATE_CLIENT_LIVE_READS_FLAG_KEY, userId);
}

export type SetupResult = { ok: true; setUp: boolean; copied?: HistoryCopyResult } | { ok: false; error: string };

// Setup, once per client: link their account, make them an ACTIVE pick recipient of the source account (the existing
// fan-out then copies every new import to them), copy the history in, and mark setupAt. Does nothing for a client
// already set up, or with no account yet (setUp false). Safe to run twice at once: the recipient row is an upsert on its
// unique pair and the copy skips what is already there.
export async function setupPrivateClient(id: string, now: Date = new Date()): Promise<SetupResult> {
  const row = await readClient(id);
  if (!row) return { ok: false, error: "Client not found." };
  if (row.setupAt) return { ok: true, setUp: true };
  const user = await prisma.user.findFirst({ where: { email: { equals: row.email, mode: "insensitive" } }, select: { id: true } });
  if (!user) return { ok: true, setUp: false };
  const sourceUserId = await getSourceUserId();
  if (!sourceUserId) return { ok: false, error: `No account for ${PRIVATE_CLIENT_SOURCE_EMAIL}.` };
  if (user.id === sourceUserId) return { ok: false, error: "That's the source account itself." };

  await prisma.privateClient.updateMany({ where: { id, OR: [{ userId: null }, { userId: user.id }] }, data: { userId: user.id } });
  if (await liveReadsOnFor(user.id)) {
    // No recipient row, no copies: linking the account is all live reads need.
    await prisma.privateClient.updateMany({ where: { id, setupAt: null }, data: { setupAt: now } });
    bustDirectory();
    return { ok: true, setUp: true };
  }
  try {
    await prisma.pickRecipient.upsert({
      where: { sourceUserId_recipientUserId: { sourceUserId, recipientUserId: user.id } },
      create: { sourceUserId, recipientUserId: user.id },
      update: { status: "ACTIVE", resumedAt: now },
      select: { id: true },
    });
  } catch (err) {
    // A concurrent setup created it first; that row is what we wanted.
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
  }
  const copied = await copySourceHistoryToClient({ sourceUserId, targetUserId: user.id, from: easternDayStart(row.historyFromKey), now });
  await prisma.privateClient.updateMany({ where: { id, setupAt: null }, data: { setupAt: now } });
  bustDirectory();
  return { ok: true, setUp: true, copied };
}

// For a signed-in listed client: runs setup if it hasn't run and their access is active. The directory (cached) answers
// "already set up" with no query, so this costs nothing on every later page load.
export async function ensurePrivateClientSetup(email: string | null | undefined, now: Date = new Date()): Promise<SetupResult | null> {
  const entry = await findPrivateClientEntry(email);
  if (!entry || entry.setUp) return null;
  if (entry.status !== "ACTIVE" || entry.accessUntilMs <= now.getTime()) return null;
  const row = await prisma.privateClient.findUnique({ where: { email: entry.email }, select: { id: true } });
  return row ? setupPrivateClient(row.id, now) : null;
}

type GapRow = Pick<PrivateClientRow, "status" | "accessUntil" | "pausedAt" | "setupAt" | "userId">;

// When copying comes back on (a resume, an extend, a payment), copy in the picks missed while it was off - from a day
// before it stopped, at most 30 days back (copyGapFrom). Nothing for a client not set up yet: setup copies the history.
export async function fillGapIfCopyingResumed(before: GapRow, after: GapRow, now: Date = new Date()): Promise<HistoryCopyResult | null> {
  if (!before.setupAt || !before.userId) return null;
  const stoppedAt = copyingStoppedAt(before, now);
  if (!stoppedAt) return null;
  if (clientAccess(after, now) !== "active") return null;
  if (await liveReadsOnFor(before.userId)) return null; // live reads: nothing was missed, there is nothing to copy
  const sourceUserId = await getSourceUserId();
  if (!sourceUserId) return null;
  return copySourceHistoryToClient({ sourceUserId, targetUserId: before.userId, from: copyGapFrom(stoppedAt, now), now });
}

// Which listed emails already have a BettingView account (admin page only): one read of the matching users.
export async function emailsWithAccounts(emails: string[]): Promise<Set<string>> {
  if (emails.length === 0) return new Set();
  const users = await prisma.user.findMany({ where: { email: { in: emails, mode: "insensitive" } }, select: { email: true } });
  return new Set(users.map((u) => normalizeClientEmail(u.email)));
}
