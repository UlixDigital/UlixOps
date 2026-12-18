// Runner job handlers. Every job is validated again here: the API is not trusted.
import { dnsResolver, guardJobTargets, type Resolver } from "./target-guard";
import {
  assignJiraTask,
  commentJiraTask,
  createJiraTask,
  type IntegrationDeps,
  jiraInfo,
  sendMail,
  readJiraComments,
  syncJiraTasks,
} from "./integrations";
import {
  Command,
  type CredentialInfo,
  type ExecResult,
  type HealthJobResult,
  type PluginDeployResult,
  type RemoteCommandResult,
  RunnerJob,
  type SiteFilesOp,
  type SiteInventoryResult,
  type SiteTestResult,
  type SnapshotJobResult,
  type SshTarget,
  toArgv,
} from "@ulixops/shared";
// Default import: Node ESM can't see `utils` as a named export of the CommonJS ssh2 package.
import ssh2 from "ssh2";
import { z } from "zod";
import { runHealthCheck } from "./health";
import { readInventory } from "./inventory";
import { clearMaintenanceFile, maintenanceFilePresent } from "./maintenance";
import { deployPlugin } from "./plugin-deploy";
import type { PluginStoreReader } from "./plugin-store";
import { redact } from "./redact";
import { captureSnapshot, restoreSnapshot } from "./snapshots";
import { HostKeyMismatchError, type SshConnector, type SshSession } from "./ssh";
import { ScopedVault, type Vault, VaultError } from "./vault";
import { readVulnFeed } from "./vuln-feed";
import { setApiKey, setFilesSftpPassword } from "./api-keys";
import { driveAuthFinish, driveAuthStart, driveDelete, driveStatus } from "./drive-jobs";
import { requestBackupCancel, runFullBackup } from "./full-backup";
import { runFullRestore } from "./full-restore";
import { readErrorLog } from "./errorlog";
import { switchDebugLog } from "./debuglog";
import { runSiteFiles } from "./files";
import { FilesOpTimeoutError, type FilesSessionPool } from "./files-pool";
import { connectFtp } from "./ftp";
import { applyChanges, getInsights, listRecords, listZones, purgeCache } from "./cloudflare";
import { changePlan, createCheckout, createPortal } from "./stripe";
import { type ExpiryDeps, runExpiryChecks } from "./expiry";
import { runUptimeProbes, type UptimeDeps } from "./uptime";
import { runIntegrityCheck } from "./integrity";
import { requestCancel, runMalwareScan } from "./malware-scan";
import type { SealKeys } from "./sealed";
import { runVisualCapture } from "./visual";
import { wpArgvOpts } from "./wp-cli";

export interface RunnerDeps {
  vault: Vault;
  /** Set by handleJob: Ulix's own vault, beside the company-scoped `vault` (A226). */
  platformVault?: Vault;
  ssh: SshConnector;
  /** Reuses SSH sockets for site.files so folder clicks are not a full reconnect (A183). */
  filesPool?: FilesSessionPool;
  now?: () => number;
  /** fetch/sleep overrides for the Google Drive calls of site.snapshot[.restore] (tests), A211. */
  snapshotDrive?: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> };
  /** Required for site.plugin.deploy (Build Order step 10). */
  plugins?: PluginStoreReader;
  /** In-memory key pair for secrets.publicKey / secrets.set (A133). */
  seal?: SealKeys;
  /** Shared scan-work folder for the scanner sidecar (A138, A140). */
  scanWorkDir?: string;
  /** Shared visual-work + visual-store for the Playwright sidecar (A163). */
  visualWorkDir?: string;
  visualStoreDir?: string;
  /** DNS lookup override for the company address check (tests), A226. */
  resolveHost?: Resolver;
  /** Reports job progress to the API (BullMQ updateProgress), A143. */
  progress?: (data: unknown) => Promise<void>;
  /** TLS probe / fetch overrides for monitor.expiry (tests), A148. */
  expiry?: ExpiryDeps;
  /** fetch override for monitor.uptime (tests), A149. */
  uptime?: UptimeDeps;
  /** fetch override for the debug.log exposure probe (tests), A160. */
  webFetch?: typeof fetch;
  /** fetch override for the Cloudflare API (tests), A156. */
  cloudflareFetch?: typeof fetch;
  /** fetch override for the Stripe API (tests), A204. */
  stripeFetch?: typeof fetch;
  /** fetch override for the Jira API (tests), A231. */
  jiraFetch?: typeof fetch;
  /** Mail transport override (tests), A217. */
  mailTransport?: IntegrationDeps["mailTransport"];
}

