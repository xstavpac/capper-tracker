import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// The ONLY file that reads SUPABASE_SERVICE_ROLE_KEY. Imported by bug-reports/storage.ts (screenshot storage) and
// data/account-deletion.ts (removing a deleted account's sign-in), nothing else (bug-report-acceptance-test enforces
// both, and that no client file reaches it). The key bypasses RLS and can manage Auth users, so it stays server-side
// and every caller runs behind a gate that has already passed (requireUser / requireAdminOpsAction).

export function isServiceRoleConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

let client: SupabaseClient | null = null;
export function serviceRoleClient(): SupabaseClient {
  if (!isServiceRoleConfigured()) throw new Error("The Supabase service role is not configured");
  client ??= createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}
