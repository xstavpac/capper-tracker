// Whose picks a page reads for the signed-in user: the private-client "live reads" switch.
//
// Every user reads only their own picks and cappers, exactly as before - EXCEPT a private client whose live-read flag
// (PRIVATE_CLIENT_LIVE_READS_FLAG_KEY) is on. That client's pages read:
//   - their OWN rows (picks and cappers they added themselves), never their delivered copies (isRecipientCopy), so the
//     copies made under the old copy model go invisible the moment the flag goes on and can be deleted at leisure;
//   - plus the SOURCE account's rows (PRIVATE_CLIENT_SOURCE_EMAIL) for games from the first slate day of their history
//     (private_clients.historyFrom, Eastern) onward - live, so a grade, edit or delete on the source shows at once, with
//     no copy rows at all.
// The two sides keep separate cappers (separate capper ids), so a client's own pick from a capper the source also
// tracks builds the client's own record, never the source's.
//
// READS ONLY. Every write path (edit, delete, grade, favorite, merge, import) keeps its own `userId` ownership check
// and must never take a scope from here: a client can read the source's rows but can never change one.
//
// Cost: resolving a scope reads nothing from the database on a warm instance - the private-client directory, the
// feature-flag snapshot and the source account id are all cached entries (cached.ts), and the result is memoized per
// request (React cache). A scoped query is the same per-user query with one OR branch: both branches lead with
// "userId", so they use the same (userId, ...) indexes. For a client it reads about the rows their copies used to
// read, so a page's database work is unchanged; what goes away is the copy rows themselves and the 1 + N writes per
// import, grade and +EV check.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { cacheKeys } from "@/lib/cache-keys";
import { easternDateKey, easternDayStart } from "@/lib/dates";
import { clientAccess, normalizeClientEmail, PRIVATE_CLIENT_LIVE_READS_FLAG_KEY, PRIVATE_CLIENT_SOURCE_EMAIL } from "@/lib/private-client";
import { cachedByTag } from "@/server/data/cached";
import { perRequest } from "@/server/data/user-pick-caches";
import { FEATURE_FLAGS_CACHE_TTL_SECONDS, isEnabledInSnapshot, loadFeatureFlagSnapshot, type FeatureFlagSnapshot } from "@/server/data/feature-flags";
import { getPrivateClientDirectory, type PrivateClientEntry } from "@/server/data/private-clients";

// Off until a feature_flags row turns it on (globally, or per client with a user override). A missing row fails closed.
export { PRIVATE_CLIENT_LIVE_READS_FLAG_KEY };

export type SharedSource = {
  sourceUserId: string;
  // The first instant of the client's history (Eastern start of historyFrom). Source picks with gameTime >= this.
  from: Date;
};

export type ViewerScope = {
  viewerId: string;
  // null: the viewer reads only their own rows, exactly as before (every regular user, Maria, the source account).
  shared: SharedSource | null;
};

export function ownScope(viewerId: string): ViewerScope {
  return { viewerId, shared: null };
}

// The pure rule, for the tests. A client gets the source's rows only when ALL hold: their account is linked to a
// private_clients row, that row is active (not paused, not past accessUntil), the flag is on for them, and the source
// account exists and is not the viewer.
export function resolveViewerScope(input: {
  viewerId: string;
  viewerEmail?: string | null;
  directory: readonly PrivateClientEntry[];
  flags: FeatureFlagSnapshot;
  sourceUserId: string | null;
  now: Date;
}): ViewerScope {
  const { viewerId, directory, flags, sourceUserId, now } = input;
  if (!sourceUserId || sourceUserId === viewerId) return ownScope(viewerId);
  if (input.viewerEmail && normalizeClientEmail(input.viewerEmail) === PRIVATE_CLIENT_SOURCE_EMAIL) return ownScope(viewerId);
  const entry = directory.find((c) => c.userId === viewerId);
  if (!entry) return ownScope(viewerId);
  if (clientAccess({ status: entry.status, accessUntil: new Date(entry.accessUntilMs) }, now) !== "active") return ownScope(viewerId);
  if (!isEnabledInSnapshot(flags, PRIVATE_CLIENT_LIVE_READS_FLAG_KEY, viewerId)) return ownScope(viewerId);
  return { viewerId, shared: { sourceUserId, from: easternDayStart(entry.historyFromKey) } };
}

