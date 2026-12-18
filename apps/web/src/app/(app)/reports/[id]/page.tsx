import { isAdminRole, reportStory, SiteReportView, type StoryTone } from "@ulixops/shared";
import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { formatUtc } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ReportVisuals } from "./visuals";
import { EmailReportForm } from "./email-form";
import { BackLink } from "@/components/back-link";

export const metadata: Metadata = { title: "Site report · UlixOps" };

const TONE_BOX: Record<StoryTone, string> = {
  good: "border-success/30 bg-success/10",
  attention: "border-warning/35 bg-warning/10",
  bad: "border-destructive/35 bg-destructive/10",
};
const TONE_TEXT: Record<StoryTone, string> = {
  good: "text-success",
  attention: "text-warning",
  bad: "text-destructive",
};
function ToneIcon({ tone, className }: { tone: StoryTone; className?: string }) {
  const Icon = tone === "good" ? CircleCheck : tone === "attention" ? TriangleAlert : CircleAlert;
  return <Icon aria-hidden className={cn("size-5 shrink-0", TONE_TEXT[tone], className)} />;
}

const compactFmt = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const compactNumber = (n: number) => compactFmt.format(n);

function bytesText(n: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function severityClass(s: string) {
  if (s === "critical") return "text-destructive font-medium";
  if (s === "warning") return "text-warning font-medium";
  return "text-muted-foreground";
}

function statusBadge(status: "open" | "fixed" | "cleared") {
  if (status === "open") return "glass-pill bg-destructive/15 text-destructive";
  if (status === "fixed") return "glass-pill bg-success/15 text-success";
  return "glass-pill bg-muted text-muted-foreground";
}

export default async function ReportDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  const res = await apiGet(`/reports/${id}`, SiteReportView, await apiAuth(), {
    timeoutMs: 15_000,
  });
  if (!res.ok) {
    if (res.error === "not_found") notFound();
    return <Notice tone="error">This report couldn&apos;t be loaded.</Notice>;
  }
  const report = res.data;
  const summary = report.summary;
  const admin = isAdminRole(session.user.role);

  return (
    <div className="font-mac grid gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <BackLink href="/reports" className="mb-2">
            Reports
          </BackLink>
          <h1 className="text-3xl font-semibold tracking-tight">
            {report.siteName}{" "}
            <span className="text-xl font-normal text-muted-foreground">{report.label}</span>
          </h1>
          <p className="text-sm text-muted-foreground">
            <Link href={`/sites/${report.siteId}`} className="hover:underline">
              {report.siteUrl}
            </Link>
            {" · "}
            Generated {formatUtc(report.generatedAt)}
            {report.emailedAt ? ` · Emailed ${formatUtc(report.emailedAt)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {report.status === "READY" ? (
            <a
              href={`/api/reports/${report.id}/pdf`}
              className={cn(buttonVariants({ variant: "outline" }))}
            >
              Download PDF
            </a>
          ) : null}
        </div>
      </div>

      {report.status === "FAILED" ? (
        <Notice tone="error">{report.detail ?? "Report failed."}</Notice>
      ) : null}

      {summary && new Date(report.periodEnd).getTime() <= Date.now() ? (
        <Notice>
          This range ended before today, so later uptime and vulnerabilities are not in it. Generate
          a range that includes today from Reports.
        </Notice>
      ) : null}

      {admin && report.status === "READY" ? <EmailReportForm reportId={report.id} /> : null}

      {summary ? (
        <>
          {(() => {
            const story = reportStory(summary);
            const needs = story.points.filter((p) => p.tone !== "good");
            const fine = story.points.filter((p) => p.tone === "good");
            return (
              <>
                <section
                  aria-label="Summary"
                  className={cn("glass flex items-start gap-4 p-6", TONE_BOX[story.tone])}
                >
                  <ToneIcon tone={story.tone} className="mt-0.5 size-6" />
                  <div className="grid gap-1">
                    <h2 className="text-lg font-semibold tracking-tight">{story.headline}</h2>
                    <p className="text-sm text-muted-foreground">{story.lead}</p>
                  </div>
                </section>

                <div className="grid gap-4 lg:grid-cols-2">
                  {needs.length > 0 && (
                    <Card className="glass p-6">
                      <h2 className="text-base font-semibold tracking-tight">
                        Worth your attention
                      </h2>
                      <ul className="mt-4 grid gap-4">
                        {needs.map((point) => (
                          <li key={point.key} className="flex items-start gap-2.5">
                            <ToneIcon tone={point.tone} className="mt-0.5 size-4" />
                            <div>
                              <p className="text-sm font-medium">{point.title}</p>
                              <p className="text-sm text-muted-foreground">{point.text}</p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </Card>
                  )}
                  <Card className={cn("glass p-6", needs.length === 0 && "lg:col-span-2")}>
                    <h2 className="text-base font-semibold tracking-tight">
                      {needs.length === 0 ? "Everything we checked" : "Going well"}
                    </h2>
                    {fine.length === 0 ? (
                      <p className="mt-3 text-sm text-muted-foreground">
                        Nothing is fully clear yet. Fix the items on the left and this fills up.
                      </p>
                    ) : (
                      <ul className="mt-4 grid gap-4">
                        {fine.map((point) => (
                          <li key={point.key} className="flex items-start gap-2.5">
                            <ToneIcon tone="good" className="mt-0.5 size-4" />
                            <div>
                              <p className="text-sm font-medium">{point.title}</p>
                              <p className="text-sm text-muted-foreground">{point.text}</p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </Card>
                </div>
              </>
            );
          })()}

          <ReportVisuals summary={summary} now={new Date()} />

          <section aria-label="Issues at a glance">
            <p className="mb-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Issues at a glance
            </p>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {[
                { label: "Issues that came up", value: String(summary.glance.raised) },
                { label: "Still open", value: String(summary.glance.open) },
                {
                  label: "Fixed or cleared by system",
                  value: String(summary.glance.fixed + summary.glance.cleared),
                },
                { label: "Typical time to fix", value: summary.glance.medianFixLabel ?? "—" },
              ].map((t) => (
                <Card key={t.label} className="glass p-5">
                  <p className="text-xs text-muted-foreground">{t.label}</p>
                  <p className="mt-1.5 text-3xl font-semibold tracking-tight tabular-nums">
                    {t.value}
                  </p>
                </Card>
              ))}
            </div>
          </section>

          <Card className="glass overflow-hidden p-0">
            <div className="glass-row border-b px-5 py-4">
              <h2 className="text-base font-semibold tracking-tight">
                What came up, and what we did about it
              </h2>
            </div>
            {summary.issues.length === 0 ? (
              <p className="px-5 py-10 text-sm text-muted-foreground">
                Nothing needed action in this period. That&apos;s good news.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="glass-head glass-row border-b text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="px-5 py-3 font-medium">What happened</th>
                      <th className="px-5 py-3 font-medium">How serious</th>
                      <th className="px-5 py-3 font-medium">What we did</th>
                      <th className="px-5 py-3 font-medium">Time</th>
                      <th className="px-5 py-3 font-medium">Now</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.issues.map((issue) => (
                      <tr
                        key={issue.alertId}
                        className="glass-row border-b align-top last:border-0"
                      >
                        <td className="px-5 py-3 font-medium">{issue.title}</td>
                        <td className={cn("px-5 py-3", severityClass(issue.severity))}>
                          {issue.severity === "critical"
                            ? "Urgent"
                            : issue.severity === "warning"
                              ? "Important"
                              : "For information"}
                        </td>
                        <td className="px-5 py-3 text-muted-foreground">
                          {issue.action ?? (issue.status === "open" ? "Not fixed yet" : "—")}
                        </td>
                        <td className="px-5 py-3 text-muted-foreground">
                          <div>Noticed {formatUtc(issue.raisedAt)}</div>
                          <div className="text-xs">
                            {issue.fixedAt
                              ? `Fixed after ${issue.durationLabel}`
                              : `Open for ${issue.durationLabel}`}
                          </div>
                        </td>
                        <td className="px-5 py-3">
                          <span className={statusBadge(issue.status)}>
                            {issue.status === "open"
                              ? "Open"
                              : issue.status === "fixed"
                                ? "Fixed"
                                : "Cleared by system"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {summary.cloudflare ? (
            <Card className="glass p-6">
              <h2 className="text-base font-semibold tracking-tight">Cloudflare</h2>
              <p className="text-xs text-muted-foreground">
                {summary.cloudflare.zoneName}
                {summary.cloudflare.plan ? ` · ${summary.cloudflare.plan}` : ""}
                {summary.cloudflare.daysCovered < summary.cloudflare.daysInPeriod
                  ? ` · Cloudflare keeps about a month of analytics, so this covers ${summary.cloudflare.daysCovered} of the ${summary.cloudflare.daysInPeriod} days.`
                  : ""}
              </p>
              <dl className="mt-3 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
                {[
                  ["Requests", compactNumber(summary.cloudflare.requests)],
                  ["Bandwidth", bytesText(summary.cloudflare.bytes)],
                  [
                    "Cache ratio",
                    summary.cloudflare.cacheRatio === null
                      ? "—"
                      : `${Math.round(summary.cloudflare.cacheRatio * 100)}%`,
                  ],
                  ["Threats blocked", compactNumber(summary.cloudflare.threats)],
                  ["Unique visitors (summed per day)", compactNumber(summary.cloudflare.uniques)],
                  [
                    "Security settings fine",
                    summary.cloudflare.posture
                      ? `${summary.cloudflare.posture.good} of ${summary.cloudflare.posture.total}`
                      : "Not readable",
                  ],
                ].map(([label, value]) => (
                  <div
                    key={label}
                    className="glass-row flex items-baseline justify-between gap-3 border-b py-2"
                  >
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="font-medium tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              {summary.cloudflare.posture && summary.cloudflare.posture.issues.length > 0 ? (
                <div className="mt-4 grid gap-1.5">
                  <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    Security settings to look at
                  </h3>
                  <ul className="grid gap-1 text-sm">
                    {summary.cloudflare.posture.issues.map((line) => (
                      <li key={line} className="flex items-start gap-2">
                        <span
                          aria-hidden
                          className="mt-1.5 size-2 shrink-0 rounded-full bg-warning"
                        />
                        {line}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </Card>
          ) : null}

          <Card className="glass p-6">
            <h2 className="text-base font-semibold tracking-tight">The numbers behind it</h2>
            <dl className="mt-3 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {[
                ["WordPress version", summary.ops.wpVersion ?? "—"],
                ["PHP version", summary.ops.phpVersion ?? "—"],
                [
                  "Updates waiting",
                  summary.ops.updatesAvailable === undefined
                    ? "—"
                    : String(summary.ops.updatesAvailable),
                ],
                [
                  "Time online",
                  summary.ops.uptimePercent == null ? "n/a" : `${summary.ops.uptimePercent}%`,
                ],
                ["Outages", String(summary.ops.incidents)],
                ["Total downtime", `${summary.ops.downtimeMinutes} min`],
                ["Malware scans run", String(summary.ops.malwareScans)],
                ["Scans that found malware", String(summary.ops.malwareInfected)],
                ["Security weaknesses open", String(summary.ops.vulnsOpen)],
                ["New weaknesses found", String(summary.ops.vulnsNew)],
                ["Weaknesses fixed", String(summary.ops.vulnsResolved)],
                ["Unexpected file changes", String(summary.ops.integrityChanged)],
                ["Serious error alerts", String(summary.ops.phpFatals)],
                ["Page look checks changed", String(summary.ops.visualChanged)],
                [
                  "SSL certificate valid until",
                  summary.ops.sslExpiresAt ? summary.ops.sslExpiresAt.slice(0, 10) : "—",
                ],
                [
                  "Domain paid until",
                  summary.ops.domainExpiresAt ? summary.ops.domainExpiresAt.slice(0, 10) : "—",
                ],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className="glass-row flex items-baseline justify-between gap-3 border-b py-2"
                >
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="font-medium tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
          </Card>
        </>
      ) : null}
    </div>
  );
}