const CliInfo = z.object({ wp_cli_version: z.string(), php_version: z.string() });

export async function handleJob(data: unknown, rawDeps: RunnerDeps): Promise<unknown> {
  const job = RunnerJob.parse(data);
  // A company's site must not be a way into the hub's own network (A226).
  await guardJobTargets(job, rawDeps.resolveHost ?? dnsResolver);
  // Every job sees only its own company's vault secrets (A199).
  const deps: RunnerDeps = {
    ...rawDeps,
    vault: new ScopedVault(rawDeps.vault, vaultScopeOf(job)),
    platformVault: rawDeps.vault,
  };
  switch (job.type) {
    case "credentials.list":
      return { credentials: await deps.vault.list() } satisfies { credentials: CredentialInfo[] };
    case "credentials.create":
      return createCredential(job.name, deps);
    case "credentials.publicKey":
      return publicKeyOf(job.name, deps);
    case "credentials.delete":
      return deleteCredential(job.name, deps);
    case "site.test":
      return testSite(job.target, deps, job.wpPathCandidates);
    case "site.inventory":
      return inventory(job.target, deps, job.checkUpdates);
    case "remote.command":
      return runCommand(job.target, job.command, deps);
    case "site.snapshot":
      return runSnapshot("capture", job, deps);
    case "site.snapshot.restore":
      return runSnapshot("restore", job, deps);
    case "site.health":
      return health(job, deps);
    case "site.plugin.deploy":
      return pluginDeploy(job, deps);
    case "jira.create":
      return createJiraTask(job, { vault: deps.vault, fetchImpl: deps.jiraFetch });
    case "jira.assign":
      return assignJiraTask(job, { vault: deps.vault, fetchImpl: deps.jiraFetch });
    case "jira.sync":
      return syncJiraTasks(job, { vault: deps.vault, fetchImpl: deps.jiraFetch });
    case "jira.comment":
      return commentJiraTask(job, { vault: deps.vault, fetchImpl: deps.jiraFetch });
    case "jira.comments":
      return readJiraComments(job, { vault: deps.vault, fetchImpl: deps.jiraFetch });
    case "jira.info":
      return jiraInfo({ vault: deps.vault });
    case "mail.send":
      return sendMail(job, { vault: deps.vault, mailTransport: deps.mailTransport });
    case "vuln.feed":
      return readVulnFeed(job.wanted, { vault: deps.vault, now: deps.now });
    case "site.malware.scan": {
      const workDir = deps.scanWorkDir;
      if (!workDir) throw new Error("Malware scanning is not configured on the runner");
      return unlessHostKeyChanged(() =>
        withSession(job.target, deps, (session, secret) =>
          runMalwareScan(session, job.target, job.scanId, secret, {
            workDir,
            now: deps.now,
            expectedFiles: job.expectedFiles,
            progress: deps.progress,
          }),
        ),
      );
    }
    case "site.backup":
      return unlessHostKeyChanged(() =>
        withSession(job.target, deps, (session, secret) =>
          runFullBackup(session, job.target, job, secret, {
            vault: deps.vault,
            now: deps.now,
            progress: deps.progress,
          }),
        ),
      );
    case "site.backup.cancel":
      return { running: requestBackupCancel(job.backupId) };
    case "site.backup.restore":
      return unlessHostKeyChanged(() =>
        withSession(job.target, deps, (session, secret) =>
          runFullRestore(session, job.target, job, secret, {
            vault: deps.vault,
            now: deps.now,
            progress: deps.progress,
          }),
        ),
      );
    case "site.errorlog":
      return unlessHostKeyChanged(async () => {
        // Reuse the Files SFTP pool when this job targets that connection (SWCP, A187).
        const useFilesPool =
          Boolean(deps.filesPool) &&
          (job.target.nativeSftpOnly === true ||
            job.target.authMode === "password" ||
            job.target.authMode === "anonymous");
        if (useFilesPool && deps.filesPool) {
          const secret =
            job.target.authMode === "anonymous"
              ? ""
              : await deps.vault.read(job.target.credentialRef);
          return deps.filesPool.withSession(job.target, async (session) => ({
            hostKeyMismatch: false as const,
            hostKey: session.hostKey,
            ...(await readErrorLog(session, job.target, secret, deps.now, { trim: job.trim })),
          }));
        }
        return withSession(job.target, deps, async (session, secret) => ({
          hostKeyMismatch: false as const,
          hostKey: session.hostKey,
          ...(await readErrorLog(session, job.target, secret, deps.now, { trim: job.trim })),
        }));
      });
    case "site.debuglog":
      return unlessHostKeyChanged(() =>
        withSession(job.target, deps, (session, secret) =>
          switchDebugLog(session, job.target, job, secret, {
            fetchImpl: deps.webFetch,
            now: deps.now,
          }),
        ),
      );
    case "drive.delete":
      return driveDelete(job.fileIds, {
        vault: deps.vault,
        platformVault: rawDeps.vault,
        fetchImpl: deps.snapshotDrive?.fetchImpl,
        now: deps.now,
      });
    case "drive.status":
      return driveStatus({
        vault: deps.vault,
        platformVault: rawDeps.vault,
        fetchImpl: deps.snapshotDrive?.fetchImpl,
        now: deps.now,
      });
    case "drive.auth.start":
      return driveAuthStart(
        job.redirectUri,
        { vault: deps.vault, platformVault: rawDeps.vault, now: deps.now },
        job.vaultScope ?? "platform",
      );
    case "drive.auth.finish":
      return driveAuthFinish(
        job,
        {
          vault: deps.vault,
          platformVault: rawDeps.vault,
          seal: deps.seal,
          fetchImpl: deps.snapshotDrive?.fetchImpl,
          now: deps.now,
        },
        job.vaultScope ?? "platform",
      );
    case "site.integrity":
      return unlessHostKeyChanged(() =>
        withSession(job.target, deps, (session, secret) =>
          runIntegrityCheck(session, job.target, secret, deps.now),
        ),
      );
    case "site.files":
      return unlessHostKeyChanged(async () => {
        const runOnce = () =>
          deps.filesPool
            ? deps.filesPool.withSession(job.target, (session) =>
                runSiteFiles(session, job.target, job.op, deps.now),
              )
            : withSession(job.target, deps, (session) =>
                runSiteFiles(session, job.target, job.op, deps.now),
              );
        const softFail = (detail: string) => ({
          hostKeyMismatch: false as const,
          hostKey: job.target.hostKey ?? "",
          kind: "mutate" as const,
          ok: false as const,
          detail,
          durationMs: 0,
        });
        try {
          return await runOnce();
        } catch (first) {
          // A changed host key is a security event: report it (the API raises the alert), never
          // soften it into a text error or reconnect to the changed host (A225).
          if (first instanceof HostKeyMismatchError) throw first;
          // A hung server already used the whole budget: retrying would hold the slot again (A196).
          if (first instanceof FilesOpTimeoutError)
            return softFail(filesTimeoutDetail(first, job.op));
          // Pooled socket may have gone stale; one reconnect, then soft-fail (A181/A183).
          try {
            return await runOnce();
          } catch (error) {
            if (error instanceof HostKeyMismatchError) throw error;
            if (error instanceof FilesOpTimeoutError)
              return softFail(filesTimeoutDetail(error, job.op));
            return softFail(cleanFilesConnectError(error, job.target));
          }
        }
      });
    case "site.malware.cancel":
      return { running: requestCancel(job.scanId) };
    case "monitor.expiry":
      return runExpiryChecks(job.checks, { now: deps.now, ...deps.expiry });
    case "monitor.uptime":
      return runUptimeProbes(job.probes, { now: deps.now, ...deps.uptime });
    case "site.visual.capture": {
      if (!deps.visualWorkDir || !deps.visualStoreDir)
        throw new Error("Visual checks are not configured on the runner");
      return runVisualCapture(
        {
          checkId: job.checkId,
          environmentId: job.environmentId,
          mode: job.mode,
          pages: job.pages,
          discovery: job.discovery,
          ignore: job.ignore,
          sshHost: job.sshHost,
          viewportWidth: job.viewportWidth,
          viewportHeight: job.viewportHeight,
          maxDiffPercent: job.maxDiffPercent,
          pixelThreshold: job.pixelThreshold,
        },
        { workDir: deps.visualWorkDir, storeDir: deps.visualStoreDir, now: deps.now },
      );
    }
    case "billing.checkout": {
      const { type: _type, ...input } = job;
      return createCheckout(input, { vault: deps.vault, fetchImpl: deps.stripeFetch });
    }
    case "billing.portal":
      return createPortal(
        { customerId: job.customerId, returnUrl: job.returnUrl },
        { vault: deps.vault, fetchImpl: deps.stripeFetch },
      );
    case "billing.changePlan":
      return changePlan(
        { subscriptionId: job.subscriptionId, priceId: job.priceId },
        { vault: deps.vault, fetchImpl: deps.stripeFetch },
      );
    case "dns.zones":
      return listZones({ vault: deps.vault, fetchImpl: deps.cloudflareFetch });
    case "dns.records":
      return listRecords(job.zoneId, { vault: deps.vault, fetchImpl: deps.cloudflareFetch });
    case "cf.insights":
      return getInsights(job.zoneId, {
        vault: deps.vault,
        fetchImpl: deps.cloudflareFetch,
        now: (() => {
          const clock = deps.now;
          return clock ? () => new Date(clock()) : undefined;
        })(),
      });
    case "dns.apply":
      return applyChanges(job.zoneId, job.changes, {
        vault: deps.vault,
        fetchImpl: deps.cloudflareFetch,
      });
    case "dns.purge":
      return purgeCache(job.zoneId, job.everything, job.urls, {
        vault: deps.vault,
        fetchImpl: deps.cloudflareFetch,
      });
    case "secrets.publicKey":
      if (!deps.seal) throw new Error("Secret sealing is not configured on the runner");
      return deps.seal.publicKey();
    case "secrets.set":
      if (!deps.seal) throw new Error("Secret sealing is not configured on the runner");
      return setApiKey(job, { vault: deps.vault, seal: deps.seal, now: deps.now });
    case "secrets.setFilesSftpPassword":
      if (!deps.seal) throw new Error("Secret sealing is not configured on the runner");
      return setFilesSftpPassword(job, { vault: deps.vault, seal: deps.seal, now: deps.now });
  }
}

