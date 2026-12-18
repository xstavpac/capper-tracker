"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  addPrivateClientAction,
  extendPrivateClientAction,
  pausePrivateClientAction,
  removePrivateClientAction,
  resumePrivateClientAction,
  setPrivateClientHistoryFromAction,
} from "@/server/actions/private-clients-admin";
import { ADMIN_BUTTON } from "@/components/admin/report-controls";

const ERROR_CLASS = "text-xs text-[#DC2626] dark:text-[#F87171]";
const INPUT_CLASS = "rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground";

type Result = { ok: true } | { ok: false; error: string };

function useRun() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  function run(action: () => Promise<Result>, onDone?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onDone?.();
      router.refresh();
    });
  }
  return { error, pending, run };
}

// Add by email. Nothing is sent to that address: the email is only listed, and the person gets portal access when
// they sign in with it.
export function AddPrivateClientForm({ trialDays, historyDays }: { trialDays: number; historyDays: number }) {
  const [email, setEmail] = useState("");
  const { error, pending, run } = useRun();

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addPrivateClientAction(email), () => setEmail(""));
      }}
      className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-4"
    >
      <label className="space-y-1 text-xs text-muted-foreground">
        <span className="block">Client email</span>
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="client@example.com" className={"w-72 max-w-full " + INPUT_CLASS} />
      </label>
      <button type="submit" disabled={pending || email.trim() === ""} className={ADMIN_BUTTON}>
        Add private client
      </button>
      <span className="text-xs text-muted-foreground">
        Starts a {trialDays}-day trial with your last {historyDays} days of picks.
      </span>
      {error && <span className={ERROR_CLASS}>{error}</span>}
    </form>
  );
}

// Pause / Resume, +30 days, history start, Remove for one client. Remove asks first, in the row.
export function PrivateClientRowControls({
  id,
  status,
  historyFromKey,
  periodDays,
}: {
  id: string;
  status: "ACTIVE" | "PAUSED";
  historyFromKey: string;
  periodDays: number;
}) {
  const { error, pending, run } = useRun();
  const [confirming, setConfirming] = useState(false);
  const [historyFrom, setHistoryFrom] = useState(historyFromKey);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {status === "ACTIVE" ? (
        <button type="button" onClick={() => run(() => pausePrivateClientAction(id))} disabled={pending} className={ADMIN_BUTTON}>
          Pause
        </button>
      ) : (
        <button type="button" onClick={() => run(() => resumePrivateClientAction(id))} disabled={pending} className={ADMIN_BUTTON}>
          Resume
        </button>
      )}
      <button type="button" onClick={() => run(() => extendPrivateClientAction(id))} disabled={pending} className={ADMIN_BUTTON}>
        Add {periodDays} days
      </button>
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        History from
        <input type="date" value={historyFrom} onChange={(e) => setHistoryFrom(e.target.value)} className={INPUT_CLASS} />
      </label>
      {historyFrom !== historyFromKey && (
        <button type="button" onClick={() => run(() => setPrivateClientHistoryFromAction(id, historyFrom))} disabled={pending} className={ADMIN_BUTTON}>
          Save date
        </button>
      )}
      {confirming ? (
        <>
          <span className="text-xs text-muted-foreground">Remove this client? They lose portal access right away.</span>
          <button type="button" onClick={() => run(() => removePrivateClientAction(id), () => setConfirming(false))} disabled={pending} className={ADMIN_BUTTON}>
            Yes, remove
          </button>
          <button type="button" onClick={() => setConfirming(false)} disabled={pending} className={ADMIN_BUTTON}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" onClick={() => setConfirming(true)} disabled={pending} className={ADMIN_BUTTON}>
          Remove
        </button>
      )}
      {error && <span className={ERROR_CLASS}>{error}</span>}
    </div>
  );
}