// The source account's id never changes; a long-lived shared entry. Null (no such account) is cached too.
const SOURCE_USER_TTL_SECONDS = 86_400;
async function getCachedSourceUserId(): Promise<string | null> {
  return cachedByTag("private-client-source-user:v1", SOURCE_USER_TTL_SECONDS, async () => {
    const u = await prisma.user.findFirst({
      where: { email: { equals: PRIVATE_CLIENT_SOURCE_EMAIL, mode: "insensitive" } },
      select: { id: true },
    });
    return u?.id ?? null;
  });
}

async function loadScope(viewerId: string): Promise<ViewerScope> {
  let directory: PrivateClientEntry[];
  try {
    directory = await getPrivateClientDirectory();
  } catch (err) {
    // Fails closed: without the directory nobody reads anyone else's picks.
    console.error("[viewer-scope] private-client directory unreadable; own rows only", err);
    return ownScope(viewerId);
  }
  // Most users are not private clients: answer from the directory alone, with no other read.
  if (!directory.some((c) => c.userId === viewerId)) return ownScope(viewerId);
  const [flags, sourceUserId] = await Promise.all([
    cachedByTag(cacheKeys.featureFlags(), FEATURE_FLAGS_CACHE_TTL_SECONDS, loadFeatureFlagSnapshot),
    getCachedSourceUserId(),
  ]);
  return resolveViewerScope({ viewerId, directory, flags, sourceUserId, now: new Date() });
}

// Every private client whose pages read the source live right now, for the crons that write per-user rows (the
// live-snapshots cron) and so must include a client who has no picks of their own. Same rule as getViewerScope.
export async function listLiveReadClients(now: Date = new Date()): Promise<(SharedSource & { viewerId: string })[]> {
  const directory = await getPrivateClientDirectory();
  const linked = directory.filter((c) => c.userId);
  if (linked.length === 0) return [];
  const [flags, sourceUserId] = await Promise.all([
    cachedByTag(cacheKeys.featureFlags(), FEATURE_FLAGS_CACHE_TTL_SECONDS, loadFeatureFlagSnapshot),
    getCachedSourceUserId(),
  ]);
  const out: (SharedSource & { viewerId: string })[] = [];
  for (const c of linked) {
    const s = resolveViewerScope({ viewerId: c.userId!, directory, flags, sourceUserId, now });
    if (s.shared) out.push({ viewerId: s.viewerId, ...s.shared });
  }
  return out;
}

// Per request: every reader on a page shares one answer.
export const getViewerScope: (viewerId: string) => Promise<ViewerScope> = perRequest(loadScope);

// ---------------------------------------------------------------------------
// Query fragments
// ---------------------------------------------------------------------------

function col(alias: string, name: string): Prisma.Sql {
  if (!/^[a-z][a-z0-9_]*$/.test(alias)) throw new Error(`bad table alias: ${alias}`);
  return Prisma.raw(`${alias}."${name}"`);
}

// The WHERE condition for "the picks this viewer sees", in place of `p."userId" = ${userId}`. Own-only scopes produce
// exactly the old condition, byte for byte (the statement-pinning tests and pg_stat_statements see no change); a
// client's is parenthesized. Either can be ANDed with anything.
export function pickScopeSql(scope: ViewerScope, alias = "p"): Prisma.Sql {
  const userId = col(alias, "userId");
  if (!scope.shared) return Prisma.sql`${userId} = ${scope.viewerId}`;
  const copy = col(alias, "isRecipientCopy");
  const gameTime = col(alias, "gameTime");
  return Prisma.sql`((${userId} = ${scope.viewerId} AND NOT ${copy}) OR (${userId} = ${scope.shared.sourceUserId} AND ${gameTime} >= ${scope.shared.from} AND NOT ${copy}))`;
}

// The scope of a fragment that takes `{ userId, viewer? }`: the viewer's scope when the caller passed one, otherwise
// the user's own rows (every caller that predates live reads, and every member).
export function scopeOf(s: { userId: string; viewer?: ViewerScope }): ViewerScope {
  return s.viewer ?? ownScope(s.userId);
}

// The WHERE condition on the daily scoreboard (capper_day_records, one row per user x capper x Eastern day x ...) for
// the same rows pickScopeSql reads, in place of `c."userId" = ${userId}`. A client's window starts on an Eastern
// midnight (the start of historyFrom), so "the source's picks with gameTime >= from" is exactly "the source's
// scoreboard rows with day >= historyFrom". The client's own rows are every row of theirs: the scoreboard cannot tell
// their delivered copies from their own picks, which is why the copies are deleted before the switch goes on
// (the cleanup step). Own-only scopes produce the old condition byte for byte.
export function scoreboardScopeSql(scope: ViewerScope, alias = "c"): Prisma.Sql {
  const userId = col(alias, "userId");
  if (!scope.shared) return Prisma.sql`${userId} = ${scope.viewerId}`;
  const day = col(alias, "day");
  return Prisma.sql`(${userId} = ${scope.viewerId} OR (${userId} = ${scope.shared.sourceUserId} AND ${day} >= ${easternDateKey(scope.shared.from)}::date))`;
}

