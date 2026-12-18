// Visual checks (P4-3, A163; reworked A220): every public page of a site, on desktop and mobile,
// checked for breakage and compared with a stored baseline. Deploys and updates compare with
// their own "before" capture instead.
import {
  buildVisualPages,
  DEFAULT_VISUAL_SITE_CONFIG,
  DEPLOY_VISUAL_MAX_PAGES,
  effectiveVisualDiscovery,
  healthFetchOrigin,
  type NotificationEvent,
  type VisualCaptureResult,
  VisualCaptureResult as VisualCaptureResultSchema,
  type VisualCheckListItem,
  type VisualCheckTrigger,
  type VisualCheckView,
  type VisualPageRequest,
  VisualProblem,
  type VisualPageView,
  type VisualSiteConfig,
  VisualSiteConfig as VisualSiteConfigSchema,
  type VisualVerdict,
  VISUAL_KEEP_PER_ENV,
  VISUAL_RETENTION_DAYS,
  visualPageSlug,
} from "@ulixops/shared";
import { z } from "zod";
import { audit } from "../audit";
import type { Db } from "../db";
import type { Prisma } from "../generated/prisma/client";
import { readHealthSettings } from "../health/settings";
import type { SecurityNotifier } from "../notify";
import type { RunnerClient } from "../runner/client";
import { readVisualSettings } from "./settings";
import type { VisualStore } from "./store";

/** Capturing 50 pages on two devices takes a while; the runner enforces its own limit too. */
export const VISUAL_TIMEOUT_MS = 28 * 60_000;
/** A check still "running" after this long is marked failed (the API restarted, say). */
export const VISUAL_STALE_MS = 35 * 60_000;

export interface VisualDeps {
  db: Db;
  runner: RunnerClient;
  store: VisualStore;
  now: () => Date;
  notifier?: SecurityNotifier;
}

type EnvRow = {
  id: string;
  /** The company: its visual and health settings apply (A199). */
  orgId: string;
  kind: "PRODUCTION" | "STAGING";
  url: string;
  sshHost: string;
  siteId: string;
  site: { id: string; name: string; archived: boolean };
};

type PageRow = {
  id: string;
  path: string;
  slug: string;
  role: string;
  url: string;
  ok: boolean;
  httpStatus: number | null;
  detail: string;
  diffPercent: number | null;
  changed: boolean;
  hasBefore: boolean;
  hasAfter: boolean;
  hasDiff: boolean;
  verdict: string;
  problems: unknown;
  loadMs: number | null;
  diffPercentMobile: number | null;
  hasBeforeMobile: boolean;
  hasAfterMobile: boolean;
  hasDiffMobile: boolean;
  acceptedAt: Date | null;
};

const Verdict = z.enum(["ok", "new", "changed", "broken"]);
const SEVERITY_ORDER: Record<string, number> = { broken: 0, changed: 1, new: 2, ok: 3 };

function pageView(p: PageRow, previous: Map<string, VisualVerdict>): VisualPageView {
  const verdict = Verdict.safeParse(p.verdict);
  const problems = z.array(VisualProblem).safeParse(p.problems);
  return {
    id: p.id,
    path: p.path,
    slug: p.slug,
    role: p.role === "home" ? "home" : "extra",
    url: p.url,
    verdict: verdict.success ? verdict.data : p.ok ? "ok" : "broken",
    ok: p.ok,
    status: p.httpStatus,
    detail: p.detail,
    loadMs: p.loadMs,
    problems: problems.success ? problems.data : [],
    diffPercent: p.diffPercent,
    diffPercentMobile: p.diffPercentMobile,
    changed: p.changed,
    hasBefore: p.hasBefore,
    hasAfter: p.hasAfter,
    hasDiff: p.hasDiff,
    hasBeforeMobile: p.hasBeforeMobile,
    hasAfterMobile: p.hasAfterMobile,
    hasDiffMobile: p.hasDiffMobile,
    acceptedAt: p.acceptedAt?.toISOString() ?? null,
    previousVerdict: previous.get(p.slug) ?? null,
  };
}

