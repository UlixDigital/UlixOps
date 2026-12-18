import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { VisualDeviceMeasure, VisualFingerprint } from "@ulixops/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareVisualPages, runVisualCapture, type SidecarRequest } from "./visual";

describe("prepareVisualPages", () => {
  it("allows a public hostname", () => {
    const prepared = prepareVisualPages(
      [{ path: "/", url: "https://example.com/", role: "home" }],
      "example.com",
    );
    expect(prepared.ok).toBe(true);
    if (prepared.ok) expect(prepared.pages[0]?.url).toBe("https://example.com/");
  });

  it("rewrites loopback to the SSH host for test-wp", () => {
    const prepared = prepareVisualPages(
      [{ path: "/", url: "http://127.0.0.1:8080/", role: "home" }],
      "test-wp",
    );
    expect(prepared.ok).toBe(true);
    if (prepared.ok) {
      expect(prepared.pages[0]?.url).toContain("test-wp");
      expect(prepared.pages[0]?.url).not.toContain("127.0.0.1");
    }
  });

  it("refuses a private hostname that isn't the SSH host", () => {
    const prepared = prepareVisualPages(
      [{ path: "/", url: "http://redis:6379/", role: "home" }],
      "test-wp",
    );
    expect(prepared.ok).toBe(false);
  });
});

// ---- runVisualCapture with an injected sidecar (no browser, no files) -------------------

function device(over: Partial<VisualDeviceMeasure> = {}): VisualDeviceMeasure {
  return {
    device: "desktop",
    navError: null,
    status: 200,
    finalUrl: "https://example.com/",
    loadMs: 800,
    consoleErrors: [],
    failedRequests: [],
    brokenImages: 0,
    brokenImageSrcs: [],
    overflowPx: 0,
    pageHeight: 2000,
    shotHeight: 2000,
    capped: false,
    settled: true,
    fingerprint: null,
    textChars: 300,
    imageCount: 3,
    uniform: false,
    title: "Page",
    bodySnippet: "Hello",
    screenshotTaken: true,
    hadBaseline: false,
    baselineCreated: true,
    diffPercent: null,
    beforeFile: null,
    afterFile: "x-after.png",
    diffFile: null,
    ...over,
  };
}

