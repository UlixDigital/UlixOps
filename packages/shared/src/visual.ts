// Visual checks (Phase 4 P4-3 A163, reworked in A220). Playwright screenshots of every public
// page (desktop + mobile), health signals per page, and a pixel diff against a stored baseline.
// The runner asks a Playwright sidecar; the API never opens a browser or reaches the sites.
// The sidecar only measures; every verdict rule lives here so it can be unit tested.
import { z } from "zod";
import {
  VISUAL_STRUCTURE_KINDS,
  VisualFingerprint,
  type StructureProblem,
} from "./visual-structure";
import { buildHealthUrls, healthFetchOrigin, type HealthCheckSettings } from "./health";

const id = z.string().regex(/^[a-z0-9]{1,64}$/);
const iso = z.iso.datetime();
const Env = z.enum(["PRODUCTION", "STAGING"]);

/** Path under a site origin. Like HealthPath, but percent-encoding is allowed (A220). */
export const VisualPath = z
  .string()
  .trim()
  .regex(/^\/(?!\/)(?!.*\.\.)[A-Za-z0-9._~%/-]{0,200}$/, "a path starting with /");

/** Stable file-safe slug for a path ("/" → "home", "/shop/" → "shop"). */
export function visualPageSlug(path: string): string {
  const trimmed = path.trim().replace(/\/+/g, "/");
  if (trimmed === "/" || trimmed === "") return "home";
  const clean =
    trimmed
      .replace(/^\/+|\/+$/g, "")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "page";
  if (clean.length <= 60) return clean;
  // Long paths: cut, then add a short hash so two long paths never share a file.
  let h = 5381;
  for (const ch of trimmed) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return `${clean.slice(0, 60).replace(/-+$/, "")}-${h.toString(36).padStart(6, "0").slice(0, 8)}`;
}

/** Hard ceiling on pages in one check. */
export const MAX_VISUAL_PAGES = 50;
export const DEFAULT_VISUAL_MAX_PAGES = 25;
/** Deploys and updates wait for the check, so they look at fewer pages (A220). */
export const DEPLOY_VISUAL_MAX_PAGES = 10;
export const MAX_VISUAL_PATTERNS = 40;
export const DEFAULT_VISUAL_VIEWPORT_WIDTH = 1280;
export const DEFAULT_VISUAL_VIEWPORT_HEIGHT = 720;
export const MOBILE_VISUAL_VIEWPORT_WIDTH = 390;
export const MOBILE_VISUAL_VIEWPORT_HEIGHT = 844;
export const DEFAULT_VISUAL_MAX_DIFF_PERCENT = 1;
export const DEFAULT_VISUAL_PIXEL_THRESHOLD = 0.1;
export const VISUAL_RETENTION_DAYS = 30;
export const VISUAL_KEEP_PER_ENV = 50;
/** Pixels of sideways scroll tolerated before a page counts as overflowing. */
export const VISUAL_OVERFLOW_TOLERANCE_PX = 8;
/** Tallest screenshot kept per page and device (pixels); taller pages are cut and flagged. */
export const VISUAL_MAX_SHOT_HEIGHT = 10_000;
export const VISUAL_SLOW_LOAD_MS = 10_000;
/** Text length under which a flat-coloured screenshot counts as a blank page. */
export const VISUAL_BLANK_TEXT_CHARS = 30;

export const VisualPattern = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._~%/*-]+$/, "letters, digits and / . - _ ~ % *");

/**
 * CSS selector of volatile content to ignore (ads, sliders, counters…). Limited to the characters
 * a selector needs; braces, semicolons and quotes that could end a rule are refused.
 */
export const VisualSelector = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9_#.[\]=*:>~+,^$|() -]+$/, "a CSS selector such as .slider or #ad-slot");
export const MAX_VISUAL_SELECTORS = 30;

export const VisualCheckSettings = z.object({
  /** Take before/after shots on deploys and plugin/theme/core updates. Off leaves Check now. */
  enabled: z.boolean().default(true),
  /** Flag (Changed) when more than this % of pixels differ on any page. */
  maxDiffPercent: z.number().min(0.01).max(50).default(DEFAULT_VISUAL_MAX_DIFF_PERCENT),
  /** pixelmatch threshold 0–1 (higher = more tolerant of anti-aliasing). */
  pixelThreshold: z.number().min(0).max(1).default(DEFAULT_VISUAL_PIXEL_THRESHOLD),
  viewportWidth: z.number().int().min(320).max(1920).default(DEFAULT_VISUAL_VIEWPORT_WIDTH),
  viewportHeight: z.number().int().min(240).max(1080).default(DEFAULT_VISUAL_VIEWPORT_HEIGHT),
  /** Default for every site: find pages automatically (sitemap, then homepage links). */
  discover: z.boolean().default(true),
  /** Default for every site: most pages one manual check looks at. */
  maxPages: z.number().int().min(1).max(MAX_VISUAL_PAGES).default(DEFAULT_VISUAL_MAX_PAGES),
});
export type VisualCheckSettings = z.infer<typeof VisualCheckSettings>;

