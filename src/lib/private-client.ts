// Private Clients: pure rules, no DB (the table and its reads live in server/data/private-clients.ts).
//
// A Private Client is an email the admin adds in /admin/private-clients. The person with that email is a full member
// of the regular site, and their account receives copies of the SOURCE account's imported picks through the ordinary
// pick-recipients fan-out (server/data/pick-recipients.ts). At setup their account also gets the source's picks from
// `historyFrom` (default 30 days back) copied in, results kept (server/data/private-client-history.ts), so their capper
// records are populated from day one. Access runs until `accessUntil`: the 14-day trial on add, then +30 days per
// payment or admin extend. While access has lapsed or the admin has paused them, no new picks are copied; when access
// comes back, the picks missed in between are copied in (copyGapFrom).
import { addDaysToDateKey, easternDateKey } from "@/lib/dates";

// The account whose picks every Private Client sees.
export const PRIVATE_CLIENT_SOURCE_EMAIL = "xstavpac@gmail.com";
// The switch for live reads (server/data/viewer-scope.ts): a private client with this feature flag on (globally or by
// a per-user override) reads the source's picks directly and gets no copies. Off until a feature_flags row turns it on.
export const PRIVATE_CLIENT_LIVE_READS_FLAG_KEY = "private_client_live_reads";

export const PRIVATE_CLIENT_TRIAL_DAYS = 14;
// A new client starts with this many days of the source's picks copied in, then their record grows with them.
export const PRIVATE_CLIENT_DEFAULT_HISTORY_DAYS = 30;
// The most a gap fill reaches back when access comes back after a lapse or a pause.
export const PRIVATE_CLIENT_GAP_MAX_DAYS = 30;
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

// The default first day of history copied in for a new client: 30 Eastern slate days before today.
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

// The sign-in page's two sides. A private client signs in like any member and lands on the regular site.
export const CLIENT_HOME_PATH = "/dashboard";
// The membership / pay page, and the one-time setup stop on a client's first sign-in. Both sit outside the (app)
// group so the app layout can send clients there without a loop.
export const MEMBERSHIP_PATH = "/membership";
export const WELCOME_PATH = "/welcome";
// The old read-only portal; its URLs only redirect now.
export const LEGACY_PORTAL_PATH = "/portal";
// The member site shows an active client a renew notice when this many days or fewer are left.
export const PRIVATE_CLIENT_RENEW_NOTICE_DAYS = 5;
export type SignInMode = "member" | "client";

const CLIENT_CALLBACKS = [MEMBERSHIP_PATH, WELCOME_PATH, LEGACY_PORTAL_PATH];

// /sign-in opens the Private client side for ?as=client, or when the sign-in was sent there from a client-only page
// (?callbackUrl=/membership, /welcome, or an old /portal link); anything else opens Member.
export function signInModeFromParams(as: string | null | undefined, callbackUrl: string | null | undefined): SignInMode {
  if (as === "client") return "client";
  if (!callbackUrl) return "member";
  return CLIENT_CALLBACKS.some((p) => callbackUrl === p || callbackUrl.startsWith(`${p}/`) || callbackUrl.startsWith(`${p}?`)) ? "client" : "member";
}

// Whether a signed-in email is a private client's. The source account itself never is, even if it were listed, so the
// admin can't lock himself out of his own site.
export function isPrivateClientEmail(email: string | null | undefined, listed: boolean): boolean {
  if (!email || !listed) return false;
  return normalizeClientEmail(email) !== PRIVATE_CLIENT_SOURCE_EMAIL;
}

// Where the member site sends a listed client before showing a page: the membership page while their access isn't
// active (lapsed or paused), the one-time setup stop if setup hasn't run, else nowhere (they're a member like anyone).
export function clientRedirect(
  entry: { status: PrivateClientStatusValue; accessUntilMs: number; setUp: boolean },
  now: Date
): typeof MEMBERSHIP_PATH | typeof WELCOME_PATH | null {
  if (clientAccess({ status: entry.status, accessUntil: new Date(entry.accessUntilMs) }, now) !== "active") return MEMBERSHIP_PATH;
  if (!entry.setUp) return WELCOME_PATH;
  return null;
}

// When copying to this client stopped, or null while it runs: the pause, or the end of access, whichever came first.
export function copyingStoppedAt(
  row: { status: PrivateClientStatusValue; accessUntil: Date; pausedAt: Date | null },
  now: Date
): Date | null {
  const stops: number[] = [];
  if (row.status === "PAUSED") stops.push((row.pausedAt ?? now).getTime());
  if (row.accessUntil.getTime() <= now.getTime()) stops.push(row.accessUntil.getTime());
  return stops.length === 0 ? null : new Date(Math.min(...stops));
}

// Where the gap fill starts when copying resumes: a day before it stopped (a pick imported just before the stop for a
// game just after it is caught too; the copy skips anything already there), but never more than 30 days back.
export function copyGapFrom(stoppedAt: Date, now: Date): Date {
  return new Date(Math.max(stoppedAt.getTime() - DAY_MS, now.getTime() - PRIVATE_CLIENT_GAP_MAX_DAYS * DAY_MS));
}

// The history copy's batches: one day of game times each from `from` up to now, then one last batch with no upper
// bound (today's and upcoming pending picks). Each batch is one INSERT ... SELECT inside the database.
export type CopyWindow = { lo: Date; hi: Date | null };
export function historyCopyWindows(from: Date, now: Date): CopyWindow[] {
  const out: CopyWindow[] = [];
  let lo = from.getTime();
  while (lo + DAY_MS < now.getTime()) {
    out.push({ lo: new Date(lo), hi: new Date(lo + DAY_MS) });
    lo += DAY_MS;
  }
  out.push({ lo: new Date(lo), hi: null });
  return out;
}
