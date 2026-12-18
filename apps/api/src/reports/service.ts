// Monthly site reports (P4-4, A165): generate, list, PDF, email.
import { scheduledOrgWhere } from "../orgs/settings";
import {
  monthLabelUtc,
  monthWindowUtc,
  previousMonthWindowUtc,
  reportRangeLabel,
  ReportSummary,
  type ReportsOverview,
  type ReportSiteRow,
  type SiteReportView,
  type GenerateReportRequest,
} from "@ulixops/shared";
import type { SessionInfo } from "@ulixops/shared";
import { Prisma } from "../generated/prisma/client";
import { audit } from "../audit";
import type { Db } from "../db";
import { emailLogoAttachment, renderEmail, type EmailContent } from "../mail/template";
import { channelReady, type Mailer } from "../notifications/channels";
import { adminUserIds } from "../notifications/dispatch";
import type { SecurityNotifier } from "../notify";
import { activeSiteWhereForUser, canAccessSite } from "../sites/access";
import type { RunnerClient } from "../runner/client";
import { aggregateSiteMonth } from "./aggregate";
import { cloudflareForReport } from "./cloudflare";
import { buildReportPdf, reportPdfFilename } from "./pdf";

export class ReportRangeError extends Error {}

const RANGE_MAX_MS = 366 * 24 * 60 * 60_000;

function reportWindow(
  input: GenerateReportRequest,
  now: Date,
): { start: Date; end: Date } | { error: string } {
  if (input.periodStart && input.periodEnd) {
    const start = new Date(input.periodStart);
    const end = new Date(input.periodEnd);
    if (!(end.getTime() > start.getTime())) {
      return { error: "The end date is before the start date." };
    }
    if (end.getTime() - start.getTime() > RANGE_MAX_MS) {
      return { error: "Pick a range of 366 days or less." };
    }
    if (start.getTime() > now.getTime()) return { error: "The start date is in the future." };
    return { start, end };
  }
  if (input.periodStart) return monthWindowUtc(new Date(input.periodStart));
  return previousMonthWindowUtc(now);
}

export interface ReportDeps {
  db: Db;
  now: () => Date;
  notifier?: SecurityNotifier;
  mailer?: Mailer | null;
  /** Lets reports include Cloudflare figures; without it that section is left out. */
  runner?: RunnerClient;
  /** Absolute hub URL for the "Open the report" button in the email. */
  publicUrl?: string;
}

function toView(row: {
  id: string;
  siteId: string;
  periodStart: Date;
  periodEnd: Date;
  status: string;
  summary: unknown;
  detail: string | null;
  generatedAt: Date;
  emailedAt: Date | null;
  emailedTo: string[];
  site?: { name: string; url: string } | null;
}): SiteReportView {
  const parsed = ReportSummary.safeParse(row.summary);
  const siteName = parsed.success ? parsed.data.siteName : (row.site?.name ?? "Site");
  const siteUrl = parsed.success ? parsed.data.siteUrl : (row.site?.url ?? "");
  return {
    id: row.id,
    siteId: row.siteId,
    siteName,
    siteUrl,
    periodStart: row.periodStart.toISOString(),
    periodEnd: row.periodEnd.toISOString(),
    label: parsed.success ? parsed.data.label : reportRangeLabel(row.periodStart, row.periodEnd),
    status: row.status === "FAILED" ? "FAILED" : "READY",
    summary: parsed.success ? parsed.data : null,
    detail: row.detail,
    generatedAt: row.generatedAt.toISOString(),
    emailedAt: row.emailedAt?.toISOString() ?? null,
    emailedTo: row.emailedTo,
  };
}

export async function listSites(
  db: Db,
  user?: SessionInfo["user"],
  scheduledAt?: Date,
): Promise<ReportSiteRow[]> {
  const sites = await db.site.findMany({
    where: user
      ? activeSiteWhereForUser(user)
      : // The monthly run skips suspended and unpaid companies (A225).
        { archived: false, ...(scheduledAt ? { org: scheduledOrgWhere(scheduledAt) } : {}) },
    select: { id: true, name: true, url: true, tags: true },
    orderBy: { name: "asc" },
  });
  const ids = sites.map((s) => s.id);
  const lastReports = await db.siteReport.findMany({
    where: { siteId: { in: ids }, status: "READY" },
    orderBy: { periodStart: "desc" },
    include: { site: { select: { name: true, url: true } } },
  });
  const lastBySite = new Map<string, (typeof lastReports)[0]>();
  for (const r of lastReports) {
    if (!lastBySite.has(r.siteId)) lastBySite.set(r.siteId, r);
  }
  return sites.map((s) => {
    const last = lastBySite.get(s.id);
    return {
      siteId: s.id,
      siteName: s.name,
      siteUrl: s.url,
      tags: s.tags.slice(0, 20),
      lastReport: last ? toView(last) : null,
    };
  });
}

