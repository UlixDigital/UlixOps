// Runs a deployment through snapshot → deploy → health → optional rollback (spec §6.4).
import { claimEnvLock, releaseEnvLock } from "../sites/env-lock";
import {
  buildHealthUrls,
  healthFetchOrigin,
  HealthJobResult,
  PluginDeployResult,
  SnapshotJobResult,
  type TargetStatus,
} from "@ulixops/shared";
import { audit } from "../audit";
import { logBackgroundError } from "../background";
import type { Db } from "../db";
import type { SiteEnvironment } from "../generated/prisma/client";
import { readHealthSettings } from "../health/settings";
import { adminUserIds } from "../notifications/dispatch";
import type { SecurityNotifier } from "../notify";
import type { RunnerClient } from "../runner/client";
import { RunnerJobFailedError, RunnerUnavailableError } from "../runner/client";
import { readRetentionDays } from "../snapshots/retention";
import type { SnapshotStore } from "../snapshots/store";
import { finishAfterVisualCheck, startBeforeVisualCheck } from "../visual/service";
import type { VisualStore } from "../visual/store";
import { sshTargetOf } from "../sites/ssh-target";

const SNAPSHOT_TIMEOUT_MS = 120_000;
const DEPLOY_TIMEOUT_MS = 120_000;
const HEALTH_TIMEOUT_MS = 90_000;
const RESTORE_TIMEOUT_MS = 120_000;

export interface OrchestratorDeps {
  db: Db;
  now: () => Date;
  runner: RunnerClient;
  snapshots: SnapshotStore;
  defaultRetentionDays: number;
  notifier?: SecurityNotifier;
  /** Before/after screenshots around the deploy (A163). Optional for older tests. */
  visualStore?: VisualStore;
}

const running = new Set<string>();

/** Start background processing if the deployment is QUEUED / RUNNING and not already looping. */
export function kickDeployment(deps: OrchestratorDeps, deploymentId: string): void {
  if (running.has(deploymentId)) return;
  running.add(deploymentId);
  void processDeployment(deps, deploymentId)
    .catch(logBackgroundError("deployment orchestrator"))
    .finally(() => running.delete(deploymentId));
}