async function pluginDeploy(
  job: {
    target: SshTarget;
    plugin: string;
    storageKey: string;
    sha256: string;
  },
  deps: RunnerDeps,
): Promise<PluginDeployResult> {
  if (!deps.plugins) throw new Error("Plugin store is not configured on the runner");
  const zipBytes = await deps.plugins.readVersion(job.storageKey, job.sha256);
  return unlessHostKeyChanged(() =>
    withSession(job.target, deps, async (session) =>
      deployPlugin(session, job.target, { plugin: job.plugin, zipBytes }, deps.now ?? Date.now),
    ),
  );
}

async function health(
  job: {
    target: SshTarget;
    urls: string[];
    origin: string;
    thresholdMs: number;
    checkErrorLog: boolean;
  },
  deps: RunnerDeps,
): Promise<HealthJobResult> {
  return unlessHostKeyChanged(() =>
    withSession(job.target, deps, async (session) =>
      runHealthCheck(
        session,
        job.target,
        {
          urls: job.urls,
          origin: job.origin,
          thresholdMs: job.thresholdMs,
          checkErrorLog: job.checkErrorLog,
        },
        deps.now ?? Date.now,
      ),
    ),
  );
}

async function runSnapshot(
  mode: "capture" | "restore",
  job:
    | {
        type: "site.snapshot";
        target: SshTarget;
        backupId: string;
        plugin: string;
        includeDb: boolean;
        asset?: "plugin" | "theme";
      }
    | {
        type: "site.snapshot.restore";
        target: SshTarget;
        backupId: string;
        plugin: string;
        includesDb: boolean;
        asset?: "plugin" | "theme";
        location: string;
      },
  deps: RunnerDeps,
): Promise<SnapshotJobResult> {
  const driveDeps = {
    vault: deps.vault,
    platformVault: deps.platformVault,
    fetchImpl: deps.snapshotDrive?.fetchImpl,
    sleep: deps.snapshotDrive?.sleep,
    now: deps.now,
  };
  return unlessHostKeyChanged(() =>
    withSession(job.target, deps, async (session, secret) => {
      if (mode === "capture" && job.type === "site.snapshot") {
        return captureSnapshot(
          session,
          job.target,
          {
            backupId: job.backupId,
            plugin: job.plugin,
            includeDb: job.includeDb,
            asset: job.asset ?? "plugin",
          },
          secret,
          driveDeps,
        );
      }
      if (mode === "restore" && job.type === "site.snapshot.restore") {
        return restoreSnapshot(
          session,
          job.target,
          {
            backupId: job.backupId,
            plugin: job.plugin,
            includesDb: job.includesDb,
            asset: job.asset ?? "plugin",
            location: job.location,
          },
          secret,
          driveDeps,
        );
      }
      throw new Error("unreachable");
    }),
  );
}

