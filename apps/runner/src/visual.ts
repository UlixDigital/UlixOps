// `site.visual.capture` (A163, reworked A220): find the pages of a site, hand them to the
// Playwright sidecar via visual-work, then turn its raw measurements into verdicts. No SSH, no
// vault: public pages only. The sidecar only measures; all rules live in @ulixops/shared.
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  classifyVisualPage,
  compareFingerprints,
  DEFAULT_VISUAL_MAX_DIFF_PERCENT,
  isPublicHostname,
  MAX_VISUAL_PAGES,
  MOBILE_VISUAL_VIEWPORT_HEIGHT,
  MOBILE_VISUAL_VIEWPORT_WIDTH,
  planVisualPages,
  rewriteHealthFetchUrl,
  summariseVisualRun,
  type VisualCaptureMode,
  type StructureInput,
  type StructureOutcome,
  type VisualCaptureResult,
  type VisualDeviceMeasure,
  type VisualDevice,
  type VisualDiscoveryInfo,
  type VisualDiscoverySettings,
  type VisualPageRequest,
  type VisualPageResult,
  VisualSidecarDiscoverResult,
  type VisualSidecarCaptureRequest,
  type VisualSidecarDiscoverRequest,
  VisualFingerprint,
  visualBaselineFingerprintFileName,
  visualFingerprintFileName,
  VisualSidecarResult,
  type VisualSidecarPage,
} from "@ulixops/shared";
import { redact } from "./redact";

const POLL_MS = 1_500;
const DISCOVER_TIMEOUT_MS = 2 * 60_000;
const MAX_CAPTURE_TIMEOUT_MS = 25 * 60_000;
/** Folder (inside the visual store) that holds one baseline set per environment. */
export const VISUAL_BASELINE_FOLDER = "_baseline";
const SAFE_ID = /^[a-z0-9]{1,64}$/;

export type SidecarRequest = VisualSidecarCaptureRequest | VisualSidecarDiscoverRequest;

export interface VisualDeps {
  workDir: string;
  storeDir: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  timeoutMs?: number;
  /** Test seam: answers a sidecar request without any files or a browser. */
  sidecar?: (request: SidecarRequest) => Promise<unknown>;
}

function isAllowedHost(hostname: string, sshHost: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const ssh = sshHost.toLowerCase();
  if (host === ssh) return true;
  if (isPublicHostname(host)) return true;
  // Loopback is rewritten before this check; still refuse anything else private.
  return false;
}

/** Rewrite and validate each page URL the way uptime probes do (A149 / A163). */
export function prepareVisualPages(
  pages: VisualPageRequest[],
  sshHost: string,
): { ok: true; pages: VisualPageRequest[] } | { ok: false; detail: string } {
  const out: VisualPageRequest[] = [];
  for (const page of pages) {
    let current: URL;
    try {
      current = new URL(rewriteHealthFetchUrl(page.url, sshHost));
    } catch {
      return { ok: false, detail: `Bad URL for ${page.path}` };
    }
    if (!["http:", "https:"].includes(current.protocol))
      return { ok: false, detail: `Unsupported protocol for ${page.path}` };
    if (!isAllowedHost(current.hostname, sshHost))
      return { ok: false, detail: `Host for ${page.path} isn't public` };
    out.push({
      path: page.path,
      role: page.role,
      url: current.toString(),
    });
  }
  return { ok: true, pages: out };
}

async function readIfPresent(file: string, max: number): Promise<string | null> {
  try {
    const data = await readFile(file);
    return data.subarray(0, max).toString("utf8");
  } catch {
    return null;
  }
}

