// Settings (spec screen 22): the IP allowlist is live; snapshot retention from step 8.
import { allowlistPermits, isValidCidr, parseCidr } from "@ulixops/shared/ip";
import {
  HealthCheckSettings,
  IpAllowlistSetting,
  type SettingsView,
  SnapshotRetentionSetting,
  type VulnFeedStatus,
  WORDFENCE_KEY_REF,
} from "@ulixops/shared";
import { type NextFunction, type Request, type Response, Router } from "express";
import { audit } from "../audit";
import { POLICY } from "../auth/policy";
import type { Db } from "../db";
import { readHealthSettings, writeHealthSettings } from "../health/settings";
import { authorize, clientIpOf, sessionOf } from "../http/guard";
import { allowlistChanged } from "../http/ip-guard";
import { readNotificationPrefs } from "../notifications/prefs";
import { readRetentionDays, writeRetentionDays } from "../snapshots/retention";
import { readDriveRecord } from "../full-backups/service";
import { collectServerHealth, realHostReader } from "../server-health/collect";
import { readFeedStatus } from "../vulnerabilities/service";

const ALLOWLIST_KEY = "ip_allowlist";
const EMPTY_ALLOWLIST: IpAllowlistSetting = { enabled: false, entries: [] };

export interface SettingsDeps {
  db: Db;
  now: () => Date;
  /** ALLOWED_IPS from the server environment (always allowed). */
  envAllowedIps: string[];
  /** Which integrations have credentials configured (names only, never values). */
  configured: () => Promise<Record<string, boolean>>;
  defaultRetentionDays: number;
  /** Answers when Redis does; used by the Server health page (A217). */
  redisPing?: () => Promise<unknown>;
}

export async function readAllowlist(db: Db): Promise<IpAllowlistSetting> {
  const row = await db.setting.findUnique({ where: { key: ALLOWLIST_KEY } });
  const parsed = IpAllowlistSetting.safeParse(row?.value);
  return parsed.success ? parsed.data : EMPTY_ALLOWLIST;
}

function wordfenceIntegration(feed: VulnFeedStatus): SettingsView["integrations"][number] {
  const name = "Wordfence Intelligence";
  if (feed.ok === true)
    return {
      key: "wordfence",
      name,
      status: "configured",
      note: `Vulnerability feed synced ${feed.lastSuccessAt?.slice(0, 16).replace("T", " ")} UTC; runs daily`,
    };
  return {
    key: "wordfence",
    name,
    status: "not_configured",
    note:
      feed.error ??
      `Vulnerability feed: add the API key (${WORDFENCE_KEY_REF}) in Settings → Credentials; a second Admin approves`,
  };
}

function integrations(
  configured: Record<string, boolean>,
  feed: VulnFeedStatus,
  drive: { email: string | null } | null,
  dnsZones: number,
): SettingsView["integrations"] {
  const status = (key: string) => (configured[key] ? "configured" : "not_configured");
  return [
    {
      key: "vault",
      name: "Secrets vault (Infisical)",
      status: status("vault"),
      note: "Used only by the runner; Settings checks it live",
    },
    {
      key: "wpengine",
      name: "WP Engine API",
      status: status("wpengine"),
      note: "Add the API user and password under Settings → Credentials",
    },
    {
      key: "smtp",
      name: "Email (SMTP)",
      status: status("smtp"),
      note: "Add the mail server under Settings → Credentials; event toggles below",
    },
    {
      key: "jira",
      name: "Jira",
      status: status("jira"),
      note: "Add the Jira site and token under Settings → Credentials; event toggles below",
    },
    wordfenceIntegration(feed),
    drive
      ? {
          key: "drive",
          name: "Google Drive",
          status: "configured",
          note: `Weekly encrypted backups to ${drive.email ?? "the connected account"}`,
        }
      : {
          key: "drive",
          name: "Google Drive",
          status: "not_configured",
          note: "Weekly encrypted backups: connect on Backups → Full backups",
        },
    {
      key: "cloudflare",
      name: "Cloudflare DNS",
      status: dnsZones > 0 ? "configured" : "not_configured",
      note:
        dnsZones > 0
          ? `${dnsZones} domains synced from Cloudflare`
          : "No domains synced yet: add the Cloudflare token under Credentials, then DNS → Refresh",
    },
  ];
}

