// Vault credentials (spec 5: SSH keys in the vault, rotation reminders). The API never sees a
// private key: the runner lists names and dates, creates keys, derives public halves, and deletes.
import { vaultScopeOf } from "../orgs/platform";
import {
  CreateCredentialRequest,
  CredentialCreatedResult,
  CredentialRef,
  CredentialsListResult,
  type CredentialView,
  Ok,
  ROTATION_DAYS,
  isReservedVaultName,
} from "@ulixops/shared";
import { Router } from "express";
import { audit } from "../audit";
import type { Db } from "../db";
import { authorize, clientIpOf, sessionOf } from "../http/guard";
import type { SecurityNotifier } from "../notify";
import { RunnerJobFailedError, type RunnerClient } from "../runner/client";
import { siteWhereForUser } from "../sites/access";
import { callRunner } from "../sites/routes";
import { apiKeysRouter } from "./api-keys";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Only the caller's own company: another company's key of the same name is none of its business. */
async function envsUsingCredential(db: Db, orgId: string, name: string) {
  return db.siteEnvironment.findMany({
    where: {
      orgId,
      OR: [{ credentialRef: name }, { filesSftpCredentialRef: name }],
    },
    select: { kind: true, site: { select: { id: true, name: true } } },
  });
}

export function credentialsRouter(deps: {
  db: Db;
  now: () => Date;
  runner: RunnerClient;
  notifier?: SecurityNotifier;
}): Router {
  const { db, now } = deps;
  const router = Router();
  router.use(authorize("secrets.manage", deps));
  // Integration API keys (A133): Admins, approval first, value sealed to the runner.
  router.use("/api-keys", apiKeysRouter(deps));

  router.get("/", async (req, res) => {
    // Listing is quick; a page waiting on it should fail fast if the runner is down.
    const raw = await callRunner(res, () =>
      deps.runner.run(
        { type: "credentials.list", vaultScope: vaultScopeOf(sessionOf(req).user.orgId) },
        10_000,
      ),
    );
    if (raw === null) return;
    // The vault also holds the Wordfence keys (A132, A139); they are not SSH keys, so hide them.
    const credentials = CredentialsListResult.parse(raw).credentials.filter(
      (c) => !isReservedVaultName(c.name),
    );
    // "Used by" lists only the caller's company sites (A199).
    const envs = await db.siteEnvironment.findMany({
      where: {
        site: siteWhereForUser(sessionOf(req).user),
        OR: [
          { credentialRef: { in: credentials.map((c) => c.name) } },
          { filesSftpCredentialRef: { in: credentials.map((c) => c.name) } },
        ],
      },
      select: {
        credentialRef: true,
        filesSftpCredentialRef: true,
        kind: true,
        site: { select: { id: true, name: true } },
      },
    });
    const views: CredentialView[] = credentials.map((c) => {
      const ageDays = Math.floor((now().getTime() - new Date(c.createdAt).getTime()) / DAY_MS);
      const used = new Map<string, CredentialView["usedBy"][number]>();
      for (const e of envs) {
        if (e.credentialRef !== c.name && e.filesSftpCredentialRef !== c.name) continue;
        const key = `${e.site.id}:${e.kind}`;
        used.set(key, { siteId: e.site.id, siteName: e.site.name, kind: e.kind });
      }
      return {
        ...c,
        ageDays,
        rotationDue: ageDays >= ROTATION_DAYS,
        usedBy: [...used.values()],
      };
    });
    res.json({ credentials: views });
  });

  router.post("/", async (req, res) => {
    const body = CreateCredentialRequest.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    // Reserved for integration keys (A132/A133) and Files SFTP passwords (A182).
    if (isReservedVaultName(body.data.name)) {
      res.status(409).json({ error: "name_taken" });
      return;
    }
    let taken = false;
    const raw = await callRunner(res, async () => {
      try {
        return await deps.runner.run({
          type: "credentials.create",
          name: body.data.name,
          vaultScope: vaultScopeOf(sessionOf(req).user.orgId),
        });
      } catch (error) {
        if (error instanceof Error && /already exists/.test(error.message)) {
          taken = true;
          return null;
        }
        throw error;
      }
    });
    if (taken) {
      res.status(409).json({ error: "name_taken" });
      return;
    }
    if (raw === null) return;
    const created = CredentialCreatedResult.parse(raw);
    await audit(
      db,
      {
        userId: sessionOf(req).user.id,
        action: "credential.create",
        result: "success",
        ip: clientIpOf(req),
        meta: { name: created.name },
      },
      now(),
    );
    res.status(201).json(created);
  });

  // Public half only (A189): derive from vault private key; never expose the private half.
  router.get("/:name/public-key", async (req, res) => {
    const name = CredentialRef.safeParse(req.params.name);
    if (!name.success) {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    if (isReservedVaultName(name.data)) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    let missing = false;
    let notKey = false;
    const raw = await callRunner(res, async () => {
      try {
        return await deps.runner.run(
          {
            type: "credentials.publicKey",
            name: name.data,
            vaultScope: vaultScopeOf(sessionOf(req).user.orgId),
          },
          15_000,
        );
      } catch (error) {
        if (error instanceof RunnerJobFailedError) {
          if (/missing from the vault/.test(error.message)) {
            missing = true;
            return null;
          }
          if (/not an SSH private key/.test(error.message)) {
            notKey = true;
            return null;
          }
        }
        throw error;
      }
    });
    if (missing) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (notKey) {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    if (raw === null) return;
    const revealed = CredentialCreatedResult.parse(raw);
    await audit(
      db,
      {
        userId: sessionOf(req).user.id,
        action: "credential.public_key",
        result: "success",
        ip: clientIpOf(req),
        meta: { name: revealed.name },
      },
      now(),
    );
    res.json(revealed);
  });

  router.delete("/:name", async (req, res) => {
    const name = CredentialRef.safeParse(req.params.name);
    if (!name.success) {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    if (isReservedVaultName(name.data)) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const using = await envsUsingCredential(db, sessionOf(req).user.orgId, name.data);
    if (using.length > 0) {
      res.status(409).json({ error: "credential_in_use" });
      return;
    }
    let missing = false;
    const raw = await callRunner(res, async () => {
      try {
        return await deps.runner.run(
          {
            type: "credentials.delete",
            name: name.data,
            vaultScope: vaultScopeOf(sessionOf(req).user.orgId),
          },
          15_000,
        );
      } catch (error) {
        if (error instanceof RunnerJobFailedError && /missing from the vault/.test(error.message)) {
          missing = true;
          return null;
        }
        throw error;
      }
    });
    if (missing) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (raw === null) return;
    Ok.parse(raw);
    await audit(
      db,
      {
        userId: sessionOf(req).user.id,
        action: "credential.delete",
        result: "success",
        ip: clientIpOf(req),
        meta: { name: name.data },
      },
      now(),
    );
    res.json({ ok: true });
  });

  return router;
}
