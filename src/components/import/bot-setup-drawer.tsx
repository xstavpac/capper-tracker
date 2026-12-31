"use client";

// The "Set up my bot" slide-out on Catalog Import, from the approved mockup: a walk-through, the starter script and
// the Bot Guide. Everything in it is real: the token is made with the same action as Settings, the test line is a
// game from the stored schedule, "Check for my pick" reads the user's newest submission, and "Remove test pick"
// deletes only a pick their own token saved under the capper "Bot test".
//
// Nothing here runs on a timer: the test line loads once when the drawer opens, and the pick check runs only when
// the user presses the button (the repo rule is no polling).
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { createApiToken } from "@/server/actions/api-tokens";
import { checkForBotPick, loadBotTestLine, removeBotTestPick } from "@/server/actions/bot-setup";
import type { LatestBotSubmission } from "@/server/data/bot-setup";
import { BOT_API_URL, BOT_INSTRUCTIONS, BOT_MARKET_GROUPS } from "@/lib/bot-guide-content";
import { BOT_TEST_CAPPER, BOT_TEST_FALLBACK } from "@/lib/bot-test-line";
import { API_TOKEN_UI_NAME_MAX, NETWORK_MESSAGE, createErrorMessage, isValidTokenName } from "@/lib/api-token-ui";
import { formatEastern } from "@/lib/dates";
import { usePortalThemeClass } from "@/components/layout/theme-context";
import { CodeBlock } from "@/components/docs/code-block";

type Tab = "walk" | "script" | "guide";
const TABS: { id: Tab; label: string }[] = [
  { id: "walk", label: "Walk-through" },
  { id: "script", label: "Starter script" },
  { id: "guide", label: "Bot Guide" },
];

const GUIDE_ROWS: { title: string; detail: string; anchor: string }[] = [
  { title: "Line rules", detail: "one pick per line", anchor: "parser" },
  { title: "League codes", detail: "NFL to NCAAB, CFB, CBB", anchor: "parser" },
  { title: "Every market", detail: BOT_MARKET_GROUPS.reduce((n, g) => n + g.rows.length, 0) + " formats", anchor: "parser" },
  { title: "Odds, units and days", detail: "-110, 2u, 3*, Thursday", anchor: "parser" },
  { title: "Needs review and rejected", detail: "every reason", anchor: "response" },
  { title: "Messy post to clean lines", detail: "worked examples", anchor: "parser" },
];

const BTN = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[10px] px-4 text-sm font-semibold disabled:opacity-50";
const BRAND_BTN = BTN + " bg-[#2563EB] text-white hover:bg-[#1D4ED8]";
const PLAIN_BTN = BTN + " border border-[#D6E0F0] bg-white text-[#1D4ED8] hover:bg-[#F3F7FD] dark:border-border dark:bg-card dark:text-blue-300";
const MUTED = "text-[#44567D] dark:text-slate-300";
const SMALL = "text-[12.5px] text-[#5A6B8C] dark:text-slate-400";

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

