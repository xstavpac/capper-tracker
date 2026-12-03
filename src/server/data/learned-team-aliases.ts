// Learned team aliases (lib/learned-team-alias.ts): storage, the cached per-user read the importer uses, and the admin
// list. Written only when the user logs a held pick through Needs review's "Other game…" (resolveReviewItemOnGame).
import { revalidateTag } from "next/cache";
import { prisma } from "@/lib/prisma";
import { cacheKeys } from "@/lib/cache-keys";
import { cachedByTag } from "@/server/data/cached";
import type { LearnedTeamAlias } from "@/lib/learned-team-alias";

// Backstop only: every runtime write below busts the tag.
export const LEARNED_ALIASES_REVALIDATE_SECONDS = 3600;

// One narrow read (three short columns, one row per alias the user taught - tens at most), held in the Data Cache per
// user, so an import or a Telegram message reads it from the cache, not the database.
export function getLearnedTeamAliases(userId: string): Promise<LearnedTeamAlias[]> {
  return cachedByTag(cacheKeys.learnedTeamAliases(userId), LEARNED_ALIASES_REVALIDATE_SECONDS, () =>
    prisma.learnedTeamAlias.findMany({
      where: { userId },
      select: { sportName: true, aliasText: true, teamName: true },
      take: 500,
    })
  );
}

function revalidateLearnedTeamAliases(userId: string): void {
  try {
    revalidateTag(cacheKeys.learnedTeamAliases(userId));
  } catch {
    // Outside a Next request (scripts, tests): there is no cache to bust.
  }
}

// Remembers one alias. Taught again with another team, the latest answer wins.
export async function recordLearnedTeamAlias(userId: string, alias: LearnedTeamAlias, sourceReviewItemId: string): Promise<void> {
  await prisma.learnedTeamAlias.upsert({
    where: { userId_sportName_aliasText: { userId, sportName: alias.sportName, aliasText: alias.aliasText } },
    create: { userId, sportName: alias.sportName, aliasText: alias.aliasText, teamName: alias.teamName, sourceReviewItemId },
    update: { teamName: alias.teamName, sourceReviewItemId },
    select: { id: true },
  });
  revalidateLearnedTeamAliases(userId);
}

export type LearnedTeamAliasRow = {
  id: string;
  userEmail: string;
  sportName: string;
  aliasText: string;
  teamName: string;
  createdAt: Date;
};

// The admin list: every user's learned aliases, newest first. Bounded.
export async function listLearnedTeamAliases(limit = 500): Promise<LearnedTeamAliasRow[]> {
  const rows = await prisma.learnedTeamAlias.findMany({
    select: { id: true, sportName: true, aliasText: true, teamName: true, createdAt: true, user: { select: { email: true } } },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  return rows.map(({ user, ...r }) => ({ ...r, userEmail: user.email }));
}

// Deletes one alias by id (never by text), then busts its owner's cached list.
export async function deleteLearnedTeamAlias(id: string): Promise<boolean> {
  const row = await prisma.learnedTeamAlias.findUnique({ where: { id }, select: { userId: true } });
  if (!row) return false;
  const done = await prisma.learnedTeamAlias.deleteMany({ where: { id } });
  revalidateLearnedTeamAliases(row.userId);
  return done.count === 1;
}
