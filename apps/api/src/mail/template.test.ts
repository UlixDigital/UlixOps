import { describe, expect, it } from "vitest";
import { emailLogoAttachment, escapeHtml, renderEmail } from "./template";

describe("renderEmail", () => {
  it("escapes everything that came from outside", () => {
    const { html } = renderEmail({
      title: `<script>alert(1)</script>`,
      paragraphs: [`a "quote" & <b>bold</b>`],
      facts: [{ label: "<i>x</i>", value: `"y"` }],
    });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>bold</b>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&amp;");
  });

  it("only links http(s) addresses", () => {
    const bad = renderEmail({
      title: "t",
      paragraphs: [],
      button: { label: "Go", url: "javascript:alert(1)" },
    });
    expect(bad.html).not.toContain("javascript:");
    expect(bad.text).not.toContain("javascript:");
    const good = renderEmail({
      title: "t",
      paragraphs: [],
      button: { label: "Go", url: "https://ulixops.example.test/reports/1" },
    });
    expect(good.html).toContain('href="https://ulixops.example.test/reports/1"');
    expect(good.text).toContain("Go: https://ulixops.example.test/reports/1");
  });

  it("carries the mark inline and loads nothing remote", () => {
    const { html } = renderEmail({ title: "t", paragraphs: ["p"] });
    expect(html).toContain("cid:ulixops-mark");
    expect(html).not.toMatch(/src="https?:/);
    const logo = emailLogoAttachment();
    expect(logo.cid).toBe("ulixops-mark");
    expect(logo.content.subarray(1, 4).toString()).toBe("PNG");
  });

  it("gives a plain-text version with the same facts", () => {
    const { text } = renderEmail({
      eyebrow: "Monthly report",
      title: "Cicp",
      paragraphs: ["Hello"],
      stats: [{ label: "Fixed", value: "3" }],
      facts: [{ label: "Period", value: "9 Dec 2026" }],
    });
    expect(text).toContain("MONTHLY REPORT");
    expect(text).toContain("Fixed: 3");
    expect(text).toContain("Period: 9 Dec 2026");
  });

  it("escapeHtml handles quotes", () => {
    expect(escapeHtml(`"'<>&`)).toBe("&quot;&#39;&lt;&gt;&amp;");
  });
});
