import { describe, expect, it } from "vitest";
import { reportStory, spokenDay, spokenMinutes } from "./report-story";
import type { ReportSummary } from "./reports";

const base = (
  over: Partial<ReportSummary["ops"]> = {},
  glance: Partial<ReportSummary["glance"]> = {},
) =>
  ({
    siteId: "s1",
    siteName: "Acme",
    siteUrl: "https://acme.test",
    periodStart: "2027-01-01T00:00:00.000Z",
    periodEnd: "2027-02-01T00:00:00.000Z",
    label: "January 2027",
    glance: {
      raised: 0,
      open: 0,
      fixed: 0,
      cleared: 0,
      medianFixMs: null,
      medianFixLabel: null,
      ...glance,
    },
    severity: { critical: 0, warning: 0, info: 0 },
    issues: [],
    ops: {
      malwareScans: 4,
      malwareInfected: 0,
      vulnsOpen: 0,
      vulnsNew: 0,
      vulnsResolved: 0,
      integrityChanged: 0,
      phpFatals: 0,
      visualChanged: 0,
      visualFailed: 0,
      uptimePercent: 100,
      incidents: 0,
      downtimeMinutes: 0,
      sslExpiresAt: "2027-09-01T00:00:00.000Z",
      domainExpiresAt: "2028-01-01T00:00:00.000Z",
      phpVersion: "8.3",
      phpSupport: "supported",
      updatesAvailable: 0,
      ...over,
    },
  }) as ReportSummary;

const NOW = new Date("2027-02-02T00:00:00.000Z");

describe("spoken helpers", () => {
  it("says durations the way a person would", () => {
    expect(spokenMinutes(1)).toBe("1 minute");
    expect(spokenMinutes(45)).toBe("45 minutes");
    expect(spokenMinutes(125)).toBe("2 hours 5 minutes");
    expect(spokenMinutes(180)).toBe("3 hours");
    expect(spokenMinutes(1500)).toBe("1 day 1 hour");
  });
  it("writes dates in UTC", () => {
    expect(spokenDay("2027-03-12T23:30:00.000Z")).toBe("12 Mar 2027");
  });
});

describe("reportStory", () => {
  it("calls a clean period healthy and lists good news only", () => {
    const story = reportStory(base(), NOW);
    expect(story.tone).toBe("good");
    expect(story.headline).toBe("A healthy period");
    expect(story.points.every((p) => p.tone === "good")).toBe(true);
    expect(story.points.find((p) => p.key === "uptime")?.text).toContain("100% of the time");
  });

  it("puts the worst news first and explains it without jargon", () => {
    const story = reportStory(
      base({
        malwareInfected: 1,
        vulnsOpen: 2,
        uptimePercent: 97.5,
        incidents: 2,
        downtimeMinutes: 125,
        updatesAvailable: 3,
        phpSupport: "eol",
        phpVersion: "7.4",
      }),
      NOW,
    );
    expect(story.tone).toBe("bad");
    expect(story.points[0]?.tone).toBe("bad");
    const uptime = story.points.find((p) => p.key === "uptime");
    expect(uptime?.text).toContain("2 times");
    expect(uptime?.text).toContain("2 hours 5 minutes");
    expect(story.points.find((p) => p.key === "php")?.text).toContain("no longer support");
    expect(story.points.find((p) => p.key === "updates")?.text).toBe(
      "3 updates are waiting to be installed.",
    );
    expect(story.lead).toContain("need a look");
  });

  it("warns before a certificate runs out and after it has", () => {
    const soon = reportStory(base({ sslExpiresAt: "2027-02-20T00:00:00.000Z" }), NOW);
    expect(soon.points.find((p) => p.key === "ssl")).toMatchObject({ tone: "attention" });
    expect(soon.points.find((p) => p.key === "ssl")?.text).toContain("Renew it soon");
    const gone = reportStory(base({ sslExpiresAt: "2027-01-20T00:00:00.000Z" }), NOW);
    expect(gone.points.find((p) => p.key === "ssl")).toMatchObject({ tone: "bad" });
  });

  it("says how fast issues were fixed", () => {
    const story = reportStory(
      base({}, { raised: 3, fixed: 2, cleared: 0, open: 1, medianFixLabel: "2h 28m" }),
      NOW,
    );
    expect(story.points.find((p) => p.key === "fixes")?.text).toBe(
      "3 issues came up. 2 were fixed or cleared by system, typically within 2h 28m; 1 is still open.",
    );
  });

  it("doesn't pretend when there is nothing to measure", () => {
    const story = reportStory(base({ uptimePercent: null, malwareScans: 0 }), NOW);
    expect(story.tone).toBe("attention");
    expect(story.points.find((p) => p.key === "malware")?.text).toBe(
      "No malware scan ran in this period.",
    );
  });
});
