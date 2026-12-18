#!/usr/bin/env node
// Playwright sidecar for UlixOps visual checks (A163, reworked A220). Polls
// /work/<id>/request.json and does one of two jobs:
//   kind "discover": read sitemap(s) and the homepage links, return candidate URLs;
//   kind "capture":  open every page on desktop and mobile, measure it (status, load time,
//                    failed requests, console errors, overflow, layout shift, blank page),
//                    screenshot it and pixel-diff against the baseline.
// It only MEASURES. Verdicts and page selection are decided by the runner (packages/shared).
// No network access to the hub: only the pages named in the request.
/* global window, document, NodeFilter */
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { EXPAND_SCROLL } from "./expand-scroll.mjs";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

const WORK = process.env.VISUAL_WORK_DIR || "/work";
const POLL_MS = 2_000;
const NAV_TIMEOUT_MS = 30_000;
const IDLE_WAIT_MS = 6_000;
const MAX_PAGES = 50;
const CONCURRENCY = 2;
/** Tallest picture kept per page; keeps memory and disk bounded on very long pages. */
const MAX_SHOT_HEIGHT = 10_000;
/** Longest we wait for a page to finish loading before saying it did not. */
const SETTLE_TIMEOUT_MS = 15_000;
const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1 UlixOps-VisualCheck/2";
const DESKTOP_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 UlixOps-VisualCheck/2";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function slugOf(pagePath) {
  const trimmed = pagePath.trim().replace(/\/+/g, "/");
  if (trimmed === "/" || trimmed === "") return "home";
  const clean =
    trimmed
      .replace(/^\/+|\/+$/g, "")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "page";
  if (clean.length <= 60) return clean;
  let h = 5381;
  for (const ch of trimmed) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return `${clean.slice(0, 60).replace(/-+$/, "")}-${h.toString(36).padStart(6, "0").slice(0, 8)}`;
}

const cut = (text, n) => String(text ?? "").slice(0, n);

function fileName(slug, kind, device) {
  return `${slug}-${kind}${device === "mobile" ? "-mobile" : ""}.png`;
}

// ---- Pictures --------------------------------------------------------------------------------

async function writePng(file, png) {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, PNG.sync.write(png), { mode: 0o640 });
  await rename(tmp, file);
}

/** Copy `png` onto a larger transparent canvas so differently tall pages can be compared. */
function pad(png, width, height) {
  if (png.width === width && png.height === height) return png;
  const out = new PNG({ width, height });
  PNG.bitblt(png, out, 0, 0, png.width, png.height, 0, 0);
  return out;
}

function diffPercent(changed, width, height) {
  const total = Math.max(1, width * height);
  return Math.min(100, Math.round((10000 * Math.max(0, changed)) / total) / 100);
}

/** True when nearly every sampled pixel has the same colour (a blank or flat page). */
function isUniform(png) {
  const { width, height, data } = png;
  const stepX = Math.max(1, Math.floor(width / 40));
  const stepY = Math.max(1, Math.floor(height / 40));
  const first = [data[0], data[1], data[2]];
  let same = 0;
  let total = 0;
  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const i = (y * width + x) * 4;
      total++;
      if (
        Math.abs(data[i] - first[0]) < 4 &&
        Math.abs(data[i + 1] - first[1]) < 4 &&
        Math.abs(data[i + 2] - first[2]) < 4
      )
        same++;
    }
  }
  return total > 0 && same / total > 0.995;
}

// ---- One page on one device ------------------------------------------------------------------

/** Stops CSS motion so two captures of the same page look the same. */
const FREEZE_CSS =
  "*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important;transition:none!important;scroll-behavior:auto!important;caret-color:transparent!important}";

/** Content that changes between visits for no reason a site owner cares about: cookie banners,
 * chat widgets, ads, sliders, counters, dates, latest-post lists, videos and embeds. Hidden for
 * the screenshot and left out of the structural fingerprint. Per-site selectors are added. */