export async function reportsOverview(
  deps: ReportDeps,
  user: SessionInfo["user"],
): Promise<ReportsOverview> {
  const prev = previousMonthWindowUtc(deps.now());
  const current = monthWindowUtc(deps.now());
  const siteScope = activeSiteWhereForUser(user);
  const [sites, recent] = await Promise.all([
    listSites(deps.db, user),
    deps.db.siteReport.findMany({
      where: { site: siteScope },
      orderBy: { generatedAt: "desc" },
      take: 50,
      include: { site: { select: { name: true, url: true } } },
    }),
  ]);
  return {
    sites,
    recent: recent.map(toView),
    previousMonth: {
      start: prev.start.toISOString(),
      end: prev.end.toISOString(),
      label: monthLabelUtc(prev.start),
    },
    currentMonth: {
      start: current.start.toISOString(),
      end: current.end.toISOString(),
      label: monthLabelUtc(current.start),
    },
  };
}

export async function generateReport(
  deps: ReportDeps,
  input: GenerateReportRequest,
  actor: { userId: string | null; ip?: string | null },
): Promise<SiteReportView> {
  const window = reportWindow(input, deps.now());
  if ("error" in window) {
    throw new ReportRangeError(window.error);
  }

  const summary = await aggregateSiteMonth(
    deps.db,
    input.siteId,
    window.start,
    window.end,
    deps.now(),
  );
  if (summary && deps.runner) {
    const cloudflare = await cloudflareForReport(
      { db: deps.db, now: deps.now, runner: deps.runner },
      input.siteId,
      new Date(summary.periodStart),
      new Date(summary.periodEnd),
    );
    if (cloudflare) summary.cloudflare = cloudflare;
  }

  if (!summary) {
    const failed = await deps.db.siteReport.upsert({
      where: {
        siteId_periodStart_periodEnd: {
          siteId: input.siteId,
          periodStart: window.start,
          periodEnd: window.end,
        },
      },
      create: {
        siteId: input.siteId,
        periodStart: window.start,
        periodEnd: window.end,
        status: "FAILED",
        detail: "Site not found or archived",
        generatedAt: deps.now(),
        generatedById: actor.userId,
      },
      update: {
        status: "FAILED",
        detail: "Site not found or archived",
        summary: Prisma.DbNull,
        generatedAt: deps.now(),
        generatedById: actor.userId,
      },
      include: { site: { select: { name: true, url: true } } },
    });
    await audit(
      deps.db,
      {
        userId: actor.userId,
        action: "report.generate",
        result: "failure",
        ip: actor.ip ?? null,
        siteIds: [input.siteId],
        meta: { periodStart: window.start.toISOString() },
      },
      deps.now(),
    );
    return toView(failed);
  }

  const row = await deps.db.siteReport.upsert({
    where: {
      siteId_periodStart_periodEnd: {
        siteId: input.siteId,
        periodStart: window.start,
        periodEnd: window.end,
      },
    },
    create: {
      siteId: input.siteId,
      periodStart: window.start,
      periodEnd: window.end,
      status: "READY",
      summary,
      detail: null,
      generatedAt: deps.now(),
      generatedById: actor.userId,
      emailedAt: null,
      emailedTo: [],
    },
    update: {
      periodEnd: window.end,
      status: "READY",
      summary,
      detail: null,
      generatedAt: deps.now(),
      generatedById: actor.userId,
    },
    include: { site: { select: { name: true, url: true } } },
  });

  await audit(
    deps.db,
    {
      userId: actor.userId,
      action: "report.generate",
      result: "success",
      ip: actor.ip ?? null,
      siteIds: [input.siteId],
      meta: {
        reportId: row.id,
        periodStart: window.start.toISOString(),
        issues: summary.glance.raised,
      },
    },
    deps.now(),
  );

  if (deps.notifier?.notify) {
    await deps.notifier.notify({
      kind: "report.ready",
      title: `Monthly report ready: ${summary.siteName} (${summary.label})`,
      body: `${summary.glance.raised} issue(s) · ${summary.glance.open} open · median fix ${summary.glance.medianFixLabel ?? "n/a"}`,
      severity: "info",
      siteIds: [input.siteId],
      meta: { reportId: row.id, siteId: input.siteId },
    });
  }

  return toView(row);
}

