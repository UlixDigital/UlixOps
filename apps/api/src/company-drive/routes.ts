// A company's own Google Drive for its quick snapshots (A226). Ulix Digital keeps using the
// Backups pages (/full-backups); every other company connects here. The Google OAuth app is
// Ulix's, but the company signs in with its own Google account: its refresh token and its backup
// key are stored only in its own vault namespace, and its snapshots land in its own Drive.
import {
  DriveAuthFinish,
  DriveAuthFinishRequest,
  DriveAuthStart,
  type DriveView,
  DriveStatusResult,
  SealKeyResult,
} from "@ulixops/shared";
import { Router } from "express";
import type { Db } from "../db";
import { audit } from "../audit";
import { sealTo } from "../credentials/api-keys";
import { authorize, clientIpOf, sessionOf } from "../http/guard";
import { readOrgSetting, writeOrgSetting } from "../orgs/settings";
import { vaultScopeOf } from "../orgs/platform";
import { RunnerJobFailedError, RunnerUnavailableError, type RunnerClient } from "../runner/client";

const KEY = "drive.connection";

export interface CompanyDriveDeps {
  db: Db;
  now: () => Date;
  runner: Pick<RunnerClient, "run">;
  publicUrl: string;
}

async function readRecord(db: Db, orgId: string) {
  const v = (await readOrgSetting(db, orgId, KEY)) as
    { email?: unknown; connectedAt?: unknown } | undefined;
  return v && typeof v.connectedAt === "string"
    ? { email: typeof v.email === "string" ? v.email : null, connectedAt: v.connectedAt }
    : null;
}

/** /company-drive */
export function companyDriveRouter(deps: CompanyDriveDeps): Router {
  const { db, now } = deps;
  const router = Router();
  const redirectUri = `${deps.publicUrl.replace(/\/$/, "")}/oauth/google/callback`;
  const canManage = authorize("settings.manage", deps);

  // Ulix Digital connects Drive from the Backups pages; this is for companies only.
  router.use((req, res, next) => {
    if (sessionOf(req).org.isPlatform) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    next();
  });

  router.get("/", canManage, async (req, res) => {
    const { org } = sessionOf(req);
    let status: DriveStatusResult;
    try {
      status = DriveStatusResult.parse(
        await deps.runner.run({ type: "drive.status", vaultScope: vaultScopeOf(org.id) }, 20_000),
      );
    } catch {
      status = {
        setup: { clientId: false, clientSecret: false, key: false },
        connected: false,
        email: null,
        limit: null,
        usage: null,
        error: "The runner couldn't check Google Drive right now.",
      };
    }
    const record = await readRecord(db, org.id);
    const view: DriveView = { ...status, connectedAt: record?.connectedAt ?? null, redirectUri };
    res.json(view);
  });

  /** "Sign in with Google": the runner builds Google's consent URL; the browser goes there. */
  router.post("/authorize", canManage, async (req, res) => {
    const { user, org } = sessionOf(req);
    try {
      const start = DriveAuthStart.parse(
        await deps.runner.run(
          { type: "drive.auth.start", redirectUri, vaultScope: vaultScopeOf(org.id) },
          30_000,
        ),
      );
      await audit(
        db,
        {
          userId: user.id,
          action: "company.drive.connect",
          result: "pending",
          ip: clientIpOf(req),
        },
        now(),
      );
      res.json({ authUrl: start.authUrl });
    } catch (error) {
      res.status(409).json({
        error: "runner_failed",
        message:
          error instanceof RunnerJobFailedError
            ? error.message
            : error instanceof RunnerUnavailableError
              ? "The runner did not answer in time."
              : "Google sign-in couldn't start.",
      });
    }
  });

  /** Google's reply, relayed by /oauth/google/callback: the code goes to the runner sealed. */
  router.post("/authorize/finish", canManage, async (req, res) => {
    const body = DriveAuthFinishRequest.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    const { user, org } = sessionOf(req);
    let result: DriveAuthFinish;
    try {
      const pub = SealKeyResult.parse(await deps.runner.run({ type: "secrets.publicKey" }, 15_000));
      result = DriveAuthFinish.parse(
        await deps.runner.run(
          {
            type: "drive.auth.finish",
            vaultScope: vaultScopeOf(org.id),
            state: body.data.state,
            keyId: pub.keyId,
            ciphertext: sealTo(pub.publicKey, body.data.code),
          },
          30_000,
        ),
      );
    } catch {
      result = {
        status: "failed",
        email: null,
        detail: "The runner couldn't finish the sign-in. Try again.",
      };
    }
    if (result.status === "connected")
      await writeOrgSetting(
        db,
        org.id,
        KEY,
        { email: result.email, connectedAt: now().toISOString() },
        user.id,
      );
    await audit(
      db,
      {
        userId: user.id,
        action: "company.drive.connect",
        result: result.status === "connected" ? "success" : "failure",
        ip: clientIpOf(req),
        meta: { email: result.email, detail: result.detail },
      },
      now(),
    );
    res.json(result);
  });

  return router;
}
