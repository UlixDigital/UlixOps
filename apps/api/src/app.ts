import { ROLE_PERMISSIONS } from "@ulixops/shared";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { logBackgroundError } from "./background";
import { accountRouter } from "./account/routes";
import { approvalsRouter } from "./approvals/routes";
import { alertsRouter, auditRouter } from "./audit/routes";
import { authRouter } from "./auth/routes";
import type { AuthService } from "./auth/service";
import type { Db } from "./db";
import { credentialsRouter } from "./credentials/routes";
import { deploymentsRouter, onDeployBulkDecided } from "./deployments/routes";
import { authenticate, sessionOf } from "./http/guard";
import { notificationsRouter } from "./notifications/routes";
import { trackingRouter } from "./alerts/tracking";
import { type AlertJiraService, createAlertJira, createRunnerJiraGateway } from "./alerts/jira";
import { logNotifier, type SecurityNotifier } from "./notify";
import type { RunnerClient } from "./runner/client";
import { settingsRouter } from "./settings/routes";
import { companyStatusGuard } from "./http/company-guard";
import { ulixIpGuard } from "./http/ip-guard";
import { companiesRouter } from "./orgs/companies";
import { billingRouter } from "./billing/routes";
import { stripeWebhook } from "./billing/webhook";
import type { BillingConfig } from "./env";
import { pluginsRouter } from "./plugins/routes";
import type { PluginStore } from "./plugins/store";
import { healthSiteRouter } from "./health/routes";
import { autoUpdatesRouter, siteAutoUpdateRouter } from "./autoupdates/routes";
import { onBulkUpdateApproved } from "./snapshots/bulk-update-run";
import { backupsRouter, snapshotSiteRouter } from "./snapshots/routes";
import type { SnapshotStore } from "./snapshots/store";
import { siteFilesRouter } from "./sites/files";
import { siteOpsRouter } from "./sites/operations";
import { sitesRouter } from "./sites/routes";
import { usersRouter } from "./users/routes";
import { siteVulnerabilitiesRouter, vulnerabilitiesRouter } from "./vulnerabilities/routes";
import { malwareRouter, siteMalwareRouter } from "./malware/routes";
import { integrityRouter, siteIntegrityRouter } from "./integrity/routes";
import { onRestoreDecided } from "./full-backups/restore";
import { companyDriveRouter } from "./company-drive/routes";
import { fullBackupsRouter, siteBackupRouter } from "./full-backups/routes";
import { monitoringRouter, siteMonitoringRouter } from "./monitoring/routes";
import { dnsRouter } from "./dns/routes";
import { errorLogRouter, siteErrorLogRouter } from "./errorlog/routes";
import { enableLoggingBulk } from "./errorlog/service";
import { onDnsRollbackDecided } from "./dns/service";
import { siteVisualRouter, visualRouter } from "./visual/routes";
import type { VisualStore } from "./visual/store";
import type { Mailer } from "./notifications/channels";
import { reportsRouter } from "./reports/routes";

export interface AppDeps {
  auth?: AuthService;
  db?: Db;
  now?: () => Date;
  notifier?: SecurityNotifier;
  /** Optional SMTP mailer for monthly report PDFs (A164). */
  mailer?: Mailer | null;
  /** Keys setup-link tokens; the same SESSION_SECRET the AuthService uses. */
  sessionSecret?: string;
  publicUrl?: string;
  /** Stripe billing for companies (A204); null or absent = off. */
  billing?: BillingConfig | null;
  envAllowedIps?: string[];
  configured?: Record<string, boolean>;
  /** Live "is it set up" for email, Jira and WP Engine, read from the vault (A217). */
  integrationStatus?: () => Promise<Record<string, boolean>>;
  /** Jira tickets of alerts (A231); built from the runner when left out. */
  alertJira?: AlertJiraService;
  /** The only way to reach sites or the vault (step 5). */
  runner?: RunnerClient;
  /** Where plugin ZIPs are kept (step 7). */
  pluginStore?: PluginStore;
  /** Quick snapshots live only on Google Drive (A211); the API deletes expired ones via the runner. */
  snapshotStore?: SnapshotStore;
  /** Before/after PNGs for visual checks (A163). */
  visualStore?: VisualStore;
  defaultRetentionDays?: number;
  /** Redis round-trip for Settings → Server health (A217). */
  redisPing?: () => Promise<unknown>;
}

