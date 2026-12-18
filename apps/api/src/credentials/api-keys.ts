// Integration API keys entered in Settings → Credentials (A133). A second Admin approves first;
// then the requester has 24 hours to enter the key once. The value is sealed to the runner's
// in-memory public key here, so only ciphertext goes on the queue, and it is stored only in
// the vault. It is never logged, audited, stored in Postgres, or returned.
import { constants, createCipheriv, publicEncrypt, randomBytes } from "node:crypto";
import {
  API_KEY_WINDOW_MS,
  ApiKeyName,
  type ApiKeyStatus,
  apiKeyValueFor,
  can,
  CredentialsListResult,
  RecordId,
  SealKeyResult,
  SecretSetResult,
  SetApiKeyRequest,
  WORDFENCE_KEY_REF,
  CLOUDFLARE_TOKEN_REF,
} from "@ulixops/shared";
import { type Request, type Response, Router } from "express";
import { requestApproval, selfApproveIfAllowed } from "../approvals/routes";
import { audit } from "../audit";
import { syncDns } from "../dns/service";
import type { Db } from "../db";
import type { ApprovalRequest, Prisma } from "../generated/prisma/client";
import { clientIpOf, sessionOf } from "../http/guard";
import type { SecurityNotifier } from "../notify";
import type { RunnerClient } from "../runner/client";
import { callRunner } from "../sites/routes";
import { isSyncing, readFeedStatus, syncVulnerabilities } from "../vulnerabilities/service";

export interface ApiKeyDeps {
  db: Db;
  now: () => Date;
  runner: RunnerClient;
  notifier?: SecurityNotifier;
}

const ACTION = "apikey.set";

// Approvals being used right now (one API process), so one approval can't be used twice at once.
const inFlight = new Set<string>();

function payloadOf(row: ApprovalRequest): {
  kind?: unknown;
  usedAt?: unknown;
  canceledAt?: unknown;
} {
  return (row.payload ?? {}) as { kind?: unknown; usedAt?: unknown; canceledAt?: unknown };
}

/** An approved request, neither used nor canceled, still inside its window. */
function usable(row: ApprovalRequest, at: Date): boolean {
  return (
    row.status === "APPROVED" &&
    payloadOf(row).usedAt === undefined &&
    payloadOf(row).canceledAt === undefined &&
    row.decidedAt !== null &&
    at.getTime() - row.decidedAt.getTime() < API_KEY_WINDOW_MS
  );
}

/** Largest value one RSA-3072 OAEP (SHA-256) block can hold: 384 - 2 * 32 - 2 bytes. */
const RSA_BLOCK_MAX = 318;

/**
 * Seal a value to the runner's current public key (RSA-OAEP, SHA-256). A value too long for one
 * RSA block (a Jira config with its API token, A231) is sealed as an envelope: a random
 * AES-256-GCM key wrapped by RSA, then IV, ciphertext and tag. The runner tells them apart by
 * length (`SealKeys.open`).
 */
