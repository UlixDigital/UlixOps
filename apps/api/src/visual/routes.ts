// Visual check endpoints (P4-3, A163): Monitoring → Visual checks, site tab, image GETs.
import {
  effectiveVisualDiscovery,
  EnvKind,
  RecordId,
  type VisualCheckView,
  type VisualOverview,
  VisualCheckSettings,
  VisualSiteConfig,
  type VisualSiteConfigView,
} from "@ulixops/shared";
import { pipeline } from "node:stream";
import { Router } from "express";
import { audit } from "../audit";
import { authorize, clientIpOf, sessionOf } from "../http/guard";
import { anyEnvironmentWhereForUser, siteWhereForUser } from "../sites/access";
import {
  acceptVisualBaseline,
  failStaleChecks,
  previousVerdicts,
  readVisualSiteConfig,
  runManualVisualCheck,
  toCheckView,
  toListItem,
  type VisualDeps,
} from "./service";
import { readVisualSettings, writeVisualSettings } from "./settings";

const checkInclude = {
  environment: { include: { site: { select: { id: true, name: true } } } },
  pages: true,
} as const;

/** /sites/:id/visual-checks and /sites/:id/environments/:kind/visual-check */
export function siteVisualRouter(deps: VisualDeps): Router {
  const { db, now } = deps;
  const router = Router();
  const guard = { db, now };

  router.get("/:id/visual-checks", authorize("sites.view", guard), async (req, res) => {
    const id = RecordId.safeParse(req.params.id);
    if (!id.success) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const rows = await db.visualCheck.findMany({
      where: { environment: { siteId: id.data, site: siteWhereForUser(sessionOf(req).user) } },
      orderBy: { startedAt: "desc" },
      take: 30,
      include: checkInclude,
    });
    res.json({ checks: rows.map((r) => toListItem(r)) });
  });

  router.post(
    "/:id/environments/:kind/visual-check",
    authorize("sites.refresh", guard),
    async (req, res) => {
      const id = RecordId.safeParse(req.params.id);
      const kind = EnvKind.safeParse(String(req.params.kind ?? "").toUpperCase());
      const env =
        id.success && kind.success
          ? await db.siteEnvironment.findFirst({
              where: {
                siteId: id.data,
                kind: kind.data,
                site: siteWhereForUser(sessionOf(req).user),
              },
              include: { site: { select: { id: true, name: true, archived: true } } },
            })
          : null;
      if (!env) {
        res.status(404).json({ error: "not_found" });
        return;
      }
      const started = await runManualVisualCheck(deps, env, {
        userId: sessionOf(req).user.id,
        ip: clientIpOf(req),
      });
      if (!started.ok) {
        res.status(409).json({ error: started.error });
        return;
      }
      // The capture runs in the background; the page polls the check until it finishes.
      void started.done.catch(() => undefined);
      res.status(202).json({ checkId: started.checkId });
    },
  );

  /** Which pages are checked for one environment: defaults merged with the site's own rules. */
  const envOf = async (req: Parameters<Parameters<typeof router.get>[1]>[0]) => {
    const id = RecordId.safeParse(req.params.id);
    const kind = EnvKind.safeParse(String(req.params.kind ?? "").toUpperCase());
    if (!id.success || !kind.success) return null;
    return db.siteEnvironment.findFirst({
      where: { siteId: id.data, kind: kind.data, site: siteWhereForUser(sessionOf(req).user) },
      select: { id: true, siteId: true, orgId: true },
    });
  };

  const configView = async (env: { id: string; orgId: string }): Promise<VisualSiteConfigView> => {
    const [settings, config] = await Promise.all([
      readVisualSettings(db, env.orgId),
      readVisualSiteConfig(db, env.id),
    ]);
    return { ...config, effective: effectiveVisualDiscovery(settings, config) };
  };

  router.get(
    "/:id/environments/:kind/visual-config",
    authorize("sites.view", guard),
    async (req, res) => {
      const env = await envOf(req);
      if (!env) {
        res.status(404).json({ error: "not_found" });
        return;
      }
      res.json(await configView(env));
    },
  );

  router.put(
    "/:id/environments/:kind/visual-config",
    authorize("settings.manage", guard),
    async (req, res) => {
      const env = await envOf(req);
      if (!env) {
        res.status(404).json({ error: "not_found" });
        return;
      }
      const parsed = VisualSiteConfig.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "invalid_body" });
        return;
      }
      const before = await readVisualSiteConfig(db, env.id);
      const data = {
        discover: parsed.data.discover,
        maxPages: parsed.data.maxPages,
        include: parsed.data.include,
        exclude: parsed.data.exclude,
        ignore: parsed.data.ignore,
        updatedById: sessionOf(req).user.id,
      };
      await db.visualSiteConfig.upsert({
        where: { environmentId: env.id },
        create: { environmentId: env.id, ...data },
        update: data,
      });
      await audit(
        db,
        {
          action: "site.visual.config",
          userId: sessionOf(req).user.id,
          ip: clientIpOf(req),
          siteIds: [env.siteId],
          result: "success",
          meta: { before, after: parsed.data },
        },
        now(),
      );
      res.json(await configView(env));
    },
  );

  return router;
}