async function processDeployment(deps: OrchestratorDeps, deploymentId: string): Promise<void> {
  const { db, now } = deps;
  try {
    for (;;) {
      const deployment = await db.deployment.findUnique({
        where: { id: deploymentId },
        include: {
          pluginVersion: { include: { plugin: true } },
          targets: { include: { environment: true, site: true }, orderBy: { id: "asc" } },
        },
      });
      if (!deployment) return;
      if (
        deployment.status === "PENDING_APPROVAL" ||
        deployment.status === "PAUSED" ||
        deployment.status === "CANCELLED" ||
        deployment.status === "SUCCEEDED" ||
        deployment.status === "FAILED"
      ) {
        return;
      }

      if (deployment.status === "QUEUED") {
        const firstStart = !deployment.startedAt;
        // Conditional: a Cancel or Pause that landed since the read above must win (A225).
        const started = await db.deployment.updateMany({
          where: { id: deploymentId, status: "QUEUED" },
          data: { status: "RUNNING", startedAt: deployment.startedAt ?? now() },
        });
        if (started.count === 0) continue;
        if (firstStart) {
          await emitDeploy(deps, {
            kind: "deployment.started",
            title: `Deployment started: ${deployment.pluginVersion.plugin.name} ${deployment.pluginVersion.version}`,
            body: `${deployment.targets.length} target(s)`,
            severity: "info",
            deploymentId,
            requestedById: deployment.requestedById,
            orgId: deployment.orgId,
            siteIds: [...new Set(deployment.targets.map((t) => t.siteId))],
          });
        }
      }

      const stagingTargets = deployment.targets.filter((t) => t.kind === "STAGING");
      const productionTargets = deployment.targets.filter((t) => t.kind === "PRODUCTION");
      // Finish every non-terminal staging target before any production (spec §6.4).
      const stagingIncomplete = stagingTargets.some((t) => !isTerminal(t.status));
      const phase = stagingIncomplete ? stagingTargets : productionTargets;

      const nextBatch = phase.filter((t) => !isTerminal(t.status)).slice(0, deployment.batchSize);
      if (nextBatch.length === 0) {
        const allDone = deployment.targets.every((t) => isTerminal(t.status));
        if (allDone) {
          const failed = deployment.targets.some(
            (t) => t.status === "FAILED" || t.status === "ROLLED_BACK",
          );
          const finished = await db.deployment.updateMany({
            where: { id: deploymentId, status: { in: ["QUEUED", "RUNNING"] } },
            data: {
              status: failed ? "FAILED" : "SUCCEEDED",
              finishedAt: now(),
            },
          });
          if (finished.count === 0) return; // cancelled or paused meanwhile: keep that state
          const siteIds = [...new Set(deployment.targets.map((t) => t.siteId))];
          if (failed) {
            await emitDeploy(deps, {
              kind: "deployment.failed",
              title: `Deployment failed: ${deployment.pluginVersion.plugin.name} ${deployment.pluginVersion.version}`,
              body: "One or more targets failed or rolled back. Open Deployments for details.",
              severity: "critical",
              deploymentId,
              requestedById: deployment.requestedById,
              orgId: deployment.orgId,
              siteIds,
            });
          } else {
            await emitDeploy(deps, {
              kind: "deployment.succeeded",
              title: `Deployment finished: ${deployment.pluginVersion.plugin.name} ${deployment.pluginVersion.version}`,
              body: `All ${deployment.targets.length} target(s) succeeded.`,
              severity: "info",
              deploymentId,
              requestedById: deployment.requestedById,
              orgId: deployment.orgId,
              siteIds,
            });
          }
        }
        return;
      }

      for (const target of nextBatch) {
        const fresh = await db.deployment.findUnique({ where: { id: deploymentId } });
        if (!fresh || fresh.status === "PAUSED" || fresh.status === "CANCELLED") return;

        const outcome = await runTarget(deps, {
          deploymentId,
          targetId: target.id,
          plugin: deployment.pluginVersion.plugin.slug,
          storageKey: deployment.pluginVersion.storageKey,
          sha256: deployment.pluginVersion.sha256,
          includeDb: deployment.pluginVersion.dbChanging,
          env: target.environment,
          siteId: target.siteId,
          priorLog: target.log,
        });

        if (!outcome.ok && deployment.pauseOnFailure) {
          // Only a running rollout pauses: one cancelled during this target stays cancelled.
          const paused = await db.deployment.updateMany({
            where: { id: deploymentId, status: "RUNNING" },
            data: { status: "PAUSED" },
          });
          if (paused.count === 0) return;
          await db.deploymentTarget.updateMany({
            where: { deploymentId, status: "QUEUED" },
            data: { status: "PAUSED" },
          });
          if (outcome.rolledBack) {
            await emitDeploy(deps, {
              kind: "deployment.rolled_back",
              title: `Automatic rollback: ${deployment.pluginVersion.plugin.name} ${deployment.pluginVersion.version}`,
              body: "Health check failed after deploy; the site was rolled back and the rollout paused.",
              severity: "warning",
              deploymentId,
              requestedById: deployment.requestedById,
              orgId: deployment.orgId,
              siteIds: [target.siteId],
            });
          } else {
            await emitDeploy(deps, {
              kind: "deployment.failed",
              title: `Deployment paused after failure: ${deployment.pluginVersion.plugin.name} ${deployment.pluginVersion.version}`,
              body: "A target failed; remaining sites are paused.",
              severity: "critical",
              deploymentId,
              requestedById: deployment.requestedById,
              orgId: deployment.orgId,
              siteIds: [target.siteId],
            });
          }
          return;
        }
      }
    }
  } catch (error) {
    console.error(
      `deploy: orchestrator failed for ${deploymentId}: ${error instanceof Error ? error.name : typeof error}`,
    );
    // If the database is what failed, this write can fail too: it must not escape (A225).
    await db.deployment
      .updateMany({
        where: { id: deploymentId, status: { in: ["QUEUED", "RUNNING"] } },
        data: { status: "FAILED", finishedAt: now() },
      })
      .catch(logBackgroundError("deployment failure write"));
  }
}

