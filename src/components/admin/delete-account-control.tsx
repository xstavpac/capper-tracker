"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteRecipientAccountAction } from "@/server/actions/pick-recipients-admin";
import { ADMIN_BUTTON } from "@/components/admin/report-controls";

const ERROR_CLASS = "text-xs text-[#DC2626] dark:text-[#F87171]";

// "Delete account and data" for one recipient or private client row. Asks in the row, and the delete button stays off
// until the account's email is typed exactly. The server re-checks the email and every guard.
export function DeleteAccountControl({ email }: { email: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const matches = typed.trim().toLowerCase() === email.trim().toLowerCase() && typed.trim() !== "";

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = await deleteRecipientAccountAction(email, typed);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setDone(
        result.accountDeleted
          ? `Deleted ${email}: ${result.picks.toLocaleString()} picks, ${result.cappers.toLocaleString()} cappers and the sign-in.`
          : `Removed ${email} from the list. There was no account to delete.`
      );
      setOpen(false);
      setTyped("");
      router.refresh();
    });
  }

  if (done) return <p className="text-xs text-muted-foreground">{done}</p>;

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={ADMIN_BUTTON}>
        Delete account and data
      </button>
    );
  }

  return (
    <div className="w-full space-y-2 rounded-md border border-[#DC2626] p-3 dark:border-[#F87171]">
      <p className="text-xs text-foreground">
        This deletes {email} for good: the account, every pick and capper on it, its subscription row and settings, and its sign-in. It can&apos;t be undone.
        Your own picks are not touched.
      </p>
      <label className="block space-y-1 text-xs text-muted-foreground">
        <span className="block">Type {email} to confirm</span>
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          className="w-72 max-w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground"
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={submit} disabled={pending || !matches} className={ADMIN_BUTTON}>
          {pending ? "Deleting..." : "Delete for good"}
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            setTyped("");
            setError(null);
          }}
          disabled={pending}
          className={ADMIN_BUTTON}
        >
          Cancel
        </button>
        {error && <span className={ERROR_CLASS}>{error}</span>}
      </div>
    </div>
  );
}