export function BotSetupDrawer({ hasToken, onClose }: { hasToken: boolean; onClose: () => void }) {
  const themeClass = usePortalThemeClass();
  const [mounted, setMounted] = useState(false);
  const [tab, setTab] = useState<Tab>("walk");
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => setMounted(true), []);

  // Escape closes; the page behind doesn't scroll; focus moves in and goes back where it was on close.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!mounted) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = prevOverflow;
      prevFocus?.focus?.();
    };
  }, [mounted]);

  if (!mounted) return null;

  return createPortal(
    <div
      className={themeClass + " fixed inset-0 z-[60] flex justify-end bg-[#071434]/45 text-foreground"}
      onClick={(e) => {
        stop(e);
        if (e.target === e.currentTarget) onClose();
      }}
      onMouseDown={stop}
      onPointerDown={stop}
      onKeyDown={stop}
      onTouchStart={stop}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bot-drawer-title"
        className="flex h-full w-full max-w-[600px] flex-col bg-white shadow-[-24px_0_60px_-20px_rgba(7,20,52,0.45)] outline-none dark:bg-card"
      >
        <div className="flex flex-col gap-3.5 border-b border-[#E8EEF8] px-5 pt-5 dark:border-border sm:px-[26px] sm:pt-[22px]">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element -- fixed 25 KB local asset, sized in place; next/image would add image-optimization usage */}
              <img src="/bot/robot.webp" alt="" width={50} height={50} className="h-[50px] w-[50px] rounded-[14px] object-cover" style={{ objectPosition: "30% 8%" }} />
              <div>
                <h2 id="bot-drawer-title" className="m-0 text-[21px] font-extrabold tracking-[-0.02em]">
                  Set up my bot
                </h2>
                <p className={"mt-0.5 text-[13.5px] " + MUTED}>About 10 minutes. Picks go to your own ledger only.</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close bot setup"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#F1F5FB] hover:bg-[#E6EDF8] dark:bg-white/10 dark:hover:bg-white/15"
            >
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
          <div role="tablist" aria-label="Bot setup" className="flex gap-1">
            {TABS.map((t) => (
              <button
                key={t.id}
                id={"bot-tab-" + t.id}
                role="tab"
                type="button"
                aria-selected={tab === t.id}
                aria-controls={"bot-panel-" + t.id}
                onClick={() => setTab(t.id)}
                className={
                  "h-11 border-b-[2.5px] px-3.5 text-sm font-semibold " +
                  (tab === t.id ? "border-[#2563EB] text-[#1D4ED8] dark:text-blue-300" : "border-transparent text-[#5A6B8C] dark:text-slate-400")
                }
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 pb-[calc(1.75rem+env(safe-area-inset-bottom))] pt-[22px] sm:px-[26px]">
          <div role="tabpanel" id="bot-panel-walk" aria-labelledby="bot-tab-walk" hidden={tab !== "walk"}>
            <WalkThrough hasToken={hasToken} />
          </div>
          <div role="tabpanel" id="bot-panel-script" aria-labelledby="bot-tab-script" hidden={tab !== "script"}>
            <StarterScript />
          </div>
          <div role="tabpanel" id="bot-panel-guide" aria-labelledby="bot-tab-guide" hidden={tab !== "guide"}>
            <GuideTab />
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

function Step({ n, done, active, title, children }: { n: number; done: boolean; active: boolean; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3.5" style={{ opacity: done || active ? 1 : 0.55 }}>
      <span
        aria-hidden="true"
        className={
          "inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full text-[13px] font-bold " +
          (done ? "bg-[#12915A] text-white" : active ? "bg-[#2563EB] text-white" : "bg-[#E8EEF8] text-[#5A6B8C] dark:bg-white/10 dark:text-slate-300")
        }
      >
        {done ? "✓" : n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <h3 className="mt-1 text-base font-bold">
          {title}
          {done && <span className="sr-only"> (done)</span>}
        </h3>
        {children}
      </div>
    </li>
  );
}

type Check =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "none" }
  | { kind: "found"; sub: LatestBotSubmission }
  | { kind: "removed"; removedCapper: boolean }
  | { kind: "error"; message: string };

function WalkThrough({ hasToken }: { hasToken: boolean }) {
  const [name, setName] = useState("My bot");
  const [made, setMade] = useState<{ rawToken: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [testLine, setTestLine] = useState<string | null>(null);
  const [check, setCheck] = useState<Check>({ kind: "idle" });
  const [pending, startTransition] = useTransition();
  // Picks sent from when the drawer opened count, with a minute of slack for a clock that runs a little ahead.
  const sinceRef = useRef(new Date(Date.now() - 60_000).toISOString());

  useEffect(() => {
    let live = true;
    loadBotTestLine().then(
      (l) => live && setTestLine(l.text),
      () => live && setTestLine(BOT_TEST_FALLBACK)
    );
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const haveToken = hasToken || made !== null;
  const landed = check.kind === "found" && check.sub.status === "ACCEPTED";
  const step = landed || check.kind === "removed" ? 5 : haveToken ? (copied || hasToken ? 4 : 2) : 1;

  function makeToken() {
    if (!isValidTokenName(name)) {
      setTokenError(createErrorMessage("invalid_name"));
      return;
    }
    setTokenError(null);
    startTransition(async () => {
      try {
        const r = await createApiToken(name);
        if (r.ok) setMade({ rawToken: r.rawToken });
        else setTokenError(createErrorMessage(r.error));
      } catch {
        setTokenError(NETWORK_MESSAGE);
      }
    });
  }

  async function copyToken() {
    if (!made) return;
    try {
      await navigator.clipboard.writeText(made.rawToken);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  function runCheck() {
    setCheck({ kind: "checking" });
    startTransition(async () => {
      try {
        const sub = await checkForBotPick(sinceRef.current);
        setCheck(sub ? { kind: "found", sub } : { kind: "none" });
      } catch {
        setCheck({ kind: "error", message: NETWORK_MESSAGE });
      }
    });
  }

  function removeTest(pickId: string) {
    startTransition(async () => {
      try {
        const r = await removeBotTestPick(pickId);
        setCheck(r.ok ? { kind: "removed", removedCapper: r.removedCapper } : { kind: "error", message: "That test pick is already gone." });
      } catch {
        setCheck({ kind: "error", message: NETWORK_MESSAGE });
      }
    });
  }

  const testCommand = `python bettingview_starter_bot.py --test "${testLine ?? BOT_TEST_FALLBACK}"`;

  return (
    <>
      <ol className="m-0 flex list-none flex-col gap-3.5 p-0">
        <Step n={1} done={step > 1} active={step === 1} title="Make a token">
          <p className={"text-[13.5px] leading-normal " + MUTED}>
            The token is your bot&apos;s password for BettingView. You&apos;ll see it once, so copy it somewhere safe.
          </p>
          {made ? (
            <>
              <div className="flex items-center justify-between gap-2.5 rounded-[10px] border border-[#D6E0F0] bg-[#F3F7FD] px-3 py-2.5 dark:border-border dark:bg-white/[0.04]">
                <code className="min-w-0 break-all font-mono text-[13px]">{made.rawToken}</code>
                <button type="button" onClick={copyToken} className={PLAIN_BTN + " shrink-0"}>
                  <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
                </button>
              </div>
              <p className={SMALL}>Up to 5 tokens. Revoke or rename them under Manage tokens below.</p>
            </>
          ) : hasToken ? (
            <p className={SMALL}>You already have a token. Make a new one only if you lost it, and revoke the old one under Manage tokens below.</p>
          ) : null}
          {!made && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-[12.5px] font-semibold text-[#33466E] dark:text-slate-300">
                Name it
                <input
                  type="text"
                  value={name}
                  maxLength={API_TOKEN_UI_NAME_MAX}
                  onChange={(e) => setName(e.target.value)}
                  className="min-h-11 rounded-[10px] border border-[#D6E0F0] bg-white px-3 text-sm font-normal text-foreground dark:border-border dark:bg-background"
                />
              </label>
              <button type="button" onClick={makeToken} disabled={pending} className={hasToken ? PLAIN_BTN : BRAND_BTN}>
                {hasToken ? "Make another token" : "Make token"}
              </button>
            </div>
          )}
          {tokenError && (
            <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-300">
              {tokenError}
            </p>
          )}
        </Step>

        <Step n={2} done={step > 2 && haveToken} active={step === 2} title="Give it to your bot">
          <p className={"text-[13.5px] leading-normal " + MUTED}>
            Using our starter script? Set it as an environment variable. Your own bot sends it as a header on every request.
          </p>
          <CodeBlock label="Token and endpoint" code={`export BETTINGVIEW_TOKEN=bv_live_…\nAuthorization: Bearer bv_live_…\nPOST ${BOT_API_URL}`} />
        </Step>

        <Step n={3} done={step > 4} active={step >= 2 && step <= 4} title="Send a test pick">
          <p className={"text-[13.5px] leading-normal " + MUTED}>
            Here&apos;s a pick on a game that hasn&apos;t started yet. It saves under the capper &quot;{BOT_TEST_CAPPER}&quot;, and you can
            remove it in one tap.
          </p>
          <CodeBlock label="Test command" code={testCommand} />
        </Step>

        <Step n={4} done={step > 4} active={step === 4} title="Watch it land">
          <CheckResult check={check} onRemove={removeTest} pending={pending} />
          {check.kind !== "found" || check.sub.status !== "ACCEPTED" ? (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={runCheck} disabled={pending} className={BRAND_BTN}>
                {check.kind === "checking" ? "Checking..." : check.kind === "idle" ? "Check for my pick" : "Check again"}
              </button>
              <span className={SMALL}>Press this after your bot sends the test pick.</span>
            </div>
          ) : null}
        </Step>
      </ol>
      <div className="mt-[22px] flex items-center justify-between gap-2.5 border-t border-[#EEF2F8] pt-4 dark:border-border">
        <span className="text-[13.5px] font-semibold">Manage tokens</span>
        <Link href="/settings" className="inline-flex min-h-11 items-center text-[13px] font-semibold text-[#1D4ED8] hover:text-[#1E40AF] dark:text-blue-300">
          Open in Settings <span aria-hidden="true" className="ml-1">&rarr;</span>
        </Link>
      </div>
    </>
  );
}

function marketText(s: NonNullable<LatestBotSubmission["summary"]>): string {
  const odds = s.odds > 0 ? "+" + s.odds : String(s.odds);
  if (s.market === "MONEYLINE") return "ML " + odds;
  const line = s.line === null ? "" : (s.line > 0 ? "+" : "") + s.line + " ";
  return line + odds;
}

function CheckResult({ check, onRemove, pending }: { check: Check; onRemove: (pickId: string) => void; pending: boolean }) {
  if (check.kind === "idle" || check.kind === "checking") {
    return (
      <div className="flex items-center gap-2.5 rounded-xl border border-dashed border-[#BCD0F2] bg-[#F6F9FF] px-3.5 py-3 text-[13.5px] text-[#33466E] dark:border-white/20 dark:bg-white/[0.04] dark:text-slate-300">
        <span aria-hidden="true" className="h-[9px] w-[9px] rounded-full bg-[#F59E0B]" />
        Waiting for your first pick
      </div>
    );
  }
  if (check.kind === "none") {
    return (
      <p role="status" className={"text-[13.5px] " + MUTED}>
        Nothing has arrived yet. Send the test pick, then check again.
      </p>
    );
  }
  if (check.kind === "error") {
    return (
      <p role="alert" className="text-[13.5px] font-medium text-red-700 dark:text-red-300">
        {check.message}
      </p>
    );
  }
  if (check.kind === "removed") {
    return (
      <p role="status" className="rounded-xl border border-[#BFE9D2] bg-[#F0FBF5] px-3.5 py-3 text-[13.5px] font-semibold text-[#0D5C3A] dark:border-emerald-400/30 dark:bg-emerald-500/10 dark:text-emerald-200">
        Your bot is connected, and the test pick is gone{check.removedCapper ? " (the Bot test capper too)" : ""}.
      </p>
    );
  }
  const { sub } = check;
  if (sub.status === "ACCEPTED" && sub.summary) {
    const s = sub.summary;
    return (
      <div role="status" className="flex flex-col gap-2.5 rounded-xl border border-[#BFE9D2] bg-[#F0FBF5] p-3.5 dark:border-emerald-400/30 dark:bg-emerald-500/10">
        <span className="flex items-center gap-2 text-sm font-bold text-[#0D5C3A] dark:text-emerald-200">
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#12915A" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="m5 12 5 5 9-10" />
          </svg>
          Your bot is connected
        </span>
        <div className="flex flex-wrap justify-between gap-x-2.5 gap-y-1 text-[13.5px]">
          <span>
            <strong>{sub.capper ?? "Your bot"}</strong> · {s.league} {marketText(s)}
          </span>
          {s.away && s.home && <span className={MUTED}>{s.away} @ {s.home}</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/live" className={BTN + " bg-[#12915A] text-white hover:bg-[#0F7A4C]"}>
            See it on the Live tab
          </Link>
          {sub.isTestPick && sub.pickId && (
            <button
              type="button"
              disabled={pending}
              onClick={() => onRemove(sub.pickId!)}
              className={BTN + " border border-[#BFE9D2] bg-white text-[#0D5C3A] hover:bg-[#F0FBF5] dark:border-emerald-400/30 dark:bg-transparent dark:text-emerald-200"}
            >
              Remove test pick
            </button>
          )}
        </div>
        <p className={SMALL}>Received {formatEastern(new Date(sub.createdAt), { hour: "numeric", minute: "2-digit" })} ET.</p>
      </div>
    );
  }
  if (sub.status === "NEEDS_REVIEW") {
    return (
      <p role="status" className={"text-[13.5px] " + MUTED}>
        Your bot is connected. Its pick needs one answer from you in the review queue on this page.
      </p>
    );
  }
  return (
    <p role="status" className={"text-[13.5px] " + MUTED}>
      Your bot is connected, but that pick wasn&apos;t saved{sub.reason ? " (" + sub.reason.replace(/_/g, " ") + ")" : ""}. The Bot Guide lists
      what each reason means.
    </p>
  );
}

function StarterScript() {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3.5 rounded-[14px] border border-[#D6E0F0] bg-[#F6F9FF] p-4 dark:border-border dark:bg-white/[0.04]">
        <span aria-hidden="true" className="inline-flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-xl bg-[#DBEAFE] dark:bg-blue-500/20">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#1D4ED8" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m8 9-4 3 4 3M16 9l4 3-4 3M14 5l-4 14" />
          </svg>
        </span>
        <div className="min-w-0 flex-1">
          <strong className="break-all text-[15px]">bettingview_starter_bot.py</strong>
          <p className={"mt-0.5 " + SMALL}>Python 3 · free · no AI key</p>
        </div>
        <a href="/bot/bettingview_starter_bot.py" download className={BRAND_BTN}>
          Download
        </a>
      </div>
      <section aria-labelledby="script-does" className="flex flex-col gap-2">
        <h3 id="script-does" className="text-[15px] font-bold">
          What it does
        </h3>
        <ul className={"m-0 flex list-disc flex-col gap-1.5 pl-5 text-[13.5px] leading-normal " + MUTED}>
          <li>Watches the Telegram channels you already follow.</li>
          <li>Splits each post into lines, drops recaps, promos and emoji, and puts a league code in front where the post or the channel says one.</li>
          <li>Sends the lines to your ledger. BettingView&apos;s parser reads them, so the script never needs updating when we add a market.</li>
        </ul>
      </section>
      <section aria-labelledby="script-setup" className="flex flex-col gap-2">
        <h3 id="script-setup" className="text-[15px] font-bold">
          Set it up
        </h3>
        <ol className={"m-0 flex list-decimal flex-col gap-1.5 pl-5 text-[13.5px] leading-normal " + MUTED}>
          <li>
            Install Python, then run <code className="font-mono text-[12.5px]">pip install telethon requests</code>.
          </li>
          <li>Get a free Telegram API id at my.telegram.org.</li>
          <li>Fill in the settings at the top: your token, your channels and each channel&apos;s capper name.</li>
          <li>
            Run it with <code className="font-mono text-[12.5px]">--dry-run</code> first to see what it would send.
          </li>
        </ol>
      </section>
      <p className={SMALL}>Your bot is yours to run. If it misreads a channel, the Bot Guide shows how to fix the lines it sends.</p>
    </div>
  );
}

function GuideTab() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(BOT_INSTRUCTIONS);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="flex flex-col gap-4">
      <p className={"text-[13.5px] leading-normal " + MUTED}>
        Building your own bot with an AI model? Paste these instructions into it. They list every format the parser reads, so its lines land the
        first time.
      </p>
      <button type="button" onClick={copy} className={BRAND_BTN + " self-start"}>
        <span aria-live="polite">{copied ? "Copied" : "Copy instructions for my bot"}</span>
      </button>
      <section aria-labelledby="guide-in" className="flex flex-col gap-2">
        <h3 id="guide-in" className="text-[15px] font-bold">
          In the guide
        </h3>
        <ul className="m-0 flex list-none flex-col p-0">
          {GUIDE_ROWS.map((g) => (
            <li key={g.title} className="border-b border-[#EEF2F8] last:border-0 dark:border-border">
              <Link href={"/docs/bot#" + g.anchor} className="flex min-h-11 items-center justify-between gap-3 py-2 text-[13.5px] hover:text-[#1D4ED8]">
                <span className="font-semibold">{g.title}</span>
                <span className={SMALL}>{g.detail}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <Link href="/docs/bot" className="inline-flex min-h-11 items-center text-sm font-semibold text-[#1D4ED8] hover:text-[#1E40AF] dark:text-blue-300">
        Open the full Bot Guide <span aria-hidden="true" className="ml-1">&rarr;</span>
      </Link>
    </div>
  );
}
