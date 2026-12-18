// Company isolation (A199): a user of one company can never see or act on another company's
// sites, records, approvals, users, plugins or audit rows. Out-of-scope ids answer exactly like
// ids that do not exist (404), so they do not even reveal that the record exists.
import type { RunnerJob } from "@ulixops/shared";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  asAppRole,
  companyOrg,
  PLATFORM_ORG_ID,
  resetData,
  TEST_DATABASE_URL,
  userWithSession,
} from "../../test/db";
import { createApp, SIGNED_IN_PATHS } from "../app";
import { LoginGuard, MemoryCounter } from "../auth/limits";
import { AuthService } from "../auth/service";
import { createPrisma } from "../db";
import type { NotifyInput } from "../notifications/dispatch";
import type { RunnerClient } from "../runner/client";

const SECRET = "s".repeat(64);
const NOW = new Date(Date.UTC(2026, 11, 10, 12, 0, 0));
const KEY = `SHA256:${"A".repeat(43)}`;

/** Every signed-in API area. A new one must be added here and covered below. */
const COVERED_AREAS = [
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

describe.runIf(TEST_DATABASE_URL)("company isolation (Postgres, A199)", () => {
  const ownerUrl = TEST_DATABASE_URL ?? "";
  const db = createPrisma(asAppRole(ownerUrl));
  const now = () => NOW;
  let notices: NotifyInput[] = [];
  const notifier = {
    alert: async () => undefined,
    notify: async (input: NotifyInput) => {
      notices.push(input);
    },
  };
  let jobs: RunnerJob[] = [];
  const runner: RunnerClient = {
    run: async (job) => {
      jobs.push(job);
      return job.type === "credentials.list" ? { credentials: [] } : {};
    },
  };
  const auth = new AuthService({
    db,
    guard: new LoginGuard(new MemoryCounter(now), SECRET),
    notifier,
    now,
    sessionSecret: SECRET,
    totpKey: "ab".repeat(32),
    issuer: "UlixOps",
    webauthn: { rpID: "localhost", rpName: "UlixOps", origin: "http://localhost:3000" },
    dummyPasswordHash: "unused",
  });
  const app = createApp({
    auth,
    db,
    now,
    notifier,
    runner,
    sessionSecret: SECRET,
    publicUrl: "https://ulixops.example.test",
    envAllowedIps: [],
  });

  const as = (token: string) => {
    const set = (r: request.Test) =>
      r.set("authorization", `Bearer ${token}`).set("x-ulix-client-ip", "203.0.113.10");
    return {
      get: (path: string) => set(request(app).get(path)),
      post: (path: string, body: object = {}) => set(request(app).post(path)).send(body),
      patch: (path: string, body: object) => set(request(app).patch(path)).send(body),
      put: (path: string, body: object) => set(request(app).put(path)).send(body),
      delete: (path: string) => set(request(app).delete(path)),
    };
  };

  /** A site with a pinned production environment, created as this company's Admin. */
  async function siteFor(token: string, name: string) {
    const res = await as(token)
      .post("/sites", {
        name,
        host: "WPENGINE",
        tags: ["shared-tag"],
        production: {
          url: "https://shop.example.com",
          sshHost: "shop.ssh.example.com",
          sshPort: 22,
          sshUser: "shop",
          wpPath: "/sites/shop",
          credentialRef: "SHOP_SSH_KEY",
        },
        staging: null,
      })
      .expect(201);
    const id = res.body.id as string;
    const env = await db.siteEnvironment.update({
      where: { siteId_kind: { siteId: id, kind: "PRODUCTION" } },
      data: { hostKey: KEY },
    });
    return { id, env };
  }

  beforeEach(async () => {
    await resetData(ownerUrl);
    jobs = [];
    notices = [];
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  async function twoCompanies() {
    const company = await companyOrg(db, "acme");
    const ulix = await userWithSession(db, "SUPER_ADMIN", {
      sessionSecret: SECRET,
      now: NOW,
      email: "boss@ulix.example",
    });
    const acme = await userWithSession(db, "ADMIN", {
      sessionSecret: SECRET,
      now: NOW,
      email: "admin@acme.example",
      orgId: company.id,
    });
    // Both companies manage a site with the very same production URL: allowed (per-company unique).
    const ulixSite = await siteFor(ulix.token, "Ulix shop");
    const acmeSite = await siteFor(acme.token, "Acme shop");
    return { company, ulix, acme, ulixSite, acmeSite };
  }

  it("covers every signed-in API area", () => {
    // Keeps this suite honest: a new router must be listed (and tested) here.
    expect([...SIGNED_IN_PATHS].sort()).toEqual([...COVERED_AREAS].sort());
  });

  it("stores the company on every new site and environment", async () => {
    const { company, ulixSite, acmeSite } = await twoCompanies();
    const acme = await db.site.findUniqueOrThrow({ where: { id: acmeSite.id } });
    const ulix = await db.site.findUniqueOrThrow({ where: { id: ulixSite.id } });
    expect(acme.orgId).toBe(company.id);
    expect(acmeSite.env.orgId).toBe(company.id);
    expect(ulix.orgId).toBe(PLATFORM_ORG_ID);
    expect(ulixSite.env.orgId).toBe(PLATFORM_ORG_ID);
  });

  it("keeps a company's sites off private and internal networks, but not Ulix's own (A226)", async () => {
    const { ulix, acme } = await twoCompanies();
    const body = (url: string, sshHost: string) => ({
      name: "Probe",
      host: "WPENGINE",
      tags: [],
      production: {
        url,
        sshHost,
        sshPort: 22,
        sshUser: "probe",
        wpPath: "/sites/probe",
        credentialRef: "PROBE_SSH_KEY",
      },
      staging: null,
    });
    for (const [url, host] of [
      ["http://169.254.169.254/", "probe.example.com"],
      ["https://probe.example.com", "redis"],
      ["https://probe.example.com", "10.0.0.8"],
      ["https://probe.example.com", "db.internal"],
    ] as const) {
      const res = await as(acme.token).post("/sites", body(url, host)).expect(400);
      expect(res.body).toEqual({ error: "host_not_allowed" });
    }
    // Ulix Digital's own sites may point at local test hosts.
    await as(ulix.token).post("/sites", body("http://localhost:8080", "127.0.0.1")).expect(201);
  });

  it("lists only the caller's own sites, users and audit rows", async () => {
    const { ulix, acme, ulixSite, acmeSite } = await twoCompanies();

    const acmeSites = await as(acme.token).get("/sites").expect(200);
    const ids = (acmeSites.body.sites as { id: string }[]).map((s) => s.id);
    expect(ids).toEqual([acmeSite.id]);
    const ulixSites = await as(ulix.token).get("/sites").expect(200);
    expect((ulixSites.body.sites as { id: string }[]).map((s) => s.id)).toEqual([ulixSite.id]);

    const users = await as(acme.token).get("/users").expect(200);
    const emails = JSON.stringify(users.body);
    expect(emails).toContain("admin@acme.example");
    expect(emails).not.toContain("boss@ulix.example");

    const audit = await as(acme.token).get("/audit").expect(200);
    expect(JSON.stringify(audit.body)).not.toContain(ulixSite.id);
    expect(JSON.stringify(audit.body)).toContain(acmeSite.id);
  });

  it("answers 404 for every per-site route on another company's site", async () => {
    const { acme, ulixSite } = await twoCompanies();
    const s = ulixSite.id;
    const e = `/sites/${s}/environments/production`;
    const probes: [keyof ReturnType<typeof as>, string, object?][] = [
      ["get", `/sites/${s}`],
      ["patch", `/sites/${s}`, { name: "Taken over" }],
      ["post", `/sites/${s}/archive`],
      ["post", `/sites/${s}/restore`],
      ["post", `${e}/test`],
      ["post", `${e}/host-key/reset`],
      ["get", `/sites/${s}/inventory`],
      ["post", `/sites/${s}/inventory`],
      ["get", `/sites/${s}/jobs`],
      ["get", `/sites/${s}/health`],
      ["get", `/sites/${s}/snapshots`],
      ["get", `/sites/${s}/vulnerabilities`],
      ["get", `/sites/${s}/auto-updates`],
      ["get", `/sites/${s}/expiry`],
      ["get", `/sites/${s}/uptime`],
      ["get", `/sites/${s}/php-errors`],
      ["post", `${e}/malware-scan`],
      ["post", `${e}/integrity-check`],
      ["post", `${e}/full-backup`],
      ["post", `${e}/php-errors`],
      ["post", `${e}/visual-check`],
      ["get", `/sites/${s}/files?kind=production&path=/`],
      ["post", "/reports/generate", { siteId: s, month: "2026-11" }],
    ];
    for (const [method, path, body] of probes) {
      const call = as(acme.token);
      const res =
        method === "get" || method === "delete"
          ? await call[method](path)
          : await call[method](path, body ?? {});
      expect({ path, method, status: res.status }).toEqual({ path, method, status: 404 });
    }
    // Nothing was sent to the runner for the other company's site.
    expect(jobs).toEqual([]);
    // And nothing changed.
    const site = await db.site.findUniqueOrThrow({ where: { id: s } });
    expect(site.name).toBe("Ulix shop");
    expect(site.archived).toBe(false);
  });

  it("never runs another company's records: scans, checks, users, approvals", async () => {
    const { ulix, acme, ulixSite } = await twoCompanies();
    const scan = await db.malwareScan.create({
      data: { environmentId: ulixSite.env.id, status: "QUEUED", startedAt: NOW },
    });
    const check = await db.integrityCheck.create({
      data: { environmentId: ulixSite.env.id, status: "CLEAN", startedAt: NOW },
    });
    const approval = await db.approvalRequest.create({
      data: {
        orgId: PLATFORM_ORG_ID,
        action: "site.archive",
        payload: { siteId: ulixSite.id },
        requestedById: ulix.user.id,
      },
    });

    const call = as(acme.token);
    await call.get(`/malware-scans/${scan.id}`).expect(404);
    await call.post(`/malware-scans/${scan.id}/cancel`).expect(404);
    await call.get(`/integrity-checks/${check.id}`).expect(404);
    await call.get(`/users/${ulix.user.id}`).expect(404);
    await call.patch(`/users/${ulix.user.id}`, { active: false }).expect(404);
    await call.post(`/users/${ulix.user.id}/setup-link`).expect(404);
    await call.post(`/approvals/${approval.id}/approve`).expect(404);
    await call.post(`/approvals/${approval.id}/reject`, { comment: "no" }).expect(404);

    const pending = await call.get("/approvals").expect(200);
    expect(JSON.stringify(pending.body)).not.toContain(approval.id);

    expect((await db.malwareScan.findUniqueOrThrow({ where: { id: scan.id } })).status).toBe(
      "QUEUED",
    );
    expect(
      (await db.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } })).status,
    ).toBe("PENDING");
    expect((await db.user.findUniqueOrThrow({ where: { id: ulix.user.id } })).active).toBe(true);
  });

  it("keeps Ulix-only features (DNS, settings, full backups, integration keys) away from companies", async () => {
    const { ulix, acme } = await twoCompanies();
    for (const path of [
      "/dns",
      "/settings/ip-allowlist",
      "/full-backups",
      "/credentials/api-keys/WORDFENCE_API_KEY",
    ]) {
      const res = await as(acme.token).get(path);
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
    // Ulix still has them.
    expect((await as(ulix.token).get("/dns")).status).not.toBe(404);
  });

  it("lets a company Owner self-approve within the company, and no Admin change the Owner", async () => {
    const { company, ulix, acme, acmeSite, ulixSite } = await twoCompanies();
    const owner = await userWithSession(db, "OWNER", {
      sessionSecret: SECRET,
      now: NOW,
      email: "owner@acme.example",
      orgId: company.id,
    });
    // The Owner's risky action applies at once (still an audited ApprovalRequest)...
    expect(
      (await as(owner.token).post(`/sites/${acmeSite.id}/archive`).expect(200)).body,
    ).toMatchObject({ selfApproved: true });
    expect((await db.site.findUniqueOrThrow({ where: { id: acmeSite.id } })).archived).toBe(true);
    const selfAudit = await db.auditLog.findFirstOrThrow({
      where: { action: "approval.self_approve" },
    });
    expect(selfAudit.orgId).toBe(company.id);
    // ...while the company's other Admins are told, in their own inbox only.
    expect(notices).toMatchObject([
      {
        kind: "approval.self_approved",
        title: "Company Owner self-approved a risky action",
        recipientUserIds: [acme.user.id],
        orgId: company.id,
      },
    ]);

    // The Owner can't reach Ulix's site or approvals.
    await as(owner.token).post(`/sites/${ulixSite.id}/archive`).expect(404);
    const ulixRequest = await db.approvalRequest.create({
      data: {
        orgId: PLATFORM_ORG_ID,
        action: "site.archive",
        payload: { siteId: ulixSite.id },
        requestedById: ulix.user.id,
      },
    });
    await as(owner.token).post(`/approvals/${ulixRequest.id}/approve`).expect(404);

    // A company Admin can't demote, deactivate or reset the Owner.
    await as(acme.token).patch(`/users/${owner.user.id}`, { role: "VIEWER" }).expect(403);
    await as(acme.token).patch(`/users/${owner.user.id}`, { active: false }).expect(403);
    await as(acme.token).post(`/users/${owner.user.id}/reset-2fa`).expect(403);
    // ...nor make anyone an Owner.
    await as(acme.token).post("/users", { email: "x@acme.example", role: "OWNER" }).expect(400);
  });

  it("keeps each company's settings its own", async () => {
    const { ulix, acme } = await twoCompanies();
    await as(acme.token).put("/settings/snapshot-retention", { days: 21 }).expect(200);
    const acmeView = (await as(acme.token).get("/settings").expect(200)).body;
    const ulixView = (await as(ulix.token).get("/settings").expect(200)).body;
    expect(acmeView.snapshotRetentionDays).toBe(21);
    expect(ulixView.snapshotRetentionDays).toBe(7);
    // Ulix's hub-wide parts stay hidden and unchangeable for a company.
    expect(acmeView).toMatchObject({ platform: false, envAllowedIps: [] });
    expect(acmeView.ipAllowlist).toEqual({ enabled: false, entries: [] });
    expect(acmeView.integrations.map((i: { key: string }) => i.key)).toEqual(["smtp"]);
    expect(ulixView.platform).toBe(true);
    await as(acme.token)
      .put("/settings/ip-allowlist", {
        enabled: true,
        entries: [{ cidr: "198.51.100.0/24", label: "" }],
      })
      .expect(404);

    // Notification choices are per company too.
    const prefs = (await as(acme.token).get("/notifications/prefs").expect(200)).body;
    expect(prefs.configured.jira).toBe(false);
    await as(acme.token)
      .put("/notifications/prefs", {
        ...prefs.prefs,
        email: { ...prefs.prefs.email, enabled: false },
      })
      .expect(200);
    expect((await as(acme.token).get("/notifications/prefs")).body.prefs.email.enabled).toBe(false);
    expect((await as(ulix.token).get("/notifications/prefs")).body.prefs.email.enabled).toBe(
      prefs.prefs.email.enabled,
    );
    expect(await db.orgSetting.count()).toBeGreaterThanOrEqual(2);
  });

  it("invites users into the inviter's own company only", async () => {
    const { company, acme } = await twoCompanies();
    await as(acme.token)
      .post("/users", { email: "dev@acme.example", role: "DEVELOPER" })
      .expect(201);
    const created = await db.user.findUniqueOrThrow({ where: { email: "dev@acme.example" } });
    expect(created.orgId).toBe(company.id);
  });

  it("lets a company connect its own Drive, scoped to itself, and keeps it away from Ulix (A226)", async () => {
    const { company, ulix, acme } = await twoCompanies();
    // Ulix connects from the Backups pages, so this area is not found for it.
    await as(ulix.token).get("/company-drive").expect(404);
    await as(ulix.token).post("/company-drive/authorize").expect(404);

    const view = await as(acme.token).get("/company-drive").expect(200);
    expect(view.body).toMatchObject({ connected: false, connectedAt: null });
    expect(view.body.redirectUri).toMatch(/\/oauth\/google\/callback$/);
    await as(acme.token).post("/company-drive/authorize"); // the stub runner gives no URL: 409
    await as(acme.token).post("/company-drive/authorize/finish", { state: "bad" }).expect(400);

    const drive = jobs.filter((j) => j.type.startsWith("drive."));
    expect(drive.map((j) => j.type)).toEqual(["drive.status", "drive.auth.start"]);
    for (const j of drive) expect("vaultScope" in j && j.vaultScope).toBe(company.id);
  });

  it("keeps wp-config.php and other secret files for people who manage secrets (A229)", async () => {
    const { ulix, ulixSite } = await twoCompanies();
    const dev = await userWithSession(db, "DEVELOPER", {
      sessionSecret: SECRET,
      now: NOW,
      email: "dev@ulix.example",
    });
    const read = (token: string, file: string) =>
      as(token).get(`/sites/${ulixSite.id}/environments/production/files/content?path=${file}`);
    for (const file of ["wp-config.php", "wp-content/.env", "keys/server.pem"])
      expect((await read(dev.token, file)).body).toEqual({ error: "forbidden" });
    // An ordinary file is not held back, and a person who manages secrets is not refused.
    expect((await read(dev.token, "wp-content/themes/x/style.css")).status).not.toBe(403);
    expect((await read(ulix.token, "wp-config.php")).status).not.toBe(403);
    const writes = (
      await as(ulix.token).put(`/sites/${ulixSite.id}/environments/production/files/content`, {
        path: "wp-config.php",
        content: "x",
        encoding: "utf8",
      })
    ).status;
    expect(writes).not.toBe(403);
    expect(
      (
        await as(dev.token).put(`/sites/${ulixSite.id}/environments/production/files/content`, {
          path: ".env",
          content: "x",
          encoding: "utf8",
        })
      ).status,
    ).toBe(403); // Developers cannot write files at all
  });

  it("scopes SSH jobs and vault calls to the company's own secrets", async () => {
    const { company, ulix, acme, ulixSite, acmeSite } = await twoCompanies();
    await as(acme.token).post(`/sites/${acmeSite.id}/environments/production/test`);
    await as(ulix.token).post(`/sites/${ulixSite.id}/environments/production/test`);
    await as(acme.token).get("/credentials").expect(200);
    const scopes = jobs.map((j) =>
      "target" in j ? j.target.vaultScope : "vaultScope" in j ? j.vaultScope : "none",
    );
    expect(scopes).toEqual([company.id, "platform", company.id]);
  });
});