/** Worst first: broken, changed, new, ok; then by path. */
export function sortPageViews(pages: VisualPageView[]): VisualPageView[] {
  return [...pages].sort(
    (a, b) =>
      (SEVERITY_ORDER[a.verdict] ?? 9) - (SEVERITY_ORDER[b.verdict] ?? 9) ||
      a.path.localeCompare(b.path),
  );
}

type CheckRow = {
  id: string;
  environmentId: string;
  trigger: string;
  status: string;
  summary: string;
  maxDiffPercent: number;
  deploymentId: string | null;
  deploymentTargetId: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  environment: {
    kind: "PRODUCTION" | "STAGING";
    site: { id: string; name: string };
  };
  pages?: PageRow[];
};

export function toCheckView(
  row: CheckRow,
  extra: { previous?: Map<string, VisualVerdict>; baselineSince?: Date | null } = {},
): VisualCheckView {
  const trigger = row.trigger as VisualCheckTrigger;
  return {
    id: row.id,
    siteId: row.environment.site.id,
    siteName: row.environment.site.name,
    environmentId: row.environmentId,
    environment: row.environment.kind,
    trigger,
    status: row.status as VisualCheckView["status"],
    summary: row.summary,
    maxDiffPercent: row.maxDiffPercent,
    deploymentId: row.deploymentId,
    deploymentTargetId: row.deploymentTargetId,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    comparesWith: trigger === "manual" ? "baseline" : "before",
    baselineSince: extra.baselineSince?.toISOString() ?? null,
    pages: sortPageViews((row.pages ?? []).map((p) => pageView(p, extra.previous ?? new Map()))),
  };
}

export function toListItem(
  row: CheckRow & { pages: { changed: boolean; verdict: string }[] },
): VisualCheckListItem {
  const view = toCheckView({ ...row, pages: [] });
  return {
    id: view.id,
    siteId: view.siteId,
    siteName: view.siteName,
    environmentId: view.environmentId,
    environment: view.environment,
    trigger: view.trigger,
    status: view.status,
    summary: view.summary,
    maxDiffPercent: view.maxDiffPercent,
    deploymentId: view.deploymentId,
    deploymentTargetId: view.deploymentTargetId,
    startedAt: view.startedAt,
    finishedAt: view.finishedAt,
    pageCount: row.pages.length,
    changedPages: row.pages.filter((p) => p.verdict === "changed" || p.changed).length,
    brokenPages: row.pages.filter((p) => p.verdict === "broken").length,
  };
}

export async function readVisualSiteConfig(
  db: Db,
  environmentId: string,
): Promise<VisualSiteConfig> {
  const row = await db.visualSiteConfig.findUnique({ where: { environmentId } });
  if (!row) return DEFAULT_VISUAL_SITE_CONFIG;
  const parsed = VisualSiteConfigSchema.safeParse({
    discover: row.discover,
    maxPages: row.maxPages,
    include: row.include,
    exclude: row.exclude,
    ignore: row.ignore,
  });
  return parsed.success ? parsed.data : DEFAULT_VISUAL_SITE_CONFIG;
}

async function persistPages(db: Db, checkId: string, result: VisualCaptureResult): Promise<void> {
  await db.visualPage.deleteMany({ where: { checkId } });
  if (result.pages.length === 0) return;
  await db.visualPage.createMany({
    data: result.pages.map((p) => ({
      checkId,
      path: p.path,
      slug: p.slug || visualPageSlug(p.path),
      role: p.role,
      url: p.url,
      ok: p.verdict !== "broken",
      httpStatus: p.status,
      detail: p.detail.slice(0, 500),
      diffPercent: p.desktop.diffPercent,
      changed: p.verdict === "changed",
      hasBefore: Boolean(p.desktop.beforeFile),
      hasAfter: Boolean(p.desktop.afterFile),
      hasDiff: Boolean(p.desktop.diffFile),
      verdict: p.verdict,
      problems: p.problems,
      loadMs: p.durationMs,
      diffPercentMobile: p.mobile.diffPercent,
      hasBeforeMobile: Boolean(p.mobile.beforeFile),
      hasAfterMobile: Boolean(p.mobile.afterFile),
      hasDiffMobile: Boolean(p.mobile.diffFile),
    })),
  });
}