const DEFAULT_IGNORE = [
  "#onetrust-banner-sdk",
  "#onetrust-consent-sdk",
  "#CybotCookiebotDialog",
  ".cky-consent-container",
  ".cc-window",
  ".cookie-notice-container",
  "#cookie-law-info-bar",
  "#cmplz-cookiebanner-container",
  ".grecaptcha-badge",
  "#hubspot-messages-iframe-container",
  ".intercom-lightweight-app",
  "#tidio-chat",
  "#tidio-chat-iframe",
  ".crisp-client",
  "#fb-root",
  ".fb_dialog",
  "[id^='chat-widget']",
  ".adsbygoogle",
  "ins.adsbygoogle",
  "[id^='google_ads']",
  "iframe[src*='doubleclick']",
  ".swiper",
  ".swiper-container",
  ".slick-slider",
  ".owl-carousel",
  ".flexslider",
  ".carousel",
  "[class*='slider']",
  ".counter",
  "[data-counter]",
  ".odometer",
  "time",
  ".entry-date",
  ".post-date",
  ".posted-on",
  ".wp-block-latest-posts",
  ".widget_recent_entries",
  ".widget_recent_comments",
  ".wp-block-calendar",
  "iframe[src*='youtube']",
  "iframe[src*='vimeo']",
  "iframe[src*='google.com/maps']",
  "video",
];

/**
 * Wait until the page has really finished loading: document complete, fonts ready, every image
 * decoded, and the page height unchanged across consecutive samples. Network idle is tried but
 * not required (chat widgets and trackers poll forever). Returns false when it never settles.
 */
async function settlePage(page) {
  await page.waitForLoadState("networkidle", { timeout: IDLE_WAIT_MS }).catch(() => undefined);
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  let last = "";
  let stable = 0;
  while (Date.now() < deadline) {
    const state = await page
      .evaluate(async () => {
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
        const imgs = Array.from(document.images).filter((i) => i.currentSrc || i.src);
        await Promise.race([
          Promise.all(imgs.map((i) => (i.decode ? i.decode().catch(() => undefined) : undefined))),
          new Promise((r) => setTimeout(r, 4000)),
        ]);
        const root = document.documentElement;
        return {
          complete: document.readyState === "complete",
          fonts: !document.fonts || document.fonts.status === "loaded",
          pending: imgs.filter((i) => !i.complete).length,
          // The body's own height too: scrollHeight never drops below the window height.
          height: `${Math.max(root.scrollHeight, document.body ? document.body.scrollHeight : 0)}:${Math.round(document.body ? document.body.getBoundingClientRect().height : 0)}`,
        };
      })
      .catch(() => null);
    if (state && state.complete && state.fonts && state.pending === 0 && state.height === last)
      stable += 1;
    else stable = 0;
    if (stable >= 2) return true;
    last = state ? state.height : "";
    await sleep(400);
  }
  return false;
}

/** Walk down the page so lazy images and sections load, then return to the top. */
async function scrollThrough(page) {
  await page
    .evaluate(async () => {
      const step = Math.max(300, window.innerHeight - 100);
      const max = Math.min(document.documentElement.scrollHeight, 14000);
      for (let y = 0; y < max; y += step) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 120));
      }
      window.scrollTo(0, 0);
    })
    .catch(() => undefined);
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  await sleep(300);
}

const PAGE_METRICS = () => {
  const body = document.body;
  const text = ((body && body.innerText) || "").replace(/\s+/g, " ").trim();
  const imgs = Array.from(document.images);
  const broken = imgs.filter((i) => i.complete && i.naturalWidth === 0 && (i.currentSrc || i.src));
  const root = document.documentElement;
  return {
    overflowPx: Math.max(0, Math.round(root.scrollWidth - window.innerWidth)),
    height: Math.max(root.scrollHeight, body ? body.scrollHeight : 0),
    textChars: text.length,
    imageCount: imgs.length,
    brokenImages: broken.length,
    brokenSrcs: broken.slice(0, 5).map((i) => i.currentSrc || i.src),
    title: document.title || "",
    snippet: text.slice(0, 700),
  };
};

/**
 * Structural fingerprint of the settled page (see packages/shared/src/visual-structure.ts):
 * landmarks, headings, top-level sections with hashed text, buttons, size, overflow and the
 * largest empty gap. Volatile content (the ignore selectors) is left out. Runs in the page.
 */