const interruptedLine = (hasSnapshot: boolean) =>
  `Interrupted by a hub restart: check the site${hasSnapshot ? " (its pre-deploy snapshot is in Backups)" : ""}, then Resume or Cancel.`;

/**
 * Runs once at API startup. The rollout loop lives in memory, so a restart strands QUEUED /
 * RUNNING deployments. Pause them (never re-run on a live site unattended), mark targets that
 * were mid-step, audit and alert so a person checks the site before resuming (A155).
 */
export async function recoverInterruptedDeployments(
  deps: Pick<OrchestratorDeps, "db" | "now" | "notifier">,
): Promise<number> {
  const { db, now } = deps;
  const stranded = await db.deployment.findMany({
    where: { status: { in: ["QUEUED", "RUNNING"] } },
    include: { pluginVersion: { include: { plugin: true } }, targets: true },
  });
  for (const deployment of stranded) {
    const paused = await db.deployment.updateMany({
      where: { id: deployment.id, status: { in: ["QUEUED", "RUNNING"] } },
      data: { status: "PAUSED" },
    });
    if (paused.count !== 1) continue;
    const midStep = deployment.targets.filter(
      (t) => !isTerminal(t.status) && t.status !== "QUEUED" && t.status !== "PAUSED",
    );
    for (const target of midStep) {
      await db.deploymentTarget.update({
        where: { id: target.id },
        data: {
          status: "PAUSED",
          log: `${target.log ? `${target.log}\n` : ""}${interruptedLine(Boolean(target.backupId))}`.slice(
            -50_000,
          ),
        },
      });
    }
    await db.deploymentTarget.updateMany({
      where: { deploymentId: deployment.id, status: "QUEUED" },
      data: { status: "PAUSED" },
    });
    // A quick snapshot the runner never answered for stays PENDING forever otherwise.
    if (midStep.length > 0) {
      await db.backup.updateMany({
        where: {
          kind: "QUICK_SNAPSHOT",
          status: "PENDING",
          environmentId: { in: midStep.map((t) => t.environmentId) },
        },
        data: { status: "FAILED" },
      });
    }
    const name = `${deployment.pluginVersion.plugin.name} ${deployment.pluginVersion.version}`;
    const siteIds = [...new Set(deployment.targets.map((t) => t.siteId))];
    const midSiteIds = [...new Set(midStep.map((t) => t.siteId))];
    await audit(
      db,
      {
        userId: null,
        action: "deployment.interrupted",
        result: "alert",
        siteIds,
        meta: {
          deploymentId: deployment.id,
          title: `Deployment paused by hub restart: ${name}`,
          midStepSites: midSiteIds,
        },
      },
      now(),
    );
    if (deps.notifier?.notify) {
      const admins = await adminUserIds(db, deployment.orgId);
      await deps.notifier.notify({
        kind: "deployment.failed",
        title: `Deployment paused by hub restart: ${name}`,
        body:
          midSiteIds.length > 0
            ? `The hub restarted while ${midSiteIds.length} site(s) were mid-deploy. Check them, then Resume or Cancel in Deployments.`
            : "The hub restarted before the next site started. Resume or Cancel in Deployments.",
        severity: midSiteIds.length > 0 ? "critical" : "warning",
        siteIds: midSiteIds.length > 0 ? midSiteIds : siteIds,
        recipientUserIds: [...new Set([...admins, deployment.requestedById])],
        orgId: deployment.orgId,
        meta: { deploymentId: deployment.id },
      });
    }
  }
  return stranded.length;
}

function isTerminal(status: TargetStatus): boolean {
  return status === "DONE" || status === "FAILED" || status === "ROLLED_BACK";
}