/** A new Ed25519 key: the private half goes straight into the vault, the public half is returned. */
async function createCredential(name: string, deps: RunnerDeps) {
  const keys = ssh2.utils.generateKeyPairSync("ed25519", { comment: `ulixops:${name}` });
  await deps.vault.create(name, keys.private, "SSH key created by UlixOps");
  return { name, publicKey: keys.public.trim() };
}

/** Public half only: derive from the vault private key; never return or log the private half. */
async function publicKeyOf(name: string, deps: RunnerDeps) {
  let privateKey: string;
  try {
    privateKey = await deps.vault.read(name);
  } catch (error) {
    if (error instanceof VaultError && error.kind === "not_found") {
      throw new Error(`Credential "${name}" is missing from the vault.`, { cause: error });
    }
    throw error;
  }
  const parsed = ssh2.utils.parseKey(privateKey);
  if (parsed instanceof Error || !parsed.isPrivateKey()) {
    throw new Error(`"${name}" is not an SSH private key.`);
  }
  const blob = parsed.getPublicSSH();
  const typeLen = blob.readUInt32BE(0);
  const type = blob.subarray(4, 4 + typeLen).toString("utf8");
  const comment = parsed.comment?.trim();
  const publicKey = `${type} ${blob.toString("base64")}${comment ? ` ${comment}` : ""}`;
  return { name, publicKey };
}