const FINGERPRINT = (ignoreSel) => {
  const visCache = new Map();
  const isHidden = (el) => {
    if (visCache.has(el)) return visCache.get(el);
    let hidden;
    try {
      hidden = !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    } catch {
      hidden = false;
    }
    visCache.set(el, hidden);
    return hidden;
  };
  const isIgnored = (el) => {
    if (!ignoreSel) return false;
    try {
      return !!el.closest(ignoreSel);
    } catch {
      return false;
    }
  };
  const usable = (el) => !isHidden(el) && !isIgnored(el);
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left + window.scrollX),
      y: Math.round(r.top + window.scrollY),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  };
  const norm = (t) => t.toLowerCase().replace(/\s+/g, " ").replace(/\d+/g, "#").trim();
  const hash = (t) => {
    let h = 5381;
    for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
    return h.toString(36);
  };
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
  const textOf = (root) => {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let out = "";
    while (w.nextNode()) {
      const n = w.currentNode;
      if (!n.nodeValue || !n.nodeValue.trim()) continue;
      const el = n.parentElement;
      if (!el || SKIP.has(el.tagName) || !usable(el)) continue;
      out += ` ${n.nodeValue}`;
    }
    return norm(out);
  };
  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : "";
    const cls =
      !id && typeof el.className === "string" && el.className.trim()
        ? `.${el.className.trim().split(/\s+/)[0]}`
        : "";
    return `${tag}${id}${cls}`.slice(0, 60);
  };
  const nameOf = (el) =>
    (el.getAttribute("aria-label") || (el.id ? `#${el.id}` : "") || "").trim().slice(0, 60);

  const kindOf = (el) => {
    const role = el.getAttribute("role");
    const tag = el.tagName.toLowerCase();
    if (tag === "header" || role === "banner") return "header";
    if (tag === "nav" || role === "navigation") return "nav";
    if (tag === "main" || role === "main") return "main";
    if (tag === "footer" || role === "contentinfo") return "footer";
    if (tag === "aside" || role === "complementary") return "aside";
    if (tag === "form") return "form";
    return null;
  };
  const landmarks = [];
  const seen = new Set();
  let forms = 0;
  for (const el of document.querySelectorAll(
    "header,[role=banner],nav,[role=navigation],main,[role=main],footer,[role=contentinfo],aside,[role=complementary],form",
  )) {
    if (seen.has(el) || !usable(el)) continue;
    seen.add(el);
    const kind = kindOf(el);
    if (!kind) continue;
    // A <header>/<footer> inside an article or section belongs to that block, not the page.
    if (
      (kind === "header" || kind === "footer") &&
      el.closest("article,section,aside,main,[role=main]")
    )
      continue;
    if (kind === "form" && ++forms > 5) continue;
    const r = rectOf(el);
    if (r.w === 0 || r.h === 0) continue;
    const text = textOf(el);
    landmarks.push({ kind, label: nameOf(el), rect: r, text: hash(text), chars: text.length });
    if (landmarks.length >= 30) break;
  }

  const headings = [];
  for (const el of document.querySelectorAll("h1,h2,h3")) {
    if (!usable(el)) continue;
    const t = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (!t) continue;
    headings.push({ level: Number(el.tagName[1]), text: t.slice(0, 90), y: rectOf(el).y });
    if (headings.length >= 40) break;
  }

  // Top-level blocks of the main content (descend through single wrapper elements).
  let root = document.querySelector("main,[role=main]") || document.body;
  for (let i = 0; i < 3; i++) {
    const kids = Array.from(root.children).filter((c) => !SKIP.has(c.tagName) && usable(c));
    if (kids.length === 1) root = kids[0];
    else break;
  }
  const sections = [];
  for (const el of root.children) {
    if (SKIP.has(el.tagName) || !usable(el)) continue;
    const r = rectOf(el);
    if (r.h < 40) continue;
    const text = textOf(el);
    sections.push({ label: describe(el), rect: r, text: hash(text), chars: text.length });
    if (sections.length >= 40) break;
  }

  const buttons = [];
  for (const el of document.querySelectorAll(
    "button,[type=submit],a.button,a.btn,a[class*=button]",
  )) {
    if (!usable(el)) continue;
    const t = (el.textContent || el.value || "").replace(/\s+/g, " ").trim().slice(0, 50);
    if (t && !buttons.includes(t)) buttons.push(t);
    if (buttons.length >= 25) break;
  }

  // Largest vertical stretch with no text, picture, video or form control.
  const height = Math.max(
    document.documentElement.scrollHeight,
    document.body ? document.body.scrollHeight : 0,
  );
  const spans = [];
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let count = 0;
  while (w.nextNode() && count < 6000) {
    const n = w.currentNode;
    if (!n.nodeValue || !n.nodeValue.trim()) continue;
    const el = n.parentElement;
    if (!el || SKIP.has(el.tagName) || !usable(el)) continue;
    count++;
    range.selectNodeContents(n);
    const r = range.getBoundingClientRect();
    if (r.height > 0) spans.push([r.top + window.scrollY, r.bottom + window.scrollY]);
  }
  let images = 0;
  for (const el of document.querySelectorAll("img,video,canvas,svg,iframe,input,select,textarea")) {
    if (!usable(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.height <= 0 || r.width <= 0) continue;
    if (el.tagName === "IMG") images++;
    spans.push([r.top + window.scrollY, r.bottom + window.scrollY]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  let gap = 0;
  let cursor = 0;
  for (const [a, b] of spans) {
    if (a > cursor) gap = Math.max(gap, a - cursor);
    cursor = Math.max(cursor, b);
  }
  gap = Math.max(gap, height - cursor);

  const pageText = textOf(document.body);
  return {
    v: 1,
    width: window.innerWidth,
    height,
    overflowPx: Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth)),
    chars: pageText.length,
    images,
    blankGapPx: Math.max(0, Math.round(gap)),
    landmarks,
    headings,
    sections,
    buttons,
  };
};

