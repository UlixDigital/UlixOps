import { describe, expect, it } from "vitest";
import {
  buildVisualPages,
  classifyVisualPage,
  DEFAULT_VISUAL_SITE_CONFIG,
  matchesVisualPattern,
  normalizeVisualCandidate,
  planVisualPages,
  summariseVisualRun,
  visualDiffPercent,
  visualPageSlug,
  VisualCheckSettings,
  VisualSidecarCaptureRequest,
  VisualSelector,
  VisualSiteConfig,
  type VisualDeviceMeasure,
} from "./visual";
import { compareFingerprints, type VisualFingerprint } from "./visual-structure";

describe("visualPageSlug", () => {
  it("maps the homepage to home", () => {
    expect(visualPageSlug("/")).toBe("home");
    expect(visualPageSlug("")).toBe("home");
  });

  it("strips slashes and sanitises", () => {
    expect(visualPageSlug("/shop/")).toBe("shop");
    expect(visualPageSlug("/about us/team")).toBe("about-us-team");
  });
});

describe("visualDiffPercent", () => {
  it("returns 0 when nothing changed", () => {
    expect(visualDiffPercent(0, 100, 100)).toBe(0);
  });

  it("rounds to two decimals", () => {
    expect(visualDiffPercent(1, 100, 100)).toBe(0.01);
    expect(visualDiffPercent(150, 100, 100)).toBe(1.5);
  });

  it("caps at 100", () => {
    expect(visualDiffPercent(20_000, 100, 100)).toBe(100);
  });
});

describe("buildVisualPages", () => {
  it("uses the homepage and extra paths, never wp-admin", () => {
    const pages = buildVisualPages("https://example.com", "example.com", {
      extraPaths: ["/shop/", "/wp-admin/"],
      thresholdMs: 5000,
      checkErrorLog: true,
      checkWpAdmin: true,
    });
    expect(pages.map((p) => p.path)).toEqual(["/", "/shop/"]);
    expect(pages[0]?.role).toBe("home");
    expect(pages[1]?.role).toBe("extra");
  });

  it("keeps the homepage and every health path as seeds", () => {
    const extras = Array.from({ length: 20 }, (_, i) => `/p${i}/`);
    const pages = buildVisualPages("https://example.com", "example.com", {
      extraPaths: extras,
      thresholdMs: 5000,
      checkErrorLog: false,
      checkWpAdmin: false,
    });
    expect(pages.length).toBe(21);
  });
});

describe("schemas", () => {
  it("parses default settings", () => {
    const s = VisualCheckSettings.parse({});
    expect(s.enabled).toBe(true);
    expect(s.maxDiffPercent).toBe(1);
    expect(s.viewportWidth).toBe(1280);
    expect(s.discover).toBe(true);
    expect(s.maxPages).toBe(25);
  });

  it("rejects a pattern that could smuggle a query or scheme", () => {
    expect(
      VisualSiteConfig.safeParse({ ...DEFAULT_VISUAL_SITE_CONFIG, exclude: ["/a?b=1"] }).success,
    ).toBe(false);
    expect(
      VisualSiteConfig.safeParse({ ...DEFAULT_VISUAL_SITE_CONFIG, include: ["/blog/*"] }).success,
    ).toBe(true);
  });

  it("parses a sidecar capture request", () => {
    const req = VisualSidecarCaptureRequest.parse({
      kind: "capture",
      id: "abc123",
      mode: "once",
      pages: [{ path: "/", url: "https://example.com/", role: "home" }],
      viewportWidth: 1280,
      viewportHeight: 720,
      mobileWidth: 390,
      mobileHeight: 844,
      maxDiffPercent: 1,
      pixelThreshold: 0.1,
      storeDir: "/data/visual/abc123",
      baselineDir: "/data/visual/_baseline/env1",
      seedBaseline: true,
    });
    expect(req.mode).toBe("once");
  });
});

describe("visualPageSlug", () => {
  it("keeps long paths apart with a hash", () => {
    const a = visualPageSlug(`/${"a".repeat(90)}/one/`);
    const b = visualPageSlug(`/${"a".repeat(90)}/two/`);
    expect(a).not.toBe(b);
    expect(a.length).toBeLessThanOrEqual(80);
    expect(a).toMatch(/^[A-Za-z0-9._-]+$/);
  });
});