async function runTarget(
  deps: OrchestratorDeps,
  opts: {
    deploymentId: string;
    targetId: string;
    plugin: string;
    storageKey: string;
    sha256: string;
    includeDb: boolean;
    env: SiteEnvironment;
    siteId: string;
    /** Log of an earlier, interrupted attempt; kept so a resumed target shows its history. */
    priorLog: string;
  },
): Promise<{ ok: boolean; rolledBack?: boolean }> {
  const { db, now, runner } = deps;
  const logs: string[] = opts.priorLog ? [opts.priorLog, "Resumed."] : [];
  const append = async (line: string, status?: TargetStatus) => {
    logs.push(line);
    await db.deploymentTarget.update({
      where: { id: opts.targetId },
      data: {
        log: logs.join("\n").slice(-50_000),
        ...(status ? { status } : {}),
      },
    });
  };

  if (!opts.env.hostKey) {
    await append("Skipped: host key not pinned. Run Test connection first.", "FAILED");
    await db.deploymentTarget.update({
      where: { id: opts.targetId },
      data: { finishedAt: now() },
    });
    return { ok: false };
  }

  const env = opts.env as SiteEnvironment & { hostKey: string };
  const target = sshTargetOf(env);

  await db.deploymentTarget.update({
    where: { id: opts.targetId },
    data: { startedAt: now(), status: "SNAPSHOT" },
  });
  await append("Taking quick snapshot…", "SNAPSHOT");

  const token = await claim(db, env.id, now);
  if (!token) {
    await append("Environment busy; could not claim lock.", "FAILED");
    await db.deploymentTarget.update({
      where: { id: opts.targetId },
      data: { finishedAt: now() },
    });
    return { ok: false };
  }

  try {
    const days = await readRetentionDays(db, env.orgId, deps.defaultRetentionDays);
    const backup = await db.backup.create({
      data: {
        siteId: opts.siteId,
        environmentId: env.id,
        kind: "QUICK_SNAPSHOT",
        status: "PENDING",
        pluginName: opts.plugin,
        includesDb: opts.includeDb,
        location: "pending",
        encrypted: true,
        expiresAt: new Date(now().getTime() + days * 86_400_000),
        createdAt: now(),
      },
    });
    try {
      const snapRaw = await runner.run(
        {
          type: "site.snapshot",
          target,
          backupId: backup.id,
          plugin: opts.plugin,
          includeDb: opts.includeDb,
        },
        SNAPSHOT_TIMEOUT_MS,
      );
      const snap = SnapshotJobResult.parse(snapRaw);
      if (snap.hostKeyMismatch || !snap.ok || !snap.sha256 || !snap.location) {
        await db.backup.update({ where: { id: backup.id }, data: { status: "FAILED" } });
        await append(
          snap.hostKeyMismatch
            ? "Snapshot refused: host key mismatch. Update blocked."
            : `Update blocked: no restore point could be saved to Google Drive. ${"detail" in snap ? snap.detail : "unknown"}`,
          "FAILED",
        );
        await db.deploymentTarget.update({
          where: { id: opts.targetId },
          data: { finishedAt: now() },
        });
        return { ok: false };
      }
      await db.backup.update({
        where: { id: backup.id },
        data: {
          status: "READY",
          pluginVersion: snap.pluginVersion,
          includesDb: snap.includesDb,
          sha256: snap.sha256,
          sizeBytes: snap.sizeBytes,
          location: snap.location,
        },
      });
      await db.deploymentTarget.update({
        where: { id: opts.targetId },
        data: { backupId: backup.id },
      });
      await append(`Snapshot ready (${backup.id}).`);
    } catch (error) {
      await db.backup.update({ where: { id: backup.id }, data: { status: "FAILED" } });
      await append(
        `Update blocked: no restore point could be saved to Google Drive. ${errorMessage(error)}`,
        "FAILED",
      );
      await db.deploymentTarget.update({
        where: { id: opts.targetId },
        data: { finishedAt: now() },
      });
      return { ok: false };
    }

    let visualCheckId = "";
    if (deps.visualStore) {
      await append("Capturing before screenshots…", "CHECKING");
      try {
        const site = await db.site.findUniqueOrThrow({
          where: { id: opts.siteId },
          select: { id: true, name: true, archived: true },
        });
        const before = await withTimeout(
          startBeforeVisualCheck(
            {
              db,
              runner,
              store: deps.visualStore,
              notifier: deps.notifier,
              now,
            },
            {
              id: env.id,
              orgId: env.orgId,
              kind: env.kind,
              url: env.url,
              sshHost: env.sshHost,
              siteId: opts.siteId,
              site,
            },
            {
              trigger: "deploy",
              deploymentId: opts.deploymentId,
              deploymentTargetId: opts.targetId,
            },
          ),
          VISUAL_STEP_TIMEOUT_MS,
        );
        if (before.skipped) await append("Visual checks off — skipped before capture.");
        else {
          visualCheckId = before.checkId;
          await append(`Before screenshots: ${before.detail}`);
        }
      } catch (error) {
        await append(`Before screenshots error: ${errorMessage(error)}`);
      }
    }

    await append("Deploying plugin ZIP…", "DEPLOYING");
    // A timeout or transport error says nothing about what happened on the site: the deploy may
    // have finished, half finished or not started. Treat it as unknown and let the health check
    // decide, instead of leaving a possibly broken site without a rollback (A230).
    let deployUnknown = false;
    try {
      const deployRaw = await runner.run(
        {
          type: "site.plugin.deploy",
          target,
          plugin: opts.plugin,
          storageKey: opts.storageKey,
          sha256: opts.sha256,
        },
        DEPLOY_TIMEOUT_MS,
      );
      const deployed = PluginDeployResult.parse(deployRaw);
      if (deployed.hostKeyMismatch || !deployed.ok) {
        await append(
          deployed.hostKeyMismatch
            ? "Deploy refused: host key mismatch."
            : `Deploy failed: ${"detail" in deployed ? deployed.detail : "unknown"}`,
          "FAILED",
        );
        await db.deploymentTarget.update({
          where: { id: opts.targetId },
          data: { finishedAt: now() },
        });
        return { ok: false };
      }
      await append(deployed.detail);
    } catch (error) {
      deployUnknown = true;
      await append(
        `Deploy error: ${errorMessage(error)}. The site's state is unknown, so it is being checked.`,
      );
    }

    await append("Running health check…", "CHECKING");
    const settings = await readHealthSettings(db, env.orgId);
    let healthOk = false;
    try {
      const origin = healthFetchOrigin(env.url, env.sshHost);
      const urls = buildHealthUrls(origin, settings);
      const healthRaw = await runner.run(
        {
          type: "site.health",
          target,
          urls,
          origin,
          thresholdMs: settings.thresholdMs,
          checkErrorLog: settings.checkErrorLog,
        },
        HEALTH_TIMEOUT_MS,
      );
      const health = HealthJobResult.parse(healthRaw);
      if (health.hostKeyMismatch) {
        await append("Health check refused: host key mismatch.", "FAILED");
      } else {
        await db.siteEnvironment.update({
          where: { id: env.id },
          data: {
            lastHealthAt: now(),
            lastHealthOk: health.ok,
            lastHealthSummary: health.summary.slice(0, 500),
          },
        });
        healthOk = health.ok;
        await append(health.summary);
      }
    } catch (error) {
      await append(`Health check error: ${errorMessage(error)}`);
      healthOk = false;
    }

    /** Best effort and time-limited: screenshots must never keep a broken site waiting (A230). */
    const captureAfter = async () => {
      if (!(visualCheckId && deps.visualStore)) return;
      await append("Capturing after screenshots…", "CHECKING");
      try {
        const site = await db.site.findUniqueOrThrow({
          where: { id: opts.siteId },
          select: { id: true, name: true, archived: true },
        });
        const after = await withTimeout(
          finishAfterVisualCheck(
            { db, runner, store: deps.visualStore, notifier: deps.notifier, now },
            {
              id: env.id,
              orgId: env.orgId,
              kind: env.kind,
              url: env.url,
              sshHost: env.sshHost,
              siteId: opts.siteId,
              site,
            },
            visualCheckId,
          ),
          VISUAL_STEP_TIMEOUT_MS,
        );
        await append(`Visual check: ${after.status} — ${after.detail}`);
      } catch (error) {
        await append(`After screenshots error: ${errorMessage(error)}`);
      }
    };

    if (healthOk && !deployUnknown) {
      await captureAfter();
      await append("Healthy. Done.", "DONE");
      await db.deploymentTarget.update({
        where: { id: opts.targetId },
        data: { finishedAt: now() },
      });
      return { ok: true };
    }
    if (healthOk && deployUnknown) {
      // The site works, but nobody knows which version it runs: report a failure, no rollback.
      await append(
        "The deploy did not report back, but the site is healthy. Check which plugin version it runs.",
        "FAILED",
      );
      await db.deploymentTarget.update({
        where: { id: opts.targetId },
        data: { finishedAt: now() },
      });
      return { ok: false };
    }

    await append("Unhealthy — rolling back snapshot…", "CHECKING");
    try {
      const readyBackup = await db.backup.findUniqueOrThrow({ where: { id: backup.id } });
      const restoreRaw = await runner.run(
        {
          type: "site.snapshot.restore",
          target,
          backupId: backup.id,
          plugin: opts.plugin,
          includesDb: opts.includeDb,
          location: readyBackup.location,
        },
        RESTORE_TIMEOUT_MS,
      );
      const restored = SnapshotJobResult.parse(restoreRaw);
      if (restored.hostKeyMismatch || !restored.ok) {
        await append(
          restored.hostKeyMismatch
            ? "Rollback refused: host key mismatch."
            : `Rollback failed: ${"detail" in restored ? restored.detail : "unknown"}`,
          "FAILED",
        );
      } else {
        await append(`Rolled back: ${restored.detail}`, "ROLLED_BACK");
      }
    } catch (error) {
      await append(`Rollback error: ${errorMessage(error)}`, "FAILED");
    }
    const rolledBack = logs.some((line) => line.startsWith("Rolled back:"));
    // Only now, with the site restored, look at it again.
    await captureAfter();
    await db.deploymentTarget.update({
      where: { id: opts.targetId },
      data: { finishedAt: now() },
    });
    return { ok: false, rolledBack };
  } finally {
    await release(db, env.id, token);
  }
}