/** The newest earlier verdict of each page of this environment (finished checks only). */
export async function previousVerdicts(
  db: Db,
  environmentId: string,
  before: Date,
  slugs: string[],
): Promise<Map<string, VisualVerdict>> {
  const out = new Map<string, VisualVerdict>();
  if (slugs.length === 0) return out;
  const rows = await db.visualPage.findMany({
    where: {
      slug: { in: slugs },
      check: {
        environmentId,
        startedAt: { lt: before },
        status: { in: ["CLEAN", "CHANGED", "BROKEN"] },
      },
    },
    orderBy: { check: { startedAt: "desc" } },
    distinct: ["slug"],
    select: { slug: true, verdict: true },
  });
  for (const r of rows) {
    const v = Verdict.safeParse(r.verdict);
    if (v.success) out.set(r.slug, v.data);
  }
  return out;
}

async function notifyVisual(
  deps: VisualDeps,
  input: {
    event: Extract<NotificationEvent, "visual.changed" | "visual.failed" | "visual.broken">;
    siteId: string;
    siteName: string;
    environmentId: string;
    checkId: string;
    body: string;
  },
): Promise<void> {
  if (!deps.notifier?.notify) return;
  const titles = {
    "visual.changed": `Visual change on ${input.siteName}`,
    "visual.failed": `Visual check failed on ${input.siteName}`,
    "visual.broken": `A page is broken on ${input.siteName}`,
  } as const;
  await deps.notifier.notify({
    kind: input.event,
    title: titles[input.event],
    body: input.body.slice(0, 500),
    severity: input.event === "visual.broken" ? "critical" : "warning",
    siteIds: [input.siteId],
    scope: input.environmentId,
    meta: { checkId: input.checkId },
  });
}

/**
 * Alert when a page that was fine (or only changed) in the last check is broken now. Pages
 * that were already broken do not raise it again, so one bad page is one alert.
 */
export async function alertNewlyBroken(
  deps: VisualDeps,
  env: EnvRow,
  checkId: string,
  result: VisualCaptureResult,
  startedAt: Date,
): Promise<string[]> {
  const broken = result.pages.filter((p) => p.verdict === "broken");
  if (broken.length === 0) return [];
  const previous = await previousVerdicts(
    deps.db,
    env.id,
    startedAt,
    broken.map((p) => p.slug),
  );
  const fresh = broken.filter((p) => {
    const was = previous.get(p.slug);
    return was !== undefined && was !== "broken";
  });
  if (fresh.length === 0) return [];
  const lines = fresh.slice(0, 5).map((p) => `${p.path}: ${p.detail}`);
  const more = fresh.length > 5 ? `\n…and ${fresh.length - 5} more` : "";
  await notifyVisual(deps, {
    event: "visual.broken",
    siteId: env.siteId,
    siteName: env.site.name,
    environmentId: env.id,
    checkId,
    body: `${fresh.length} page(s) that looked fine last time are now broken:\n${lines.join("\n")}${more}`,
  });
  return fresh.map((p) => p.slug);
}

async function seedBaselines(
  db: Db,
  env: EnvRow,
  checkId: string,
  result: VisualCaptureResult,
): Promise<void> {
  for (const p of result.pages) {
    if (!p.desktop.baselineCreated && !p.mobile.baselineCreated) continue;
    await db.visualBaseline.upsert({
      where: { environmentId_slug: { environmentId: env.id, slug: p.slug } },
      create: { environmentId: env.id, slug: p.slug, path: p.path, checkId },
      update: {},
    });
  }
}