async function deleteCredential(name: string, deps: RunnerDeps) {
  try {
    await deps.vault.delete(name);
  } catch (error) {
    if (error instanceof VaultError && error.kind === "not_found") {
      throw new Error(`Credential "${name}" is missing from the vault.`, { cause: error });
    }
    throw error;
  }
  return { ok: true as const };
}

async function withSession<T>(
  target: SshTarget,
  deps: RunnerDeps,
  use: (session: SshSession, secret: string) => Promise<T>,
): Promise<T> {
  const protocol = target.protocol ?? "sftp";
  const secret = target.authMode === "anonymous" ? "" : await deps.vault.read(target.credentialRef);
  const session =
    protocol === "ftp" || protocol === "ftps"
      ? await connectFtp(target, secret)
      : await deps.ssh.connect(target, secret);
  try {
    return await use(session, secret);
  } finally {
    session.close();
  }
}

/** Files tab message when the pooled op hit its deadline (A196). */
export function filesTimeoutDetail(error: FilesOpTimeoutError, op: SiteFilesOp): string {
  const base = `${error.message}. The connection was closed so other jobs can run.`;
  if (op.kind === "delete" && op.recursive)
    return `${base} Part of the folder may already be deleted; run the delete again to finish it.`;
  if (op.kind === "write" || op.kind === "rename" || op.kind === "mkdir")
    return `${base} The change may or may not have been applied; refresh the folder to check.`;
  return `${base} Try again.`;
}