/** /visual-checks: overview, detail, settings, PNG. */
export function visualRouter(deps: VisualDeps): Router {
  const { db, store, now } = deps;
  const router = Router();
  const canView = authorize("sites.view", { db, now });
  const canManage = authorize("settings.manage", { db, now });
  const canAccept = authorize("sites.refresh", { db, now });

  router.get("/overview", canView, async (req, res) => {
    const environment = anyEnvironmentWhereForUser(sessionOf(req).user);
    const settings = await readVisualSettings(db, sessionOf(req).user.orgId);
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    await failStaleChecks(deps);
    const [recent, changedOpen, brokenOpen, checkedToday] = await Promise.all([
      db.visualCheck.findMany({
        where: {
          environment,
          status: {
            in: ["PENDING", "CAPTURING_AFTER", "CLEAN", "CHANGED", "BROKEN", "FAILED", "SKIPPED"],
          },
        },
        orderBy: { startedAt: "desc" },
        take: 50,
        include: checkInclude,
      }),
      db.visualCheck.count({ where: { environment, status: "CHANGED" } }),
      db.visualCheck.count({ where: { environment, status: "BROKEN" } }),
      db.visualCheck.count({
        where: {
          environment,
          finishedAt: { gte: startOfDay },
          status: { in: ["CLEAN", "CHANGED", "BROKEN", "FAILED"] },
        },
      }),
    ]);
    const body: VisualOverview = {
      recent: recent.map((r) => toListItem(r)),
      changedOpen,
      brokenOpen,
      checkedToday,
      settings,
    };
    res.json(body);
  });

  router.get("/settings", canView, async (req, res) => {
    res.json(await readVisualSettings(db, sessionOf(req).user.orgId));
  });

  router.put("/settings", canManage, async (req, res) => {
    const parsed = VisualCheckSettings.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_body" });
      return;
    }
    const { user } = sessionOf(req);
    const before = await readVisualSettings(db, user.orgId);
    const after = await writeVisualSettings(db, user.orgId, parsed.data, user.id);
    await audit(
      db,
      {
        action: "settings.visual_check",
        userId: sessionOf(req).user.id,
        ip: clientIpOf(req),
        result: "success",
        meta: { before, after },
      },
      deps.now(),
    );
    res.json(after);
  });

  router.get("/:id", canView, async (req, res) => {
    const id = RecordId.safeParse(req.params.id);
    if (!id.success) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const row = await db.visualCheck.findFirst({
      where: { id: id.data, environment: anyEnvironmentWhereForUser(sessionOf(req).user) },
      include: checkInclude,
    });
    if (!row) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const [previous, baseline] = await Promise.all([
      previousVerdicts(
        db,
        row.environmentId,
        row.startedAt,
        row.pages.map((p) => p.slug),
      ),
      db.visualBaseline.findFirst({
        where: { environmentId: row.environmentId },
        orderBy: { createdAt: "asc" },
        select: { createdAt: true },
      }),
    ]);
    const body: VisualCheckView = toCheckView(row, {
      previous,
      baselineSince: baseline?.createdAt ?? null,
    });
    res.json(body);
  });

  router.post("/:id/pages/:slug/accept", canAccept, async (req, res) => {
    const id = RecordId.safeParse(req.params.id);
    const slug = String(req.params.slug ?? "");
    if (!id.success || !/^[A-Za-z0-9._-]{1,80}$/.test(slug)) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const { user } = sessionOf(req);
    const result = await acceptVisualBaseline(deps, {
      checkId: id.data,
      slug,
      userId: user.id,
      ip: clientIpOf(req),
      orgScope: anyEnvironmentWhereForUser(user),
    });
    if (!result.ok) {
      res.status(result.error === "not_found" ? 404 : 409).json({ error: result.error });
      return;
    }
    res.json({ status: result.status, accepted: result.accepted });
  });

  router.get("/:id/pages/:slug/:kind", canView, async (req, res) => {
    const id = RecordId.safeParse(req.params.id);
    const slug = String(req.params.slug ?? "");
    const kind = String(req.params.kind ?? "").replace(/\.png$/i, "");
    if (
      !id.success ||
      !/^[A-Za-z0-9._-]{1,80}$/.test(slug) ||
      !/^(?:before|after|diff)(?:-mobile)?$/.test(kind)
    ) {
      res.status(404).end();
      return;
    }
    const file = `${slug}-${kind}.png`;
    const inScope = await db.visualCheck.findFirst({
      where: { id: id.data, environment: anyEnvironmentWhereForUser(sessionOf(req).user) },
      select: { id: true },
    });
    if (!inScope || !(await store.exists(id.data, file))) {
      res.status(404).end();
      return;
    }
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "private, max-age=3600");
    // pipeline() so a file purged between exists() and open(), or a client hang-up, ends the
    // request instead of raising an uncaught stream error that kills the API (A225).
    pipeline(store.open(id.data, file), res, (error) => {
      if (error && !res.headersSent) res.status(404).end();
    });
  });

  return router;
}
