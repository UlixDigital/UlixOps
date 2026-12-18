import { describe, expect, it } from "vitest";
import { buildTicketText } from "./jira-text";

const db = {
  site: {
    findMany: async () => [{ name: "Berger Briggs", url: "https://bergerbriggs.com/" }],
  },
} as never;

describe("buildTicketText (A229)", () => {
  it("names the website, explains the problem and links back", async () => {
    const t = await buildTicketText(
      db,
      {
        id: "abc123",
        kind: "uptime.down",
        title: "Site down: bergerbriggs1",
        body: "https://bergerbriggs.com/ failed 2 checks in a row: HTTP 504.",
        severity: "critical",
        siteIds: ["s1"],
      },
      "https://hub.example/",
    );
    expect(t.summary).toBe("[UlixOps] Site down: bergerbriggs1 (Berger Briggs)");
    expect(t.description).toContain("Website: Berger Briggs - https://bergerbriggs.com/");
    expect(t.description).toContain("What happened:");
    expect(t.description).toContain("HTTP 504");
    expect(t.description).toContain("What this means:");
    expect(t.description).toContain("Why it matters:");
    expect(t.description).toContain("What to do first:");
    expect(t.description).toContain("Open in UlixOps: https://hub.example/follow-up/abc123");
  });

  it("still works for a kind without a written explanation and with no site", async () => {
    const t = await buildTicketText(
      { site: { findMany: async () => [] } } as never,
      {
        id: "x1",
        kind: "report.ready",
        title: "Report ready",
        body: "It is ready.",
        severity: "info",
        siteIds: [],
      },
      "https://hub.example",
    );
    expect(t.description).toContain("Website: (not tied to one website)");
    expect(t.description).not.toContain("What this means:");
  });
});