describe("normalizeVisualCandidate", () => {
  const origin = "https://example.com";
  it("accepts same-site pages and treats www as the same host", () => {
    expect(normalizeVisualCandidate("https://www.example.com/about", origin)).toBe("/about/");
    expect(normalizeVisualCandidate("/contact/#form", origin)).toBe("/contact/");
    expect(normalizeVisualCandidate("https://example.com", origin)).toBe("/");
  });
  it("drops other sites, queries, files and odd schemes", () => {
    expect(normalizeVisualCandidate("https://other.com/x", origin)).toBeNull();
    expect(normalizeVisualCandidate("/shop/?add-to-cart=3", origin)).toBeNull();
    expect(normalizeVisualCandidate("/files/menu.pdf", origin)).toBeNull();
    expect(normalizeVisualCandidate("mailto:a@example.com", origin)).toBeNull();
    expect(normalizeVisualCandidate("javascript:alert(1)", origin)).toBeNull();
  });
});

describe("planVisualPages", () => {
  const base = {
    origin: "https://example.com",
    seeds: ["/"],
    sitemapUrls: [] as string[],
    linkUrls: [] as string[],
    maxPages: 25,
    include: [] as string[],
    exclude: [] as string[],
  };

  it("puts seeds first, then shallow sitemap pages before deep ones", () => {
    const plan = planVisualPages({
      ...base,
      sitemapUrls: [
        "https://example.com/blog/2020/01/old-post/",
        "https://example.com/about/",
        "https://example.com/blog/",
      ],
      linkUrls: ["https://example.com/contact/"],
    });
    expect(plan.paths).toEqual(["/", "/about/", "/blog/", "/contact/", "/blog/2020/01/old-post/"]);
  });

  it("caps the list and says it was cut", () => {
    const plan = planVisualPages({
      ...base,
      maxPages: 3,
      sitemapUrls: ["/a/", "/b/", "/c/", "/d/"].map((p) => `https://example.com${p}`),
    });
    expect(plan.paths).toHaveLength(3);
    expect(plan.found).toBe(5);
    expect(plan.truncated).toBe(true);
  });

  it("never checks wp-admin, login, feeds or the REST API", () => {
    const plan = planVisualPages({
      ...base,
      sitemapUrls: [
        "https://example.com/wp-admin/",
        "https://example.com/wp-login.php",
        "https://example.com/feed/",
        "https://example.com/wp-json/wp/v2/posts",
        "https://example.com/ok/",
      ],
    });
    expect(plan.paths).toEqual(["/", "/ok/"]);
  });

  it("applies exclude and include patterns", () => {
    const urls = ["/shop/", "/shop/hat/", "/about/", "/blog/post-1/"].map(
      (p) => `https://example.com${p}`,
    );
    expect(planVisualPages({ ...base, sitemapUrls: urls, exclude: ["/shop/*"] }).paths).toEqual([
      "/",
      "/about/",
      "/blog/post-1/",
    ]);
    expect(planVisualPages({ ...base, sitemapUrls: urls, include: ["/blog/*"] }).paths).toEqual([
      "/",
      "/blog/post-1/",
    ]);
  });

  it("keeps seeds even when an exclude pattern matches them", () => {
    const plan = planVisualPages({ ...base, seeds: ["/", "/shop/"], exclude: ["/shop*"] });
    expect(plan.paths).toEqual(["/", "/shop/"]);
  });
});