// The same rule as a Prisma filter. AND it with the rest of a query's filter (`{ AND: [pickScopeWhere(s), rest] }`)
// rather than spreading it, so it can never collide with an OR of the caller's own.
export function pickScopeWhere(scope: ViewerScope): Prisma.PickWhereInput {
  if (!scope.shared) return { userId: scope.viewerId };
  return {
    OR: [
      { userId: scope.viewerId, isRecipientCopy: false },
      { userId: scope.shared.sourceUserId, isRecipientCopy: false, gameTime: { gte: scope.shared.from } },
    ],
  };
}

// The WHERE condition for "the cappers this viewer sees", in place of `c."userId" = ${userId}`: their own cappers,
// plus - for a client - the source's non-test cappers that have at least one pick in the client's window (a source
// capper with no pick since then would only be an empty row). The EXISTS runs on picks_user_capper_streak_idx
// (userId, capperId, gameTime ...) and stops at the first row.
export function capperScopeSql(scope: ViewerScope, alias = "c"): Prisma.Sql {
  const userId = col(alias, "userId");
  if (!scope.shared) return Prisma.sql`${userId} = ${scope.viewerId}`;
  const id = col(alias, "id");
  const isTest = col(alias, "isTest");
  const src = scope.shared.sourceUserId;
  return Prisma.sql`(${userId} = ${scope.viewerId} OR (${userId} = ${src} AND NOT ${isTest} AND EXISTS (
    SELECT 1 FROM picks scope_p
    WHERE scope_p."userId" = ${src} AND scope_p."capperId" = ${id} AND scope_p."gameTime" >= ${scope.shared.from} AND NOT scope_p."isRecipientCopy"
  )))`;
}

// The same rule as a Prisma filter (AND it with the rest, as above).
export function capperScopeWhere(scope: ViewerScope): Prisma.CapperWhereInput {
  if (!scope.shared) return { userId: scope.viewerId };
  return {
    OR: [
      { userId: scope.viewerId },
      {
        userId: scope.shared.sourceUserId,
        isTest: false,
        picks: { some: { userId: scope.shared.sourceUserId, isRecipientCopy: false, gameTime: { gte: scope.shared.from } } },
      },
    ],
  };
}

// "This capper belongs to someone whose rows the viewer reads", for a capper list that is already narrowed by its join
// to scoped picks (pickScopeSql) and only needs names: cheaper than capperScopeSql's EXISTS.
export function capperOwnerSql(scope: ViewerScope, alias = "c"): Prisma.Sql {
  const userId = col(alias, "userId");
  if (!scope.shared) return Prisma.sql`${userId} = ${scope.viewerId}`;
  return Prisma.sql`(${userId} IN (${scope.viewerId}, ${scope.shared.sourceUserId}))`;
}

// For fragments that take a bare user id or a scope: a bare id is that user's own rows.
export function asScope(who: string | ViewerScope): ViewerScope {
  return typeof who === "string" ? ownScope(who) : who;
}

// The `roster` CTE the /cappers page and the /dashboard panels share: the viewer's non-test cappers with id, name,
// colorTag, isFavorite (and createdAt). Own-only scopes produce the old text byte for byte. A client's roster adds the
// source's cappers that have picks in their window (capperScopeSql), with the "(mine)" label on a clashing own name;
// the source's colour tags and favorite marks are the source's own choices, so the client sees none of them: a source
// capper's colour is null and it is a favorite only when the client starred it (client_capper_favorites).
export function rosterCteSql(scope: ViewerScope, opts: { createdAt?: boolean } = {}): Prisma.Sql {
  const createdAt = opts.createdAt ? Prisma.sql`, "createdAt"` : Prisma.empty;
  if (!scope.shared) {
    return opts.createdAt
      ? Prisma.sql`SELECT id, name, "colorTag", "isFavorite", "createdAt" FROM cappers WHERE "userId" = ${scope.viewerId} AND NOT "isTest"`
      : Prisma.sql`SELECT id, name, "colorTag", "isFavorite" FROM cappers WHERE "userId" = ${scope.viewerId} AND NOT "isTest"`;
  }
  const own = Prisma.sql`cappers."userId" = ${scope.viewerId}`;
  return Prisma.sql`SELECT id, ${capperNameSql(scope, "cappers")} AS name,
      (CASE WHEN ${own} THEN "colorTag" END) AS "colorTag",
      (CASE WHEN ${own} THEN "isFavorite" ELSE EXISTS (
        SELECT 1 FROM client_capper_favorites scope_f WHERE scope_f."userId" = ${scope.viewerId} AND scope_f."capperId" = cappers.id
      ) END) AS "isFavorite"${createdAt}
    FROM cappers WHERE ${capperScopeSql(scope, "cappers")} AND NOT "isTest"`;
}

