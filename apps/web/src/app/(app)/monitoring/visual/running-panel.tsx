"use client";
// Shown while a visual check runs (A220): a page being scanned, the stage we are in, and a clock,
// so a long capture never looks like a blank page. The page behind it refreshes itself.
import { Check, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

const STEPS = [
  {
    key: "queue",
    label: "Waiting to start",
    detail: "The check is queued behind any other running one.",
  },
  {
    key: "find",
    label: "Finding the pages",
    detail: "Reading the sitemap and the home page links.",
  },
  {
    key: "shoot",
    label: "Taking screenshots",
    detail: "Every page, on a desktop and a phone screen.",
  },
  {
    key: "compare",
    label: "Comparing with the saved look",
    detail: "Counting changed pixels and checking each page for errors.",
  },
] as const;

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function VisualRunningPanel({
  startedAt,
  status,
  pagesSoFar,
}: {
  startedAt: string;
  status: string;
  /** Pages already captured, when the server knows. */
  pagesSoFar: number;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // We know only "queued" or "working"; the later steps are shown as work in progress, not progress.
  const current = status === "PENDING" ? 0 : pagesSoFar > 0 ? 2 : 1;
  return (
    <section
      aria-label="Check in progress"
      aria-live="polite"
      className="glass grid gap-5 p-6 lg:grid-cols-[minmax(0,18rem)_1fr]"
    >
      <div aria-hidden className="relative h-44 overflow-hidden rounded-lg border bg-background/60">
        <div className="flex items-center gap-1.5 border-b px-3 py-2">
          <span className="size-2 rounded-full bg-muted-foreground/40" />
          <span className="size-2 rounded-full bg-muted-foreground/40" />
          <span className="size-2 rounded-full bg-muted-foreground/40" />
          <span className="ml-2 h-2 flex-1 rounded-full bg-muted" />
        </div>
        <div className="grid gap-2 p-3">
          <span className="h-3 w-2/3 rounded bg-muted motion-safe:animate-pulse" />
          <span className="h-2 w-full rounded bg-muted/70 motion-safe:animate-pulse" />
          <span className="h-2 w-5/6 rounded bg-muted/70 motion-safe:animate-pulse" />
          <span className="h-14 w-full rounded bg-muted/60 motion-safe:animate-pulse" />
        </div>
        <span className="absolute inset-x-0 h-12 bg-gradient-to-b from-transparent via-primary/25 to-transparent motion-safe:animate-[visual-scan_2.4s_ease-in-out_infinite]" />
      </div>

      <div className="grid content-center gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
            <Loader2 aria-hidden className="size-4 motion-safe:animate-spin" />
            Checking the site
          </h2>
          <span className="text-sm text-muted-foreground tabular-nums">
            {clock(now - Date.parse(startedAt))} elapsed
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
          <div className="h-full w-1/3 rounded-full bg-primary motion-safe:animate-[visual-bar_1.6s_ease-in-out_infinite]" />
        </div>
        <ol className="grid gap-2">
          {STEPS.map((step, i) => (
            <li
              key={step.key}
              className={cn(
                "flex items-start gap-2.5 text-sm",
                i > current && "text-muted-foreground",
              )}
            >
              <span className="mt-0.5 grid size-4 shrink-0 place-items-center">
                {i < current ? (
                  <Check aria-hidden className="size-4 text-success" />
                ) : i === current ? (
                  <span className="relative flex size-2.5">
                    <span className="absolute inline-flex size-full rounded-full bg-primary opacity-60 motion-safe:animate-ping" />
                    <span className="relative inline-flex size-2.5 rounded-full bg-primary" />
                  </span>
                ) : (
                  <span className="size-2 rounded-full bg-muted-foreground/30" />
                )}
              </span>
              <span className="grid">
                <span className={cn(i === current && "font-medium")}>{step.label}</span>
                {i === current && (
                  <span className="text-xs text-muted-foreground">{step.detail}</span>
                )}
              </span>
            </li>
          ))}
        </ol>
        <p className="text-xs text-muted-foreground">
          A large site can take several minutes. You can leave this page; the check keeps running
          and this page updates by itself.
        </p>
      </div>
    </section>
  );
}