describe("matchesVisualPattern", () => {
  it("answers fast for patterns that make a regular expression backtrack (A225)", () => {
    const started = Date.now();
    expect(matchesVisualPattern(`/${"a".repeat(80)}`, ["/*a*a*a*a*a*a*a*b"])).toBe(false);
    expect(matchesVisualPattern(`/${"a".repeat(80)}b`, ["/*a*a*a*a*a*a*a*b"])).toBe(true);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it("matches whole paths, case-insensitively, with * as a wildcard", () => {
    expect(matchesVisualPattern("/Blog/post/", ["/blog/*"])).toBe(true);
    expect(matchesVisualPattern("/blog", ["/blog/*"])).toBe(true);
    expect(matchesVisualPattern("/blogger/", ["/blog/*"])).toBe(false);
    expect(matchesVisualPattern("/a.b/", ["/a.b"])).toBe(true);
    expect(matchesVisualPattern("/axb/", ["/a.b"])).toBe(false);
  });
});

// ---- Verdicts ----------------------------------------------------------------------------

function measure(over: Partial<VisualDeviceMeasure> = {}): VisualDeviceMeasure {
  return {
    device: "desktop",
    navError: null,
    status: 200,
    finalUrl: "https://example.com/",
    loadMs: 900,
    consoleErrors: [],
    failedRequests: [],
    brokenImages: 0,
    brokenImageSrcs: [],
    overflowPx: 0,
    pageHeight: 3000,
    shotHeight: 3000,
    capped: false,
    settled: true,
    fingerprint: null,
    textChars: 400,
    imageCount: 5,
    uniform: false,
    title: "Home",
    bodySnippet: "Welcome to our site",
    screenshotTaken: true,
    hadBaseline: true,
    baselineCreated: false,
    diffPercent: 0,
    beforeFile: null,
    afterFile: "home-after.png",
    diffFile: null,
    ...over,
  };
}

function page(
  desktop: Partial<VisualDeviceMeasure> = {},
  mobile: Partial<VisualDeviceMeasure> = {},
) {
  return {
    path: "/",
    slug: "home",
    role: "home" as const,
    url: "https://example.com/",
    desktop: measure(desktop),
    mobile: measure({ device: "mobile", afterFile: "home-after-mobile.png", ...mobile }),
  };
}

const opts = { origin: "https://example.com", maxDiffPercent: 1 };

describe("classifyVisualPage", () => {
  it("is ok when nothing is wrong", () => {
    const r = classifyVisualPage(page(), opts, "once");
    expect(r.verdict).toBe("ok");
    expect(r.problems).toEqual([]);
  });

  it("is broken for a 404 and says so in plain words", () => {
    const r = classifyVisualPage(page({ status: 404 }), opts, "once");
    expect(r.verdict).toBe("broken");
    expect(r.detail).toContain("HTTP 404");
    expect(r.detail).toContain("not found");
  });

  it("is broken when the page does not load at all", () => {
    const r = classifyVisualPage(
      page({ navError: "net::ERR_CONNECTION_REFUSED", status: null }),
      opts,
      "once",
    );
    expect(r.verdict).toBe("broken");
    expect(r.problems[0]?.kind).toBe("load_failed");
  });

  it("detects a blank page by flat colour or by no content", () => {
    expect(classifyVisualPage(page({ uniform: true, textChars: 3 }), opts, "once").verdict).toBe(
      "broken",
    );
    // a mostly white page that has real words is not blank
    expect(classifyVisualPage(page({ uniform: true, textChars: 120 }), opts, "once").verdict).toBe(
      "ok",
    );
    expect(
      classifyVisualPage(page({ textChars: 0, imageCount: 0 }), opts, "once").problems[0]?.kind,
    ).toBe("blank_page");
  });

  it("detects WordPress error pages served with HTTP 200", () => {
    const r = classifyVisualPage(
      page({ bodySnippet: "There has been a critical error on this website." }),
      opts,
      "once",
    );
    expect(r.verdict).toBe("broken");
    expect(r.problems[0]?.kind).toBe("error_page");
  });

  it("is broken when the site's own CSS or JS is missing, only a note for third parties", () => {
    const css = classifyVisualPage(
      page({
        failedRequests: [
          {
            url: "https://example.com/wp-content/themes/x/style.css",
            type: "stylesheet",
            status: 404,
            reason: "HTTP 404",
          },
        ],
      }),
      opts,
      "once",
    );
    expect(css.verdict).toBe("broken");
    expect(css.problems[0]?.kind).toBe("missing_style_script");
    const tracker = classifyVisualPage(
      page({
        failedRequests: [
          {
            url: "https://tracker.example.net/t.js",
            type: "script",
            status: null,
            reason: "net::ERR_BLOCKED",
          },
        ],
      }),
      opts,
      "once",
    );
    expect(tracker.verdict).toBe("ok");
    expect(tracker.problems[0]?.kind).toBe("third_party_failed");
    expect(tracker.problems[0]?.severity).toBe("note");
  });

  it("treats a CDN subdomain as part of the site", () => {
    const r = classifyVisualPage(
      page({
        failedRequests: [
          { url: "https://cdn.example.com/a.js", type: "script", status: 500, reason: "HTTP 500" },
        ],
      }),
      opts,
      "once",
    );
    expect(r.verdict).toBe("broken");
  });

  it("flags missing images and sideways scrolling on mobile", () => {
    const imgs = classifyVisualPage(
      page({ brokenImages: 2, brokenImageSrcs: ["https://example.com/a.jpg"] }),
      opts,
      "once",
    );
    expect(imgs.problems[0]?.kind).toBe("broken_images");
    const overflow = classifyVisualPage(page({}, { overflowPx: 120 }), opts, "once");
    expect(overflow.verdict).toBe("broken");
    expect(overflow.detail).toContain("On mobile");
    expect(overflow.detail).toContain("120px");
    // a few pixels of scrollbar slop is tolerated
    expect(classifyVisualPage(page({}, { overflowPx: 4 }), opts, "once").verdict).toBe("ok");
  });

  it("says when a very tall page was cut", () => {
    const r = classifyVisualPage(
      page({ pageHeight: 14000, shotHeight: 10000, capped: true }),
      opts,
      "once",
    );
    expect(r.verdict).toBe("ok");
    expect(r.problems[0]?.kind).toBe("screenshot_capped");
    expect(r.problems[0]?.message).toContain("14000px");
  });

  it("keeps console errors and slow loads as notes, not failures", () => {
    const r = classifyVisualPage(
      page({ consoleErrors: ["Uncaught TypeError: x is undefined"], loadMs: 12_000 }),
      opts,
      "once",
    );
    expect(r.verdict).toBe("ok");
    expect(r.problems.map((p) => p.kind).sort()).toEqual(["console_errors", "slow_load"]);
  });

  it("a pixel difference alone is only a note to review, never Changed or Broken", () => {
    expect(classifyVisualPage(page({ diffPercent: 0.4 }), opts, "once").problems).toEqual([]);
    const d = classifyVisualPage(page({ diffPercent: 30 }), opts, "once");
    expect(d.verdict).toBe("ok");
    expect(d.detail).toContain("review");
    const note = d.problems.find((p) => p.kind === "visual_diff");
    expect(note?.severity).toBe("note");
    expect(note?.message).toContain("structure is the same");
    expect(classifyVisualPage(page({}, { diffPercent: 7 }), opts, "once").verdict).toBe("ok");
  });

  it("structure decides: a structural change makes the page Changed, a break makes it Broken", () => {
    const changed = classifyVisualPage(page(), opts, "once", {
      desktop: {
        hadBaseline: true,
        created: false,
        problems: [
          {
            kind: "structure_moved",
            severity: "change",
            message: "The footer moved down by 80px.",
          },
        ],
      },
      mobile: { hadBaseline: true, created: false, problems: [] },
    });
    expect(changed.verdict).toBe("changed");
    expect(changed.detail).toContain("footer moved down by 80px");
    const broken = classifyVisualPage(page({ diffPercent: 20 }), opts, "once", {
      desktop: { hadBaseline: true, created: false, problems: [] },
      mobile: {
        hadBaseline: true,
        created: false,
        problems: [
          { kind: "structure_missing", severity: "broken", message: "The menu disappeared." },
        ],
      },
    });
    expect(broken.verdict).toBe("broken");
    expect(broken.problems.find((p) => p.kind === "structure_missing")?.message).toBe(
      "On mobile: The menu disappeared.",
    );
  });

  it("a page that never settled gets a note and no verdict from structure or pixels", () => {
    const r = classifyVisualPage(
      page({ settled: false, diffPercent: 40, overflowPx: 300, textChars: 0, imageCount: 0 }),
      opts,
      "once",
    );
    expect(r.verdict).toBe("ok");
    expect(r.problems.map((p) => p.kind)).toContain("not_settled");
    expect(r.problems.map((p) => p.kind)).not.toContain("visual_diff");
    expect(r.problems.map((p) => p.kind)).not.toContain("overflow");
    expect(r.detail).toContain("Did not finish loading");
  });

  it("broken wins over changed", () => {
    expect(classifyVisualPage(page({ diffPercent: 50, status: 500 }), opts, "once").verdict).toBe(
      "broken",
    );
  });

  it("is new on the first manual run and says the baseline was saved", () => {
    const r = classifyVisualPage(
      page(
        { hadBaseline: false, baselineCreated: true, diffPercent: null },
        { hadBaseline: false, baselineCreated: true, diffPercent: null },
      ),
      opts,
      "once",
    );
    expect(r.verdict).toBe("new");
    expect(r.detail).toContain("baseline");
  });
});

describe("summariseVisualRun", () => {
  const mk = (verdict: "ok" | "new" | "changed" | "broken") => ({
    ...classifyVisualPage(page(), opts, "once"),
    verdict,
  });

  it("is CLEAN only when every page passes", () => {
    expect(summariseVisualRun([mk("ok"), mk("ok")]).status).toBe("CLEAN");
    expect(summariseVisualRun([mk("ok"), mk("changed")]).status).toBe("CHANGED");
    expect(summariseVisualRun([mk("ok"), mk("changed"), mk("broken")]).status).toBe("BROKEN");
  });

  it("explains a first run", () => {
    const s = summariseVisualRun([mk("new"), mk("new")]);
    expect(s.status).toBe("CLEAN");
    expect(s.detail).toMatch(/baseline created for 2 pages/i);
  });

  it("counts pages in plain words", () => {
    const s = summariseVisualRun([mk("ok"), mk("ok"), mk("changed"), mk("broken")]);
    expect(s.detail).toBe("4 pages checked: 1 broken, 1 changed, 2 OK.");
  });
});

// ---- Structure comparison ----------------------------------------------------------------

function fp(over: Partial<VisualFingerprint> = {}): VisualFingerprint {
  return {
    v: 1,
    width: 1280,
    height: 3000,
    overflowPx: 0,
    chars: 4000,
    images: 12,
    blankGapPx: 80,
    landmarks: [
      { kind: "header", label: "", rect: { x: 0, y: 0, w: 1280, h: 90 }, text: "h1", chars: 40 },
      { kind: "nav", label: "", rect: { x: 0, y: 20, w: 900, h: 50 }, text: "n1", chars: 30 },
      { kind: "main", label: "", rect: { x: 0, y: 90, w: 1280, h: 2700 }, text: "m1", chars: 3500 },
      {
        kind: "footer",
        label: "",
        rect: { x: 0, y: 2790, w: 1280, h: 210 },
        text: "f1",
        chars: 200,
      },
    ],
    headings: [
      { level: 1, text: "Websites + Stores", y: 200 },
      { level: 2, text: "Our services", y: 900 },
    ],
    sections: [
      { label: "section.hero", rect: { x: 0, y: 90, w: 1280, h: 700 }, text: "a", chars: 300 },
      { label: "section.services", rect: { x: 0, y: 790, w: 1280, h: 900 }, text: "b", chars: 900 },
    ],
    buttons: ["Start a project"],
    resources: [
      { url: "example.com/wp-content/themes/x/style.css", type: "stylesheet", ok: true },
      { url: "example.com/wp-content/themes/x/app.js", type: "script", ok: true },
    ],
    ...over,
  };
}

describe("compareFingerprints", () => {
  it("finds nothing when the page is the same, and ignores small rendering noise", () => {
    expect(compareFingerprints(fp(), fp())).toEqual([]);
    const noisy = fp({
      height: 3040,
      landmarks: fp().landmarks.map((l) => ({ ...l, rect: { ...l.rect, y: l.rect.y + 6 } })),
    });
    expect(compareFingerprints(fp(), noisy)).toEqual([]);
  });

  it("says a missing header, menu or footer is broken, in plain words", () => {
    const cur = fp({ landmarks: fp().landmarks.filter((l) => l.kind !== "footer") });
    const out = compareFingerprints(fp(), cur);
    expect(out[0]).toMatchObject({ kind: "structure_missing", severity: "broken" });
    expect(out[0]?.message).toContain("The footer disappeared");
  });

  it("reports one cause when many blocks move together", () => {
    const cur = fp({
      height: 3080,
      landmarks: fp().landmarks.map((l, i) =>
        i === 0 ? l : { ...l, rect: { ...l.rect, y: l.rect.y + 80 } },
      ),
    });
    const out = compareFingerprints(fp(), cur);
    const moved = out.filter((p) => p.kind === "structure_moved");
    expect(moved).toHaveLength(1);
    expect(moved[0]?.message).toContain("moved down by 80px");
  });

  it("reports a resized section and changed text without flagging digits or dates", () => {
    const cur = fp({
      sections: [
        { label: "section.hero", rect: { x: 0, y: 90, w: 1280, h: 700 }, text: "a", chars: 300 },
        {
          label: "section.services",
          rect: { x: 0, y: 790, w: 1280, h: 1100 },
          text: "z",
          chars: 900,
        },
      ],
    });
    const out = compareFingerprints(fp(), cur);
    expect(out.map((p) => p.message).join(" ")).toContain("section.services grew by 200px");
    expect(out.find((p) => p.kind === "text_changed")?.message).toContain("section.services");
  });

  it("reports headings that disappeared or appeared", () => {
    const cur = fp({
      headings: [
        { level: 1, text: "Websites + Stores", y: 200 },
        { level: 2, text: "New offer", y: 900 },
      ],
    });
    const text = compareFingerprints(fp(), cur)
      .map((p) => p.message)
      .join(" ");
    expect(text).toContain("“Our services”");
    expect(text).toContain("“New offer”");
  });

  it("flags a much shorter page, lost text and a new empty area as broken", () => {
    const short = compareFingerprints(fp(), fp({ height: 1500 }));
    expect(short[0]).toMatchObject({ kind: "height_changed", severity: "broken" });
    const lost = compareFingerprints(fp(), fp({ chars: 800 }));
    expect(lost.find((p) => p.kind === "text_changed")?.severity).toBe("broken");
    const gap = compareFingerprints(fp(), fp({ blankGapPx: 900 }));
    expect(gap.find((p) => p.kind === "blank_area")?.severity).toBe("broken");
  });

  it("reports a taller page as a change, not broken", () => {
    const out = compareFingerprints(fp(), fp({ height: 3700 }));
    expect(out[0]).toMatchObject({ kind: "height_changed", severity: "change" });
    expect(out[0]?.message).toContain("taller by 700px");
  });

  it("breaks the page when a style or script that loaded before fails now", () => {
    const cur = fp({
      resources: [
        { url: "example.com/wp-content/themes/x/style.css", type: "stylesheet", ok: false },
        { url: "example.com/wp-content/themes/x/app.js", type: "script", ok: true },
      ],
    });
    const out = compareFingerprints(fp(), cur);
    expect(out[0]).toMatchObject({ kind: "resource_failed", severity: "broken" });
    expect(out[0]?.message).toContain("style.css");
  });

  it("caps the number of messages", () => {
    const cur = fp({
      landmarks: [],
      headings: [],
      sections: [],
      height: 800,
      chars: 10,
      blankGapPx: 2000,
    });
    expect(compareFingerprints(fp(), cur).length).toBeLessThanOrEqual(7);
  });
});

describe("VisualSelector", () => {
  it("accepts selectors and refuses anything that could end a CSS rule", () => {
    expect(VisualSelector.safeParse(".slider, #ad-slot > div:not(.keep)").success).toBe(true);
    expect(VisualSelector.safeParse("[data-counter]").success).toBe(true);
    expect(VisualSelector.safeParse("a{color:red}").success).toBe(false);
    expect(VisualSelector.safeParse("x;y").success).toBe(false);
    expect(VisualSelector.safeParse("a\\b").success).toBe(false);
  });
});