/** Per-site page selection (Visual checks tab → Pages). Null = use the company default. */
export const VisualSiteConfig = z.object({
  discover: z.boolean().nullable(),
  maxPages: z.number().int().min(1).max(MAX_VISUAL_PAGES).nullable(),
  /** Only these paths (when not empty). `*` matches anything; plain paths are always checked. */
  include: z.array(VisualPattern).max(MAX_VISUAL_PATTERNS),
  /** Never check these paths. `*` matches anything. */
  exclude: z.array(VisualPattern).max(MAX_VISUAL_PATTERNS),
  /** Extra CSS selectors to leave out of the comparison (on top of the built-in list). */
  ignore: z.array(VisualSelector).max(MAX_VISUAL_SELECTORS).default([]),
});
export type VisualSiteConfig = z.infer<typeof VisualSiteConfig>;

export const DEFAULT_VISUAL_SITE_CONFIG: VisualSiteConfig = {
  discover: null,
  maxPages: null,
  include: [],
  exclude: [],
  ignore: [],
};

export const VisualCheckTrigger = z.enum([
  "deploy",
  "update",
  "core_update",
  "autoupdate",
  "manual",
]);
export type VisualCheckTrigger = z.infer<typeof VisualCheckTrigger>;

export const VisualCheckStatus = z.enum([
  "PENDING",
  "CAPTURING_BEFORE",
  "WAITING",
  "CAPTURING_AFTER",
  "CLEAN",
  "CHANGED",
  /** At least one page is broken (error page, missing CSS/JS/images, blank, overflow…). */
  "BROKEN",
  "FAILED",
  "SKIPPED",
]);
export type VisualCheckStatus = z.infer<typeof VisualCheckStatus>;

export const VISUAL_RUNNING_STATUSES: readonly VisualCheckStatus[] = [
  "PENDING",
  "CAPTURING_BEFORE",
  "CAPTURING_AFTER",
];

export const VisualPageRole = z.enum(["home", "extra"]);
export type VisualPageRole = z.infer<typeof VisualPageRole>;

export const VisualDevice = z.enum(["desktop", "mobile"]);
export type VisualDevice = z.infer<typeof VisualDevice>;

export const VisualVerdict = z.enum(["ok", "new", "changed", "broken"]);
export type VisualVerdict = z.infer<typeof VisualVerdict>;

export const VisualProblemKind = z.enum([
  "load_failed",
  "http_error",
  "blank_page",
  "error_page",
  "missing_style_script",
  "missing_asset",
  "broken_images",
  "overflow",
  "not_settled",
  "screenshot_capped",
  ...VISUAL_STRUCTURE_KINDS,
  "visual_diff",
  "console_errors",
  "third_party_failed",
  "slow_load",
  "redirect_offsite",
  "baseline_created",
]);
export type VisualProblemKind = z.infer<typeof VisualProblemKind>;

export const VisualProblem = z.object({
  kind: VisualProblemKind,
  /** broken = the page is broken; note = worth a look but does not change the verdict. */
  severity: z.enum(["broken", "change", "note"]),
  device: VisualDevice.nullable(),
  message: z.string().max(400),
});
export type VisualProblem = z.infer<typeof VisualProblem>;

export const VisualCaptureMode = z.enum(["before", "after", "once"]);
export type VisualCaptureMode = z.infer<typeof VisualCaptureMode>;

export const VisualPageRequest = z.object({
  path: VisualPath,
  /** Absolute http(s) URL the browser should open (API builds; runner rewrites for test-wp). */
  url: z.url({ protocol: /^https?$/ }).max(500),
  role: VisualPageRole,
});
export type VisualPageRequest = z.infer<typeof VisualPageRequest>;

export const VisualDiscoverySettings = z.object({
  enabled: z.boolean(),
  maxPages: z.number().int().min(1).max(MAX_VISUAL_PAGES),
  include: z.array(VisualPattern).max(MAX_VISUAL_PATTERNS),
  exclude: z.array(VisualPattern).max(MAX_VISUAL_PATTERNS),
});
export type VisualDiscoverySettings = z.infer<typeof VisualDiscoverySettings>;

/** Merge company defaults with the site's own page selection. */
export function effectiveVisualDiscovery(
  settings: Pick<VisualCheckSettings, "discover" | "maxPages">,
  config: VisualSiteConfig,
  cap = MAX_VISUAL_PAGES,
): VisualDiscoverySettings {
  return {
    enabled: config.discover ?? settings.discover,
    maxPages: Math.min(config.maxPages ?? settings.maxPages, cap),
    include: config.include,
    exclude: config.exclude,
  };
}

// ---- What the sidecar measures per page and device -------------------------------------------

const Short = (max: number) => z.string().max(max);

export const VisualFailedRequest = z.object({
  url: Short(300),
  /** Playwright resource type: document, stylesheet, script, image, font, fetch, … */
  type: Short(30),
  /** HTTP status, or null when the request never completed. */
  status: z.number().int().nullable(),
  reason: Short(120),
});
export type VisualFailedRequest = z.infer<typeof VisualFailedRequest>;