/** Pages and discovery rules for a capture of this environment. */
async function planCapture(
  deps: VisualDeps,
  env: EnvRow,
  mode: "before" | "after" | "once",
  checkId: string,
): Promise<{
  pages: VisualPageRequest[];
  discovery: ReturnType<typeof effectiveVisualDiscovery>;
  ignore: string[];
}> {
  const [settings, health, config] = await Promise.all([
    readVisualSettings(deps.db, env.orgId),
    readHealthSettings(deps.db, env.orgId),
    readVisualSiteConfig(deps.db, env.id),
  ]);
  const seeds = buildVisualPages(env.url, env.sshHost, health);
  if (mode === "after") {
    // Compare the very pages the "before" run captured, and nothing else.
    const rows = await deps.db.visualPage.findMany({
      where: { checkId },
      select: { path: true, role: true },
      orderBy: { path: "asc" },
    });
    const origin = healthFetchOrigin(env.url, env.sshHost);
    const pages: VisualPageRequest[] = rows.map((r) => ({
      path: r.path,
      role: r.role === "home" ? "home" : "extra",
      url: new URL(r.path, origin).toString(),
    }));
    return {
      pages: pages.length > 0 ? pages : seeds,
      discovery: { enabled: false, maxPages: Math.max(1, pages.length), include: [], exclude: [] },
      ignore: config.ignore,
    };
  }
  const cap = mode === "before" ? DEPLOY_VISUAL_MAX_PAGES : undefined;
  return {
    pages: seeds,
    discovery: effectiveVisualDiscovery(settings, config, cap),
    ignore: config.ignore,
  };
}

async function runCapture(
  deps: VisualDeps,
  checkId: string,
  env: EnvRow,
  mode: "before" | "after" | "once",
): Promise<VisualCaptureResult> {
  const settings = await readVisualSettings(deps.db, env.orgId);
  const plan = await planCapture(deps, env, mode, checkId);
  if (plan.pages.length === 0) {
    return {
      ok: false,
      mode,
      pages: [],
      status: "FAILED",
      detail: "No pages to capture",
      durationMs: 0,
      discovery: null,
    };
  }
  const raw = await deps.runner.run(
    {
      type: "site.visual.capture",
      checkId,
      environmentId: env.id,
      mode,
      pages: plan.pages,
      discovery: plan.discovery,
      ignore: plan.ignore,
      sshHost: env.sshHost,
      viewportWidth: settings.viewportWidth,
      viewportHeight: settings.viewportHeight,
      maxDiffPercent: settings.maxDiffPercent,
      pixelThreshold: settings.pixelThreshold,
    },
    VISUAL_TIMEOUT_MS,
  );
  return VisualCaptureResultSchema.parse(raw);
}

/**
 * Start a before/after check: capture "before" screenshots and leave the row in WAITING.
 * Returns skipped when visual checks are disabled (caller should carry on).
 */
export async function startBeforeVisualCheck(
  deps: VisualDeps,
  env: EnvRow,
  opts: {
    trigger: VisualCheckTrigger;
    deploymentId?: string;
    deploymentTargetId?: string;
    userId?: string | null;
    ip?: string | null;
  },
): Promise<{ checkId: string; skipped: boolean; detail: string }> {
  const now = deps.now;
  const settings = await readVisualSettings(deps.db, env.orgId);
  if (!settings.enabled && opts.trigger !== "manual") {
    return { checkId: "", skipped: true, detail: "Visual checks are off" };
  }

  const check = await deps.db.visualCheck.create({
    data: {
      environmentId: env.id,
      trigger: opts.trigger,
      status: "CAPTURING_BEFORE",
      maxDiffPercent: settings.maxDiffPercent,
      pixelThreshold: settings.pixelThreshold,
      viewportWidth: settings.viewportWidth,
      viewportHeight: settings.viewportHeight,
      deploymentId: opts.deploymentId ?? null,
      deploymentTargetId: opts.deploymentTargetId ?? null,
      requestedById: opts.userId ?? null,
      startedAt: now(),
      summary: "Capturing before screenshots…",
    },
  });

  const fail = async (
    detail: string,
  ): Promise<{ checkId: string; skipped: boolean; detail: string }> => {
    await deps.db.visualCheck.update({
      where: { id: check.id },
      data: { status: "FAILED", summary: detail.slice(0, 500), finishedAt: now() },
    });
    await audit(
      deps.db,
      {
        action: "site.visual.check",
        userId: opts.userId ?? null,
        ip: opts.ip ?? null,
        siteIds: [env.siteId],
        result: "failure",
        meta: { checkId: check.id, trigger: opts.trigger, phase: "before", detail },
      },
      now(),
    );
    await notifyVisual(deps, {
      event: "visual.failed",
      siteId: env.siteId,
      siteName: env.site.name,
      environmentId: env.id,
      checkId: check.id,
      body: detail,
    });
    return { checkId: check.id, skipped: false, detail };
  };

  try {
    const result = await runCapture(deps, check.id, env, "before");
    await persistPages(deps.db, check.id, result);
    if (result.status === "FAILED" || !result.ok) return await fail(result.detail);
    await deps.db.visualCheck.update({
      where: { id: check.id },
      data: { status: "WAITING", summary: "Before captured — waiting for after" },
    });
    await audit(
      deps.db,
      {
        action: "site.visual.check",
        userId: opts.userId ?? null,
        ip: opts.ip ?? null,
        siteIds: [env.siteId],
        result: "success",
        meta: { checkId: check.id, trigger: opts.trigger, phase: "before" },
      },
      now(),
    );
    return { checkId: check.id, skipped: false, detail: "Before captured" };
  } catch (err) {
    return await fail(err instanceof Error ? err.message : "Visual capture failed");
  }
}

