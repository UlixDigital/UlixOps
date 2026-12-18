// Users & roles, My account, settings and alerts through the HTTP routes (real Postgres).
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  asAppRole,
  companyOrg,
  resetData,
  TEST_DATABASE_URL,
  userWithSession,
} from "../../test/db";
import { createApp } from "../app";
import { LoginGuard, MemoryCounter } from "../auth/limits";
import { AuthService } from "../auth/service";
import { createPrisma } from "../db";
import type { SecurityAlertEvent } from "../notify";

const SECRET = "s".repeat(64);
const NOW = new Date(Date.UTC(2026, 9, 29, 12, 0, 0));
const OFFICE_IP = "203.0.113.10";

describe.runIf(TEST_DATABASE_URL)("admin features (Postgres)", () => {
  const ownerUrl = TEST_DATABASE_URL ?? "";
  const db = createPrisma(asAppRole(ownerUrl));
  const now = () => NOW;
  let alerts: SecurityAlertEvent[] = [];
  const notifier = {
    alert: async (event: SecurityAlertEvent) => {
      alerts.push(event);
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
    sessionSecret: SECRET,
    publicUrl: "https://ulixops.example.test",
    // A199: a non-empty ALLOWED_IPS enforces the list for Ulix users on every API call, so these
    // tests run without one (the office IP below is the caller).
    envAllowedIps: [],
    configured: { vault: false, wpengine: true, smtp: false, jira: true },
  });

  const as = (token: string, ip = OFFICE_IP) => ({
    get: (path: string) =>
      request(app).get(path).set("authorization", `Bearer ${token}`).set("x-ulix-client-ip", ip),
    post: (path: string, body: object = {}) =>
      request(app)
        .post(path)
        .set("authorization", `Bearer ${token}`)
        .set("x-ulix-client-ip", ip)
        .send(body),
    patch: (path: string, body: object) =>
      request(app)
        .patch(path)
        .set("authorization", `Bearer ${token}`)
        .set("x-ulix-client-ip", ip)
        .send(body),
    put: (path: string, body: object) =>
      request(app)
        .put(path)
        .set("authorization", `Bearer ${token}`)
        .set("x-ulix-client-ip", ip)
        .send(body),
  });
  const make = (role: "SUPER_ADMIN" | "ADMIN" | "DEVELOPER" | "VIEWER", email?: string) =>
    userWithSession(db, role, { sessionSecret: SECRET, now: NOW, ...(email ? { email } : {}) });
  const lastAudit = (action: string) =>
    db.auditLog.findFirst({ where: { action }, orderBy: { createdAt: "desc" } });

  beforeEach(async () => {
    await resetData(ownerUrl);
    alerts = [];
  });
  afterAll(() => db.$disconnect());

  describe("users", () => {
    it("are managed by Admins only", async () => {
      const dev = await make("DEVELOPER");
      for (const call of [
        as(dev.token).get("/users"),
        as(dev.token).post("/users", { email: "x@example.test", role: "VIEWER" }),
      ]) {
        expect((await call).status).toBe(403);
      }
    });

    it("invites with a one-time setup link, and alerts when someone becomes Admin", async () => {
      const admin = await make("ADMIN");
      const invite = await as(admin.token).post("/users", {
        email: " New.Dev@Example.test ",
        name: "New Dev",
        role: "DEVELOPER",
      });
      expect(invite.status).toBe(201);
      expect(invite.body.user).toMatchObject({
        email: "new.dev@example.test",
        role: "DEVELOPER",
        setupPending: true,
      });
      const link = new URL(invite.body.setupLink as string);
      expect(link.origin + link.pathname).toBe("https://ulixops.example.test/setup");
      const inspect = await request(app)
        .post("/auth/setup/inspect")
        .send({ setupToken: link.searchParams.get("token") });
      expect(inspect.body).toEqual({ email: "new.dev@example.test", company: null });
      expect(await lastAudit("user.invite")).toMatchObject({
        userId: admin.user.id,
        ip: OFFICE_IP,
      });

      expect(
        (await as(admin.token).post("/users", { email: "new.dev@example.test", role: "VIEWER" }))
          .body,
      ).toEqual({
        error: "email_taken",
      });
      expect(
        (await as(admin.token).post("/users", { email: "not-an-email", role: "VIEWER" })).status,
      ).toBe(400);
      expect(alerts).toEqual([]);

      // A regular Admin cannot create another Admin (A229); a Super Admin can.
      expect(
        (await as(admin.token).post("/users", { email: "boss@example.test", role: "ADMIN" })).body,
      ).toEqual({ error: "forbidden" });
      expect(alerts).toEqual([]);
      const root = await make("SUPER_ADMIN", "root@example.test");
      await as(root.token)
        .post("/users", { email: "boss@example.test", role: "ADMIN" })
        .expect(201);
      expect(alerts.map((a) => a.kind)).toEqual(["ADMIN_ROLE_GRANTED"]);
    });

    it("re-sends setup links (old ones stop working), and resets passwords after setup", async () => {
      const admin = await make("ADMIN");
      const invite = await as(admin.token).post("/users", {
        email: "late@example.test",
        role: "VIEWER",
      });
      const oldToken = new URL(invite.body.setupLink as string).searchParams.get("token");
      const resend = await as(admin.token).post(`/users/${invite.body.user.id}/setup-link`);
      expect(resend.status).toBe(200);
      const newToken = new URL(resend.body.setupLink as string).searchParams.get("token");
      expect(
        (await request(app).post("/auth/setup/inspect").send({ setupToken: oldToken })).status,
      ).toBe(410);
      expect(
        (await request(app).post("/auth/setup/inspect").send({ setupToken: newToken })).status,
      ).toBe(200);

      // Already set up (with 2FA): the link resets the password, ends sessions, keeps 2FA.
      const viewer = await make("VIEWER");
      const reset = await as(admin.token).post(`/users/${viewer.user.id}/setup-link`);
      expect(await lastAudit("user.password_reset_link")).toMatchObject({ userId: admin.user.id });
      const token = new URL(reset.body.setupLink as string).searchParams.get("token");
      const used = await request(app)
        .post("/auth/setup/password")
        .send({
          setupToken: token,
          password: "a brand new passphrase",
          context: { ip: "203.0.113.5", userAgent: "t", deviceId: "d".repeat(43) },
        });
      expect(used.body.next).toBe("totp");
      expect((await as(viewer.token).get("/me")).status).toBe(401);
      expect((await as(admin.token).post(`/users/${admin.user.id}/setup-link`)).body).toEqual({
        error: "cannot_change_self",
      });
    });

    it("keeps one Admin from taking over another Admin's account (A229)", async () => {
      const admin = await make("ADMIN", "admin@example.test");
      const peer = await make("ADMIN", "peer@example.test");
      const root = await make("SUPER_ADMIN", "root@example.test");
      for (const path of ["reset-2fa", "setup-link"])
        expect((await as(admin.token).post(`/users/${peer.user.id}/${path}`)).body).toEqual({
          error: "forbidden",
        });
      // The peer is untouched, and a Super Admin can still help a locked-out Admin.
      expect(
        (await db.user.findUniqueOrThrow({ where: { id: peer.user.id } })).twoFactorEnabled,
      ).toBe(true);
      await as(root.token).post(`/users/${peer.user.id}/setup-link`).expect(200);
      await as(root.token).post(`/users/${peer.user.id}/reset-2fa`).expect(200);
    });

    it("changes roles, records what changed, and stops Admins changing themselves", async () => {
      const admin = await make("ADMIN");
      const viewer = await make("VIEWER");
      const res = await as(admin.token).patch(`/users/${viewer.user.id}`, {
        role: "DEVELOPER",
        name: "Vera",
      });
      expect(res.body.user).toMatchObject({ role: "DEVELOPER", name: "Vera" });
      expect((await lastAudit("user.update"))?.meta).toMatchObject({
        subjectId: viewer.user.id,
        changes: { role: ["VIEWER", "DEVELOPER"], name: [null, "Vera"] },
      });

      // Promoting someone to Admin is for Super Admins and Owners (A229).
      expect(
        (await as(admin.token).patch(`/users/${viewer.user.id}`, { role: "ADMIN" })).body,
      ).toEqual({ error: "forbidden" });
      const root = await make("SUPER_ADMIN", "root@example.test");
      await as(root.token).patch(`/users/${viewer.user.id}`, { role: "ADMIN" }).expect(200);
      expect(alerts.map((a) => a.kind)).toEqual(["ADMIN_ROLE_GRANTED"]);

      for (const body of [{ role: "VIEWER" }, { active: false }]) {
        expect((await as(admin.token).patch(`/users/${admin.user.id}`, body)).body).toEqual({
          error: "cannot_change_self",
        });
      }
      expect((await as(admin.token).patch(`/users/${admin.user.id}`, { name: "Me" })).status).toBe(
        200,
      );
      expect((await as(admin.token).patch(`/users/${viewer.user.id}`, {})).status).toBe(400);
      expect((await as(admin.token).patch("/users/nope", { role: "VIEWER" })).status).toBe(404);
    });

    it("lets a Super Admin promote an Admin with 2FA, and refuses Admins / non-Admins (A172)", async () => {
      const boss = await make("SUPER_ADMIN", "boss@example.test");
      const admin = await make("ADMIN", "admin@example.test");
      const peer = await make("ADMIN", "peer@example.test");
      const viewer = await make("VIEWER", "viewer@example.test");

      expect(
        (await as(admin.token).patch(`/users/${peer.user.id}`, { role: "SUPER_ADMIN" })).body,
      ).toEqual({ error: "forbidden" });

      expect(
        (await as(boss.token).patch(`/users/${viewer.user.id}`, { role: "SUPER_ADMIN" })).body,
      ).toEqual({ error: "needs_admin_2fa" });

      await db.user.update({ where: { id: peer.user.id }, data: { twoFactorEnabled: false } });
      expect(
        (await as(boss.token).patch(`/users/${peer.user.id}`, { role: "SUPER_ADMIN" })).body,
      ).toEqual({ error: "needs_admin_2fa" });
      await db.user.update({ where: { id: peer.user.id }, data: { twoFactorEnabled: true } });

      const promoted = await as(boss.token)
        .patch(`/users/${admin.user.id}`, { role: "SUPER_ADMIN" })
        .expect(200);
      expect(promoted.body.user.role).toBe("SUPER_ADMIN");
      expect((await lastAudit("user.super_admin.grant"))?.meta).toMatchObject({
        subjectId: admin.user.id,
        via: "ui",
        to: "SUPER_ADMIN",
      });

      const demoted = await as(boss.token)
        .patch(`/users/${admin.user.id}`, { role: "ADMIN" })
        .expect(200);
      expect(demoted.body.user.role).toBe("ADMIN");
      expect((await lastAudit("user.super_admin.revoke"))?.meta).toMatchObject({
        subjectId: admin.user.id,
        via: "ui",
        from: "SUPER_ADMIN",
      });
    });

    it("lets a Super Admin block single permissions for an Admin, and the block bites at once", async () => {
      const boss = await make("SUPER_ADMIN", "boss@example.test");
      const admin = await make("ADMIN", "admin@example.test");
      const peer = await make("ADMIN", "peer@example.test");
      const viewer = await make("VIEWER", "viewer@example.test");

      // Before: the Admin may use user management.
      await as(admin.token).get("/users").expect(200);

      // Only a Super Admin / Owner controls access: an Admin can't, even for a peer.
      await as(admin.token)
        .put(`/users/${peer.user.id}/access`, { blocked: ["dns.manage"] })
        .expect(403);

      // Block: it takes effect on the very next request, and the refusal is audited.
      const set = await as(boss.token)
        .put(`/users/${admin.user.id}/access`, { blocked: ["users.manage", "dns.manage"] })
        .expect(200);
      expect(set.body.blocked).toEqual(["dns.manage", "users.manage"]);
      expect((await as(admin.token).get("/users")).status).toBe(403);
      // Two refusals in the log: the earlier try to control access, and this blocked call.
      expect(
        await db.auditLog.count({ where: { action: "rbac.denied", userId: admin.user.id } }),
      ).toBe(2);
      expect((await lastAudit("user.access.change"))?.meta).toMatchObject({
        subjectId: admin.user.id,
        blockedBefore: [],
        blockedAfter: ["dns.manage", "users.manage"],
      });
      // The list shows what is blocked.
      const detail = await as(boss.token).get(`/users/${admin.user.id}`).expect(200);
      expect(detail.body.user.blockedPermissions).toEqual(["dns.manage", "users.manage"]);

      // Refused: yourself, the basics, a permission the role never had, roles that can't be limited.
      await as(boss.token).put(`/users/${boss.user.id}/access`, { blocked: [] }).expect(409);
      await as(boss.token)
        .put(`/users/${peer.user.id}/access`, { blocked: ["sites.view"] })
        .expect(400);
      await as(boss.token)
        .put(`/users/${peer.user.id}/access`, { blocked: ["platform.manage"] })
        .expect(400);
      await as(boss.token)
        .put(`/users/${viewer.user.id}/access`, { blocked: ["plugins.view"] })
        .expect(400);
      await as(boss.token)
        .put(`/users/${peer.user.id}/access`, { blocked: ["dns.manage", "dns.manage"] })
        .expect(400);

      // Allow again: an empty list restores the role's defaults.
      await as(boss.token).put(`/users/${admin.user.id}/access`, { blocked: [] }).expect(200);
      await as(admin.token).get("/users").expect(200);
    });

    it("stores a profile picture safely, serves it to the same company only, and lets it go", async () => {
      const me = await make("ADMIN", "me@example.test");
      const peer = await make("DEVELOPER", "peer@example.test");
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
      const put = (token: string, body: Buffer, type: string) =>
        request(app)
          .put("/account/avatar")
          .set("authorization", `Bearer ${token}`)
          .set("x-ulix-client-ip", OFFICE_IP)
          .set("content-type", type)
          .send(body);

      // Nothing yet.
      await as(me.token).get(`/account/avatar/${me.user.id}`).expect(404);

      // A real PNG is accepted and the version goes up.
      const set = await put(me.token, png, "image/png").expect(200);
      expect(set.body).toEqual({ ok: true, avatarVersion: 1 });
      expect((await lastAudit("account.avatar.set"))?.meta).toMatchObject({ type: "image/png" });

      // A colleague in the same company can see it, with headers that stop it being run as script.
      const got = await as(peer.token).get(`/account/avatar/${me.user.id}`).expect(200);
      expect(got.headers["content-type"]).toBe("image/png");
      expect(got.headers["x-content-type-options"]).toBe("nosniff");
      expect(got.headers["content-security-policy"]).toContain("sandbox");
      expect(Buffer.from(got.body)).toEqual(png);

      // The summary shows the new version.
      const detail = await as(me.token).get("/account").expect(200);
      expect(detail.body.user.avatarVersion).toBe(1);

      // Refused: SVG (even when labelled as an image), a lie about the type, empty, too big.
      const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>");
      await put(me.token, svg, "image/png").expect(400);
      await put(me.token, png, "image/jpeg").expect(400);
      await put(me.token, Buffer.alloc(0), "image/png").expect(400);
      await put(me.token, Buffer.concat([png, Buffer.alloc(300 * 1024)]), "image/png").expect(413);
      await request(app)
        .put("/account/avatar")
        .set("authorization", `Bearer ${me.token}`)
        .set("x-ulix-client-ip", OFFICE_IP)
        .set("content-type", "image/svg+xml")
        .send(svg)
        .expect(400);

      // Remove it.
      const gone = await request(app)
        .delete("/account/avatar")
        .set("authorization", `Bearer ${me.token}`)
        .set("x-ulix-client-ip", OFFICE_IP)
        .expect(200);
      expect(gone.body.avatarVersion).toBe(2);
      await as(peer.token).get(`/account/avatar/${me.user.id}`).expect(404);
    });

    it("deactivating someone ends their sessions at once", async () => {
      const admin = await make("ADMIN");
      const dev = await make("DEVELOPER");
      expect((await as(dev.token).get("/me")).status).toBe(200);
      await as(admin.token).patch(`/users/${dev.user.id}`, { active: false });
      expect((await as(dev.token).get("/me")).body).toEqual({ error: "session_invalid" });
      const list = await as(admin.token).get("/users");
      expect(list.body.users.find((u: { id: string }) => u.id === dev.user.id)).toMatchObject({
        active: false,
        activeSessions: 0,
      });
    });

    it("resets 2FA: sessions end, the next sign-in sets 2FA up again, Admins are alerted", async () => {
      const admin = await make("ADMIN");
      const dev = await make("DEVELOPER");
      expect((await as(admin.token).post(`/users/${dev.user.id}/reset-2fa`)).body).toEqual({
        ok: true,
      });
      expect(await db.user.findUniqueOrThrow({ where: { id: dev.user.id } })).toMatchObject({
        twoFactorEnabled: false,
        totpSecretEnc: null,
      });
      expect((await as(dev.token).get("/me")).status).toBe(401);
      expect(alerts).toMatchObject([{ kind: "TWO_FACTOR_RESET", userId: dev.user.id }]);
      expect((await as(admin.token).post(`/users/${admin.user.id}/reset-2fa`)).body).toEqual({
        error: "cannot_change_self",
      });
    });

    it("lists and ends someone's sessions", async () => {
      const admin = await make("ADMIN");
      const dev = await make("DEVELOPER");
      const detail = await as(admin.token).get(`/users/${dev.user.id}`);
      expect(detail.body.sessions).toHaveLength(1);
      const sessionId = detail.body.sessions[0].id as string;
      expect(
        (await as(admin.token).post(`/users/${dev.user.id}/sessions/${sessionId}/revoke`)).body,
      ).toEqual({ ok: true });
      expect(
        (await as(admin.token).post(`/users/${dev.user.id}/sessions/${sessionId}/revoke`)).status,
      ).toBe(404);
      expect((await as(dev.token).get("/me")).status).toBe(401);
    });
  });

  describe("my account", () => {
    it("shows the user's own sessions and lets them end the others", async () => {
      const me = await make("VIEWER");
      const other = await db.session.findFirstOrThrow({ where: { userId: me.user.id } });
      const second = await userWithSession(db, "VIEWER", {
        sessionSecret: SECRET,
        now: NOW,
        email: "second@example.test",
      });
      // A second session for the same user:
      await db.session.update({
        where: {
          id: (await db.session.findFirstOrThrow({ where: { userId: second.user.id } })).id,
        },
        data: { userId: me.user.id },
      });

      const account = await as(me.token).get("/account");
      expect(account.body.user).toMatchObject({ email: "viewer@example.test", role: "VIEWER" });
      expect(account.body.sessions).toHaveLength(2);
      expect(account.body.sessions.find((s: { current: boolean }) => s.current).id).toBe(other.id);

      expect((await as(me.token).post("/account/sessions/revoke-others")).body).toEqual({
        ok: true,
      });
      expect((await as(me.token).get("/account")).body.sessions).toHaveLength(1);
      expect((await as(second.token).get("/me")).status).toBe(401);

      expect((await as(me.token).patch("/account", { name: "Viv" })).status).toBe(200);
      expect((await db.user.findUniqueOrThrow({ where: { id: me.user.id } })).name).toBe("Viv");
    });

    it("cannot end other people's sessions", async () => {
      const me = await make("VIEWER");
      const them = await make("DEVELOPER");
      const theirs = await db.session.findFirstOrThrow({ where: { userId: them.user.id } });
      expect((await as(me.token).post(`/account/sessions/${theirs.id}/revoke`)).status).toBe(404);
      expect((await as(them.token).get("/me")).status).toBe(200);
    });
  });

  describe("settings and the IP allowlist", () => {
    it("are Admin-only", async () => {
      const dev = await make("DEVELOPER");
      expect((await as(dev.token).get("/settings")).status).toBe(403);
      expect(
        (await as(dev.token).put("/settings/ip-allowlist", { enabled: false, entries: [] })).status,
      ).toBe(403);
    });

    it("show the policy, integration status (names only) and the caller's IP", async () => {
      const admin = await make("ADMIN");
      const res = await as(admin.token).get("/settings");
      expect(res.body).toMatchObject({
        currentIp: OFFICE_IP,
        envAllowedIps: [],
        ipAllowlist: { enabled: false, entries: [] },
        policy: { idleMinutes: 30, absoluteHours: 12, lockAfterFailures: 5, lockMinutes: 15 },
      });
      const status = Object.fromEntries(
        res.body.integrations.map((i: { key: string; status: string }) => [i.key, i.status]),
      );
      expect(status).toEqual({
        vault: "not_configured",
        wpengine: "configured",
        smtp: "not_configured",
        jira: "configured",
        wordfence: "not_configured",
        drive: "not_configured",
        cloudflare: "not_configured",
      });
    });

    it("validates entries and refuses a list that would lock the Admin out", async () => {
      const admin = await make("ADMIN");
      const put = (body: object, ip = OFFICE_IP) =>
        as(admin.token, ip).put("/settings/ip-allowlist", body);
      expect((await put({ enabled: true, entries: [{ cidr: "office", label: "" }] })).body).toEqual(
        { error: "invalid_entries" },
      );
      expect(
        (await put({ enabled: true, entries: [{ cidr: "198.51.100.0/24", label: "VPN" }] })).body,
      ).toEqual({
        error: "would_lock_you_out",
      });

      const saved = await put({
        enabled: true,
        entries: [
          { cidr: "203.0.113.10/32", label: "Office" },
          { cidr: "2001:db8::/32", label: "" },
        ],
      });
      expect(saved.body).toEqual({
        enabled: true,
        entries: [
          { cidr: "203.0.113.10", label: "Office" },
          { cidr: "2001:db8::/32", label: "" },
        ],
      });
      const saves = await db.auditLog.findMany({ where: { action: "settings.ip_allowlist" } });
      expect(saves.map((row) => row.meta)).toEqual([
        expect.objectContaining({
          before: { enabled: false, entries: [] },
          after: {
            enabled: true,
            entries: [
              { cidr: "203.0.113.10", label: "Office" },
              { cidr: "2001:db8::/32", label: "" },
            ],
          },
        }),
      ]);
      // A199: the list now guards Ulix Digital's users after sign-in, not every visitor.
      const outside = (token: string) =>
        request(app)
          .get("/me")
          .set("authorization", `Bearer ${token}`)
          .set("x-ulix-client-ip", "192.0.2.77");
      expect((await outside(admin.token)).status).toBe(403);
      expect((await outside(admin.token)).body).toEqual({ error: "ip_not_allowed" });
      expect((await as(admin.token).get("/me")).status).toBe(200);
      const company = await companyOrg(db, "acme");
      const acme = await userWithSession(db, "ADMIN", {
        sessionSecret: SECRET,
        now: NOW,
        email: "admin@acme.example",
        orgId: company.id,
      });
      expect((await outside(acme.token)).status).toBe(200);
    });
  });

  describe("alerts and CSV export", () => {
    it("lists recent security alerts for Admins only", async () => {
      const admin = await make("ADMIN");
      const viewer = await make("VIEWER");
      await as(admin.token).post(`/users/${viewer.user.id}/reset-2fa`);
      const res = await as(admin.token).get("/alerts?limit=5");
      expect(res.body.alerts).toMatchObject([
        { kind: "TWO_FACTOR_RESET", user: { email: "viewer@example.test" } },
      ]);
      const dev = await make("DEVELOPER");
      expect((await as(dev.token).get("/alerts")).status).toBe(403);
    });

    it("exports the audit log as CSV, neutralising spreadsheet formulas, and audits the export", async () => {
      const admin = await make("ADMIN");
      await db.auditLog.createMany({
        data: [
          {
            action: '=HYPERLINK("evil")',
            result: "success",
            siteIds: [],
            createdAt: new Date("2026-10-29T10:00:00Z"),
          },
          {
            action: "auth.login",
            result: "success",
            siteIds: ["a", "b"],
            ip: "203.0.113.1",
            userId: admin.user.id,
            createdAt: new Date("2026-10-29T11:00:00Z"),
            meta: { note: 'x, "y"' },
          },
        ],
      });
      const res = await as(admin.token).get("/audit/export?from=2026-10-29");
      expect(res.headers["content-type"]).toContain("text/csv");
      expect(res.headers["content-disposition"]).toContain("ulixops-audit-log.csv");
      const lines = res.text.trim().split("\r\n");
      expect(lines[0]).toBe("time_utc,user,action,result,ip,sites,details");
      expect(lines[1]).toBe(
        '2026-10-29T11:00:00.000Z,admin@example.test,auth.login,success,203.0.113.1,a b,"{""note"":""x, \\""y\\""""}"',
      );
      expect(lines[2]).toBe(`2026-10-29T10:00:00.000Z,system,"'=HYPERLINK(""evil"")",success,,,`);
      expect((await lastAudit("audit.export"))?.meta).toMatchObject({
        rows: 2,
        filters: { from: "2026-10-29" },
      });
    });
  });
});