export async function getReport(
  deps: ReportDeps,
  id: string,
  user: SessionInfo["user"],
): Promise<SiteReportView | null> {
  const row = await deps.db.siteReport.findUnique({
    where: { id },
    include: {
      site: { select: { name: true, url: true, tags: true, archived: true, orgId: true } },
    },
  });
  if (!row || !canAccessSite(user, row.site)) return null;
  return toView(row);
}

export async function reportPdfBuffer(
  deps: ReportDeps,
  id: string,
  user: SessionInfo["user"],
): Promise<{ filename: string; buffer: Buffer } | null> {
  const row = await deps.db.siteReport.findUnique({
    where: { id },
    include: { site: { select: { tags: true, archived: true, orgId: true } } },
  });
  if (!row || row.status !== "READY" || !canAccessSite(user, row.site)) return null;
  const summary = ReportSummary.safeParse(row.summary);
  if (!summary.success) return null;
  const buffer = await buildReportPdf(summary.data, {
    generatedAt: row.generatedAt.toISOString(),
  });
  const filename = reportPdfFilename(
    summary.data.siteName,
    summary.data.siteId,
    reportRangeLabel(row.periodStart, row.periodEnd),
  );
  return { filename, buffer };
}

export interface ReportRecipients {
  to: string[];
  cc?: string[];
  bcc?: string[];
}

function reportEmailContent(
  row: { id: string; summary: unknown },
  siteName: string,
  label: string,
  publicUrl: string,
): EmailContent {
  const parsed = ReportSummary.safeParse(row.summary);
  const summary = parsed.success ? parsed.data : null;
  const tone: EmailContent["tone"] = !summary
    ? "info"
    : summary.severity.critical > 0
      ? "critical"
      : summary.glance.open > 0 || summary.severity.warning > 0
        ? "warning"
        : "success";
  const toneLabel =
    tone === "critical"
      ? "Needs attention"
      : tone === "warning"
        ? "Some open items"
        : tone === "success"
          ? "All clear"
          : undefined;
  return {
    preheader: `${siteName}: monthly report for ${label}, PDF attached.`,
    eyebrow: "Monthly report",
    title: siteName,
    tone,
    ...(toneLabel ? { toneLabel } : {}),
    paragraphs: [
      `Here is the UlixOps report for ${siteName} covering ${label}. The full PDF is attached to this email.`,
    ],
    ...(summary
      ? {
          stats: [
            { label: "Issues raised", value: String(summary.glance.raised) },
            { label: "Fixed", value: String(summary.glance.fixed) },
            { label: "Still open", value: String(summary.glance.open) },
            { label: "Median fix time", value: summary.glance.medianFixLabel ?? "n/a" },
          ],
        }
      : {}),
    facts: [
      { label: "Site", value: siteName },
      { label: "Period", value: label },
    ],
    button: {
      label: "Open the report in UlixOps",
      url: `${publicUrl.replace(/\/$/, "")}/reports/${row.id}`,
    },
    footnote: "You received this report because someone at Ulix Digital sent it to you.",
  };
}

/**
 * `user`: the signed-in caller (report must be in their scope); omitted for the scheduler.
 * `actor.includeAdmins`: also email the company's Admins. Only the monthly scheduler sets it;
 * a person pressing "Email report" sends to the addresses they entered and nobody else.
 */
