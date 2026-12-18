import { isClientViewer, VISUAL_RUNNING_STATUSES, VisualCheckView, canUser } from "@ulixops/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { NoAccess } from "@/components/no-access";
import { buttonVariants } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { formatUtc } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AutoRefresh } from "../auto-refresh";
import { VisualRunningPanel } from "../running-panel";
import { VisualResults } from "./results";

export const metadata: Metadata = { title: "Visual check · UlixOps" };

const STATUS: Record<string, { label: string; tone: string }> = {
  CLEAN: { label: "CLEAN", tone: "text-success" },
  CHANGED: { label: "CHANGED", tone: "text-warning" },
  BROKEN: { label: "BROKEN", tone: "text-destructive" },
  FAILED: { label: "FAILED", tone: "text-destructive" },
  SKIPPED: { label: "SKIPPED", tone: "text-muted-foreground" },
};

export default async function VisualCheckDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { user } = await requireSession();
  if (isClientViewer(user.role)) {
    return <NoAccess role={user.role} what="visual checks" />;
  }
  const { id } = await params;
  const res = await apiGet(`/visual-checks/${id}`, VisualCheckView, await apiAuth(), {
    timeoutMs: 15_000,
  });
  if (!res.ok) {
    if (res.error === "not_found") notFound();
    return <Notice tone="error">This visual check couldn&apos;t be loaded.</Notice>;
  }
  const check = res.data;
  const running = VISUAL_RUNNING_STATUSES.includes(check.status);
  const status = STATUS[check.status] ?? { label: check.status, tone: "text-muted-foreground" };
  const first = check.pages.length > 0 && check.pages.every((p) => p.verdict === "new");

  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      <AutoRefresh active={running} />
      <div>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <BackLink href="/monitoring/visual">Visual checks</BackLink>
          <Link
            href={`/sites/${check.siteId}/visual`}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            {check.siteName}
          </Link>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">
          {check.siteName}{" "}
          <span className="text-base font-normal text-muted-foreground">
            ({check.environment === "STAGING" ? "staging" : "live"})
          </span>
        </h1>
        <p className="text-sm text-muted-foreground">
          {check.trigger.replace("_", " ")} ·{" "}
          <span className={cn("font-medium", status.tone)}>
            {running ? "RUNNING" : status.label}
          </span>{" "}
          · {formatUtc(check.startedAt)}
        </p>
        {check.summary ? <p className="mt-1 text-sm">{check.summary}</p> : null}
        <p className="mt-1 text-xs text-muted-foreground">
          {check.comparesWith === "baseline"
            ? first
              ? "First check of this site: these screenshots are now its baseline. Later checks are compared with them."
              : `Compared with the site's saved baseline${check.baselineSince ? ` (first saved ${formatUtc(check.baselineSince)})` : ""}. Accept a change to make the new look the baseline.`
            : "Compared with the screenshots taken just before the deploy or update."}{" "}
          Desktop and mobile, flagged above {check.maxDiffPercent}% of pixels changed.
        </p>
      </div>

      {running ? (
        <VisualRunningPanel
          startedAt={check.startedAt}
          status={check.status}
          pagesSoFar={check.pages.length}
        />
      ) : null}
      {check.status === "FAILED" ? (
        <Notice tone="error">The check could not finish: {check.summary || "unknown error"}</Notice>
      ) : null}

      {check.pages.length === 0 ? (
        running ? null : (
          <Notice>No page screenshots were stored for this check.</Notice>
        )
      ) : (
        <VisualResults check={check} canAccept={canUser(user, "sites.refresh")} />
      )}
    </div>
  );
}
