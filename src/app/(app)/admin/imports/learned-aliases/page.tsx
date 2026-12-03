import Link from "next/link";
import { requireAdminOpsPage } from "@/server/admin-gate";
import { listLearnedTeamAliases } from "@/server/data/learned-team-aliases";
import { deleteLearnedTeamAliasAction } from "@/server/actions/learned-aliases-admin";

// Learned team aliases, under the Imports tab: the college team spellings users taught the importer by logging a held
// pick through Needs review's "Other game…" (lib/learned-team-alias.ts). Each applies to its own user and league only.
// Gated server-side like every page under /admin. Server-rendered on demand; Delete is a plain form post.
export default async function LearnedAliasesPage() {
  await requireAdminOpsPage();
  const rows = await listLearnedTeamAliases();

  return (
    <div className="space-y-6">
      <div>
        <Link href="/admin/imports" className="text-sm text-muted-foreground hover:text-foreground">
          &larr; Imports
        </Link>
        <h1 className="text-2xl font-semibold text-foreground">Learned team aliases</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Team spellings learned from Needs review &ldquo;Other game…&rdquo; answers (NCAAB / NCAAF), all users, newest first. {rows.length} in all.
          Deleting one only stops it resolving on its own; picks already logged are not touched.
        </p>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No learned aliases yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-muted-foreground">
                <th className="py-1.5 pr-3 font-medium">Typed as</th>
                <th className="py-1.5 pr-3 font-medium">Resolves to</th>
                <th className="py-1.5 pr-3 font-medium">League</th>
                <th className="py-1.5 pr-3 font-medium">User</th>
                <th className="py-1.5 pr-3 font-medium">Learned</th>
                <th className="py-1.5" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-border-subtle">
                  <td className="py-1.5 pr-3 font-mono text-foreground">{r.aliasText}</td>
                  <td className="py-1.5 pr-3 text-foreground">{r.teamName}</td>
                  <td className="py-1.5 pr-3 text-foreground">{r.sportName}</td>
                  <td className="py-1.5 pr-3 text-muted-foreground">{r.userEmail}</td>
                  <td className="py-1.5 pr-3 tabular-nums text-muted-foreground">{r.createdAt.toISOString().slice(0, 16).replace("T", " ")}Z</td>
                  <td className="py-1.5 text-right">
                    <form action={deleteLearnedTeamAliasAction}>
                      <input type="hidden" name="id" value={r.id} />
                      <button type="submit" className="rounded-md border border-border px-2 py-0.5 text-xs text-foreground hover:bg-muted">
                        Delete
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