/** Redacted connect/auth errors for the Files tab (never leak key material). */
function cleanFilesConnectError(error: unknown, target: SshTarget): string {
  if (error instanceof VaultError)
    return redact(`Credential "${target.credentialRef}" is missing from the vault.`).slice(0, 500);
  const raw = error instanceof Error ? error.message : String(error);
  const lower = raw.toLowerCase();
  if (lower.includes("authentication") || lower.includes("all configured authentication")) {
    if (target.authMode === "password") {
      return redact(
        `Authentication failed for ${target.user}@${target.host}:${target.port} with the saved password. Check user and password (same as FileZilla), then re-save the Files connection.`,
      ).slice(0, 500);
    }
    if (target.authMode === "anonymous") {
      return redact(
        `Anonymous login failed for ${target.host}:${target.port}. Check host/port or switch to Normal logon.`,
      ).slice(0, 500);
    }
    return redact(
      `Authentication failed for ${target.user}@${target.host}:${target.port} with vault key "${target.credentialRef}". For WP Engine FileZilla users, use Normal logon with the SFTP password.`,
    ).slice(0, 500);
  }
  if (lower.includes("timed out") || lower.includes("timeout")) {
    return redact(
      `Timed out connecting to ${target.host}:${target.port}. Check host and port (WP Engine SFTP is often *.sftp.wpengine.com:2222; FTP/FTPS usually 21).`,
    ).slice(0, 500);
  }
  if (lower.includes("enotfound") || lower.includes("getaddrinfo") || lower.includes("dns")) {
    return redact(`Could not resolve host ${target.host}.`).slice(0, 500);
  }
  if (
    lower.includes("econnreset") ||
    lower.includes("epipe") ||
    lower.includes("connection reset") ||
    lower.includes("unexpected end")
  ) {
    return redact(
      `The server closed the connection to ${target.host}:${target.port}. Check Default remote path (for WP Engine usually /sites/<install>), then Save and try again.`,
    ).slice(0, 500);
  }
  return redact(raw).slice(0, 500);
}

/** A changed host key is an answer (the API alerts on it), not a crash: nothing ran. */
async function unlessHostKeyChanged<T>(
  run: () => Promise<T>,
): Promise<T | { hostKeyMismatch: true; expected: string; presented: string }> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof HostKeyMismatchError)
      return { hostKeyMismatch: true, expected: error.expected, presented: error.presented };
    throw error;
  }
}

/** Large WP-CLI ops (Elementor etc.) routinely exceed the default 60 s SSH exec cap (A131). */
const SLOW_COMMAND_TIMEOUT_MS = 300_000;

function commandTimeoutMs(op: Command["op"]): number {
  switch (op) {
    case "plugin.update":
    case "theme.update":
    case "db.export":
    case "db.import":
    case "db.reset":
    case "core.update":
    case "core.update-db":
      return SLOW_COMMAND_TIMEOUT_MS;
    default:
      return 60_000;
  }
}

const STREAM_OPS: ReadonlySet<Command["op"]> = new Set([
  "backup.archive",
  "restore.database",
  "restore.files",
  // Only ever part of a restore (A157): never run on their own.
  "restore.dump-prefix",
  "restore.clear-content",
  "db.search-replace",
  "db.reset",
  // wp-config.php debug constants: only through the error-logging switch (A160).
  "config.get",
  "config.set",
  "config.delete",
]);

