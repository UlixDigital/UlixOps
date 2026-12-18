"use client";

import type { VisualCheckView, VisualPageView, VisualVerdict } from "@ulixops/shared";
import { CircleAlert, CircleCheck, CircleDot, Info, Smartphone, Monitor, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { acceptVisualBaselineAction } from "../actions";

type Filter = "all" | "broken" | "changed" | "ok";

const VERDICT: Record<VisualVerdict, { label: string; tone: string; Icon: typeof CircleAlert }> = {
  broken: { label: "Broken", tone: "text-destructive", Icon: CircleAlert },
  changed: { label: "Changed", tone: "text-warning", Icon: CircleDot },
  new: { label: "New", tone: "text-muted-foreground", Icon: Info },
  ok: { label: "OK", tone: "text-success", Icon: CircleCheck },
};

function Count({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <Card className="p-4 sm:p-5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("mt-1 text-2xl font-semibold tabular-nums", value > 0 && tone)}>{value}</p>
    </Card>
  );
}

export function VisualResults({
  check,
  canAccept,
}: {
  check: VisualCheckView;
  canAccept: boolean;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const pages = check.pages;
  const counts = {
    broken: pages.filter((p) => p.verdict === "broken").length,
    changed: pages.filter((p) => p.verdict === "changed").length,
    ok: pages.filter((p) => p.verdict === "ok" || p.verdict === "new").length,
    notes: pages.filter(
      (p) =>
        p.verdict !== "broken" &&
        p.problems.some(
          (x) => x.severity === "note" && x.kind !== "baseline_created" && x.kind !== "visual_diff",
        ),
    ).length,
  };
  const shown = pages.filter((p) =>
    filter === "all"
      ? true
      : filter === "ok"
        ? p.verdict === "ok" || p.verdict === "new"
        : p.verdict === filter,
  );
  const chips: [Filter, string, number][] = [
    ["all", "All", pages.length],
    ["broken", "Broken", counts.broken],
    ["changed", "Changed", counts.changed],
    ["ok", "OK", counts.ok],
  ];

  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      <section aria-label="Result summary" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Count label="Pages checked" value={pages.length} />
        <Count label="Broken" value={counts.broken} tone="text-destructive" />
        <Count label="Changed" value={counts.changed} tone="text-warning" />
        <Count label="OK" value={counts.ok} tone="text-success" />
      </section>
      {counts.notes > 0 ? (
        <p className="text-xs text-muted-foreground">
          {counts.notes} OK page{counts.notes === 1 ? "" : "s"} also ha
          {counts.notes === 1 ? "s" : "ve"} notes (browser console errors, slow loads or failed
          requests to other sites). They are listed on each page.
        </p>
      ) : null}

      <div role="tablist" aria-label="Filter pages" className="flex flex-wrap gap-2">
        {chips.map(([key, label, n]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            onClick={() => setFilter(key)}
            className={cn(
              "rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              filter === key
                ? "border-primary bg-primary text-primary-foreground"
                : "hover:bg-muted",
            )}
          >
            {label} <span className="tabular-nums opacity-80">{n}</span>
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <p className="glass px-4 py-6 text-sm text-muted-foreground">No pages in this list.</p>
      ) : (
        shown.map((page) => (
          <PageCard
            key={page.id}
            checkId={check.id}
            page={page}
            canAccept={canAccept && check.comparesWith === "baseline"}
            comparesWith={check.comparesWith}
          />
        ))
      )}
    </div>
  );
}

type ShotKind = "before" | "after" | "diff";
const SHOT_LABEL: Record<ShotKind, string> = { before: "Before", after: "After", diff: "Diff" };

/** Full-size screenshot in a dialog: scroll the whole page, switch Before / After / Diff. */
function ShotViewer({
  kind,
  onKind,
  onClose,
  available,
  src,
  alt,
  title,
}: {
  kind: ShotKind | null;
  onKind: (k: ShotKind) => void;
  onClose: () => void;
  available: Record<ShotKind, boolean>;
  src: (k: ShotKind) => string;
  alt: (k: ShotKind) => string;
  title: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (kind && !el.open) el.showModal();
    if (!kind && el.open) el.close();
  }, [kind]);
  return (
    <dialog
      ref={ref}
      aria-label={`Full screenshot: ${title}`}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="m-auto h-[92dvh] w-[min(96vw,80rem)] max-w-none rounded-lg border bg-popover p-0 text-popover-foreground shadow-sm backdrop:bg-black/60"
    >
      {kind && (
        <div className="grid h-full grid-rows-[auto_1fr]">
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
            <span className="min-w-0 flex-1 truncate font-mono text-sm">{title}</span>
            <div className="flex gap-1" role="group" aria-label="Screenshot">
              {(["before", "after", "diff"] as const).map((k) => (
                <Button
                  key={k}
                  type="button"
                  size="sm"
                  variant={k === kind ? "default" : "outline"}
                  disabled={!available[k]}
                  aria-pressed={k === kind}
                  onClick={() => onKind(k)}
                >
                  {SHOT_LABEL[k]}
                </Button>
              ))}
            </div>
            <Button type="button" size="sm" variant="ghost" aria-label="Close" onClick={onClose}>
              <X aria-hidden className="size-4" />
            </Button>
          </div>
          <div className="overflow-auto bg-muted/40 p-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src(kind)}
              alt={alt(kind)}
              className="mx-auto h-auto max-w-full rounded-md border bg-background"
            />
          </div>
        </div>
      )}
    </dialog>
  );
}

function PageCard({
  checkId,
  page,
  canAccept,
  comparesWith,
}: {
  checkId: string;
  page: VisualPageView;
  canAccept: boolean;
  comparesWith: VisualCheckView["comparesWith"];
}) {
  const router = useRouter();
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [open, setOpen] = useState(page.verdict === "broken" || page.verdict === "changed");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<ShotKind | null>(null);
  const v = VERDICT[page.verdict];
  const mobile = device === "mobile";
  const has = {
    before: mobile ? page.hasBeforeMobile : page.hasBefore,
    after: mobile ? page.hasAfterMobile : page.hasAfter,
    diff: mobile ? page.hasDiffMobile : page.hasDiff,
  };
  const diff = mobile ? page.diffPercentMobile : page.diffPercent;
  const broken = page.problems.filter((p) => p.severity === "broken");
  const changes = page.problems.filter((p) => p.severity === "change");
  const notes = page.problems.filter((p) => p.severity === "note" && p.kind !== "baseline_created");
  // Review-only: the picture differs while the structure matches.
  const reviewOnly = page.verdict === "ok" && page.problems.some((p) => p.kind === "visual_diff");
  const newlyBroken =
    page.verdict === "broken" && page.previousVerdict !== null && page.previousVerdict !== "broken";

  const empty = (kind: "before" | "after" | "diff"): string => {
    if (kind === "after") return "Not captured (the page did not load)";
    if (page.verdict === "new")
      return kind === "before" ? "No baseline yet: this run saved it" : "Nothing to compare yet";
    if (page.verdict === "ok" && diff !== null)
      return kind === "before" ? "Same as the baseline (not stored)" : "No differences";
    if (comparesWith === "before" && kind === "before") return "Same as before the change";
    return "Not available";
  };

  return (
    <Card className="grid min-w-0 gap-3 p-4 sm:p-5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex flex-wrap items-start justify-between gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-2 font-medium">
            <span className={cn("inline-flex items-center gap-1 text-sm", v.tone)}>
              <v.Icon aria-hidden className="size-4" />
              {v.label}
            </span>
            <span className="truncate">{page.path}</span>
            {newlyBroken ? (
              <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-destructive">
                was fine last time
              </span>
            ) : null}
          </h2>
          <p className="text-sm text-muted-foreground">{page.detail}</p>
        </div>
        <p className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {page.status !== null ? `HTTP ${page.status}` : "no response"}
          {page.loadMs !== null ? ` · ${(page.loadMs / 1000).toFixed(1)} s` : ""}
          {page.diffPercent !== null ? ` · ${page.diffPercent}% diff` : ""}
        </p>
      </button>

      {open ? (
        <div className="grid min-w-0 gap-3">
          <p className="break-all text-xs text-muted-foreground">{page.url}</p>

          {broken.length + changes.length + notes.length > 0 ? (
            <ul className="grid gap-1 text-sm">
              {broken.map((p, i) => (
                <li key={`b${i}`} className="flex gap-2 text-destructive">
                  <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span>{p.message}</span>
                </li>
              ))}
              {changes.map((p, i) => (
                <li key={`c${i}`} className="flex gap-2 text-warning">
                  <CircleDot aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span>{p.message}</span>
                </li>
              ))}
              {notes.map((p, i) => (
                <li key={`n${i}`} className="flex gap-2 text-muted-foreground">
                  <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span>{p.message}</span>
                </li>
              ))}
            </ul>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              role="group"
              aria-label="Screen size"
              className="inline-flex rounded-md border p-0.5 text-xs"
            >
              {(["desktop", "mobile"] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={device === d}
                  onClick={() => setDevice(d)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded px-2 py-1 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    device === d ? "bg-primary text-primary-foreground" : "hover:bg-muted",
                  )}
                >
                  {d === "desktop" ? (
                    <Monitor aria-hidden className="size-3.5" />
                  ) : (
                    <Smartphone aria-hidden className="size-3.5" />
                  )}
                  {d === "desktop" ? "Desktop" : "Mobile"}
                </button>
              ))}
            </div>
            {canAccept && (page.verdict === "changed" || reviewOnly) ? (
              <div className="flex items-center gap-2">
                {error ? <span className="text-xs text-destructive">{error}</span> : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => {
                    setError(null);
                    start(async () => {
                      const res = await acceptVisualBaselineAction(checkId, page.slug);
                      if (!res.ok) setError(res.error);
                      else router.refresh();
                    });
                  }}
                >
                  {pending ? "Saving…" : "Accept as new baseline"}
                </Button>
              </div>
            ) : null}
          </div>

          <div className={cn("grid gap-3", mobile ? "grid-cols-3" : "md:grid-cols-3")}>
            {(["before", "after", "diff"] as const).map((kind) => (
              <figure key={kind} className="grid min-w-0 content-start gap-1">
                <figcaption className="text-xs font-medium text-muted-foreground">
                  {kind === "before" ? "Before" : kind === "after" ? "After" : "Diff"}
                </figcaption>
                {has[kind] ? (
                  <button
                    type="button"
                    onClick={() => setViewing(kind)}
                    aria-label={`Open the full ${kind} screenshot`}
                    title="Click to see the full screenshot"
                    className="group relative cursor-zoom-in rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/visual-checks/${checkId}/pages/${page.slug}/${kind}${mobile ? "-mobile" : ""}`}
                      alt={`${page.path} ${kind} (${device})`}
                      loading="lazy"
                      className="max-h-[480px] w-full rounded-md border bg-muted object-contain object-top transition-opacity duration-150 group-hover:opacity-90"
                    />
                    <span className="pointer-events-none absolute right-2 bottom-2 rounded-md bg-background/90 px-2 py-1 text-xs font-medium opacity-0 shadow-sm transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100">
                      View full size
                    </span>
                  </button>
                ) : (
                  <div className="flex aspect-video items-center justify-center rounded-md border bg-muted/40 px-2 text-center text-xs text-muted-foreground">
                    {empty(kind)}
                  </div>
                )}
              </figure>
            ))}
          </div>
          <ShotViewer
            kind={viewing}
            onKind={setViewing}
            onClose={() => setViewing(null)}
            available={has}
            src={(k) =>
              `/api/visual-checks/${checkId}/pages/${page.slug}/${k}${mobile ? "-mobile" : ""}`
            }
            alt={(k) => `${page.path} ${k} (${device})`}
            title={`${page.path} · ${device}`}
          />
        </div>
      ) : null}
    </Card>
  );
}