export function settingsRouter(deps: SettingsDeps): Router {
  const { db, now } = deps;
  const router = Router();
  router.use(authorize("settings.manage", deps));
  // Retention, health checks and notification toggles are each company's own (A199). The IP
  // allowlist and the integrations are hub-wide: only Ulix Digital sees or changes them.
  const platformOnly = (req: Request, res: Response, next: NextFunction) => {
    if (sessionOf(req).org.isPlatform) {
      next();
      return;
    }
    res.status(404).json({ error: "not_found" });
  };

  // Live vital signs of the hub host and which cloud it runs on (A217). Ulix only, read-only.
  router.get("/server-health", platformOnly, async (_req, res) => {
    const view = await collectServerHealth(
      realHostReader,
      {
        database: async () => {
          await db.$queryRaw`SELECT 1`;
        },
        redis: deps.redisPing ? async () => void (await deps.redisPing?.()) : undefined,
      },
      now(),
    );
    res.set("cache-control", "no-store").json(view);
  });

  router.get("/", async (req, res) => {
    const { user, org } = sessionOf(req);
    const view: SettingsView = {
      platform: org.isPlatform,
      ipAllowlist: org.isPlatform ? await readAllowlist(db) : EMPTY_ALLOWLIST,
      envAllowedIps: org.isPlatform ? deps.envAllowedIps : [],
      currentIp: clientIpOf(req),
      policy: {
        idleMinutes: POLICY.idleMs / 60_000,
        absoluteHours: POLICY.absoluteMs / 3_600_000,
        lockAfterFailures: POLICY.lockAfterFailures,
        lockMinutes: POLICY.lockWindowSec / 60,
      },
      snapshotRetentionDays: await readRetentionDays(db, user.orgId, deps.defaultRetentionDays),
      healthCheck: await readHealthSettings(db, user.orgId),
      notificationPrefs: await readNotificationPrefs(db, user.orgId),
      // Companies share only the hub's email sender; the rest are Ulix Digital's own accounts.
      integrations: integrations(
        await deps.configured(),
        await readFeedStatus(db),
        await readDriveRecord(db),
        await db.dnsZone.count({ where: { removedAt: null } }),
      ).filter((item) => org.isPlatform || item.key === "smtp"),
    };
    res.json(view);
  });

  router.put("/health-check", async (req, res) => {
    const body = HealthCheckSettings.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    const { user } = sessionOf(req);
    const before = await readHealthSettings(db, user.orgId);
    const after = await writeHealthSettings(db, user.orgId, body.data, user.id);
    await audit(
      db,
      {
        userId: user.id,
        action: "settings.health_check",
        result: "success",
        ip: clientIpOf(req),
        meta: { before, after },
      },
      now(),
    );
    res.json(after);
  });

  router.put("/snapshot-retention", async (req, res) => {
    const body = SnapshotRetentionSetting.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    const { user } = sessionOf(req);
    const before = await readRetentionDays(db, user.orgId, deps.defaultRetentionDays);
    const after = await writeRetentionDays(db, user.orgId, body.data.days, user.id);
    await audit(
      db,
      {
        userId: user.id,
        action: "settings.snapshot_retention",
        result: "success",
        ip: clientIpOf(req),
        meta: { before, after },
      },
      now(),
    );
    res.json({ days: after });
  });

  router.put("/ip-allowlist", platformOnly, async (req, res) => {
    const body = IpAllowlistSetting.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    if (!body.data.entries.every((entry) => isValidCidr(entry.cidr))) {
      res.status(422).json({ error: "invalid_entries" });
      return;
    }
    const next: IpAllowlistSetting = {
      enabled: body.data.enabled,
      entries: body.data.entries.map((entry) => {
        const cidr = parseCidr(entry.cidr);
        const max = cidr?.type === "ipv4" ? 32 : 128;
        const normalized =
          cidr && cidr.prefix === max ? cidr.address : `${cidr?.address}/${cidr?.prefix}`;
        return { cidr: normalized, label: entry.label };
      }),
    };
    // Refuse a list that would shut out the Admin saving it.
    const permitted = allowlistPermits(clientIpOf(req), {
      enabled: next.enabled,
      cidrs: next.entries.map((e) => e.cidr),
      envCidrs: deps.envAllowedIps,
    });
    if (!permitted) {
      res.status(409).json({ error: "would_lock_you_out" });
      return;
    }
    const before = await readAllowlist(db);
    const { user } = sessionOf(req);
    await db.setting.upsert({
      where: { key: ALLOWLIST_KEY },
      create: { key: ALLOWLIST_KEY, value: next, updatedById: user.id },
      update: { value: next, updatedById: user.id },
    });
    allowlistChanged();
    await audit(
      db,
      {
        userId: user.id,
        action: "settings.ip_allowlist",
        result: "success",
        ip: clientIpOf(req),
        meta: { before, after: next },
      },
      now(),
    );
    res.json(next);
  });

  return router;
}