function statusOf(result: VisualCaptureResult): "CLEAN" | "CHANGED" | "BROKEN" | "FAILED" {
  return result.ok || result.pages.length > 0 ? result.status : "FAILED";
}

/** Capture "after" screenshots, diff against "before", alert. No-op when checkId is empty. */
export async function finishAfterVisualCheck(
  deps: VisualDeps,
  env: EnvRow,
  checkId: string,
  opts: { userId?: string | null; ip?: string | null } = {},
): Promise<{ status: string; detail: string }> {
  if (!checkId) return { status: "SKIPPED", detail: "No visual check" };
  const now = deps.now;
  const row = await deps.db.visualCheck.findUnique({ where: { id: checkId } });
  if (!row || row.status !== "WAITING")
    return { status: row?.status ?? "FAILED", detail: "Check is not waiting for after" };

  await deps.db.visualCheck.update({
    where: { id: checkId },
    data: { status: "CAPTURING_AFTER", summary: "Capturing after screenshots…" },
  });

  try {
    const result = await runCapture(deps, checkId, env, "after");
    const status = statusOf(result);
    if (status !== "FAILED") await persistPages(deps.db, checkId, result);
    await deps.db.visualCheck.update({
      where: { id: checkId },
      data: { status, summary: result.detail.slice(0, 500), finishedAt: now() },
    });
    await audit(
      deps.db,
      {
        action: "site.visual.check",
        userId: opts.userId ?? null,
        ip: opts.ip ?? null,
        siteIds: [env.siteId],
        result: status === "FAILED" ? "failure" : status === "CLEAN" ? "success" : "alert",
        meta: { checkId, trigger: row.trigger, phase: "after", status, detail: result.detail },
      },
      now(),
    );
    const base = {
      siteId: env.siteId,
      siteName: env.site.name,
      environmentId: env.id,
      checkId,
      body: result.detail,
    };
    if (status === "BROKEN") {
      // After a deploy every broken page is news: the deploy just changed things.
      const broken = result.pages.filter((p) => p.verdict === "broken");
      await notifyVisual(deps, {
        ...base,
        event: "visual.broken",
        body: `${broken.length} page(s) broken after the ${row.trigger.replace("_", " ")}:\n${broken
          .slice(0, 5)
          .map((p) => `${p.path}: ${p.detail}`)
          .join("\n")}`,
      });
    } else if (status === "CHANGED") await notifyVisual(deps, { ...base, event: "visual.changed" });
    else if (status === "FAILED") await notifyVisual(deps, { ...base, event: "visual.failed" });
    void purgeOldChecks(deps).catch(() => undefined);
    return { status, detail: result.detail };
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Visual capture failed";
    await deps.db.visualCheck.update({
      where: { id: checkId },
      data: { status: "FAILED", summary: detail.slice(0, 500), finishedAt: now() },
    });
    return { status: "FAILED", detail };
  }
}

/** On API start: checks still capturing were cut off by the restart, fail them at once. */
export async function failInterruptedVisualChecks(db: Db, now: () => Date): Promise<number> {
  const res = await db.visualCheck.updateMany({
    where: { status: { in: ["PENDING", "CAPTURING_BEFORE", "CAPTURING_AFTER"] } },
    data: {
      status: "FAILED",
      summary: "The check was interrupted because the hub restarted. Run it again.",
      finishedAt: now(),
    },
  });
  return res.count;
}

