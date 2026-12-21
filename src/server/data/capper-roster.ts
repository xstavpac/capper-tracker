import { revalidateTag } from "next/cache";
import { prisma } from "@/lib/prisma";
import { cacheKeys } from "@/lib/cache-keys";
import { cachedByTag } from "@/server/data/cached";
import { capperScopeWhere, getViewerScope, labelCapperNames, ownScope, scopeKeyPart, scopeTags, type ViewerScope } from "@/server/data/viewer-scope";

// The user's capper roster: every capper, favorites first, then by name. One
// accessor for every page that needs the list (/picks, /charts, /picks/import,
// the /live category panel, the /live board's capper names and colours).
//
// The roster used to be a database read per page load - about 150 a day for one
// user, 190 rows each. It changes only when the user's cappers do, so it is held
// in the Data Cache per user and busted by revalidateCapperRoster from every
// capper write. The TTL is only the backstop for a write that does not go
// through one of those (a manual SQL edit; 24 h since every runtime writer busts); every runtime writer is listed in
// capper-roster-guard-acceptance-test.ts.
//
// Four columns, the union of what the callers read: id and name everywhere,
// colorTag and isFavorite for the /live board's pick cards. The result is shared
// by concurrent callers (see cached.ts) - read it, never mutate it.
//
// NOT for write paths. The import and find-or-create paths read the roster
// themselves, inside their own transaction, once per action: a roster that is
// stale by a few seconds there would create a duplicate capper.
export type CapperRosterEntry = { id: string; name: string; colorTag: string | null; isFavorite: boolean };

export const CAPPER_ROSTER_REVALIDATE_SECONDS = 86_400;
// A private client's roster also lists the source's cappers that have a pick in the client's window. A source capper
// that gets its first pick in the window without any capper write would wait for the TTL, so a client's TTL is short.
export const CLIENT_CAPPER_ROSTER_REVALIDATE_SECONDS = 3_600;

export async function loadCapperRoster(userId: string, scope?: ViewerScope): Promise<CapperRosterEntry[]> {
  const s = scope ?? (await getViewerScope(userId));
  if (!s.shared) {
    return prisma.capper.findMany({
      where: { userId },
      select: { id: true, name: true, colorTag: true, isFavorite: true },
      orderBy: [{ isFavorite: "desc" }, { name: "asc" }],
    });
  }
  const rows = await prisma.capper.findMany({
    where: capperScopeWhere(s),
    select: { id: true, userId: true, name: true, colorTag: true, isFavorite: true },
    orderBy: [{ isFavorite: "desc" }, { name: "asc" }],
  });
  // The source's own favorite marks are not a client's: a client's source cappers are never "favorite" here.
  return labelCapperNames(s, rows).map((r) => ({
    id: r.id,
    name: r.name,
    colorTag: r.colorTag,
    isFavorite: r.userId === s.viewerId ? r.isFavorite : false,
  }));
}

export async function getCapperRoster(userId: string): Promise<CapperRosterEntry[]> {
  const scope = await getViewerScope(userId);
  if (!scope.shared) return cachedByTag(cacheKeys.cappersRoster(userId), CAPPER_ROSTER_REVALIDATE_SECONDS, () => loadCapperRoster(userId, scope));
  return cachedByTag(
    cacheKeys.cappersRoster(userId) + scopeKeyPart(scope),
    CLIENT_CAPPER_ROSTER_REVALIDATE_SECONDS,
    () => loadCapperRoster(userId, scope),
    scopeTags(scope, cacheKeys.cappersRoster)
  );
}

// The user's OWN cappers only, for pages that create picks (the manual pick form on /picks/import): a private client
// adds picks only under their own cappers, never the source's.
export function getOwnCapperRoster(userId: string): Promise<CapperRosterEntry[]> {
  return cachedByTag(cacheKeys.cappersRoster(userId) + ":own", CAPPER_ROSTER_REVALIDATE_SECONDS, () => loadCapperRoster(userId, ownScope(userId)), [
    cacheKeys.cappersRoster(userId),
  ]);
}

// Call from every code path that creates, renames, favorites, merges or deletes
// a capper, after the write has committed. A no-op outside a Next request.
export function revalidateCapperRoster(userId: string): void {
  revalidateTag(cacheKeys.cappersRoster(userId));
}