function emptyMeasure(device) {
  return {
    device,
    navError: null,
    status: null,
    finalUrl: "",
    loadMs: 0,
    consoleErrors: [],
    failedRequests: [],
    brokenImages: 0,
    brokenImageSrcs: [],
    overflowPx: 0,
    textChars: 0,
    imageCount: 0,
    uniform: false,
    title: "",
    bodySnippet: "",
    pageHeight: 0,
    shotHeight: 0,
    capped: false,
    settled: true,
    fingerprint: null,
    screenshotTaken: false,
    hadBaseline: false,
    baselineCreated: false,
    diffPercent: null,
    beforeFile: null,
    afterFile: null,
    diffFile: null,
  };
}

/** host + path without query or fragment: the same file keeps the same key across versions. */
function resourceKey(url) {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`.slice(0, 140);
  } catch {
    return String(url).slice(0, 140);
  }
}

const RESOURCE_TYPES = new Set(["stylesheet", "script", "image", "font"]);

/** One fresh browser context: open the page and wait until it has really finished loading. */
async function openPage(browser, pageReq, device, opts) {
  const mobile = device === "mobile";
  const context = await browser.newContext({
    viewport: mobile
      ? { width: opts.mobileWidth, height: opts.mobileHeight }
      : { width: opts.viewportWidth, height: opts.viewportHeight },
    userAgent: mobile ? MOBILE_UA : DESKTOP_UA,
    // Not isMobile: without a viewport meta tag that would lay the page out at 980px wide.
    hasTouch: mobile,
    deviceScaleFactor: 1,
    ignoreHTTPSErrors: true,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const run = {
    context,
    page,
    consoleErrors: [],
    failed: [],
    resources: new Map(),
    navError: null,
    response: null,
    settled: true,
  };
  const note = (url, type, ok) => {
    if (!RESOURCE_TYPES.has(type)) return;
    const key = `${type}:${resourceKey(url)}`;
    run.resources.set(key, (run.resources.get(key) ?? true) && ok);
  };
  page.on("console", (msg) => {
    if (msg.type() === "error" && run.consoleErrors.length < 10)
      run.consoleErrors.push(cut(msg.text(), 240));
  });
  page.on("pageerror", (err) => {
    if (run.consoleErrors.length < 10) run.consoleErrors.push(cut(err.message, 240));
  });
  page.on("requestfailed", (req) => {
    const reason = req.failure()?.errorText || "failed";
    // Navigations away and cancelled prefetches are not failures of the page.
    if (/ERR_ABORTED|NS_BINDING_ABORTED/i.test(reason)) return;
    note(req.url(), req.resourceType(), false);
    run.failed.push({
      url: cut(req.url(), 300),
      type: req.resourceType(),
      status: null,
      reason: cut(reason, 120),
    });
  });
  page.on("response", (res) => {
    const status = res.status();
    const type = res.request().resourceType();
    note(res.url(), type, status < 400);
    if (status >= 400 && type !== "document")
      run.failed.push({
        url: cut(res.url(), 300),
        type,
        status,
        reason: `HTTP ${status}`,
      });
  });
  try {
    run.response = await page.goto(pageReq.url, { waitUntil: "load", timeout: NAV_TIMEOUT_MS });
  } catch (err) {
    run.navError = cut(err instanceof Error ? err.message.split("\n")[0] : "load failed", 300);
  }
  if (!run.navError) run.settled = await settlePage(page);
  return run;
}

/** Selectors left out of the comparison: the built-in list plus this site's own. */
function ignoreList(opts) {
  return [...DEFAULT_IGNORE, ...(opts.ignore ?? [])];
}

async function measureDeviceOnce(browser, pageReq, slug, device, opts) {
  const mobile = device === "mobile";
  const started = Date.now();
  const measure = emptyMeasure(device);
  const run = await openPage(browser, pageReq, device, opts);
  measure.loadMs = Date.now() - started;
  const { context, page } = run;
  try {
    measure.navError = run.navError;
    measure.consoleErrors = run.consoleErrors;
    if (run.response) {
      measure.status = run.response.status();
      measure.finalUrl = cut(page.url(), 500);
    }
    measure.settled = run.settled;
    if (!measure.navError) {
      const m = await page.evaluate(PAGE_METRICS).catch(() => null);
      if (m) {
        measure.overflowPx = m.overflowPx;
        measure.textChars = m.textChars;
        measure.imageCount = m.imageCount;
        measure.brokenImages = m.brokenImages;
        measure.brokenImageSrcs = m.brokenSrcs.map((s) => cut(s, 300));
        measure.title = cut(m.title, 200);
        measure.bodySnippet = cut(m.snippet, 700);
      }
      // From here on we touch the page: freeze motion, load lazy content, hide volatile content.
      await page.addStyleTag({ content: FREEZE_CSS }).catch(() => undefined);
      await page
        .evaluate(() =>
          document.querySelectorAll("video").forEach((v) => {
            v.pause();
            v.removeAttribute("autoplay");
          }),
        )
        .catch(() => undefined);
      // Sites that scroll inside a wrapper are opened up so the shot is the whole page.
      await page.evaluate(EXPAND_SCROLL).catch(() => undefined);
      await scrollThrough(page);
      // Lazy content is in now: the page must settle again before anything is recorded.
      if (!(await settlePage(page))) measure.settled = false;
      const ignore = ignoreList(opts);
      await page
        .addStyleTag({ content: ignore.map((s) => `${s}{visibility:hidden!important}`).join("") })
        .catch(() => undefined);
      const after = await page.evaluate(PAGE_METRICS).catch(() => null);
      const pageHeight = Math.max(1, after?.height ?? m?.height ?? 1);
      const width = mobile ? opts.mobileWidth : opts.viewportWidth;
      const height = Math.min(MAX_SHOT_HEIGHT, pageHeight);
      measure.pageHeight = pageHeight;
      measure.shotHeight = height;
      measure.capped = pageHeight > MAX_SHOT_HEIGHT;

      if (measure.settled) {
        const fp = await page.evaluate(FINGERPRINT, ignore.join(",")).catch(() => null);
        if (fp) {
          const resources = [...run.resources]
            .map(([key, ok]) => {
              const i = key.indexOf(":");
              return { type: key.slice(0, i), url: key.slice(i + 1), ok };
            })
            // Styles and scripts first: they matter most when the list is cut.
            .sort(
              (a, b) =>
                Number(a.type === "stylesheet" || a.type === "script") -
                Number(b.type === "stylesheet" || b.type === "script"),
            )
            .reverse()
            .slice(0, 120);
          measure.fingerprint = { ...fp, resources };
        }
      }

      // Deploy "before" shots are stored as -before so the later "after" run can diff them.
      const afterName = fileName(slug, opts.mode === "before" ? "before" : "after", device);
      const afterPath = path.join(opts.storeDir, afterName);
      try {
        // Full page, top to bottom. Taller than the cap: grow the window to the cap and take the
        // first MAX_SHOT_HEIGHT pixels (a clip cannot reach past the viewport).
        if (measure.capped) {
          await page.setViewportSize({ width, height });
          await sleep(400);
          await page.screenshot({
            path: afterPath,
            type: "png",
            animations: "disabled",
            caret: "hide",
          });
        } else {
          await page.screenshot({
            path: afterPath,
            type: "png",
            animations: "disabled",
            caret: "hide",
            fullPage: true,
          });
        }
        measure.screenshotTaken = true;
        if (opts.mode === "before") measure.beforeFile = afterName;
        else measure.afterFile = afterName;
      } catch (err) {
        measure.navError = cut(
          `screenshot failed: ${err instanceof Error ? err.message.split("\n")[0] : "error"}`,
          300,
        );
      }
    }
    measure.failedRequests = run.failed.slice(0, 25);
  } finally {
    await context.close().catch(() => undefined);
  }

  // A page that never settled is shown but neither compared nor saved as a baseline.
  if (measure.screenshotTaken && measure.settled) await compare(slug, device, measure, opts);
  return measure;
}

/** One try, and when the page did not settle, one more from a fresh load. */
async function measureDevice(browser, pageReq, slug, device, opts) {
  const first = await measureDeviceOnce(browser, pageReq, slug, device, opts);
  if (first.navError || first.settled) return first;
  return measureDeviceOnce(browser, pageReq, slug, device, opts);
}

/** Diff the new screenshot against its baseline (once) or its "before" (after). */
async function compare(slug, device, measure, opts) {
  const savedName = opts.mode === "before" ? measure.beforeFile : measure.afterFile;
  const afterPath = path.join(opts.storeDir, savedName);
  let after;
  try {
    after = PNG.sync.read(await readFile(afterPath));
  } catch {
    measure.afterFile = null;
    measure.beforeFile = null;
    return;
  }
  measure.uniform = isUniform(after);
  if (opts.mode === "before") return;

  const beforeName = fileName(slug, "before", device);
  const beforeInStore = path.join(opts.storeDir, beforeName);
  let reference = null;
  let referenceIsBaseline = false;
  if (opts.mode === "after" && existsSync(beforeInStore)) reference = beforeInStore;
  else if (opts.mode === "once" && opts.baselineDir) {
    const base = path.join(opts.baselineDir, `${slug}.${device}.png`);
    if (existsSync(base)) {
      reference = base;
      referenceIsBaseline = true;
    }
  }

  // A baseline taken at another screen width cannot be compared (the settings changed): start
  // a fresh one at the current width instead of reporting the whole page as changed.
  if (reference && referenceIsBaseline) {
    const head = (await readFile(reference)).subarray(16, 20);
    if (head.length === 4 && head.readUInt32BE(0) !== after.width) reference = null;
  }

  // Baselines saved before full-page shots are exactly one screen tall. When the page is now
  // photographed whole, comparing it with that one-screen picture would flag almost the whole
  // page as changed, so the old baseline is replaced by the full-page shot instead.
  if (reference && referenceIsBaseline) {
    const head = (await readFile(reference)).subarray(16, 24);
    const oneScreen = mobileDevice(device) ? opts.mobileHeight : opts.viewportHeight;
    if (
      head.length === 8 &&
      head.readUInt32BE(4) === oneScreen &&
      after.height > oneScreen + 100 &&
      opts.mode === "once" &&
      opts.baselineDir
    ) {
      try {
        await copyFile(afterPath, reference);
        measure.baselineCreated = true;
        measure.baselineUpgraded = true;
        return;
      } catch {
        /* keep the old baseline and compare as before */
      }
    }
  }

  if (!reference) {
    // First sight of this page: remember it as the baseline, unless it already looks broken.
    const looksBroken =
      (measure.status !== null && measure.status >= 400) ||
      (measure.uniform && measure.textChars < 30) ||
      measure.textChars < 5;
    if (opts.mode === "once" && opts.seedBaseline && opts.baselineDir && !looksBroken) {
      try {
        await copyFile(afterPath, path.join(opts.baselineDir, `${slug}.${device}.png`));
        measure.baselineCreated = true;
      } catch {
        /* the baseline is best effort; the page is still checked */
      }
    }
    return;
  }

  measure.hadBaseline = true;
  try {
    const before = PNG.sync.read(await readFile(reference));
    const w = Math.max(before.width, after.width);
    const h = Math.max(before.height, after.height);
    const a = pad(before, w, h);
    const b = pad(after, w, h);
    const diff = new PNG({ width: w, height: h });
    const changed = pixelmatch(a.data, b.data, diff.data, w, h, {
      threshold: opts.pixelThreshold,
      includeAA: false,
    });
    measure.diffPercent = diffPercent(changed, w, h);
    if (changed > 0) {
      // Pictures are kept only when something differs, to keep the store small.
      if (referenceIsBaseline) {
        await copyFile(reference, beforeInStore);
      }
      measure.beforeFile = beforeName;
      const diffName = fileName(slug, "diff", device);
      await writePng(path.join(opts.storeDir, diffName), diff);
      measure.diffFile = diffName;
    }
  } catch (err) {
    // A picture we cannot read must never look like "clean".
    measure.navError = cut(
      `comparison failed: ${err instanceof Error ? err.message : "error"}`,
      300,
    );
  }
}

const mobileDevice = (device) => device === "mobile";

async function capturePage(browser, pageReq, opts) {
  const slug = opts.slugFor(pageReq.path);
  const desktop = await measureDevice(browser, pageReq, slug, "desktop", opts);
  const mobile = await measureDevice(browser, pageReq, slug, "mobile", opts);
  return {
    path: pageReq.path,
    slug,
    role: pageReq.role,
    url: cut(pageReq.url, 500),
    desktop,
    mobile,
  };
}

// ---- Jobs ------------------------------------------------------------------------------------

async function handleCapture(dir, req) {
  const started = Date.now();
  await mkdir(req.storeDir, { recursive: true, mode: 0o750 });
  const used = new Set();
  const slugFor = (p) => {
    let slug = slugOf(p);
    for (let n = 2; used.has(slug); n++) slug = `${slugOf(p).slice(0, 70)}-${n}`;
    used.add(slug);
    return slug;
  };
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
  });
  try {
    const queue = req.pages.slice(0, MAX_PAGES).map((p, i) => ({ p, i }));
    const pages = new Array(queue.length);
    let stopped = false;
    const opts = { ...req, slugFor };
    // Slugs are assigned up front, in order, so concurrency cannot change them.
    const slugs = queue.map(({ p }) => slugFor(p.path));
    let next = 0;
    const worker = async () => {
      while (next < queue.length && !stopped) {
        const item = queue[next++];
        if (existsSync(path.join(dir, "cancel"))) {
          stopped = true;
          return;
        }
        pages[item.i] = await capturePage(browser, item.p, {
          ...opts,
          slugFor: () => slugs[item.i],
        });
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    const done = pages.filter(Boolean);
    return {
      ok: !stopped,
      pages: done,
      detail: stopped ? "Stopped on request." : `${done.length} page(s) captured`,
      durationMs: Date.now() - started,
    };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

function locs(xml) {
  const out = [];
  for (const m of String(xml).matchAll(
    /<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)\s*(?:\]\]>)?\s*<\/loc>/gi,
  )) {
    out.push(m[1].replace(/&amp;/g, "&"));
  }
  return out;
}

const hostKey = (h) => h.toLowerCase().replace(/^www\./, "");

async function handleDiscover(req) {
  const origin = new URL(req.origin);
  const sameHost = (u) => {
    try {
      return hostKey(new URL(u).hostname) === hostKey(origin.hostname);
    } catch {
      return false;
    }
  };
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
  });
  const result = { ok: true, sitemapUrls: [], sitemapsFound: [], linkUrls: [], detail: "" };
  try {
    const context = await browser.newContext({ userAgent: DESKTOP_UA, ignoreHTTPSErrors: true });
    const get = async (url) => {
      try {
        const res = await context.request.get(url, { timeout: 15_000, maxRedirects: 3 });
        if (!res.ok()) return null;
        return (await res.text()).slice(0, 2_000_000);
      } catch {
        return null;
      }
    };
    const queue = [];
    const robots = await get(new URL("/robots.txt", origin).toString());
    if (robots)
      for (const m of robots.matchAll(/^\s*sitemap:\s*(\S+)/gim))
        if (sameHost(m[1])) queue.push(m[1]);
    for (const p of ["/sitemap.xml", "/wp-sitemap.xml", "/sitemap_index.xml"])
      queue.push(new URL(p, origin).toString());
    const seen = new Set();
    let fetched = 0;
    while (queue.length > 0 && fetched < 20 && result.sitemapUrls.length < 2000) {
      const url = queue.shift();
      if (seen.has(url)) continue;
      seen.add(url);
      fetched++;
      const xml = await get(url);
      if (!xml || !/<(urlset|sitemapindex)\b/i.test(xml)) continue;
      result.sitemapsFound.push(cut(url, 300));
      const found = locs(xml);
      if (/<sitemapindex\b/i.test(xml)) {
        for (const child of found) if (sameHost(child)) queue.push(child);
      } else {
        for (const u of found) result.sitemapUrls.push(cut(u, 500));
      }
    }
    result.sitemapUrls = result.sitemapUrls.slice(0, 2000);
    result.sitemapsFound = result.sitemapsFound.slice(0, 20);

    const page = await context.newPage();
    try {
      await page.goto(req.homeUrl, { waitUntil: "load", timeout: NAV_TIMEOUT_MS });
      await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
      const hrefs = await page.$$eval("a[href]", (as) => as.map((a) => a.href));
      const links = new Set();
      for (const h of hrefs) if (sameHost(h)) links.add(cut(h.split("#")[0], 500));
      result.linkUrls = [...links].slice(0, 1000);
    } catch (err) {
      result.detail = cut(
        err instanceof Error ? err.message.split("\n")[0] : "homepage failed",
        300,
      );
    }
    await context.close().catch(() => undefined);
    result.detail =
      result.detail ||
      `${result.sitemapUrls.length} sitemap URL(s), ${result.linkUrls.length} homepage link(s)`;
    return result;
  } finally {
    await browser.close().catch(() => undefined);
  }
}

async function handleRequest(dir, req) {
  if (req.kind === "discover") return handleDiscover(req);
  return handleCapture(dir, req);
}

async function processOne(id) {
  const dir = path.join(WORK, id);
  const reqPath = path.join(dir, "request.json");
  if (!existsSync(reqPath) || existsSync(path.join(dir, "done"))) return;
  let req;
  try {
    req = JSON.parse(await readFile(reqPath, "utf8"));
  } catch {
    await writeFile(
      path.join(dir, "result.json"),
      JSON.stringify({ ok: false, pages: [], detail: "Invalid request.json", durationMs: 0 }),
    );
    await writeFile(path.join(dir, "done"), "1");
    return;
  }
  // Claim the job so a second loop iteration doesn't start it again.
  try {
    await rename(reqPath, path.join(dir, "request.running.json"));
  } catch {
    return;
  }
  let result;
  try {
    result = await handleRequest(dir, req);
  } catch (err) {
    result = {
      ok: false,
      pages: [],
      sitemapUrls: [],
      sitemapsFound: [],
      linkUrls: [],
      detail: cut(err instanceof Error ? err.message : "Visual sidecar error", 500),
      durationMs: 0,
    };
  }
  const tmp = path.join(dir, "result.json.tmp");
  await writeFile(tmp, JSON.stringify(result), { mode: 0o640 });
  await rename(tmp, path.join(dir, "result.json"));
  await writeFile(path.join(dir, "done"), "1", { mode: 0o640 });
}

async function loop() {
  console.log(`ulixops-visual: watching ${WORK}`);
  for (;;) {
    try {
      const entries = await readdir(WORK, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        if (!/^[a-z0-9]{1,64}$/.test(ent.name)) continue;
        await processOne(ent.name);
      }
    } catch (err) {
      console.error("loop error:", err instanceof Error ? err.message : err);
    }
    await sleep(POLL_MS);
  }
}

loop().catch((err) => {
  console.error(err);
  process.exit(1);
});
