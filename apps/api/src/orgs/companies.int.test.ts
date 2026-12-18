// Companies console, company registration, the hard site limit and suspension (A199/A202).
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
import { createApp } from "../app";
import { LoginGuard, MemoryCounter } from "../auth/limits";
import { AuthService, issueSetupToken } from "../auth/service";
import { createPrisma } from "../db";

const SECRET = "s".repeat(64);
const NOW = new Date(Date.UTC(2026, 11, 10, 12, 0, 0));
const CONTEXT = { ip: "203.0.113.10", userAgent: "vitest", deviceId: "d".repeat(43) };

describe.runIf(TEST_DATABASE_URL)("companies console and registration (Postgres, A202)", () => {
  const ownerUrl = TEST_DATABASE_URL ?? "";
  const db = createPrisma(asAppRole(ownerUrl));
  const now = () => NOW;
  const notifier = { alert: async () => undefined };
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
    runner: { run: async () => ({}) },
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
      put: (path: string, body: object) => set(request(app).put(path)).send(body),
    };
  };
  const site = (n: number) => ({
    name: `Site ${n}`,
    host: "WPENGINE",
    tags: [],
    production: {
      url: `https://site${n}.example.com`,
      sshHost: `site${n}.ssh.example.com`,
      sshPort: 22,
      sshUser: `site${n}`,
      wpPath: `/sites/site${n}`,
      credentialRef: "SITE_SSH_KEY",
    },
    staging: null,
  });
  const tokenOf = (link: string) => new URL(link).searchParams.get("token") ?? "";
  const superAdmin = () =>
    userWithSession(db, "SUPER_ADMIN", {
      sessionSecret: SECRET,
      now: NOW,
      email: "boss@ulix.example",
    });

  beforeEach(async () => {
    await resetData(ownerUrl);
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("is for Ulix Digital's Super Admins only", async () => {
    const admin = await userWithSession(db, "ADMIN", {
      sessionSecret: SECRET,
      now: NOW,
      email: "admin@ulix.example",
    });
    const company = await companyOrg(db, "acme");
    const owner = await userWithSession(db, "OWNER", {
      sessionSecret: SECRET,
      now: NOW,
      email: "owner@acme.example",
      orgId: company.id,
    });
    expect((await as(admin.token).get("/platform/companies")).status).toBe(403);
    expect((await as(owner.token).get("/platform/companies")).status).toBe(404);
    expect(
      (
        await as(owner.token).post("/platform/companies", {
          companyName: "X",
          email: "x@x.example",
        })
      ).status,
    ).toBe(404);
  });

  it("invites a company, which registers its Owner, name and password, then sets up 2FA", async () => {
    const boss = await superAdmin();
    const invited = await as(boss.token)
      .post("/platform/companies", { companyName: "Acme Group", email: "Owner@Acme.example" })
      .expect(201);
    expect(invited.body.registerLink).toMatch(
      /^https:\/\/ulixops\.example\.test\/register\?token=/,
    );
    expect(new Date(invited.body.expiresAt).getTime() - NOW.getTime()).toBe(72 * 3600 * 1000);
    const org = await db.organization.findUniqueOrThrow({ where: { id: invited.body.id } });
    expect(org).toMatchObject({ status: "INCOMPLETE", siteLimit: 0, isPlatform: false });
    const ownerRow = await db.user.findUniqueOrThrow({ where: { email: "owner@acme.example" } });
    expect(ownerRow).toMatchObject({ orgId: org.id, role: "OWNER", passwordHash: null });
    await as(boss.token)
      .post("/platform/companies", { companyName: "Again", email: "owner@acme.example" })
      .expect(409);

    // A new link closes the old one.
    const again = await as(boss.token)
      .post(`/platform/companies/${org.id}/invite-link`)
      .expect(200);
    const oldToken = tokenOf(invited.body.registerLink);
    const token = tokenOf(again.body.registerLink);
    await request(app).post("/auth/setup/inspect").send({ setupToken: oldToken }).expect(410);
    expect(
      (await request(app).post("/auth/setup/inspect").send({ setupToken: token })).body,
    ).toEqual({ email: "owner@acme.example", company: { name: "Acme Group" } });

    const registered = await request(app)
      .post("/auth/register")
      .send({
        setupToken: token,
        companyName: "Acme Group Ltd",
        name: "Ana Owner",
        password: "a long passphrase for acme",
        context: CONTEXT,
      })
      .expect(200);
    expect(registered.body.next).toBe("enroll");
    expect((await db.organization.findUniqueOrThrow({ where: { id: org.id } })).name).toBe(
      "Acme Group Ltd",
    );
    const after = await db.user.findUniqueOrThrow({ where: { id: ownerRow.id } });
    expect(after.name).toBe("Ana Owner");
    expect(after.passwordHash).not.toBeNull();
    const audits = await db.auditLog.findMany({
      where: { action: { in: ["company.invite", "company.invite_resend", "company.register"] } },
      orderBy: { action: "asc" },
    });
    expect(audits.map((a) => [a.action, a.orgId])).toEqual([
      ["company.invite", PLATFORM_ORG_ID],
      ["company.invite_resend", PLATFORM_ORG_ID],
      ["company.register", org.id],
    ]);
    // The link worked once; a registered company gets no new link.
    await request(app)
      .post("/auth/register")
      .send({
        setupToken: token,
        companyName: "Acme",
        name: "X",
        password: "another long one 123",
        context: CONTEXT,
      })
      .expect(410);
    await as(boss.token).post(`/platform/companies/${org.id}/invite-link`).expect(409);

    const list = (await as(boss.token).get("/platform/companies").expect(200)).body.companies;
    expect(list).toEqual([
      expect.objectContaining({
        id: org.id,
        name: "Acme Group Ltd",
        status: "INCOMPLETE",
        sitesUsed: 0,
        siteLimit: 0,
        inviteExpiresAt: null,
        owner: {
          email: "owner@acme.example",
          name: "Ana Owner",
          registered: true,
          twoFactorEnabled: false,
        },
      }),
    ]);
  });

  it("refuses to turn a normal setup link into a company registration", async () => {
    const admin = await db.user.create({
      data: { email: "new@ulix.example", role: "ADMIN", orgId: PLATFORM_ORG_ID },
    });
    const { token } = await issueSetupToken(db, admin.id, SECRET, NOW);
    await request(app)
      .post("/auth/register")
      .send({
        setupToken: token,
        companyName: "Mine",
        name: "N",
        password: "a long passphrase here",
        context: CONTEXT,
      })
      .expect(410);
    expect(await db.organization.count({ where: { name: "Mine" } })).toBe(0);
  });

  it("holds each company to its site limit; Ulix can raise it for a custom deal", async () => {
    const boss = await superAdmin();
    const company = await companyOrg(db, "acme", 1);
    const owner = await userWithSession(db, "OWNER", {
      sessionSecret: SECRET,
      now: NOW,
      email: "owner@acme.example",
      orgId: company.id,
    });
    const first = await as(owner.token).post("/sites", site(1)).expect(201);
    expect((await as(owner.token).post("/sites", site(2))).body).toEqual({
      error: "site_limit_reached",
      limit: 1,
    });
    // An archived site frees its place; bringing it back counts again.
    await db.site.update({ where: { id: first.body.id }, data: { archived: true } });
    await as(owner.token).post("/sites", site(2)).expect(201);
    expect((await as(owner.token).post(`/sites/${first.body.id}/restore`)).status).toBe(403);

    await as(boss.token)
      .put(`/platform/companies/${company.id}/limit`, { siteLimit: 40 })
      .expect(200);
    expect(await db.organization.findUniqueOrThrow({ where: { id: company.id } })).toMatchObject({
      plan: "CUSTOM",
      siteLimit: 40,
    });
    await as(owner.token).post(`/sites/${first.body.id}/restore`).expect(200);
    // Ulix Digital itself has no limit.
    for (const n of [10, 11]) await as(boss.token).post("/sites", site(n)).expect(201);
    // An invited company that hasn't paid has no sites at all.
    const invited = await as(boss.token)
      .post("/platform/companies", { companyName: "Unpaid", email: "o@unpaid.example" })
      .expect(201);
    const unpaid = await userWithSession(db, "ADMIN", {
      sessionSecret: SECRET,
      now: NOW,
      email: "admin@unpaid.example",
      orgId: invited.body.id,
    });
    expect((await as(unpaid.token).post("/sites", site(3))).status).toBe(403);
  });

  it("lets a Super Admin recover a company Owner who lost their sign-in (A230)", async () => {
    const boss = await superAdmin();
    const company = await companyOrg(db, "acme", 5);
    const owner = await userWithSession(db, "OWNER", {
      sessionSecret: SECRET,
      now: NOW,
      email: "owner@acme.example",
      orgId: company.id,
    });
    await db.user.update({ where: { id: owner.user.id }, data: { passwordHash: "x" } });
    const admin = await userWithSession(db, "ADMIN", {
      sessionSecret: SECRET,
      now: NOW,
      email: "admin@acme.example",
      orgId: company.id,
    });
    // Nobody inside the company can touch an Owner, and a company Admin cannot start recovery.
    await as(admin.token).post(`/users/${owner.user.id}/reset-2fa`).expect(403);
    await as(admin.token).post(`/platform/companies/${company.id}/owner-recovery`).expect(404);

    const res = await as(boss.token)
      .post(`/platform/companies/${company.id}/owner-recovery`)
      .expect(200);
    expect(res.body.email).toBe("owner@acme.example");
    expect(new URL(res.body.setupLink).pathname).toBe("/setup");
    const after = await db.user.findUniqueOrThrow({ where: { id: owner.user.id } });
    expect(after.twoFactorEnabled).toBe(false);
    expect((await as(owner.token).get("/me")).status).toBe(401); // signed out everywhere
    const audit = await db.auditLog.findFirst({ where: { action: "company.owner_recovery" } });
    expect(audit?.meta).toMatchObject({ company: "acme", email: "owner@acme.example" });

    // An Owner who never signed up is handled by the invite link instead.
    await db.user.update({ where: { id: owner.user.id }, data: { passwordHash: null } });
    expect(
      (await as(boss.token).post(`/platform/companies/${company.id}/owner-recovery`)).body,
    ).toEqual({ error: "not_registered" });
  });

  it("suspends a company to read-only, signs its people out, and resumes it", async () => {
    const boss = await superAdmin();
    const company = await companyOrg(db, "acme", 5);
    const before = await userWithSession(db, "OWNER", {
      sessionSecret: SECRET,
      now: NOW,
      email: "owner@acme.example",
      orgId: company.id,
    });
    await as(before.token).post("/sites", site(1)).expect(201);
    await as(boss.token).post(`/platform/companies/${company.id}/suspend`).expect(200);
    expect((await as(before.token).get("/me")).status).toBe(401);

    const again = await userWithSession(db, "ADMIN", {
      sessionSecret: SECRET,
      now: NOW,
      email: "admin@acme.example",
      orgId: company.id,
    });
    expect((await as(again.token).get("/sites")).status).toBe(200);
    expect((await as(again.token).post("/sites", site(2))).body).toEqual({
      error: "company_suspended",
    });
    // Ulix is never affected.
    await as(boss.token).post("/sites", site(9)).expect(201);

    await as(boss.token).post(`/platform/companies/${company.id}/resume`).expect(200);
    expect((await db.organization.findUniqueOrThrow({ where: { id: company.id } })).status).toBe(
      "ACTIVE",
    );
    await as(again.token).post("/sites", site(2)).expect(201);
    await as(boss.token).post(`/platform/companies/${company.id}/resume`).expect(409);
    expect(
      (await db.auditLog.findMany({ where: { action: { startsWith: "company." } } })).map(
        (a) => a.action,
      ),
    ).toEqual(expect.arrayContaining(["company.suspend", "company.resume"]));
  });
});