export async function emailReport(
  deps: ReportDeps,
  id: string,
  recipients: ReportRecipients,
  actor: { userId: string | null; ip?: string | null; includeAdmins?: boolean },
  user?: SessionInfo["user"],
): Promise<{ ok: true; to: string[]; cc: string[]; bcc: string[] } | { ok: false; error: string }> {
  if (!deps.mailer || !(await channelReady(deps.mailer)))
    return { ok: false, error: "smtp_not_configured" };
  const row = await deps.db.siteReport.findUnique({
    where: { id },
    include: { site: { select: { name: true, orgId: true } } },
  });
  if (!row) return { ok: false, error: "not_ready" };
  // Email is Admin-only; use a staff-shaped user of the site's company so tag scope does not
  // apply but company scope does (A199).
  const pdf = await reportPdfBuffer(
    deps,
    id,
    user ?? {
      id: actor.userId ?? "system",
      email: "",
      name: null,
      blockedPermissions: [],
      avatarVersion: 0,
      role: "ADMIN",
      viewTag: null,
      orgId: row.site.orgId,
    },
  );
  if (!pdf) return { ok: false, error: "not_ready" };
  // "To Admins" means the Admins of the company that owns the site, never another company's.
  const adminEmails: string[] = [];
  if (actor.includeAdmins) {
    const adminIds = await adminUserIds(deps.db, row.site.orgId);
    const admins = await deps.db.user.findMany({
      where: { id: { in: adminIds }, active: true, orgId: row.site.orgId },
      select: { email: true },
    });
    adminEmails.push(...admins.map((a) => a.email));
  }
  // One address appears once, in the most visible place it was given (To, then CC, then BCC).
  const seen = new Set<string>();
  const unique = (list: string[]) =>
    list.filter((a) => {
      const k = a.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  const to = unique([...adminEmails, ...recipients.to]);
  const cc = unique(recipients.cc ?? []);
  const bcc = unique(recipients.bcc ?? []);
  if (to.length === 0 || to.length + cc.length + bcc.length > 50)
    return { ok: false, error: "no_recipients" };

  const label = reportRangeLabel(row.periodStart, row.periodEnd);
  const siteName = row.site.name;
  const mail = renderEmail(
    reportEmailContent(row, siteName, label, deps.publicUrl ?? "http://localhost:3000"),
  );
  try {
    await deps.mailer.send({
      to,
      ...(cc.length ? { cc } : {}),
      ...(bcc.length ? { bcc } : {}),
      subject: `UlixOps monthly report — ${siteName} — ${label}`,
      text: mail.text,
      html: mail.html,
      attachments: [
        { filename: pdf.filename, content: pdf.buffer, contentType: "application/pdf" },
        emailLogoAttachment(),
      ],
    });
  } catch {
    await audit(
      deps.db,
      {
        userId: actor.userId,
        action: "report.email",
        result: "failure",
        ip: actor.ip ?? null,
        siteIds: [row.siteId],
        meta: { reportId: id },
      },
      deps.now(),
    );
    return { ok: false, error: "send_failed" };
  }

  await deps.db.siteReport.update({
    where: { id },
    data: { emailedAt: deps.now(), emailedTo: [...to, ...cc, ...bcc].slice(0, 20) },
  });
  await audit(
    deps.db,
    {
      userId: actor.userId,
      action: "report.email",
      result: "success",
      ip: actor.ip ?? null,
      siteIds: [row.siteId],
      meta: {
        reportId: id,
        toCount: to.length,
        ccCount: cc.length,
        bccCount: bcc.length,
      },
    },
    deps.now(),
  );
  return { ok: true, to, cc, bcc };
}

/** On the 1st of each month (UTC), generate previous-month reports for every active site. */
export async function runScheduledMonthlyReports(deps: ReportDeps): Promise<number> {
  const now = deps.now();
  if (now.getUTCDate() !== 1) return 0;
  const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const already = await deps.db.siteReport.count({
    where: { generatedById: null, generatedAt: { gte: startOfDay } },
  });
  if (already > 0) return 0;

  const sites = await listSites(deps.db, undefined, now);
  const period = previousMonthWindowUtc(now);
  let n = 0;
  for (const s of sites) {
    const view = await generateReport(deps, { siteId: s.siteId }, { userId: null });
    n++;
    if (view.status === "READY" && deps.mailer && (await channelReady(deps.mailer))) {
      const latest = await deps.db.siteReport.findUnique({
        where: {
          siteId_periodStart_periodEnd: {
            siteId: s.siteId,
            periodStart: period.start,
            periodEnd: period.end,
          },
        },
      });
      if (latest)
        await emailReport(deps, latest.id, { to: [] }, { userId: null, includeAdmins: true });
    }
  }
  return n;
}