/** Mark checks that never finished (API restarted mid-run) as failed. */
export async function failStaleChecks(deps: VisualDeps): Promise<number> {
  const cutoff = new Date(deps.now().getTime() - VISUAL_STALE_MS);
  const res = await deps.db.visualCheck.updateMany({
    where: {
      status: { in: ["PENDING", "CAPTURING_BEFORE", "CAPTURING_AFTER"] },
      startedAt: { lt: cutoff },
    },
    data: {
      status: "FAILED",
      summary: "The check did not finish (timed out or the hub restarted).",
      finishedAt: deps.now(),
    },
  });
  return res.count;
}

/**
 * Manual "Check now": every page, desktop and mobile, compared with the site's baseline. The
 * first run creates the baseline. Returns as soon as the check exists; `done` settles when the
 * capture has finished (the web page polls, tests await it).
 */
export async function runManualVisualCheck(
  deps: VisualDeps,
  env: EnvRow,
  opts: { userId: string; ip?: string | null },
): Promise<{ ok: true; checkId: string; done: Promise<void> } | { ok: false; error: string }> {
  if (env.site.archived) return { ok: false, error: "site_archived" };
  const now = deps.now;
  await failStaleChecks(deps);
  const running = await deps.db.visualCheck.findFirst({
    where: {
      environmentId: env.id,
      status: { in: ["PENDING", "CAPTURING_BEFORE", "CAPTURING_AFTER"] },
    },
    select: { id: true },
  });
  if (running) return { ok: false, error: "already_running" };
  const settings = await readVisualSettings(deps.db, env.orgId);
  const check = await deps.db.visualCheck.create({
    data: {
      environmentId: env.id,
      trigger: "manual",
      status: "CAPTURING_AFTER",
      maxDiffPercent: settings.maxDiffPercent,
      pixelThreshold: settings.pixelThreshold,
      viewportWidth: settings.viewportWidth,
      viewportHeight: settings.viewportHeight,
      requestedById: opts.userId,
      startedAt: now(),
      summary: "Finding the site's pages and taking screenshots…",
    },
  });
  const startedAt = check.startedAt;

  const done = (async () => {
    try {
      const result = await runCapture(deps, check.id, env, "once");
      const status = statusOf(result);
      if (status !== "FAILED") {
        await persistPages(deps.db, check.id, result);
        await seedBaselines(deps.db, env, check.id, result);
      }
      await deps.db.visualCheck.update({
        where: { id: check.id },
        data: { status, summary: result.detail.slice(0, 500), finishedAt: now() },
      });
      await audit(
        deps.db,
        {
          action: "site.visual.check",
          userId: opts.userId,
          ip: opts.ip ?? null,
          siteIds: [env.siteId],
          result: status === "FAILED" ? "failure" : status === "CLEAN" ? "success" : "alert",
          meta: {
            checkId: check.id,
            trigger: "manual",
            phase: "once",
            status,
            pages: result.pages.length,
            detail: result.detail,
          },
        },
        now(),
      );
      const base = {
        siteId: env.siteId,
        siteName: env.site.name,
        environmentId: env.id,
        checkId: check.id,
        body: result.detail,
      };
      if (status === "BROKEN") await alertNewlyBroken(deps, env, check.id, result, startedAt);
      else if (status === "CHANGED") await notifyVisual(deps, { ...base, event: "visual.changed" });
      else if (status === "FAILED") await notifyVisual(deps, { ...base, event: "visual.failed" });
      void purgeOldChecks(deps).catch(() => undefined);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Visual capture failed";
      await deps.db.visualCheck
        .update({
          where: { id: check.id },
          data: { status: "FAILED", summary: detail.slice(0, 500), finishedAt: now() },
        })
        .catch(() => undefined);
    }
  })();
  return { ok: true, checkId: check.id, done };
}

/**
 * Accept a changed page as its new baseline (audited). Only manual checks compare with a
 * baseline, only a "changed" page can be accepted (a broken page is a problem to fix, not a
 * look to keep). When nothing else is left to review the check turns CLEAN.
 */
