// Cloudflare figures for a site report (A220): the zone that holds the site's domain, read
// through the runner (cached) and cut to the report period. Any failure leaves the section out.
import { assessPosture, cacheRatio, type ReportCloudflare } from "@ulixops/shared";
import type { Db } from "../db";
import { zoneForSite, zoneInsights } from "../dns/service";
import type { RunnerClient } from "../runner/client";

const DAY_MS = 86_400_000;

export async function cloudflareForReport(
  deps: { db: Db; now: () => Date; runner: RunnerClient },
  siteId: string,
  periodStart: Date,
  periodEnd: Date,
): Promise<ReportCloudflare | null> {
  try {
    // The Cloudflare token and its zones are Ulix Digital's: a company's report never carries
    // another party's traffic or security figures, whatever domain its site URL names (A225).
    const owner = await deps.db.site.findUnique({
      where: { id: siteId },
      select: { org: { select: { isPlatform: true } } },
    });
    if (!owner?.org.isPlatform) return null;
    const { zone } = await zoneForSite(deps.db, siteId);
    if (!zone) return null;
    const res = await zoneInsights(deps, zone.id, false);
    if (!res.ok) return null;
    const { metrics, settings } = res.view.insights;
    if (!metrics.ok) return null;
    const startDay = periodStart.toISOString().slice(0, 10);
    const endDay = new Date(periodEnd.getTime() - 1).toISOString().slice(0, 10);
    const days = metrics.data.days.filter((d) => d.date >= startDay && d.date <= endDay);
    if (days.length === 0) return null;
    const findings = settings.ok ? assessPosture(settings.data) : [];
    const attention = findings.filter((f) => f.level === "warn" || f.level === "bad");
    return {
      zoneName: zone.name,
      plan: zone.plan,
      daysCovered: days.length,
      daysInPeriod: Math.max(1, Math.round((periodEnd.getTime() - periodStart.getTime()) / DAY_MS)),
      requests: days.reduce((a, d) => a + d.requests, 0),
      bytes: days.reduce((a, d) => a + d.bytes, 0),
      cacheRatio: cacheRatio(days),
      threats: days.reduce((a, d) => a + d.threats, 0),
      uniques: days.reduce((a, d) => a + d.uniques, 0),
      days: days.map((d) => ({
        date: d.date,
        requests: d.requests,
        cachedRequests: d.cachedRequests,
        bytes: d.bytes,
        threats: d.threats,
        uniques: d.uniques,
      })),
      posture: settings.ok
        ? {
            total: findings.length,
            good: findings.filter((f) => f.level === "good").length,
            attention: attention.length,
            issues: attention.slice(0, 8).map((f) => `${f.label}: ${f.value}`.slice(0, 200)),
          }
        : null,
    };
  } catch {
    return null;
  }
}