export const VisualDeviceMeasure = z.object({
  device: VisualDevice,
  /** Set when the page could not be opened at all (DNS, TLS, timeout, crash). */
  navError: Short(300).nullable(),
  status: z.number().int().nullable(),
  finalUrl: Short(500),
  loadMs: z.number().int().nonnegative(),
  consoleErrors: z.array(Short(240)).max(10),
  failedRequests: z.array(VisualFailedRequest).max(25),
  /** `<img>` elements that finished loading with no picture (same page, any host). */
  brokenImages: z.number().int().nonnegative(),
  brokenImageSrcs: z.array(Short(300)).max(5),
  /** Pixels the page scrolls sideways beyond the viewport width. */
  overflowPx: z.number().int().nonnegative(),
  textChars: z.number().int().nonnegative(),
  imageCount: z.number().int().nonnegative(),
  /** Screenshot is (almost) one flat colour. */
  uniform: z.boolean(),
  title: Short(200),
  bodySnippet: Short(700),
  /** Full height of the page and of the picture kept (cut at VISUAL_MAX_SHOT_HEIGHT). */
  pageHeight: z.number().int().nonnegative().default(0),
  shotHeight: z.number().int().nonnegative().default(0),
  capped: z.boolean().default(false),
  /** The page finished loading (load, fonts, images decoded, height stable). False: no verdict. */
  settled: z.boolean().default(true),
  /** Structure of the settled page; null when it did not load or did not settle. */
  fingerprint: VisualFingerprint.nullable().default(null),
  screenshotTaken: z.boolean(),
  /** A baseline picture for this device existed to compare with. */
  hadBaseline: z.boolean(),
  /** This run saved its screenshot as the baseline (first run for the page). */
  baselineCreated: z.boolean(),
  diffPercent: z.number().min(0).max(100).nullable(),
  beforeFile: Short(200).nullable(),
  afterFile: Short(200).nullable(),
  diffFile: Short(200).nullable(),
});
export type VisualDeviceMeasure = z.infer<typeof VisualDeviceMeasure>;

export const VisualSidecarPage = z.object({
  path: VisualPath,
  slug: z.string().regex(/^[A-Za-z0-9._-]{1,80}$/),
  role: VisualPageRole,
  url: z.string().max(500),
  desktop: VisualDeviceMeasure,
  mobile: VisualDeviceMeasure,
});
export type VisualSidecarPage = z.infer<typeof VisualSidecarPage>;

/** Request file the runner writes for the Playwright sidecar: capture. */
export const VisualSidecarCaptureRequest = z.object({
  kind: z.literal("capture"),
  id: id,
  mode: VisualCaptureMode,
  pages: z.array(VisualPageRequest).min(1).max(MAX_VISUAL_PAGES),
  viewportWidth: z.number().int().min(320).max(1920),
  viewportHeight: z.number().int().min(240).max(1080),
  mobileWidth: z.number().int().min(280).max(600),
  mobileHeight: z.number().int().min(480).max(1200),
  maxDiffPercent: z.number().min(0.01).max(50),
  pixelThreshold: z.number().min(0).max(1),
  /** Directory on the shared visual-store volume for this check's PNGs. */
  storeDir: z.string().min(1).max(500),
  /** Per-environment baseline pictures (once mode); null for deploy before/after. */
  baselineDir: z.string().min(1).max(500).nullable(),
  /** Save the first good screenshot of a page without a baseline as its baseline. */
  seedBaseline: z.boolean(),
  /** Selectors of volatile content to hide and leave out of the fingerprint. */
  ignore: z.array(VisualSelector).max(MAX_VISUAL_SELECTORS).default([]),
});
export type VisualSidecarCaptureRequest = z.infer<typeof VisualSidecarCaptureRequest>;
/** Kept for callers that only know the old name. */
export const VisualSidecarRequest = VisualSidecarCaptureRequest;
export type VisualSidecarRequest = VisualSidecarCaptureRequest;

export const VisualSidecarDiscoverRequest = z.object({
  kind: z.literal("discover"),
  id: id,
  /** Origin whose sitemap and homepage links are read. */
  origin: z.url({ protocol: /^https?$/ }).max(300),
  homeUrl: z.url({ protocol: /^https?$/ }).max(500),
});
export type VisualSidecarDiscoverRequest = z.infer<typeof VisualSidecarDiscoverRequest>;

export const VisualSidecarDiscoverResult = z.object({
  ok: z.boolean(),
  sitemapUrls: z.array(z.string().max(500)).max(2000),
  sitemapsFound: z.array(z.string().max(300)).max(20),
  linkUrls: z.array(z.string().max(500)).max(1000),
  detail: z.string().max(500),
});
export type VisualSidecarDiscoverResult = z.infer<typeof VisualSidecarDiscoverResult>;

export const VisualSidecarResult = z.object({
  ok: z.boolean(),
  pages: z.array(VisualSidecarPage).max(MAX_VISUAL_PAGES),
  detail: z.string().max(2000),
  durationMs: z.number().int().nonnegative(),
});
export type VisualSidecarResult = z.infer<typeof VisualSidecarResult>;

