// Private Clients: pure rules, no DB (the table and its reads live in server/data/private-clients.ts).
//
// A Private Client is an email the admin adds in /admin/private-clients. Whoever signs in with that email sees the
// SOURCE account's own picks, read-only, from `historyFrom` onward (no copies are made: the grader and every stat stay
// the one system). Access runs until `accessUntil`: the 14-day trial on add, extended by hand after each payment.
import { addDaysToDateKey, easternDateKey } from "@/lib/dates";

// The account whose picks every Private Client sees.
export const PRIVATE_CLIENT_SOURCE_EMAIL = "xstavpac@gmail.com";

export const PRIVATE_CLIENT_TRIAL_DAYS = 14;
// A new client starts with this many days of history, then their record grows with them (nothing drops off).
export const PRIVATE_CLIENT_DEFAULT_HISTORY_DAYS = 60;
// One paid period.
export const PRIVATE_CLIENT_PERIOD_DAYS = 30;
export const PRIVATE_CLIENT_PRICE_USD = 50;

const DAY_MS = 86400000;

export type PrivateClientStatusValue = "ACTIVE" | "PAUSED";
export type PrivateClientAccess = "active" | "paused" | "expired";

export function normalizeClientEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

// Deliberately loose: one @, something on each side, a dot in the domain, no spaces. Supabase is the real check.
export function isPlausibleEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

// A YYYY-MM-DD slate key as the Date Prisma stores in a @db.Date column (UTC midnight of that day).
export function dateKeyToDbDate(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

export function dbDateToDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

// The default first day a new client sees: 60 Eastern slate days before today.
export function defaultHistoryFromKey(now: Date): string {
  return addDaysToDateKey(easternDateKey(now), -PRIVATE_CLIENT_DEFAULT_HISTORY_DAYS);
}

export function trialAccessUntil(now: Date): Date {
  return new Date(now.getTime() + PRIVATE_CLIENT_TRIAL_DAYS * DAY_MS);
}

// Extending adds a full period on top of whatever is left; a lapsed client gets the period from now.
export function extendedAccessUntil(current: Date, now: Date, days: number = PRIVATE_CLIENT_PERIOD_DAYS): Date {
  const base = Math.max(current.getTime(), now.getTime());
  return new Date(base + days * DAY_MS);
}

export function clientAccess(row: { status: PrivateClientStatusValue; accessUntil: Date }, now: Date): PrivateClientAccess {
  if (row.status === "PAUSED") return "paused";
  return row.accessUntil.getTime() > now.getTime() ? "active" : "expired";
}

// Whole days left, rounded up (23 hours left reads as 1 day); 0 once it has passed.
export function daysLeft(accessUntil: Date, now: Date): number {
  const ms = accessUntil.getTime() - now.getTime();
  return ms <= 0 ? 0 : Math.ceil(ms / DAY_MS);
}

// A YYYY-MM-DD the admin typed; must be a real calendar day and not in the future.
export function parseHistoryFromKey(raw: string, now: Date): string | null {
  const key = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
  const d = dateKeyToDbDate(key);
  if (Number.isNaN(d.getTime()) || dbDateToDateKey(d) !== key) return null;
  if (key > easternDateKey(now)) return null;
  return key;
}

// Where a private client lands after signing in, and the sign-in page's two sides.
export const PORTAL_PATH = "/portal";
export type SignInMode = "member" | "client";

// /sign-in opens the Private client side for ?as=client, or when the sign-in was sent there from the portal
// (?callbackUrl=/portal...); anything else opens Member.
export function signInModeFromParams(as: string | null | undefined, callbackUrl: string | null | undefined): SignInMode {
  if (as === "client") return "client";
  return callbackUrl === PORTAL_PATH || callbackUrl?.startsWith(`${PORTAL_PATH}/`) ? "client" : "member";
}

// Whether a signed-in email belongs in the portal instead of the regular app. The source account itself never
// does, even if it were listed, so the admin can't lock himself out of his own site.
export function belongsInPortal(email: string | null | undefined, listed: boolean): boolean {
  if (!email || !listed) return false;
  return normalizeClientEmail(email) !== PRIVATE_CLIENT_SOURCE_EMAIL;
}