/** Every area that requires a signed-in user. orgs/isolation.int.test.ts must cover each. */
export const SIGNED_IN_PATHS = [
  "/me",
  "/account",
  "/users",
  "/settings",
  "/audit",
  "/alerts",
  "/alert-tracking",
  "/sites",
  "/credentials",
  "/approvals",
  "/plugins",
  "/backups",
  "/deployments",
  "/notifications",
  "/vulnerabilities",
  "/malware-scans",
  "/integrity-checks",
  "/full-backups",
  "/company-drive",
  "/monitoring",
  "/visual-checks",
  "/dns",
  "/auto-updates",
  "/reports",
  "/platform",
  "/billing",
];

export function createApp(deps: AppDeps = {}) {
  const app = express();
  app.disable("x-powered-by");

  // JSON-only API: nothing it serves should ever load scripts, frames or other resources.
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      },
      crossOriginResourcePolicy: { policy: "same-origin" },
      frameguard: { action: "deny" },
    }),
  );
  // Stripe signs the exact bytes it sends, so its webhook gets the raw body, before JSON parsing.
  if (deps.db)
    app.post(
      "/billing/webhook",
      express.raw({ type: "*/*", limit: "1mb" }),
      stripeWebhook({
        db: deps.db,
        now: deps.now ?? (() => new Date()),
        billing: deps.billing ?? null,
      }),
    );
  // Bodies are parsed before sign-in, so keep the default small (A225). Only the site file-manager
  // write (A179, ≤ 1 MiB payload + base64) gets 2 MiB; that route still needs sites.manage.
  const smallJson = express.json({ limit: "100kb" });
  const fileWriteJson = express.json({ limit: "2mb" });
  app.use((req, res, next) =>
    req.method === "PUT" && /^\/sites\/[^/]+\/environments\/[^/]+\/files\/content$/.test(req.path)
      ? fileWriteJson(req, res, next)
      : smallJson(req, res, next),
  );

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok" });
  });

  if (deps.auth) app.use("/auth", authRouter(deps.auth));

  // Everything below acts for a signed-in user and checks their role.
  if (deps.auth && deps.db) {
    const db = deps.db;
    const now = deps.now ?? (() => new Date());
    const guarded = { db, now };
    app.use(
      SIGNED_IN_PATHS,
      (_req, res, next) => {
        res.set("Cache-Control", "no-store");
        next();
      },
      authenticate(deps.auth),
      ulixIpGuard({ db, envAllowedIps: deps.envAllowedIps ?? [] }),
      companyStatusGuard,
    );
    app.get("/me", (req, res) => {
      const { user } = sessionOf(req);
      res.json({ user, permissions: ROLE_PERMISSIONS[user.role] });
    });
    app.use("/account", accountRouter({ ...guarded, auth: deps.auth }));
    app.use(
      "/users",
      usersRouter({
        ...guarded,
        notifier: deps.notifier ?? logNotifier,
        sessionSecret: deps.sessionSecret ?? "",
        publicUrl: deps.publicUrl ?? "http://localhost:3000",
      }),
    );
    app.use(
      "/billing",
      billingRouter({
        ...guarded,
        runner: deps.runner,
        publicUrl: deps.publicUrl ?? "http://localhost:3000",
        billing: deps.billing ?? null,
      }),
    );
    app.use(
      "/platform/companies",
      companiesRouter({
        ...guarded,
        sessionSecret: deps.sessionSecret ?? "",
        publicUrl: deps.publicUrl ?? "http://localhost:3000",
      }),
    );
    const notifier = deps.notifier ?? logNotifier;
    const alertJira =
      deps.alertJira ??
      (deps.runner
        ? createAlertJira({
            db,
            now,
            jira: createRunnerJiraGateway(deps.runner),
            publicUrl: deps.publicUrl ?? "http://localhost:3000",
          })
        : undefined);
    const configured = async (): Promise<Record<string, boolean>> => ({
      ...deps.configured,
      ...(deps.integrationStatus ? await deps.integrationStatus() : {}),
    });
    app.use(
      "/settings",
      settingsRouter({
        ...guarded,
        envAllowedIps: deps.envAllowedIps ?? [],
        configured,
        defaultRetentionDays: deps.defaultRetentionDays ?? 7,
        redisPing: deps.redisPing,
      }),
    );
    app.use("/audit", auditRouter(guarded));
    app.use("/alerts", alertsRouter(guarded));
    app.use("/alert-tracking", trackingRouter({ ...guarded, jira: alertJira }));
    app.use(
      "/notifications",
      notificationsRouter({
        ...guarded,
        jira: alertJira,
        configured: async () => {
          const c = await configured();
          return { email: Boolean(c.smtp), jira: Boolean(c.jira) };
        },
      }),
    );
    if (deps.pluginStore)
      app.use("/plugins", pluginsRouter({ ...guarded, store: deps.pluginStore }));
    app.use(
      "/reports",
      reportsRouter({
        db,
        now,
        notifier,
        mailer: deps.mailer ?? null,
        runner: deps.runner,
        publicUrl: deps.publicUrl ?? "http://localhost:3000",
      }),
    );
    if (deps.runner) {
      const siteDeps = { ...guarded, runner: deps.runner, notifier };
      app.use(
        "/sites",
        sitesRouter(siteDeps),
        siteOpsRouter(siteDeps),
        healthSiteRouter(siteDeps),
        siteVulnerabilitiesRouter(siteDeps),
        siteMalwareRouter(siteDeps),
        siteIntegrityRouter(siteDeps),
        siteBackupRouter(siteDeps),
        siteMonitoringRouter(siteDeps),
        siteErrorLogRouter(siteDeps),
        siteFilesRouter(siteDeps),
        siteAutoUpdateRouter({ ...siteDeps, visualStore: deps.visualStore }),
      );
      if (deps.visualStore)
        app.use(
          "/sites",
          siteVisualRouter({
            ...siteDeps,
            store: deps.visualStore,
            now: deps.now ?? (() => new Date()),
          }),
        );
      app.use("/auto-updates", autoUpdatesRouter({ ...siteDeps, visualStore: deps.visualStore }));
      app.use(
        "/full-backups",
        fullBackupsRouter({ ...siteDeps, publicUrl: deps.publicUrl ?? "http://localhost:3000" }),
      );
      app.use(
        "/company-drive",
        companyDriveRouter({
          db,
          now,
          runner: siteDeps.runner,
          publicUrl: deps.publicUrl ?? "http://localhost:3000",
        }),
      );
      app.use("/malware-scans", malwareRouter(siteDeps));
      app.use("/integrity-checks", integrityRouter(siteDeps));
      app.use("/monitoring/php-errors", errorLogRouter(siteDeps));
      app.use("/monitoring", monitoringRouter(siteDeps));
      if (deps.visualStore)
        app.use(
          "/visual-checks",
          visualRouter({
            ...siteDeps,
            store: deps.visualStore,
            now: deps.now ?? (() => new Date()),
          }),
        );
      app.use("/dns", dnsRouter(siteDeps));
      app.use("/vulnerabilities", vulnerabilitiesRouter(siteDeps));
      app.use("/credentials", credentialsRouter({ ...guarded, runner: deps.runner, notifier }));
      if (deps.snapshotStore) {
        const snapDeps = {
          ...siteDeps,
          snapshots: deps.snapshotStore,
          defaultRetentionDays: deps.defaultRetentionDays ?? 7,
          visualStore: deps.visualStore,
        };
        app.use("/sites", snapshotSiteRouter(snapDeps));
        app.use("/backups", backupsRouter(snapDeps));
        const deployDeps = {
          ...guarded,
          runner: deps.runner,
          snapshots: deps.snapshotStore,
          defaultRetentionDays: deps.defaultRetentionDays ?? 7,
          notifier,
          visualStore: deps.visualStore,
        };
        app.use("/deployments", deploymentsRouter(deployDeps));
        app.use(
          "/approvals",
          approvalsRouter({
            ...guarded,
            notifier,
            onDeployBulkDecided: (decision, deploymentId, decidedById) =>
              onDeployBulkDecided(deployDeps, decision, deploymentId, decidedById),
            onRestoreDecided: (decision, restoreId, decidedById) =>
              onRestoreDecided(siteDeps, decision, restoreId, decidedById),
            onDnsRollbackDecided: (decision, rollbackId, decidedById) =>
              onDnsRollbackDecided(siteDeps, decision, rollbackId, decidedById),
            onDebugLogBulkApproved: (ids, requestedById) => {
              void enableLoggingBulk(siteDeps, ids, requestedById).catch(
                logBackgroundError("debuglog bulk enable"),
              );
            },
            onBulkUpdateApproved: (payload, decidedById, requestId, requesterId) => {
              const parsed = payload as {
                siteId?: string;
                kind?: string;
                items?: {
                  asset: "plugin" | "theme";
                  name: string;
                  version: string;
                  updateVersion: string;
                  safety?: "patch" | "minor" | "major" | "unknown";
                }[];
              };
              if (!parsed?.siteId || !parsed.kind || !parsed.items) return;
              // Fire-and-forget: approvals route already does not await (A108).
              void onBulkUpdateApproved(
                snapDeps,
                { siteId: parsed.siteId, kind: parsed.kind, items: parsed.items },
                decidedById,
                requestId,
                requesterId,
              ).catch((error) => {
                console.error(
                  JSON.stringify({
                    event: "bulk_update_run_failed",
                    requestId,
                    error: error instanceof Error ? error.message : String(error),
                  }),
                );
              });
            },
          }),
        );
      } else {
        app.use(
          "/approvals",
          approvalsRouter({
            ...guarded,
            notifier,
            onRestoreDecided: (decision, restoreId, decidedById) =>
              onRestoreDecided(siteDeps, decision, restoreId, decidedById),
            onDnsRollbackDecided: (decision, rollbackId, decidedById) =>
              onDnsRollbackDecided(siteDeps, decision, rollbackId, decidedById),
            onDebugLogBulkApproved: (ids, requestedById) => {
              void enableLoggingBulk(siteDeps, ids, requestedById).catch(
                logBackgroundError("debuglog bulk enable"),
              );
            },
          }),
        );
      }
    } else {
      app.use("/approvals", approvalsRouter({ ...guarded, notifier }));
    }
  }

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  const handleError: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
    const status = clientErrorStatus(err) ?? 500;
    if (status === 500) {
      console.error(`api: unhandled error: ${err instanceof Error ? err.name : typeof err}`);
    }
    res.status(status).json({ error: status === 500 ? "internal_error" : "bad_request" });
  };
  app.use(handleError);

  return app;
}

/** 4xx status attached by Express middleware (e.g. malformed JSON), if any. */
function clientErrorStatus(err: unknown): number | undefined {
  if (typeof err !== "object" || err === null || !("status" in err)) return undefined;
  const { status } = err;
  return typeof status === "number" && status >= 400 && status < 500 ? status : undefined;
}