// ---- What the runner returns -----------------------------------------------------------------

export const VisualShot = z.object({
  diffPercent: z.number().min(0).max(100).nullable(),
  beforeFile: Short(200).nullable(),
  afterFile: Short(200).nullable(),
  diffFile: Short(200).nullable(),
  loadMs: z.number().int().nonnegative(),
  overflowPx: z.number().int().nonnegative(),
  baselineCreated: z.boolean(),
});
export type VisualShot = z.infer<typeof VisualShot>;

export const VisualPageResult = z.object({
  path: VisualPath,
  slug: z.string().regex(/^[A-Za-z0-9._-]{1,80}$/),
  role: VisualPageRole,
  /** Absolute URL that was opened (after rewrite). */
  url: z.string().max(500),
  verdict: VisualVerdict,
  /** HTTP status of the desktop load. */
  status: z.number().int().nullable(),
  durationMs: z.number().int().nonnegative(),
  /** One sentence: why this verdict. */
  detail: z.string().max(500),
  problems: z.array(VisualProblem).max(30),
  desktop: VisualShot,
  mobile: VisualShot,
});
export type VisualPageResult = z.infer<typeof VisualPageResult>;

export const VisualDiscoveryInfo = z.object({
  enabled: z.boolean(),
  sitemapPages: z.number().int().nonnegative(),
  linkPages: z.number().int().nonnegative(),
  /** Pages found before the cap, include/exclude and de-duplication were applied. */
  found: z.number().int().nonnegative(),
  checked: z.number().int().nonnegative(),
  truncated: z.boolean(),
  note: z.string().max(300),
});
export type VisualDiscoveryInfo = z.infer<typeof VisualDiscoveryInfo>;

/** Job result from `site.visual.capture`. */
export const VisualCaptureResult = z.object({
  ok: z.boolean(),
  mode: VisualCaptureMode,
  pages: z.array(VisualPageResult).max(MAX_VISUAL_PAGES),
  /** CLEAN / CHANGED / BROKEN for the whole run; FAILED when the run itself did not work. */
  status: z.enum(["CLEAN", "CHANGED", "BROKEN", "FAILED"]),
  detail: z.string().max(2000),
  durationMs: z.number().int().nonnegative(),
  discovery: VisualDiscoveryInfo.nullable(),
});
export type VisualCaptureResult = z.infer<typeof VisualCaptureResult>;

// ---- Page discovery (runner side, pure) ------------------------------------------------------

/** Paths never worth a screenshot: admin, login, APIs, feeds, uploads and code. */
export const BUILTIN_VISUAL_EXCLUDES = [
  "/wp-admin*",
  "/wp-login*",
  "/wp-json*",
  "/wp-content/*",
  "/wp-includes/*",
  "/xmlrpc*",
  "/feed*",
  "*/feed/",
  "*/feed",
  "/comments/feed*",
  "/cdn-cgi/*",
];

const ASSET_PATH =
  /\.(?:pdf|jpe?g|png|gif|webp|avif|svg|ico|bmp|zip|gz|tar|rar|7z|mp[34]|mov|avi|webm|css|js|json|xml|txt|docx?|xlsx?|pptx?|csv|woff2?|ttf|eot)$/i;

/**
 * Whole-string glob match (`*` = any run of characters, case-insensitive) in time proportional
 * to pattern length x text length. A regular expression built from the pattern backtracks
 * exponentially on patterns like `/*a*a*a*b`, and site owners control both sides (A225).
 */
function globMatch(pattern: string, text: string): boolean {
  const p = (
    pattern.startsWith("/") || pattern.startsWith("*") ? pattern : `/${pattern}`
  ).toLowerCase();
  const t = text.toLowerCase();
  let pi = 0;
  let ti = 0;
  let star = -1;
  let mark = 0;
  while (ti < t.length) {
    if (pi < p.length && p[pi] === "*") {
      star = pi++;
      mark = ti;
    } else if (pi < p.length && p[pi] === t[ti]) {
      pi++;
      ti++;
    } else if (star >= 0) {
      pi = star + 1;
      ti = ++mark;
    } else {
      return false;
    }
  }
  while (pi < p.length && p[pi] === "*") pi++;
  return pi === p.length;
}

/** True when `path` matches any pattern (`*` = anything, case-insensitive, whole path). */
export function matchesVisualPattern(path: string, patterns: readonly string[]): boolean {
  // "/shop" and "/shop/" are the same page for matching purposes.
  const bare = path.length > 1 ? path.replace(/\/+$/, "") : path;
  const withSlash = bare === "/" ? bare : `${bare}/`;
  return patterns.some((pat) => globMatch(pat, bare) || globMatch(pat, withSlash));
}