export async function acceptVisualBaseline(
  deps: VisualDeps,
  input: {
    checkId: string;
    slug: string;
    userId: string;
    ip?: string | null;
    orgScope: Prisma.SiteEnvironmentWhereInput;
  },
): Promise<
  | { ok: true; status: string; accepted: string }
  | { ok: false; error: "not_found" | "not_baseline_check" | "not_changed" | "no_pictures" }
> {
  const { db, now } = deps;
  const check = await db.visualCheck.findFirst({
    where: { id: input.checkId, environment: input.orgScope },
    include: { environment: { select: { id: true, siteId: true } }, pages: true },
  });
  const page = check?.pages.find((p) => p.slug === input.slug);
  if (!check || !page) return { ok: false, error: "not_found" };
  if (check.trigger !== "manual") return { ok: false, error: "not_baseline_check" };
  // A structural change, or a picture that differs while the structure matches ("review").
  const parsedProblems = z.array(VisualProblem).catch([]).parse(page.problems);
  const reviewable =
    page.verdict === "changed" ||
    (page.verdict === "ok" && parsedProblems.some((p) => p.kind === "visual_diff"));
  if (!reviewable) return { ok: false, error: "not_changed" };

  const copied = await deps.store.acceptBaseline(check.id, check.environmentId, page.slug);
  if (copied.length === 0) return { ok: false, error: "no_pictures" };

  const at = now();
  await db.visualBaseline.upsert({
    where: { environmentId_slug: { environmentId: check.environmentId, slug: page.slug } },
    create: {
      environmentId: check.environmentId,
      slug: page.slug,
      path: page.path,
      checkId: check.id,
      acceptedAt: at,
      acceptedById: input.userId,
    },
    update: { acceptedAt: at, acceptedById: input.userId, checkId: check.id },
  });
  const remaining = parsedProblems.filter(
    (p) => p.severity !== "change" && p.kind !== "visual_diff",
  );
  await db.visualPage.update({
    where: { id: page.id },
    data: {
      verdict: "ok",
      changed: false,
      detail: "Accepted as the new baseline.",
      problems: remaining,
      acceptedAt: at,
      acceptedById: input.userId,
    },
  });
  const others = check.pages.filter((p) => p.id !== page.id);
  const left = {
    broken: others.filter((p) => p.verdict === "broken").length,
    changed: others.filter((p) => p.verdict === "changed").length,
  };
  const status = left.broken > 0 ? "BROKEN" : left.changed > 0 ? "CHANGED" : "CLEAN";
  const total = check.pages.length;
  const okCount = total - left.broken - left.changed;
  const summary = [
    `${total} page(s) checked:`,
    [
      left.broken ? `${left.broken} broken` : "",
      left.changed ? `${left.changed} changed` : "",
      `${okCount} OK`,
    ]
      .filter(Boolean)
      .join(", ") + ".",
  ].join(" ");
  await db.visualCheck.update({
    where: { id: check.id },
    data: { status, summary: summary.slice(0, 500) },
  });
  await audit(
    db,
    {
      action: "site.visual.baseline_accept",
      userId: input.userId,
      ip: input.ip ?? null,
      siteIds: [check.environment.siteId],
      result: "success",
      meta: { checkId: check.id, slug: page.slug, path: page.path, devices: copied },
    },
    at,
  );
  return { ok: true, status, accepted: page.path };
}

export async function purgeOldChecks(deps: VisualDeps): Promise<void> {
  const cutoff = new Date(Date.now() - VISUAL_RETENTION_DAYS * 24 * 60 * 60_000);
  const old = await deps.db.visualCheck.findMany({
    where: { finishedAt: { lt: cutoff } },
    select: { id: true },
    take: 200,
  });
  for (const row of old) {
    await deps.store.removeCheck(row.id).catch(() => undefined);
    await deps.db.visualCheck.delete({ where: { id: row.id } }).catch(() => undefined);
  }
  // Also drop orphan folders and cap total disk use.
  await deps.store.purge(VISUAL_RETENTION_DAYS, VISUAL_KEEP_PER_ENV * 40);
}
