import { Redis } from "ioredis";
import { createApp } from "./app";
import { LoginGuard, RedisCounter } from "./auth/limits";
import { hashPassword } from "./auth/password";
import { AuthService } from "./auth/service";
import { newToken } from "./auth/tokens";
import { createPrisma } from "./db";
import { parseIpList } from "@ulixops/shared/ip";
import { billingConfigOf, loadEnv } from "./env";
import {
  createIntegrationStatus,
  createRunnerJira,
  createRunnerMailer,
} from "./notifications/runner-channels";
import { createHubNotifier } from "./notify";
import { PluginStore } from "./plugins/store";
import { BullRunnerClient } from "./runner/client";
import { recoverInterruptedDeployments } from "./deployments/orchestrator";
import { failInterruptedVisualChecks } from "./visual/service";
import { recoverOrphanedBulkUpdates } from "./snapshots/bulk-update-run";
import { SnapshotStore } from "./snapshots/store";
import { expireStaleRestores } from "./full-backups/restore";
import { expireStaleBackups } from "./full-backups/service";
import { expireStaleChecks } from "./integrity/service";
import { startExpiryScheduler } from "./monitoring/expiry";
import { startUptimeScheduler } from "./monitoring/uptime";
import { interruptRunningScans, startMalwareScheduler } from "./malware/service";
import { startVulnScheduler } from "./vulnerabilities/scheduler";
import { VisualStore } from "./visual/store";
import { startReportScheduler } from "./reports/scheduler";
import { startRetentionScheduler } from "./maintenance/retention";
import { createAlertJira, createRunnerJiraGateway, startJiraSyncScheduler } from "./alerts/jira";

const env = loadEnv();
const db = createPrisma(env.DATABASE_URL);
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });

const now = () => new Date();
// Queue connections must not time out blocking commands (maxRetriesPerRequest: null).
const runner = new BullRunnerClient(
  () => new Redis(env.REDIS_URL, { maxRetriesPerRequest: null }),
  { jobsPerCompany: env.RUNNER_JOBS_PER_COMPANY },
);
// Email and Jira tasks are sent by the runner with settings kept in the vault (A217).
const integrationStatus = createIntegrationStatus(runner);
const mailer = createRunnerMailer(runner, integrationStatus);
const jira = createRunnerJira(runner, integrationStatus);
const alertJira = createAlertJira({
  db,
  now,
  jira: createRunnerJiraGateway(runner),
  publicUrl: env.PUBLIC_URL,
});
const notifier = createHubNotifier({
  db,
  now,
  mailer,
  jira,
  publicUrl: env.PUBLIC_URL,
});

const auth = new AuthService({
  db,
  guard: new LoginGuard(new RedisCounter(redis), env.SESSION_SECRET),
  notifier,
  now,
  sessionSecret: env.SESSION_SECRET,
  totpKey: env.TOTP_ENCRYPTION_KEY,
  issuer: "UlixOps",
  webauthn: {
    rpID: new URL(env.PUBLIC_URL).hostname,
    rpName: "UlixOps",
    origin: new URL(env.PUBLIC_URL).origin,
  },
  dummyPasswordHash: await hashPassword(newToken()),
  skipTwoFactor: env.DEV_SKIP_2FA,
});
if (env.DEV_SKIP_2FA)
  console.warn("api: DEV_SKIP_2FA is on — local development only, no second factor");

await recoverOrphanedBulkUpdates(db, now);
// Rollouts run in memory: pause any a restart stranded, never resume them unattended (A155).
await recoverInterruptedDeployments({ db, now, notifier });
// A check that was capturing when the API stopped will never finish (A222).
await failInterruptedVisualChecks(db, now);
await interruptRunningScans(db, now());
await expireStaleChecks(db, now(), true);
await expireStaleBackups(db, now(), true);
await expireStaleRestores(db, now(), true);
// A local copy of live data runs with SCHEDULERS_ENABLED=false: no background job may contact a
// real client site from a laptop (A197).
const noop = () => undefined;
const schedulers = env.SCHEDULERS_ENABLED;
if (!schedulers) console.log("api: schedulers disabled (SCHEDULERS_ENABLED=false)");
// Daily Wordfence feed sync and re-match (Phase 2 step 2, A132).
const stopVulnScheduler = schedulers ? startVulnScheduler({ db, now, runner, notifier }) : noop;
// Weekly malware scan rotation, one production site at a time (Phase 2 step 3, A138).
const stopMalwareScheduler = schedulers
  ? startMalwareScheduler({ db, now, runner, notifier })
  : noop;
// Daily SSL certificate and domain expiry check of every site (Phase 3 step 1, A148).
const stopExpiryScheduler = schedulers ? startExpiryScheduler({ db, now, runner, notifier }) : noop;
// Uptime check of every production site every minute (A149, A207).
const stopUptimeScheduler = schedulers ? startUptimeScheduler({ db, now, runner, notifier }) : noop;
// Monthly site reports on the 1st UTC (Phase 4 P4-4, A165).
const stopRetentionScheduler = schedulers ? startRetentionScheduler(db, now) : () => undefined;
// Jira tasks of open alerts are read back every few minutes (A231).
const stopJiraScheduler = schedulers ? startJiraSyncScheduler(alertJira) : noop;
const stopReportScheduler = schedulers
  ? startReportScheduler({ db, now, notifier, mailer, runner, publicUrl: env.PUBLIC_URL })
  : noop;

const server = createApp({
  auth,
  db,
  redisPing: () => redis.ping(),
  now,
  runner,
  pluginStore: new PluginStore(env.PLUGIN_STORE_DIR),
  snapshotStore: new SnapshotStore(runner),
  visualStore: new VisualStore(env.VISUAL_STORE_DIR),
  defaultRetentionDays: env.SNAPSHOT_RETENTION_DAYS,
  notifier,
  mailer,
  alertJira,
  sessionSecret: env.SESSION_SECRET,
  publicUrl: env.PUBLIC_URL,
  billing: billingConfigOf(env),
  envAllowedIps: parseIpList(env.ALLOWED_IPS),
  // Whether each integration is saved in the vault (names only, never values), A217.
  integrationStatus,
}).listen(env.API_PORT, env.API_HOST, () => {
  console.log(`api: listening on ${env.API_HOST}:${env.API_PORT}`);
});

function shutdown(signal: NodeJS.Signals) {
  console.log(`api: ${signal} received, shutting down`);
  stopVulnScheduler();
  stopMalwareScheduler();
  stopExpiryScheduler();
  stopUptimeScheduler();
  stopReportScheduler();
  stopRetentionScheduler();
  stopJiraScheduler();
  server.close(() => {
    void Promise.allSettled([db.$disconnect(), redis.quit(), runner.close()]).then(() =>
      process.exit(0),
    );
  });
}

// A rejected background promise is logged, not fatal: one failed job must not take the hub down.
process.on("unhandledRejection", (reason) => {
  console.error(
    JSON.stringify({
      level: "error",
      msg: "unhandled rejection",
      error: reason instanceof Error ? reason.name : typeof reason,
    }),
  );
});
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
