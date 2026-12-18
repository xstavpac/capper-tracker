// Private Clients: the table's reads and writes (rules in lib/private-client.ts).
//
// Egress: the list is a handful of short rows (email, status, two dates). The admin page reads it uncached. Every other
// reader (sign-in routing, the portal) goes through getPrivateClientDirectory(): ONE cached entry for the whole table,
// busted only by an admin write here - so a page load never queries this table.
import { revalidateTag } from "next/cache";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { cachedByTag } from "@/server/data/cached";
import {
  dateKeyToDbDate,
  dbDateToDateKey,
  defaultHistoryFromKey,
  extendedAccessUntil,
  isPlausibleEmail,
  normalizeClientEmail,
  parseHistoryFromKey,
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
  historyFromKey: string; // YYYY-MM-DD, Eastern slate day
  accessUntil: Date;
  note: string | null;
  createdAt: Date;
};

const SELECT = { id: true, email: true, status: true, historyFrom: true, accessUntil: true, note: true, createdAt: true } as const;

type DbRow = { id: string; email: string; status: PrivateClientStatusValue; historyFrom: Date; accessUntil: Date; note: string | null; createdAt: Date };

function toRow(r: DbRow): PrivateClientRow {
  return { id: r.id, email: r.email, status: r.status, historyFromKey: dbDateToDateKey(r.historyFrom), accessUntil: r.accessUntil, note: r.note, createdAt: r.createdAt };
}

// Admin page: newest first, uncached so the page always shows the table as it is.
export async function listPrivateClients(): Promise<PrivateClientRow[]> {
  const rows = await prisma.privateClient.findMany({ select: SELECT, orderBy: { createdAt: "desc" } });
  return rows.map(toRow);
}

// The cached directory every non-admin reader uses. Dates travel as epoch ms (the Data Cache stores JSON).
export type PrivateClientEntry = { email: string; status: PrivateClientStatusValue; historyFromKey: string; accessUntilMs: number };

export async function getPrivateClientDirectory(): Promise<PrivateClientEntry[]> {
  return cachedByTag(
    "private-clients-directory:v1",
    DIRECTORY_TTL_SECONDS,
    async () => {
      const rows = await prisma.privateClient.findMany({ select: { email: true, status: true, historyFrom: true, accessUntil: true } });
      return rows.map((r) => ({ email: r.email, status: r.status, historyFromKey: dbDateToDateKey(r.historyFrom), accessUntilMs: r.accessUntil.getTime() }));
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
  try {
    await prisma.privateClient.create({
      data: { email, historyFrom: dateKeyToDbDate(defaultHistoryFromKey(now)), accessUntil: trialAccessUntil(now) },
      select: { id: true },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return { ok: false, error: "That email is already a private client." };
    throw err;
  }
  bustDirectory();
  return { ok: true };
}

// Every write below is by id only (one row), never by email or any other match.
async function updateById(id: string, data: Prisma.PrivateClientUpdateInput): Promise<PrivateClientMutation> {
  const result = await prisma.privateClient.updateMany({ where: { id }, data });
  if (result.count === 0) return { ok: false, error: "Client not found." };
  bustDirectory();
  return { ok: true };
}

export function pausePrivateClient(id: string): Promise<PrivateClientMutation> {
  return updateById(id, { status: "PAUSED" });
}

export function resumePrivateClient(id: string): Promise<PrivateClientMutation> {
  return updateById(id, { status: "ACTIVE" });
}

export async function extendPrivateClient(id: string, now: Date = new Date()): Promise<PrivateClientMutation> {
  const row = await prisma.privateClient.findUnique({ where: { id }, select: { accessUntil: true } });
  if (!row) return { ok: false, error: "Client not found." };
  return updateById(id, { accessUntil: extendedAccessUntil(row.accessUntil, now) });
}

export function setPrivateClientHistoryFrom(id: string, rawKey: string, now: Date = new Date()): Promise<PrivateClientMutation> {
  const key = parseHistoryFromKey(rawKey, now);
  if (!key) return Promise.resolve({ ok: false, error: "Pick a real date that isn't in the future." });
  return updateById(id, { historyFrom: dateKeyToDbDate(key) });
}

export async function removePrivateClient(id: string): Promise<PrivateClientMutation> {
  const result = await prisma.privateClient.deleteMany({ where: { id } });
  if (result.count === 0) return { ok: false, error: "Client not found." };
  bustDirectory();
  return { ok: true };
}

// Which listed emails already have a BettingView account (admin page only): one read of the matching users.
export async function emailsWithAccounts(emails: string[]): Promise<Set<string>> {
  if (emails.length === 0) return new Set();
  const users = await prisma.user.findMany({ where: { email: { in: emails, mode: "insensitive" } }, select: { email: true } });
  return new Set(users.map((u) => normalizeClientEmail(u.email)));
}