async function runCommand(
  target: SshTarget,
  command: unknown,
  deps: RunnerDeps,
): Promise<RemoteCommandResult> {
  const now = deps.now ?? Date.now;
  const parsed = Command.parse(command);
  // Streaming ops run only inside their own jobs (site.backup, site.backup.restore), A152.
  if (STREAM_OPS.has(parsed.op)) throw new Error(`${parsed.op} can't run as a plain command`);
  return unlessHostKeyChanged(() =>
    withSession(target, deps, async (session, secret) => {
      const started = now();
      const wpOpts = await wpArgvOpts(session, target);
      let result: ExecResult = await session.exec(
        toArgv(parsed, wpOpts),
        commandTimeoutMs(parsed.op),
      );

      // Stuck plugin/theme updates leave `.maintenance` even when WP-CLI says "off" (A111).
      if (parsed.op === "maintenance.status" && result.exitCode !== 0) {
        const sftp = await session.sftp();
        try {
          if (await maintenanceFilePresent(sftp, target.wpPath)) {
            result = {
              ...result,
              exitCode: 0,
              stdout: [result.stdout.trim(), ".maintenance file present"]
                .filter(Boolean)
                .join("\n"),
            };
          }
        } finally {
          sftp.close();
        }
      }

      if (parsed.op === "maintenance" && parsed.on === false) {
        const sftp = await session.sftp();
        try {
          const cleared = await clearMaintenanceFile(sftp, target.wpPath);
          if (cleared) {
            result = {
              ...result,
              // Clearing the lock file is enough to bring visitors back even if WP-CLI failed.
              exitCode: 0,
              stdout: [result.stdout.trim(), "Removed leftover .maintenance file"]
                .filter(Boolean)
                .join("\n"),
            };
          }
        } finally {
          sftp.close();
        }
      }

      return {
        hostKeyMismatch: false as const,
        exitCode: result.exitCode,
        stdout: redact(result.stdout, [secret], 200_000),
        stderr: redact(result.stderr, [secret], 20_000),
        hostKey: session.hostKey,
        durationMs: now() - started,
      };
    }),
  );
}

async function inventory(
  target: SshTarget,
  deps: RunnerDeps,
  checkUpdates?: boolean,
): Promise<SiteInventoryResult> {
  return unlessHostKeyChanged(() =>
    withSession(target, deps, (session, secret) =>
      readInventory(session, target, secret, deps.now ?? Date.now, { checkUpdates }),
    ),
  );
}

