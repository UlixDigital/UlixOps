import { validateHeaderValue } from "node:http";
import { ReportSummary } from "@ulixops/shared";
import { describe, expect, it } from "vitest";
import { buildReportPdf, reportPdfFilename } from "./pdf";

const sample = ReportSummary.parse({
  siteId: "abc123",
  siteName: "Example",
  siteUrl: "https://example.com",
  periodStart: "2026-10-01T00:00:00.000Z",
  periodEnd: "2026-11-01T00:00:00.000Z",
  label: "October 2026",
  glance: {
    raised: 2,
    open: 1,
    fixed: 1,
    cleared: 0,
    medianFixMs: 18 * 60_000,
    medianFixLabel: "18m",
  },
  severity: { critical: 1, warning: 1, info: 0 },
  issues: [
    {
      alertId: "alert1",
      title: "Site down",
      severity: "critical",
      action: "Fixed it at the host (WP Engine, PHP, cache, server)",
      raisedAt: "2026-10-12T14:02:00.000Z",
      fixedAt: "2026-10-12T14:20:00.000Z",
      durationMs: 18 * 60_000,
      durationLabel: "18m",
      status: "fixed",
    },
  ],
  ops: {
    malwareScans: 4,
    malwareInfected: 0,
    vulnsOpen: 0,
    vulnsNew: 0,
    vulnsResolved: 1,
    integrityChanged: 0,
    phpFatals: 0,
    visualChanged: 0,
    visualFailed: 0,
    uptimePercent: 99.5,
    incidents: 1,
    downtimeMinutes: 18,
    sslExpiresAt: null,
    domainExpiresAt: null,
  },
});

const withCharts = ReportSummary.parse({
  ...sample,
  ops: {
    ...sample.ops,
    uptimeDaily: Array.from({ length: 30 }, (_, i) => ({
      date: `2026-10-${String(i + 1).padStart(2, "0")}`,
      percent: i === 11 ? 97.1 : 100,
    })),
  },
  cloudflare: {
    zoneName: "example.com",
    plan: "Free plan",
    daysCovered: 30,
    daysInPeriod: 31,
    requests: 300_000,
    bytes: 4e9,
    cacheRatio: 0.4,
    threats: 120,
    uniques: 9000,
    days: Array.from({ length: 30 }, (_, i) => ({
      date: `2026-10-${String(i + 1).padStart(2, "0")}`,
      requests: 8000 + i * 300,
      cachedRequests: 3000,
      bytes: 1e8,
      threats: i % 5,
      uniques: 300,
    })),
    posture: {
      total: 11,
      good: 9,
      attention: 2,
      issues: ["SSL/TLS mode: Full", "Minimum TLS version: 1.0"],
    },
  },
});

describe("buildReportPdf", () => {
  it("draws the charts and the Cloudflare section without failing", async () => {
    const buf = await buildReportPdf(withCharts, { generatedAt: "2026-11-01T10:05:00.000Z" });
    expect(buf.subarray(0, 5).toString("utf8")).toBe("%PDF-");
    expect(buf.length).toBeGreaterThan(sample.cloudflare ? 500 : 0);
  });

  it("returns a PDF buffer with the %PDF header", async () => {
    const buf = await buildReportPdf(sample, {
      generatedAt: "2026-11-01T10:05:00.000Z",
    });
    expect(buf.length).toBeGreaterThan(500);
    expect(buf.subarray(0, 5).toString("utf8")).toBe("%PDF-");
  });
});

describe("reportPdfFilename", () => {
  it("keeps a partial-month range header-safe (no en dash)", () => {
    const name = reportPdfFilename("Cicp", "abc123", "1 Dec 2026 – 2 Dec 2026");
    expect(name).toBe("ulixops-cicp-1-dec-2026-2-dec-2026.pdf");
    expect(name).toMatch(/^[a-z0-9.-]+$/);
    const header = `attachment; filename="${name}"`;
    expect(() => validateHeaderValue("Content-Disposition", header)).not.toThrow();
    // What the old filename did: Node rejects the en dash, the route threw, the web showed 404.
    expect(() =>
      validateHeaderValue("Content-Disposition", 'filename="1-dec-2026-–-2-dec-2026.pdf"'),
    ).toThrow(TypeError);
  });

  it("names a full month and falls back to the site id", () => {
    expect(reportPdfFilename("Ünïcode Ltd!", "abc123", "November 2026")).toBe(
      "ulixops-n-code-ltd-november-2026.pdf",
    );
    expect(reportPdfFilename("ÄÖÜ", "abc123", "November 2026")).toBe(
      "ulixops-abc123-november-2026.pdf",
    );
  });
});
