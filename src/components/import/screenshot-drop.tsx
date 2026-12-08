"use client";

// The Screenshot tab's drop zone: drag-and-drop, paste (Ctrl/Cmd+V) and a file picker (the photo picker on a phone).
// Images are shrunk here and read one at a time; each read's picks are handed to the form's editable box. Nothing is
// imported from this component. It stays mounted while the Paste tab is shown (hidden), so reads in flight finish.
import { useCallback, useEffect, useRef, useState } from "react";
import { readScreenshotAction } from "@/server/actions/screenshot-import";
import { shrinkForRead } from "@/lib/shrink-screenshot";
import { countBets, readCountText } from "@/lib/screenshot-structured";
import {
  DAILY_LIMIT_MESSAGE,
  READ_ERROR_MESSAGES,
  SCREENSHOT_MAX_PER_DROP,
  SCREENSHOT_TYPES,
  readsLeftText,
  selectScreenshotFiles,
  type ScreenshotBlock,
} from "@/lib/screenshot-import";

type Item = { id: number; name: string; state: "waiting" | "reading" | "done" | "failed"; message: string };

export function ScreenshotDrop({
  active,
  readsLeft,
  clearSignal,
  onRead,
  onBusyChange,
}: {
  active: boolean;
  readsLeft: number;
  // Changes when the form is cleared or imported: the finished list goes with it.
  clearSignal: number;
  onRead: (blocks: ScreenshotBlock[]) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [rejected, setRejected] = useState<string[]>([]);
  const [left, setLeft] = useState(readsLeft);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const nextId = useRef(1);
  const queue = useRef<{ id: number; file: File }[]>([]);
  const running = useRef(false);
  const leftRef = useRef(readsLeft);
  // Bumped by a clear: a read started before it adds nothing.
  const generation = useRef(0);
  const callbacks = useRef({ onRead, onBusyChange });
  callbacks.current = { onRead, onBusyChange };

  useEffect(() => {
    if (clearSignal === 0) return;
    generation.current++;
    queue.current = [];
    setItems([]);
    setRejected([]);
  }, [clearSignal]);

  const update = (id: number, patch: Partial<Item>) => setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  const setReadsLeft = (n: number) => {
    leftRef.current = n;
    setLeft(n);
  };

  // One upload at a time, in the order added. A cap or provider failure ends the run: the rest would fail the same way.
  async function run() {
    if (running.current) return;
    running.current = true;
    callbacks.current.onBusyChange(true);
    let stop: string | null = null;
    for (let next = queue.current.shift(); next; next = queue.current.shift()) {
      const { id, file } = next;
      if (stop) {
        update(id, { state: "failed", message: stop });
        continue;
      }
      update(id, { state: "reading", message: "Reading…" });
      try {
        const small = await shrinkForRead(file);
        if (!small) {
          update(id, { state: "failed", message: READ_ERROR_MESSAGES.invalid_image });
          continue;
        }
        const form = new FormData();
        form.append("image", small, "screenshot.jpg");
        const started = generation.current;
        const res = await readScreenshotAction(form);
        if (res.left !== null) setReadsLeft(res.left);
        if (res.ok) {
          // Cleared while it was being read: its picks are not added.
          if (started !== generation.current) continue;
          callbacks.current.onRead(res.blocks);
          // Counted from the structured read (a parlay is one, with its legs), never from text lines.
          const unnamed = res.blocks.filter((b) => b.capper === null).reduce((n, b) => n + countBets(b.picks), 0);
          update(id, {
            state: "done",
            message:
              `${readCountText(res)}. Check the text below before previewing.` +
              (res.checkLines?.length ? ` Price with no bet, check: ${res.checkLines.map((l) => `"${l}"`).join(", ")}.` : "") +
              (unnamed > 0 ? ` ${unnamed} ${unnamed === 1 ? "has" : "have"} no capper name: add one above ${unnamed === 1 ? "it" : "them"}.` : ""),
          });
        } else {
          update(id, { state: "failed", message: READ_ERROR_MESSAGES[res.error] });
          if (res.error === "daily_limit" || res.error === "unavailable" || res.error === "not_configured") stop = READ_ERROR_MESSAGES[res.error];
        }
      } catch {
        stop = READ_ERROR_MESSAGES.unavailable.replace(" This didn't use a read.", "");
        update(id, { state: "failed", message: stop });
      }
    }
    running.current = false;
    callbacks.current.onBusyChange(false);
  }

  const add = useCallback((files: File[]) => {
    if (files.length === 0) return;
    const { accepted, rejected: refused } = selectScreenshotFiles(files);
    if (accepted.length > 0 && leftRef.current <= 0) {
      setRejected([DAILY_LIMIT_MESSAGE, ...refused]);
      return;
    }
    setRejected(refused);
    const added = accepted.map((file) => ({ id: nextId.current++, file }));
    setItems((prev) => [...prev, ...added.map(({ id, file }): Item => ({ id, name: file.name || "Pasted image", state: "waiting", message: "Waiting…" }))]);
    queue.current.push(...added);
    void run();
    // run only reads refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Paste anywhere on the page while this tab is open. A paste with no image (text into the box) is left alone.
  useEffect(() => {
    if (!active) return;
    function onPaste(e: ClipboardEvent) {
      const files = Array.from(e.clipboardData?.items ?? [])
        .filter((i) => i.kind === "file" && i.type.startsWith("image/"))
        .map((i) => i.getAsFile())
        .filter((f): f is File => f !== null);
      if (files.length === 0) return;
      e.preventDefault();
      add(files);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [active, add]);

  function remove(id: number) {
    queue.current = queue.current.filter((q) => q.id !== id);
    setItems((prev) => prev.filter((i) => i.id !== id));
  }

  return (
    <div hidden={!active} className="space-y-3">
      <div
        data-testid="screenshot-dropzone"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          add(Array.from(e.dataTransfer?.files ?? []));
        }}
        className={
          "flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-6 text-center transition " +
          (dragging
            ? "border-brand-600 bg-brand-50 dark:bg-brand-500/15"
            : "border-brand-200 bg-brand-50/40 dark:border-brand-500/40 dark:bg-brand-500/5")
        }
      >
        <svg viewBox="0 0 24 24" className="h-8 w-8 text-brand-600 dark:text-brand-300" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <circle cx="9" cy="10" r="2" />
          <path d="M21 16l-5-5-9 9" />
        </svg>
        <p className="text-sm font-semibold text-foreground">Drop a screenshot, or paste it with Ctrl+V or ⌘V</p>
        <p className="text-xs text-muted-foreground">
          PNG, JPG or WebP, up to 5 MB each, {SCREENSHOT_MAX_PER_DROP} at a time. Images aren&apos;t saved.
        </p>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={left <= 0}
          className="inline-flex min-h-[44px] items-center justify-center rounded-full border border-border bg-card px-5 text-sm font-semibold text-foreground transition hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Choose images
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={SCREENSHOT_TYPES.join(",")}
          multiple
          className="hidden"
          aria-label="Screenshot images"
          onChange={(e) => {
            add(Array.from(e.target.files ?? []));
            // The same file can be picked again.
            e.target.value = "";
          }}
        />
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {readsLeftText(left)}
        </p>
        {left <= 0 && <p className="text-xs font-medium text-amber-900 dark:text-amber-200">{DAILY_LIMIT_MESSAGE}</p>}
      </div>

      {rejected.length > 0 && (
        <ul role="alert" className="space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          {rejected.map((r, i) => (
            <li key={i} className="break-words">
              {r}
            </li>
          ))}
        </ul>
      )}

      {items.length > 0 && (
        <ul className="space-y-2" aria-live="polite">
          {items.map((i) => (
            <li key={i.id} data-state={i.state} className="flex items-center gap-2 rounded-lg border border-border-subtle bg-card py-1 pl-3 pr-1">
              <div className="min-w-0 flex-1 py-1">
                <div className="truncate text-sm font-medium text-foreground">{i.name}</div>
                <div
                  className={
                    "break-words text-xs font-medium " +
                    (i.state === "done"
                      ? "text-emerald-700 dark:text-emerald-300"
                      : i.state === "failed"
                        ? "text-red-700 dark:text-red-300"
                        : "text-muted-foreground")
                  }
                >
                  {i.message}
                </div>
              </div>
              <button
                type="button"
                onClick={() => remove(i.id)}
                disabled={i.state === "reading"}
                aria-label={"Remove " + i.name}
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted disabled:opacity-40"
              >
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