/** "Test connection" (spec 6.1): SSH, WP-CLI available, WordPress and PHP versions. */
async function testSite(
  target: SshTarget,
  deps: RunnerDeps,
  extraPaths?: string[],
): Promise<SiteTestResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const result: SiteTestResult = {
    ok: false,
    steps: [],
    hostKey: null,
    hostKeyMismatch: false,
    wpVersion: null,
    phpVersion: null,
    wpCliVersion: null,
    wpPath: null,
    durationMs: 0,
  };
  const finish = () => ({ ...result, durationMs: now() - started });
  const paths = [
    ...new Set([target.wpPath, ...(extraPaths ?? [])].filter((p): p is string => Boolean(p))),
  ].slice(0, 4);

  let privateKey: string;
  try {
    privateKey = await deps.vault.read(target.credentialRef);
    result.steps.push({
      name: "vault",
      ok: true,
      detail:
        target.authMode === "password"
          ? "Files password found"
          : `SSH key "${target.credentialRef}" found`,
    });
  } catch (error) {
    const detail = error instanceof VaultError ? error.message : "The vault could not be reached";
    result.steps.push({ name: "vault", ok: false, detail });
    return finish();
  }

  let session: SshSession;
  try {
    session = await deps.ssh.connect(target, privateKey);
  } catch (error) {
    if (error instanceof HostKeyMismatchError) {
      result.hostKey = error.presented;
      result.hostKeyMismatch = true;
      result.steps.push({
        name: "ssh",
        ok: false,
        detail: `The server's host key changed (expected ${error.expected}, got ${error.presented}). If the server was rebuilt, an Admin can reset the pinned key; otherwise, investigate before trusting it.`,
      });
    } else {
      const message = error instanceof Error ? error.message : "unknown error";
      result.steps.push({
        name: "ssh",
        ok: false,
        detail: redact(`SSH failed: ${message}`, [privateKey]),
      });
    }
    return finish();
  }

  try {
    result.hostKey = session.hostKey;
    if (target.sitePlatform === "custom") {
      const phpBin = target.wpCliPhp ?? "php";
      let phpVersion: string | null = null;
      try {
        const php = await session.exec([phpBin, "-v"], 15_000);
        phpVersion = /PHP (\d+\.\d+\.\d+)/.exec(php.stdout)?.[1] ?? null;
      } catch {
        phpVersion = null;
      }
      result.phpVersion = phpVersion;
      result.steps.push({
        name: "ssh",
        ok: true,
        detail: `Connected as ${target.user}@${target.host}:${target.port}. Custom site${phpVersion ? ` · PHP ${phpVersion}` : ""}.`,
      });
      result.ok = true;
      return finish();
    }
    result.steps.push({
      name: "ssh",
      ok: true,
      detail: `Connected as ${target.user}@${target.host}:${target.port}`,
    });

    let lastWpCliDetail = "";
    let lastWpDetail = "";
    let wpBin: string | undefined;
    if (target.wpCliPhp) {
      try {
        wpBin = (await wpArgvOpts(session, target)).wpBin;
      } catch (error) {
        result.steps.push({
          name: "wp-cli",
          ok: false,
          detail: redact(
            error instanceof Error ? error.message : "Could not find wp on PATH",
            [privateKey],
            500,
          ),
        });
        return finish();
      }
    }
    for (const wpPath of paths) {
      const wpOpts = { wpPath, wpCliPhp: target.wpCliPhp, wpBin };
      const info = await session.exec(toArgv({ op: "cli.info" }, wpOpts), 30_000);
      const parsed = info.exitCode === 0 ? CliInfo.safeParse(safeJson(info.stdout)) : null;
      if (!parsed?.success) {
        lastWpCliDetail = redact(
          `WP-CLI not available at ${wpPath} (exit ${info.exitCode}): ${info.stderr || info.stdout}`,
          [privateKey],
          500,
        );
        continue;
      }
      const core = await session.exec(toArgv({ op: "core.version" }, wpOpts), 30_000);
      const version = core.stdout.trim();
      if (core.exitCode !== 0 || !/^\d+\.\d+(\.\d+)?/.test(version)) {
        lastWpDetail = redact(
          `WordPress not found at ${wpPath}: ${core.stderr || core.stdout}`,
          [privateKey],
          500,
        );
        continue;
      }
      result.wpCliVersion = parsed.data.wp_cli_version;
      result.phpVersion = parsed.data.php_version;
      result.wpVersion = version;
      result.wpPath = wpPath;
      result.steps.push({
        name: "wp-cli",
        ok: true,
        detail: `WP-CLI ${result.wpCliVersion}, PHP ${result.phpVersion}`,
      });
      result.steps.push({
        name: "wordpress",
        ok: true,
        detail: `WordPress ${version} at ${wpPath}`,
      });
      result.ok = true;
      return finish();
    }

    result.steps.push({
      name: "wp-cli",
      ok: false,
      detail: lastWpCliDetail || lastWpDetail || "WP-CLI not available at any candidate path",
    });
    if (lastWpDetail && !lastWpCliDetail.includes("WP-CLI not available")) {
      result.steps.push({ name: "wordpress", ok: false, detail: lastWpDetail });
    }
    return finish();
  } finally {
    session.close();
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The company vault scope a job runs under (A199); undefined for hub integration jobs. */
export function vaultScopeOf(job: RunnerJob): string | undefined {
  if ("target" in job) return job.target.vaultScope;
  if ("vaultScope" in job) return job.vaultScope;
  return undefined;
}
