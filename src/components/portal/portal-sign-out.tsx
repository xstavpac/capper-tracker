"use client";

import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

// The portal's only control besides reading: sign out, back to the Private client side of /sign-in.
export function PortalSignOut() {
  const router = useRouter();
  async function handleSignOut() {
    const supabase = createSupabaseBrowserClient();
    await supabase.auth.signOut();
    router.push("/sign-in?as=client");
    router.refresh();
  }
  return (
    <button
      type="button"
      onClick={handleSignOut}
      className="rounded-full border border-slate-300 bg-white px-4 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
    >
      Sign out
    </button>
  );
}