// The ids of the viewer's favorite cappers, as a subquery for `"capperId" IN (...)` (a favorites-only filter). Own-only
// scopes produce the old text byte for byte. A client's favorites are their own cappers marked favorite plus the
// source's cappers they starred (client_capper_favorites: the source's own marks are the source's, never theirs).
export function favoriteCapperIdsSql(scope: ViewerScope): Prisma.Sql {
  const own = Prisma.sql`SELECT id FROM cappers WHERE "userId" = ${scope.viewerId} AND "isFavorite"`;
  if (!scope.shared) return own;
  return Prisma.sql`${own} UNION ALL SELECT "capperId" FROM client_capper_favorites WHERE "userId" = ${scope.viewerId}`;
}

// The suffix on a client's OWN capper whose name matches one of the source's, so the two records read apart.
export const OWN_CAPPER_SUFFIX = " (mine)";

// The name to show for a capper row, in SQL: the stored name, except a client's own capper that shares its name with
// a source capper gets OWN_CAPPER_SUFFIX. The check is one probe of cappers_user_lower_name_key (userId, lower(btrim(
// name))). Own-only scopes return the plain column.
export function capperNameSql(scope: ViewerScope, alias = "c"): Prisma.Sql {
  const name = col(alias, "name");
  if (!scope.shared) return name;
  const userId = col(alias, "userId");
  return Prisma.sql`(CASE WHEN ${userId} = ${scope.viewerId} AND EXISTS (
    SELECT 1 FROM cappers scope_c WHERE scope_c."userId" = ${scope.shared.sourceUserId} AND lower(btrim(scope_c.name)) = lower(btrim(${name}))
  ) THEN ${name} || ${OWN_CAPPER_SUFFIX} ELSE ${name} END)`;
}

// The same label for rows already loaded (a roster read through Prisma): returns NEW rows, never mutates.
export function labelCapperNames<T extends { userId: string; name: string }>(scope: ViewerScope, rows: readonly T[]): T[] {
  if (!scope.shared) return [...rows];
  const sourceNames = new Set(rows.filter((r) => r.userId === scope.shared!.sourceUserId).map((r) => r.name.trim().toLowerCase()));
  return rows.map((r) => (r.userId === scope.viewerId && sourceNames.has(r.name.trim().toLowerCase()) ? { ...r, name: r.name + OWN_CAPPER_SUFFIX } : r));
}

// A row the viewer can read but not change (the source's pick or capper on a client's page).
export function isSharedRow(scope: ViewerScope, rowUserId: string): boolean {
  return rowUserId !== scope.viewerId;
}

// ---------------------------------------------------------------------------
// Cache tags
// ---------------------------------------------------------------------------

// The tags a per-viewer cache entry carries, from one per-user tag builder (cacheKeys.dashboard, picksTag, ...): the
// viewer's own, plus - for a client - the source's, so every write, grade or +EV change on the source's picks clears
// the client's entries through the source's existing busts, with no list of clients to keep at bust time.
export function scopeTags(scope: ViewerScope, ...tagFns: ((userId: string) => string)[]): string[] {
  const ids = scope.shared ? [scope.viewerId, scope.shared.sourceUserId] : [scope.viewerId];
  return tagFns.flatMap((fn) => ids.map((id) => fn(id)));
}

// The two tags of a per-user pick read (user-pick-caches.ts), under this scope.
export function pickReadTags(scope: ViewerScope): string[] {
  return scopeTags(scope, cacheKeys.picksTag, cacheKeys.dashboard);
}

// A cache key part that changes when the scope does (flag flipped, window moved), so a client's entry built under one
// scope is never served under another. Empty for own-only scopes: their keys stay exactly as before.
export function scopeKeyPart(scope: ViewerScope): string {
  return scope.shared ? `:live:${scope.shared.from.getTime()}` : "";
}