function sidecarPage(p: string, desktop: Partial<VisualDeviceMeasure> = {}) {
  return {
    path: p,
    slug: p === "/" ? "home" : p.replace(/\//g, ""),
    role: p === "/" ? ("home" as const) : ("extra" as const),
    url: `https://example.com${p}`,
    desktop: device(desktop),
    mobile: device({ device: "mobile", ...desktop }),
  };
}

const baseInput = {
  checkId: "chk1",
  environmentId: "env1",
  mode: "once" as const,
  pages: [{ path: "/", url: "https://example.com/", role: "home" as const }],
  discovery: { enabled: true, maxPages: 3, include: [], exclude: [] },
  sshHost: "example.com",
  viewportWidth: 1280,
  viewportHeight: 720,
  maxDiffPercent: 1,
  pixelThreshold: 0.1,
};

describe("runVisualCapture", () => {
  let store: string;
  beforeEach(async () => {
    store = await mkdtemp(path.join(tmpdir(), "visual-"));
  });
  afterEach(async () => {
    await rm(store, { recursive: true, force: true });
  });

  it("finds pages from the sitemap and links, checks them all and reports a first run", async () => {
    const seen: SidecarRequest[] = [];
    const result = await runVisualCapture(baseInput, {
      workDir: store,
      storeDir: store,
      sidecar: async (req) => {
        seen.push(req);
        if (req.kind === "discover")
          return {
            ok: true,
            sitemapUrls: [
              "https://example.com/about/",
              "https://example.com/wp-admin/",
              "https://other.com/x/",
              "https://example.com/blog/2020/a/",
            ],
            sitemapsFound: ["https://example.com/sitemap.xml"],
            linkUrls: ["https://example.com/contact/", "https://example.com/about/"],
            detail: "ok",
          };
        return {
          ok: true,
          pages: req.pages.map((p) => sidecarPage(p.path)),
          detail: "captured",
          durationMs: 5,
        };
      },
    });
    const capture = seen.find((r) => r.kind === "capture");
    expect(capture?.kind === "capture" && capture.pages.map((p) => p.path)).toEqual([
      "/",
      "/about/",
      "/contact/",
    ]);
    expect(capture?.kind === "capture" && capture.baselineDir).toContain("_baseline/env1");
    expect(capture?.kind === "capture" && capture.seedBaseline).toBe(true);
    expect(result.status).toBe("CLEAN");
    expect(result.pages).toHaveLength(3);
    expect(result.pages.every((p) => p.verdict === "new")).toBe(true);
    expect(result.detail).toMatch(/baseline created for 3 pages/i);
    expect(result.discovery?.truncated).toBe(true);
  });

  it("is BROKEN, not CLEAN, when one page fails and lists it first", async () => {
    const result = await runVisualCapture(baseInput, {
      workDir: store,
      storeDir: store,
      sidecar: async (req) => {
        if (req.kind === "discover")
          return {
            ok: true,
            sitemapUrls: ["https://example.com/about/"],
            sitemapsFound: ["s"],
            linkUrls: [],
            detail: "ok",
          };
        return {
          ok: true,
          pages: req.pages.map((p) =>
            sidecarPage(
              p.path,
              p.path === "/about/"
                ? { status: 500, baselineCreated: false }
                : { baselineCreated: false, hadBaseline: true, diffPercent: 0 },
            ),
          ),
          detail: "captured",
          durationMs: 5,
        };
      },
    });
    expect(result.status).toBe("BROKEN");
    expect(result.pages.find((p) => p.path === "/about/")?.verdict).toBe("broken");
    expect(result.detail).toContain("1 broken");
  });

  it("falls back to the configured pages when discovery fails", async () => {
    const result = await runVisualCapture(baseInput, {
      workDir: store,
      storeDir: store,
      sidecar: async (req) => {
        if (req.kind === "discover") throw new Error("sidecar down");
        return {
          ok: true,
          pages: req.pages.map((p) => sidecarPage(p.path)),
          detail: "captured",
          durationMs: 5,
        };
      },
    });
    expect(result.pages.map((p) => p.path)).toEqual(["/"]);
    expect(result.discovery?.note).toMatch(/discovery failed/i);
  });

  it("uses the exact page list and no baseline folder for deploy 'after' runs", async () => {
    const seen: SidecarRequest[] = [];
    await runVisualCapture(
      {
        ...baseInput,
        mode: "after",
        discovery: { enabled: false, maxPages: 1, include: [], exclude: [] },
      },
      {
        workDir: store,
        storeDir: store,
        sidecar: async (req) => {
          seen.push(req);
          return {
            ok: true,
            pages: req.kind === "capture" ? req.pages.map((p) => sidecarPage(p.path)) : [],
            detail: "",
            durationMs: 1,
          };
        },
      },
    );
    expect(seen).toHaveLength(1);
    const only = seen[0];
    expect(only?.kind === "capture" && only.baselineDir).toBeNull();
  });

  it("refuses private hosts and bad ids before touching the sidecar", async () => {
    let called = false;
    const sidecar = async () => {
      called = true;
      return {};
    };
    const priv = await runVisualCapture(
      {
        ...baseInput,
        pages: [{ path: "/", url: "http://redis:6379/", role: "home" }],
        sshHost: "test-wp",
      },
      { workDir: store, storeDir: store, sidecar },
    );
    expect(priv.status).toBe("FAILED");
    const bad = await runVisualCapture(
      { ...baseInput, environmentId: "../etc" },
      { workDir: store, storeDir: store, sidecar },
    );
    expect(bad.status).toBe("FAILED");
    expect(called).toBe(false);
  });

  it("fails cleanly when the sidecar returns junk", async () => {
    const result = await runVisualCapture(
      { ...baseInput, discovery: { enabled: false, maxPages: 1, include: [], exclude: [] } },
      { workDir: store, storeDir: store, sidecar: async () => ({ nope: true }) },
    );
    expect(result.status).toBe("FAILED");
    expect(result.detail).toMatch(/invalid result/i);
  });
});

// ---- Structure baseline (A233) -----------------------------------------------------------

function fp(over: Partial<VisualFingerprint> = {}): VisualFingerprint {
  return {
    v: 1,
    width: 1280,
    height: 3000,
    overflowPx: 0,
    chars: 4000,
    images: 5,
    blankGapPx: 60,
    landmarks: [
      { kind: "header", label: "", rect: { x: 0, y: 0, w: 1280, h: 90 }, text: "h", chars: 20 },
      {
        kind: "footer",
        label: "",
        rect: { x: 0, y: 2800, w: 1280, h: 200 },
        text: "f",
        chars: 100,
      },
    ],
    headings: [{ level: 1, text: "Home", y: 150 }],
    sections: [],
    buttons: [],
    resources: [],
    ...over,
  };
}

describe("structure comparison in runVisualCapture", () => {
  let store: string;
  beforeEach(async () => {
    store = await mkdtemp(path.join(tmpdir(), "visual-struct-"));
  });
  afterEach(async () => {
    await rm(store, { recursive: true, force: true });
  });
  const input = {
    ...baseInput,
    discovery: { enabled: false, maxPages: 1, include: [], exclude: [] },
  };
  const sidecarWith =
    (cur: () => VisualFingerprint, extra: Partial<VisualDeviceMeasure> = {}) =>
    async (req: SidecarRequest) => ({
      ok: true,
      pages:
        req.kind === "capture"
          ? req.pages.map((p) => ({
              ...sidecarPage(p.path, { baselineCreated: false, fingerprint: cur(), ...extra }),
            }))
          : [],
      detail: "",
      durationMs: 1,
    });
  const baselineFile = (device: string) =>
    path.join(store, "_baseline", "env1", `home.${device}.json`);

  it("saves the structure as the baseline on the first run, then compares with it", async () => {
    const first = await runVisualCapture(input, {
      workDir: store,
      storeDir: store,
      sidecar: sidecarWith(() => fp()),
    });
    expect(first.pages[0]?.verdict).toBe("new");
    expect(JSON.parse(await readFile(baselineFile("desktop"), "utf8")).height).toBe(3000);
    expect(JSON.parse(await readFile(baselineFile("mobile"), "utf8")).height).toBe(3000);

    const same = await runVisualCapture(
      { ...input, checkId: "chk2" },
      { workDir: store, storeDir: store, sidecar: sidecarWith(() => fp()) },
    );
    expect(same.pages[0]?.verdict).toBe("ok");
    expect(same.status).toBe("CLEAN");

    const changed = await runVisualCapture(
      { ...input, checkId: "chk3" },
      { workDir: store, storeDir: store, sidecar: sidecarWith(() => fp({ height: 3900 })) },
    );
    expect(changed.pages[0]?.verdict).toBe("changed");
    expect(changed.pages[0]?.detail).toContain("taller by 900px");
    expect(changed.status).toBe("CHANGED");
  });

  it("calls a missing footer broken, and pixel changes alone never break a page", async () => {
    await runVisualCapture(input, {
      workDir: store,
      storeDir: store,
      sidecar: sidecarWith(() => fp()),
    });
    const noFooter = await runVisualCapture(
      { ...input, checkId: "chk2" },
      {
        workDir: store,
        storeDir: store,
        sidecar: sidecarWith(() => fp({ landmarks: fp().landmarks.slice(0, 1) })),
      },
    );
    expect(noFooter.pages[0]?.verdict).toBe("broken");
    expect(noFooter.pages[0]?.detail).toContain("footer disappeared");

    const pixels = await runVisualCapture(
      { ...input, checkId: "chk3" },
      { workDir: store, storeDir: store, sidecar: sidecarWith(() => fp(), { diffPercent: 35 }) },
    );
    expect(pixels.pages[0]?.verdict).toBe("ok");
    expect(pixels.status).toBe("CLEAN");
    expect(pixels.pages[0]?.problems.some((p) => p.kind === "visual_diff")).toBe(true);
  });

  it("does not compare or save a page that never settled", async () => {
    const r = await runVisualCapture(input, {
      workDir: store,
      storeDir: store,
      sidecar: sidecarWith(() => fp(), {
        settled: false,
        fingerprint: null,
        baselineCreated: false,
      }),
    });
    expect(r.pages[0]?.verdict).toBe("ok");
    expect(r.pages[0]?.problems.map((p) => p.kind)).toContain("not_settled");
    await expect(readFile(baselineFile("desktop"), "utf8")).rejects.toThrow();
  });

  it("starts a new baseline when the screen width changed", async () => {
    await mkdir(path.dirname(baselineFile("desktop")), { recursive: true });
    await writeFile(baselineFile("desktop"), JSON.stringify(fp({ width: 1000 })));
    const r = await runVisualCapture(input, {
      workDir: store,
      storeDir: store,
      sidecar: sidecarWith(() => fp({ height: 5000 })),
    });
    expect(r.pages[0]?.verdict).toBe("new");
    expect(JSON.parse(await readFile(baselineFile("desktop"), "utf8")).width).toBe(1280);
  });

  it("deploy checks compare with their own before fingerprint", async () => {
    await runVisualCapture(
      { ...input, mode: "before" },
      { workDir: store, storeDir: store, sidecar: sidecarWith(() => fp()) },
    );
    const after = await runVisualCapture(
      { ...input, mode: "after" },
      { workDir: store, storeDir: store, sidecar: sidecarWith(() => fp({ height: 1200 })) },
    );
    expect(after.pages[0]?.verdict).toBe("broken");
    expect(after.pages[0]?.detail).toContain("much shorter");
  });
});