/** The real sidecar handshake: request.json in, `done` + result.json out. */
async function fileSidecar(
  deps: VisualDeps,
  jobId: string,
  request: SidecarRequest,
  timeoutMs: number,
): Promise<unknown> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const workDir = path.join(deps.workDir, jobId);
  await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  try {
    await writeFile(path.join(workDir, "request.json"), JSON.stringify(request), {
      mode: 0o600,
    });
    const deadline = now() + timeoutMs;
    let done: string | null = null;
    while (done === null && now() < deadline) {
      await sleep(deps.pollMs ?? POLL_MS);
      done = await readIfPresent(path.join(workDir, "done"), 20);
    }
    if (done === null) throw new Error("Visual sidecar did not finish in time");
    const raw = await readIfPresent(path.join(workDir, "result.json"), 5_000_000);
    if (!raw) throw new Error("Visual sidecar wrote no result");
    return JSON.parse(raw);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function failure(
  mode: VisualCaptureMode,
  detail: string,
  durationMs: number,
  discovery: VisualDiscoveryInfo | null = null,
): VisualCaptureResult {
  return { ok: false, mode, pages: [], status: "FAILED", detail, durationMs, discovery };
}

export interface VisualCaptureInput {
  checkId: string;
  environmentId: string;
  mode: VisualCaptureMode;
  /** Seeds (homepage + health paths), or the exact page list when discovery is off. */
  pages: VisualPageRequest[];
  discovery: VisualDiscoverySettings;
  /** Per-site selectors of volatile content to leave out of the comparison. */
  ignore?: string[];
  sshHost: string;
  viewportWidth: number;
  viewportHeight: number;
  maxDiffPercent: number;
  pixelThreshold: number;
}

/** Ask the sidecar for the sitemap and homepage links; never fails the whole check. */
async function discoverPages(
  input: VisualCaptureInput,
  seeds: VisualPageRequest[],
  deps: VisualDeps,
  run: (id: string, req: SidecarRequest, timeoutMs: number) => Promise<unknown>,
): Promise<{ pages: VisualPageRequest[]; info: VisualDiscoveryInfo }> {
  const home = seeds.find((p) => p.role === "home") ?? seeds[0];
  const fallback = (note: string): { pages: VisualPageRequest[]; info: VisualDiscoveryInfo } => ({
    pages: seeds.slice(0, Math.max(1, input.discovery.maxPages)),
    info: {
      enabled: true,
      sitemapPages: 0,
      linkPages: 0,
      found: seeds.length,
      checked: Math.min(seeds.length, Math.max(1, input.discovery.maxPages)),
      truncated: false,
      note,
    },
  });
  if (!home) return fallback("No homepage to start from.");
  const origin = new URL(home.url).origin;
  let discovered;
  try {
    const raw = await run(
      `${input.checkId}d`,
      { kind: "discover", id: `${input.checkId}d`, origin, homeUrl: home.url },
      DISCOVER_TIMEOUT_MS,
    );
    discovered = VisualSidecarDiscoverResult.parse(raw);
  } catch (err) {
    return fallback(
      `Page discovery failed (${redact(err instanceof Error ? err.message : "error", [], 120)}); checked the configured pages only.`,
    );
  }
  const explicit = input.discovery.include.filter((p) => !p.includes("*"));
  const plan = planVisualPages({
    origin,
    seeds: [...seeds.map((p) => p.path), ...explicit],
    sitemapUrls: discovered.sitemapUrls,
    linkUrls: discovered.linkUrls,
    maxPages: input.discovery.maxPages,
    include: input.discovery.include,
    exclude: input.discovery.exclude,
  });
  const byPath = new Map(seeds.map((p) => [p.path, p]));
  const pages: VisualPageRequest[] = plan.paths.map((p) => {
    const known = byPath.get(p) ?? byPath.get(p.replace(/\/$/, "") || "/");
    return (
      known ?? {
        path: p,
        url: new URL(p, origin).toString(),
        role: p === "/" ? "home" : "extra",
      }
    );
  });
  const sources =
    discovered.sitemapsFound.length > 0
      ? `sitemap ${plan.sitemapPages}, links ${plan.linkPages}`
      : `no sitemap found, links ${plan.linkPages}`;
  return {
    pages,
    info: {
      enabled: true,
      sitemapPages: plan.sitemapPages,
      linkPages: plan.linkPages,
      found: plan.found,
      checked: pages.length,
      truncated: plan.truncated,
      note: `Found ${plan.found} page(s) (${sources}); checking ${pages.length}${plan.truncated ? ` (limit ${input.discovery.maxPages})` : ""}.`,
    },
  };
}

const NO_STRUCTURE: StructureOutcome = { hadBaseline: false, created: false, problems: [] };

async function readFingerprint(file: string): Promise<VisualFingerprint | null> {
  const raw = await readIfPresent(file, 1_000_000);
  if (!raw) return null;
  try {
    const parsed = VisualFingerprint.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function writeFingerprint(file: string, fp: VisualFingerprint): Promise<void> {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(fp), { mode: 0o640 });
  await rename(tmp, file);
}

/** A first screenshot of a page that already looks broken must not become the baseline. */
function looksBroken(m: VisualDeviceMeasure): boolean {
  return m.status === null || m.status >= 400 || (m.uniform && m.textChars < 30) || m.textChars < 5;
}

/**
 * Compare one device's structure with its baseline (manual checks: the site's baseline; deploy
 * checks: the "before" capture) and keep this run's fingerprint next to its screenshot so it can
 * be accepted later. Pages that did not settle are neither compared nor saved.
 */
async function compareStructureFor(
  page: VisualSidecarPage,
  device: VisualDevice,
  req: { storeDir: string; baselineDir: string | null; seedBaseline: boolean },
  mode: VisualCaptureMode,
): Promise<StructureOutcome> {
  const m = device === "mobile" ? page.mobile : page.desktop;
  const cur = m.fingerprint;
  if (!cur || !m.settled || m.navError !== null) return NO_STRUCTURE;
  const kind = mode === "before" ? "before" : "after";
  await writeFingerprint(
    path.join(req.storeDir, visualFingerprintFileName(page.slug, kind, device)),
    cur,
  );
  if (mode === "before") return NO_STRUCTURE;

  const baseFile =
    mode === "once"
      ? req.baselineDir
        ? path.join(req.baselineDir, visualBaselineFingerprintFileName(page.slug, device))
        : null
      : path.join(req.storeDir, visualFingerprintFileName(page.slug, "before", device));
  if (!baseFile) return NO_STRUCTURE;
  const base = await readFingerprint(baseFile);
  // A baseline taken at another screen width cannot be compared: start a new one.
  if (!base || base.width !== cur.width) {
    const created = mode === "once" && req.seedBaseline && !looksBroken(m);
    if (created) await writeFingerprint(baseFile, cur);
    return { hadBaseline: false, created, problems: [] };
  }
  return { hadBaseline: true, created: false, problems: compareFingerprints(base, cur) };
}

async function compareStructure(
  page: VisualSidecarPage,
  req: { storeDir: string; baselineDir: string | null; seedBaseline: boolean },
  mode: VisualCaptureMode,
): Promise<StructureInput> {
  return {
    desktop: await compareStructureFor(page, "desktop", req, mode),
    mobile: await compareStructureFor(page, "mobile", req, mode),
  };
}

export async function runVisualCapture(
  input: VisualCaptureInput,
  deps: VisualDeps,
): Promise<VisualCaptureResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const clean = (text: string) => redact(text.trim(), [], 1500);

  if (!SAFE_ID.test(input.checkId) || !SAFE_ID.test(input.environmentId))
    return failure(input.mode, "Invalid check id", now() - started);

  const prepared = prepareVisualPages(input.pages, input.sshHost);
  if (!prepared.ok) return failure(input.mode, prepared.detail, now() - started);

  const run = async (id: string, req: SidecarRequest, timeoutMs: number): Promise<unknown> =>
    deps.sidecar ? deps.sidecar(req) : fileSidecar(deps, id, req, deps.timeoutMs ?? timeoutMs);

  try {
    let pages = prepared.pages.slice(0, MAX_VISUAL_PAGES);
    let discovery: VisualDiscoveryInfo | null = null;
    if (input.discovery.enabled) {
      const found = await discoverPages(input, pages, deps, run);
      discovery = found.info;
      const again = prepareVisualPages(found.pages, input.sshHost);
      if (!again.ok) return failure(input.mode, again.detail, now() - started, discovery);
      pages = again.pages;
    }

    const request: VisualSidecarCaptureRequest = {
      kind: "capture",
      id: input.checkId,
      mode: input.mode,
      pages,
      viewportWidth: input.viewportWidth,
      viewportHeight: input.viewportHeight,
      mobileWidth: MOBILE_VISUAL_VIEWPORT_WIDTH,
      mobileHeight: MOBILE_VISUAL_VIEWPORT_HEIGHT,
      maxDiffPercent: input.maxDiffPercent || DEFAULT_VISUAL_MAX_DIFF_PERCENT,
      pixelThreshold: input.pixelThreshold,
      storeDir: path.join(deps.storeDir, input.checkId),
      baselineDir:
        input.mode === "once"
          ? path.join(deps.storeDir, VISUAL_BASELINE_FOLDER, input.environmentId)
          : null,
      seedBaseline: input.mode === "once",
      ignore: input.ignore ?? [],
    };
    await mkdir(request.storeDir, { recursive: true, mode: 0o750 });
    if (request.baselineDir) await mkdir(request.baselineDir, { recursive: true, mode: 0o750 });

    const timeoutMs = Math.min(MAX_CAPTURE_TIMEOUT_MS, 120_000 + pages.length * 40_000);
    const raw = await run(input.checkId, request, timeoutMs);
    const parsed = VisualSidecarResult.safeParse(raw);
    if (!parsed.success)
      return failure(
        input.mode,
        "Visual sidecar returned an invalid result",
        now() - started,
        discovery,
      );

    const origin = new URL(pages[0]?.url ?? "https://invalid.invalid/").origin;
    const results: VisualPageResult[] = [];
    for (const p of parsed.data.pages) {
      const structure = await compareStructure(p, request, input.mode);
      results.push(
        classifyVisualPage(
          p,
          { origin, maxDiffPercent: request.maxDiffPercent },
          input.mode,
          structure,
        ),
      );
    }
    if (results.length === 0)
      return failure(
        input.mode,
        clean(parsed.data.detail) || "No pages were captured",
        now() - started,
        discovery,
      );
    const summary = summariseVisualRun(results);
    const detail = [summary.detail, discovery?.note].filter(Boolean).join(" ");
    return {
      ok: parsed.data.ok,
      mode: input.mode,
      pages: results,
      status: summary.status,
      detail: clean(detail).slice(0, 2000),
      durationMs: now() - started,
      discovery,
    };
  } catch (err) {
    return failure(
      input.mode,
      clean(err instanceof Error ? err.message : "Visual capture failed"),
      now() - started,
    );
  }
}

/** Drop leftover request folders after a runner restart (same idea as clearScanWork). */
export async function clearVisualWork(workDir: string): Promise<void> {
  const { readdir } = await import("node:fs/promises");
  let entries;
  try {
    entries = await readdir(workDir, { withFileTypes: true });
  } catch {
    return;
  }
  await Promise.all(
    entries
      .filter((e) => e.isDirectory() && /^[a-z0-9]{1,64}$/.test(e.name))
      .map((e) => rm(path.join(workDir, e.name), { recursive: true, force: true })),
  );
}