function hostKey(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

/**
 * Turn a sitemap or link URL into a clean path on `origin`, or null (other site, a file, a
 * query-string variant, or a path the browser cannot be sent to).
 */
export function normalizeVisualCandidate(raw: string, origin: string): string | null {
  let url: URL;
  let base: URL;
  try {
    base = new URL(origin);
    url = new URL(raw, base);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol)) return null;
  if (hostKey(url.hostname) !== hostKey(base.hostname)) return null;
  if (url.search) return null;
  let path = url.pathname.replace(/\/{2,}/g, "/");
  if (path === "") path = "/";
  if (path.length > 1 && path.endsWith("/")) path = path.replace(/\/+$/, "");
  if (ASSET_PATH.test(path)) return null;
  const ok = VisualPath.safeParse(path);
  if (!ok.success) return null;
  // Canonical form keeps the trailing slash WordPress uses for pretty permalinks.
  return path === "/" ? "/" : `${path}/`;
}

export interface VisualPlanInput {
  origin: string;
  /** Homepage, Settings → Health check paths, and plain paths from the include list. */
  seeds: string[];
  sitemapUrls: string[];
  linkUrls: string[];
  maxPages: number;
  include: readonly string[];
  exclude: readonly string[];
}

export interface VisualPlan {
  paths: string[];
  sitemapPages: number;
  linkPages: number;
  /** Distinct candidate pages before the cap. */
  found: number;
  truncated: boolean;
}

function depthOf(path: string): number {
  return path === "/" ? 0 : path.split("/").filter(Boolean).length;
}

/**
 * Pick the pages to check: seeds first, then sitemap and homepage links, shallow pages before
 * deep ones (about/services/contact before a year of blog posts), then cut at `maxPages`.
 */
export function planVisualPages(input: VisualPlanInput): VisualPlan {
  const excludes = [...BUILTIN_VISUAL_EXCLUDES, ...input.exclude];
  const wanted = input.include.filter((p) => p.includes("*"));
  const keep = (path: string): boolean => {
    if (matchesVisualPattern(path, excludes)) return false;
    if (wanted.length > 0 && path !== "/" && !matchesVisualPattern(path, wanted)) return false;
    return true;
  };

  const seen = new Set<string>();
  const seeds: string[] = [];
  for (const raw of input.seeds) {
    const path = normalizeVisualCandidate(raw, input.origin);
    // Seeds skip include/exclude (you asked for them) but never wp-admin and friends.
    if (!path || seen.has(path) || matchesVisualPattern(path, BUILTIN_VISUAL_EXCLUDES)) continue;
    seen.add(path);
    seeds.push(path);
  }

  const fromSitemap: string[] = [];
  const fromLinks: string[] = [];
  for (const [list, out] of [
    [input.sitemapUrls, fromSitemap],
    [input.linkUrls, fromLinks],
  ] as const) {
    for (const raw of list) {
      const path = normalizeVisualCandidate(raw, input.origin);
      if (!path || seen.has(path) || !keep(path)) continue;
      seen.add(path);
      out.push(path);
    }
  }

  // Stable sort by depth keeps sitemap order inside a depth, sitemap before links.
  const rest = [...fromSitemap, ...fromLinks]
    .map((path, index) => ({ path, index }))
    .sort((a, b) => depthOf(a.path) - depthOf(b.path) || a.index - b.index)
    .map((x) => x.path);

  const all = [...seeds, ...rest];
  const limit = Math.max(1, Math.min(input.maxPages, MAX_VISUAL_PAGES));
  const paths = all.slice(0, limit);
  const chosen = new Set(paths);
  return {
    paths,
    sitemapPages: fromSitemap.filter((p) => chosen.has(p)).length,
    linkPages: fromLinks.filter((p) => chosen.has(p)).length,
    found: all.length,
    truncated: all.length > paths.length,
  };
}

// ---- Verdicts (runner side, pure) ------------------------------------------------------------