async function emitDeploy(
  deps: OrchestratorDeps,
  input: {
    kind:
      | "deployment.started"
      | "deployment.succeeded"
      | "deployment.failed"
      | "deployment.rolled_back";
    title: string;
    body: string;
    severity: "info" | "warning" | "critical";
    deploymentId: string;
    requestedById: string;
    /** The deployment's company: only its Admins are told (A199). */
    orgId: string;
    siteIds: string[];
  },
): Promise<void> {
  // System-driven outcomes still need an AuditLog row (CLAUDE.md / SPEC §5, A92).
  await audit(
    deps.db,
    {
      userId: input.requestedById,
      action: input.kind,
      result:
        input.kind === "deployment.succeeded"
          ? "success"
          : input.kind === "deployment.rolled_back"
            ? "alert"
            : "failure",
      siteIds: input.siteIds,
      meta: { deploymentId: input.deploymentId, title: input.title },
    },
    deps.now(),
  );
  if (!deps.notifier?.notify) return;
  const admins = await adminUserIds(deps.db, input.orgId);
  await deps.notifier.notify({
    kind: input.kind,
    orgId: input.orgId,
    title: input.title,
    body: input.body,
    severity: input.severity,
    siteIds: input.siteIds,
    recipientUserIds: [...new Set([...admins, input.requestedById])],
    meta: { deploymentId: input.deploymentId },
  });
}

/** Longest the deploy waits for a screenshot step before carrying on without it. */
const VISUAL_STEP_TIMEOUT_MS = 4 * 60_000;

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The screenshot step took too long")), ms);
    timer.unref();
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

function errorMessage(error: unknown): string {
  if (error instanceof RunnerUnavailableError) return "Runner did not answer in time";
  if (error instanceof RunnerJobFailedError) return error.message.slice(0, 300);
  if (error instanceof Error) return error.message.slice(0, 300);
  return "Unknown error";
}

const claim = claimEnvLock;

const release = releaseEnvLock;