export function sealTo(publicKey: string, value: string): string {
  const wrap = (data: Buffer) =>
    publicEncrypt(
      { key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      data,
    );
  const plain = Buffer.from(value, "utf8");
  if (plain.length <= RSA_BLOCK_MAX) return wrap(plain).toString("base64");
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([wrap(key), iv, body, cipher.getAuthTag()]).toString("base64");
}

export function apiKeysRouter(deps: ApiKeyDeps): Router {
  const { db, now } = deps;
  const router = Router();
  // Integration keys (Wordfence, Cloudflare, Google Drive) are Ulix Digital's own, hub-wide
  // secrets: companies cannot see or change them (A199). 404 so the feature looks absent.
  router.use((req, res, next) => {
    if (!sessionOf(req).org.isPlatform) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    next();
  });

  function nameOf(req: Request, res: Response): ApiKeyName | null {
    const name = ApiKeyName.safeParse(String(req.params.name ?? "").toUpperCase());
    if (!name.success) {
      res.status(404).json({ error: "not_found" });
      return null;
    }
    return name.data;
  }

  async function openRequest(orgId: string, name: ApiKeyName, at: Date) {
    const rows = await db.approvalRequest.findMany({
      where: {
        orgId,
        action: ACTION,
        status: { in: ["PENDING", "APPROVED"] },
        payload: { path: ["kind"], equals: name },
      },
      orderBy: { createdAt: "desc" },
      take: 10,
    });
    return rows.find((r) => r.status === "PENDING" || usable(r, at)) ?? null;
  }

  router.get("/:name", async (req, res) => {
    const name = nameOf(req, res);
    if (!name) return;
    const at = now();
    let setAt: string | null = null;
    let vaultReachable = true;
    try {
      const raw = await deps.runner.run(
        { type: "credentials.list", vaultScope: "platform" },
        10_000,
      );
      setAt =
        CredentialsListResult.parse(raw).credentials.find((c) => c.name === name)?.updatedAt ??
        null;
    } catch {
      vaultReachable = false;
    }
    const open = await openRequest(sessionOf(req).user.orgId, name, at);
    const requester = open
      ? await db.user.findUnique({ where: { id: open.requestedById }, select: { email: true } })
      : null;
    const body: ApiKeyStatus = {
      name,
      setAt,
      vaultReachable,
      request: open
        ? {
            id: open.id,
            status: open.status === "APPROVED" ? "APPROVED" : "PENDING",
            ownRequest: open.requestedById === sessionOf(req).user.id,
            requestedBy: requester?.email ?? null,
            canCancel:
              open.requestedById === sessionOf(req).user.id ||
              can(sessionOf(req).user.role, "approvals.self"),
            usableUntil:
              open.status === "APPROVED" && open.decidedAt
                ? new Date(open.decidedAt.getTime() + API_KEY_WINDOW_MS).toISOString()
                : null,
          }
        : null,
    };
    res.json(body);
  });

  router.post("/:name/request", async (req, res) => {
    const name = nameOf(req, res);
    if (!name) return;
    const at = now();
    // Only one open request per key: pending, or approved and not yet used.
    const { user } = sessionOf(req);
    if (await openRequest(user.orgId, name, at)) {
      res.status(409).json({ error: "already_pending" });
      return;
    }
    const result = await requestApproval(
      db,
      {
        action: ACTION,
        payload: { siteId: "", kind: name },
        requestedById: user.id,
        ip: clientIpOf(req),
        requesterRole: user.role,
      },
      at,
      deps.notifier,
    );
    if (!result.ok) {
      res.status(409).json({ error: result.error });
      return;
    }
    // A Super Admin approves their own request and can enter the key straight away (A134).
    const selfApproved = await selfApproveIfAllowed(
      { db, now, notifier: deps.notifier },
      result.id,
      user,
      clientIpOf(req),
    );
    res.status(201).json({ id: result.id, selfApproved });
  });

  // Cancel the open request (pending, or approved and not yet used) so the key is free to be
  // requested again. The requester can always cancel; a Super Admin can cancel anyone's, so a
  // forgotten approved request never locks the others out until its 24 hours run out.
  router.delete("/:name/request", async (req, res) => {
    const name = nameOf(req, res);
    if (!name) return;
    const { user } = sessionOf(req);
    const at = now();
    const open = await openRequest(user.orgId, name, at);
    if (!open) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const record = (result: string) =>
      audit(
        db,
        {
          userId: user.id,
          action: "credential.apikey.cancel",
          result,
          ip: clientIpOf(req),
          meta: { name, requestId: open.id, requestedById: open.requestedById },
        },
        now(),
      );
    if (open.requestedById !== user.id && !can(user.role, "approvals.self")) {
      await record("denied");
      res.status(403).json({ error: "forbidden" });
      return;
    }
    if (inFlight.has(open.id)) {
      // The value is being stored right now; let that finish.
      res.status(409).json({ error: "already_pending" });
      return;
    }
    // A pending request also leaves the Approvals queue (closed as rejected); an approved one
    // keeps its status and is just made unusable.
    const closed = await db.approvalRequest.updateMany({
      where: { id: open.id, status: open.status },
      data: {
        payload: { ...(open.payload as Prisma.JsonObject), canceledAt: at.toISOString() },
        ...(open.status === "PENDING"
          ? { status: "REJECTED", decidedById: user.id, decidedAt: at, comment: "Canceled" }
          : {}),
      },
    });
    if (closed.count !== 1) {
      res.status(409).json({ error: "already_decided" });
      return;
    }
    await record("success");
    res.json({ ok: true });
  });

  router.put("/:name", async (req, res) => {
    const name = nameOf(req, res);
    if (!name) return;
    const body = SetApiKeyRequest.safeParse(req.body);
    const valueBad = !apiKeyValueFor(name).safeParse((req.body as { value?: unknown })?.value)
      .success;
    if (!body.success || valueBad) {
      // Don't say what was wrong with the value: it holds a secret.
      res.status(400).json({ error: valueBad ? "invalid_key" : "bad_request" });
      return;
    }
    const { user } = sessionOf(req);
    const ip = clientIpOf(req);
    const at = now();
    const approvalId = RecordId.parse(body.data.approvalId);
    const approval = await db.approvalRequest.findFirst({
      where: { id: approvalId, orgId: user.orgId },
    });
    const record = (result: string, meta: Prisma.InputJsonObject = {}) =>
      audit(
        db,
        {
          userId: user.id,
          action: "credential.apikey.set",
          result,
          ip,
          meta: { name, requestId: approvalId, ...meta },
        },
        now(),
      );
    if (
      !approval ||
      approval.action !== ACTION ||
      payloadOf(approval).kind !== name ||
      approval.requestedById !== user.id ||
      !usable(approval, at) ||
      inFlight.has(approval.id)
    ) {
      await record("denied", { reason: "no usable approval" });
      res.status(409).json({ error: "approval_required" });
      return;
    }

    inFlight.add(approval.id);
    try {
      const pub = await callRunner(res, () => deps.runner.run({ type: "secrets.publicKey" }));
      if (pub === null) return;
      const { keyId, publicKey } = SealKeyResult.parse(pub);
      const raw = await callRunner(res, () =>
        deps.runner.run({
          type: "secrets.set",
          name,
          keyId,
          ciphertext: sealTo(publicKey, body.data.value),
        }),
      );
      if (raw === null) return;
      const result = SecretSetResult.parse(raw);
      if (!result.ok) {
        await record("failure", { reason: result.reason });
        const error = result.reason === "invalid" ? "invalid_key" : "vault_unavailable";
        res.status(error === "invalid_key" ? 400 : 503).json({ error });
        return;
      }
      await db.approvalRequest.update({
        where: { id: approval.id },
        data: {
          payload: { ...(approval.payload as Prisma.JsonObject), usedAt: at.toISOString() },
        },
      });
      await record("success");
      // With a fresh key, fetch the feed now instead of waiting for the daily run.
      if (
        name === WORDFENCE_KEY_REF &&
        deps.notifier &&
        !isSyncing() &&
        (await readFeedStatus(db)).ok !== true
      ) {
        const notifier = deps.notifier;
        void syncVulnerabilities(
          { db, now, runner: deps.runner, notifier },
          { userId: user.id, ip },
        ).catch(() => undefined);
      }
      if (name === CLOUDFLARE_TOKEN_REF)
        void syncDns(
          { db, now, runner: deps.runner, notifier: deps.notifier },
          { userId: user.id, ip },
        ).catch(() => undefined);
      res.json({ setAt: result.updatedAt });
    } finally {
      inFlight.delete(approval.id);
    }
  });

  return router;
}