const ERROR_PAGE_PATTERNS: [RegExp, string][] = [
  [/there has been a critical error on this website/i, "WordPress critical error"],
  [/error establishing a database connection/i, "database connection error"],
  [/fatal error:/i, "PHP fatal error"],
  [/parse error:/i, "PHP parse error"],
  [/briefly unavailable for scheduled maintenance/i, "stuck in maintenance mode"],
  [/\b(?:502 bad gateway|503 service unavailable|504 gateway time-?out)\b/i, "server error page"],
  [/\b(?:internal server error)\b/i, "internal server error page"],
  [/(?:^|\s)(?:404|page not found)\b[\s\S]{0,40}(?:not found|oops)/i, "page not found"],
  [/this site can[’']t be reached|err_[a-z_]+/i, "browser error page"],
  [/access denied|attention required! \| cloudflare|just a moment\.\.\./i, "blocked by a firewall"],
];

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isFirstParty(requestUrl: string, origin: string): boolean {
  const host = hostKey(hostOf(requestUrl));
  const base = hostKey(hostOf(origin));
  if (!host || !base) return false;
  return host === base || host.endsWith(`.${base}`);
}

function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const file = `${u.pathname}`.slice(0, 80);
    return `${u.hostname}${file}`;
  } catch {
    return url.slice(0, 80);
  }
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

const HTTP_REASON: Record<number, string> = {
  400: "bad request",
  401: "needs a login",
  403: "access denied",
  404: "not found",
  410: "gone",
  429: "rate limited",
  500: "server error",
  502: "bad gateway",
  503: "service unavailable",
  504: "gateway timeout",
};

export interface ClassifyOptions {
  origin: string;
  maxDiffPercent: number;
  /** Which devices had a baseline to compare with is read from the measures themselves. */
}

function deviceProblems(m: VisualDeviceMeasure, opts: ClassifyOptions): VisualProblem[] {
  const out: VisualProblem[] = [];
  const dev = m.device;
  const label = dev === "mobile" ? "On mobile, " : "";
  const add = (
    kind: VisualProblemKind,
    severity: "broken" | "note",
    message: string,
    device: VisualDevice | null = dev,
  ) => out.push({ kind, severity, device, message: message.slice(0, 400) });

  if (m.navError || m.status === null) {
    add(
      "load_failed",
      "broken",
      `${label}the page did not load${m.navError ? `: ${m.navError}` : " (no response)"}.`,
    );
    return out;
  }
  if (m.status >= 400) {
    const why = HTTP_REASON[m.status];
    add(
      "http_error",
      "broken",
      `${label}the server answered HTTP ${m.status}${why ? ` (${why})` : ""}.`,
    );
  }
  if (!m.settled) {
    // Nothing measured on a page that was still changing can be trusted: say so, judge nothing.
    add(
      "not_settled",
      "note",
      `${label}the page did not finish loading (it was still changing after 15 s, even on a second try), so it was not compared.`,
    );
    return out;
  }
  // A flat screenshot only means "blank" when there is hardly any text either (a short
  // landing page is mostly white but has words).
  if (
    (m.uniform && m.textChars < VISUAL_BLANK_TEXT_CHARS) ||
    (m.textChars < 5 && m.imageCount === 0)
  ) {
    add("blank_page", "broken", `${label}the page is blank: no visible text or pictures.`);
  }
  const snippet = `${m.title}\n${m.bodySnippet}`;
  const hit = ERROR_PAGE_PATTERNS.find(([re]) => re.test(snippet));
  if (hit && m.status < 400) add("error_page", "broken", `${label}the page shows a ${hit[1]}.`);

  const firstParty = m.failedRequests.filter((r) => isFirstParty(r.url, opts.origin));
  const styleScript = firstParty.filter((r) => ["stylesheet", "script"].includes(r.type));
  if (styleScript.length > 0) {
    const names = [...new Set(styleScript.map((r) => shortUrl(r.url)))].slice(0, 3).join(", ");
    add(
      "missing_style_script",
      "broken",
      `${label}${plural(styleScript.length, "style or script file")} failed to load (${names}).`,
    );
  }
  const assets = firstParty.filter(
    (r) => ["image", "font", "media"].includes(r.type) && r.status !== null,
  );
  if (assets.length > 0) {
    const names = [...new Set(assets.map((r) => shortUrl(r.url)))].slice(0, 3).join(", ");
    add(
      "missing_asset",
      "broken",
      `${label}${plural(assets.length, "image or font")} missing on the site (${names}).`,
    );
  } else if (m.brokenImages > 0) {
    const names = m.brokenImageSrcs.slice(0, 3).map(shortUrl).join(", ");
    add(
      "broken_images",
      "broken",
      `${label}${plural(m.brokenImages, "picture")} show as broken${names ? ` (${names})` : ""}.`,
    );
  }
  if (m.overflowPx > VISUAL_OVERFLOW_TOLERANCE_PX) {
    add(
      "overflow",
      "broken",
      `${dev === "mobile" ? "On mobile the" : "The"} page scrolls sideways by ${m.overflowPx}px; something is wider than the screen.`,
    );
  }
  if (m.capped) {
    add(
      "screenshot_capped",
      "note",
      `${label}the page is ${m.pageHeight}px tall; the screenshot shows the first ${m.shotHeight}px only.`,
    );
  }
  const other = m.failedRequests.filter(
    (r) => !styleScript.includes(r) && !assets.includes(r) && !isFirstParty(r.url, opts.origin),
  );
  if (other.length > 0) {
    const hosts = [...new Set(other.map((r) => hostOf(r.url)))].slice(0, 3).join(", ");
    add(
      "third_party_failed",
      "note",
      `${label}${plural(other.length, "request")} to other sites failed (${hosts}).`,
    );
  }
  if (m.consoleErrors.length > 0) {
    add(
      "console_errors",
      "note",
      `${label}${plural(m.consoleErrors.length, "browser console error")}: ${m.consoleErrors[0]}`,
    );
  }
  if (m.loadMs > VISUAL_SLOW_LOAD_MS) {
    add("slow_load", "note", `${label}the page took ${(m.loadMs / 1000).toFixed(1)} s to load.`);
  }
  if (m.finalUrl && hostKey(hostOf(m.finalUrl)) !== hostKey(hostOf(opts.origin))) {
    add("redirect_offsite", "note", `${label}the page redirects to ${hostOf(m.finalUrl)}.`);
  }
  return out;
}

function shotOf(m: VisualDeviceMeasure): VisualShot {
  return {
    diffPercent: m.diffPercent,
    beforeFile: m.beforeFile,
    afterFile: m.afterFile,
    diffFile: m.diffFile,
    loadMs: m.loadMs,
    overflowPx: m.overflowPx,
    baselineCreated: m.baselineCreated,
  };
}

/** What comparing one device's structure with its baseline found (computed by the runner). */
export interface StructureOutcome {
  /** A structural baseline existed to compare with. */
  hadBaseline: boolean;
  /** This run saved the structure as the new baseline. */
  created: boolean;
  problems: StructureProblem[];
}
export interface StructureInput {
  desktop: StructureOutcome;
  mobile: StructureOutcome;
}
const NO_STRUCTURE: StructureOutcome = { hadBaseline: false, created: false, problems: [] };

/**
 * Turn one page's raw measurements into a verdict with plain-language problems. Structure
 * decides Changed and Broken; a pixel difference alone is only a note to review.
 */
export function classifyVisualPage(
  page: VisualSidecarPage,
  opts: ClassifyOptions,
  mode: VisualCaptureMode,
  structure: StructureInput = { desktop: NO_STRUCTURE, mobile: NO_STRUCTURE },
): VisualPageResult {
  const problems: VisualProblem[] = [];
  for (const m of [page.desktop, page.mobile]) {
    problems.push(...deviceProblems(m, opts));
    const st = m.device === "mobile" ? structure.mobile : structure.desktop;
    const prefix = m.device === "mobile" ? "On mobile: " : "";
    for (const sp of st.problems)
      problems.push({
        kind: sp.kind,
        severity: sp.severity,
        device: m.device,
        message: `${prefix}${sp.message}`.slice(0, 400),
      });
    // Pixels are evidence, not a verdict: only worth a look when the structure matches.
    if (m.settled && m.diffPercent !== null && m.diffPercent > opts.maxDiffPercent) {
      const structural = st.problems.length > 0;
      problems.push({
        kind: "visual_diff",
        severity: "note",
        device: m.device,
        message: structural
          ? `${prefix}the picture also differs (${m.diffPercent}% of pixels).`
          : `${m.device === "mobile" ? "On mobile: v" : "V"}isual change, review: ${m.diffPercent}% of the picture differs, but the page structure is the same. Compare Before and After.`,
      });
    }
  }
  const broken = problems.filter((p) => p.severity === "broken");
  const changes = problems.filter((p) => p.severity === "change");
  const created =
    page.desktop.baselineCreated ||
    page.mobile.baselineCreated ||
    structure.desktop.created ||
    structure.mobile.created;
  let verdict: VisualVerdict = "ok";
  let detail = "Looks fine.";
  if (broken.length > 0) {
    verdict = "broken";
    detail = broken[0]?.message ?? "The page is broken.";
    if (broken.length > 1) detail += ` (+${broken.length - 1} more)`;
  } else if (changes.length > 0) {
    verdict = "changed";
    detail = changes[0]?.message ?? "The page structure changed.";
    if (changes.length > 1) detail += ` (+${changes.length - 1} more)`;
  } else if (created && mode === "once") {
    verdict = "new";
    detail =
      "First time this page was checked: its structure and screenshots are now the baseline.";
    problems.push({
      kind: "baseline_created",
      severity: "note",
      device: null,
      message: "Baseline saved. The next check compares against it.",
    });
  } else if (problems.some((p) => p.kind === "visual_diff")) {
    detail = "Structure is the same as the baseline; the picture differs, please review.";
  } else if (problems.some((p) => p.kind === "not_settled")) {
    detail = "Did not finish loading, so it was not compared.";
  } else if (problems.length > 0) {
    detail = `Looks fine, with ${plural(problems.length, "note")}.`;
  }
  return {
    path: page.path,
    slug: page.slug,
    role: page.role,
    url: page.url,
    verdict,
    status: page.desktop.status,
    durationMs: page.desktop.loadMs,
    detail: detail.slice(0, 500),
    problems,
    desktop: shotOf(page.desktop),
    mobile: shotOf(page.mobile),
  };
}

export interface VisualRunSummary {
  status: "CLEAN" | "CHANGED" | "BROKEN";
  detail: string;
  counts: { total: number; ok: number; new: number; changed: number; broken: number };
}

/** The whole run is CLEAN only when every page passes. */
export function summariseVisualRun(pages: readonly VisualPageResult[]): VisualRunSummary {
  const counts = { total: pages.length, ok: 0, new: 0, changed: 0, broken: 0 };
  for (const p of pages) counts[p.verdict] += 1;
  const status: VisualRunSummary["status"] =
    counts.broken > 0 ? "BROKEN" : counts.changed > 0 ? "CHANGED" : "CLEAN";
  const parts: string[] = [];
  if (counts.broken > 0) parts.push(`${counts.broken} broken`);
  if (counts.changed > 0) parts.push(`${counts.changed} changed`);
  const good = counts.ok + counts.new;
  parts.push(`${good} OK`);
  let detail = `${plural(counts.total, "page")} checked: ${parts.join(", ")}.`;
  if (counts.new > 0 && counts.new === counts.total)
    detail = `Baseline created for ${plural(counts.total, "page")}: nothing to compare with yet. Run the check again after changes to see differences.`;
  else if (counts.new > 0) detail += ` ${plural(counts.new, "new page")} added to the baseline.`;
  return { status, detail: detail.slice(0, 500), counts };
}

// ---- API views -------------------------------------------------------------------------------

export const VisualPageView = z.object({
  id: id,
  path: z.string().max(200),
  slug: z.string().max(80),
  role: VisualPageRole,
  url: z.string().max(500),
  verdict: VisualVerdict,
  ok: z.boolean(),
  status: z.number().int().nullable(),
  detail: z.string().max(500),
  loadMs: z.number().int().nullable(),
  problems: z.array(VisualProblem).max(30),
  diffPercent: z.number().nullable(),
  diffPercentMobile: z.number().nullable(),
  changed: z.boolean(),
  hasBefore: z.boolean(),
  hasAfter: z.boolean(),
  hasDiff: z.boolean(),
  hasBeforeMobile: z.boolean(),
  hasAfterMobile: z.boolean(),
  hasDiffMobile: z.boolean(),
  /** Last time a person accepted this page's look as the baseline. */
  acceptedAt: iso.nullable(),
  /** Verdict of the same page in the check before this one (for "newly broken"). */
  previousVerdict: VisualVerdict.nullable(),
});
export type VisualPageView = z.infer<typeof VisualPageView>;

export const VisualCheckView = z.object({
  id: id,
  siteId: id,
  siteName: z.string().max(200),
  environmentId: id,
  environment: Env,
  trigger: VisualCheckTrigger,
  status: VisualCheckStatus,
  summary: z.string().max(500),
  maxDiffPercent: z.number(),
  deploymentId: id.nullable(),
  deploymentTargetId: id.nullable(),
  startedAt: iso,
  finishedAt: iso.nullable(),
  /** Manual checks compare with the site's baseline; deploy checks with their own "before". */
  comparesWith: z.enum(["baseline", "before", "none"]),
  /** Date the site's baseline was first created (null before the first manual check). */
  baselineSince: iso.nullable(),
  pages: z.array(VisualPageView).max(MAX_VISUAL_PAGES),
});
export type VisualCheckView = z.infer<typeof VisualCheckView>;

export const VisualCheckListItem = VisualCheckView.omit({
  pages: true,
  comparesWith: true,
  baselineSince: true,
}).extend({
  pageCount: z.number().int().nonnegative(),
  changedPages: z.number().int().nonnegative(),
  brokenPages: z.number().int().nonnegative(),
});
export type VisualCheckListItem = z.infer<typeof VisualCheckListItem>;

export const VisualOverview = z.object({
  recent: z.array(VisualCheckListItem).max(100),
  changedOpen: z.number().int().nonnegative(),
  brokenOpen: z.number().int().nonnegative(),
  checkedToday: z.number().int().nonnegative(),
  settings: VisualCheckSettings,
});
export type VisualOverview = z.infer<typeof VisualOverview>;

export const VisualSiteConfigView = VisualSiteConfig.extend({
  /** What applies right now after merging with the company defaults. */
  effective: VisualDiscoverySettings,
});
export type VisualSiteConfigView = z.infer<typeof VisualSiteConfigView>;

/**
 * Seed pages for a visual check: the homepage and Settings → Health checks extra paths (never
 * wp-admin, A151 / A163). The runner adds pages found in the sitemap and homepage links.
 */
function isWpAdminPath(path: string): boolean {
  return path === "/wp-admin" || path === "/wp-admin/" || path.startsWith("/wp-admin/");
}

export function buildVisualPages(
  envUrl: string,
  sshHost: string,
  health: HealthCheckSettings,
): VisualPageRequest[] {
  const origin = healthFetchOrigin(envUrl, sshHost);
  // Never open wp-admin in a browser (A151): drop the setting and any extra path under it.
  const settings: HealthCheckSettings = {
    ...health,
    checkWpAdmin: false,
    extraPaths: health.extraPaths.filter((p) => !isWpAdminPath(p)),
  };
  const urls = buildHealthUrls(origin, settings).slice(0, MAX_VISUAL_PAGES);
  return urls.map((url) => {
    const path = new URL(url).pathname || "/";
    const role: VisualPageRole = path === "/" || path === "" ? "home" : "extra";
    return VisualPageRequest.parse({ path: path.startsWith("/") ? path : `/${path}`, url, role });
  });
}

/** Diff % from changed pixel count and image size. */
export function visualDiffPercent(changedPixels: number, width: number, height: number): number {
  const total = Math.max(1, width * height);
  return Math.min(100, Math.round((10000 * Math.max(0, changedPixels)) / total) / 100);
}

/** File name of one screenshot in a check folder (desktop keeps the original names). */
export function visualFileName(
  slug: string,
  kind: "before" | "after" | "diff",
  device: VisualDevice,
): string {
  return `${slug}-${kind}${device === "mobile" ? "-mobile" : ""}.png`;
}

/** File name of a baseline picture in the per-environment baseline folder. */
export function visualBaselineFileName(slug: string, device: VisualDevice): string {
  return `${slug}.${device}.png`;
}
