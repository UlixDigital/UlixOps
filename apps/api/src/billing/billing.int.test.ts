// Stripe billing (A204): the Owner's checkout, plan change and portal go through the runner;
// Stripe's signed webhook sets plan, limit and status; unpaid companies get a 7-day grace, then
// read-only; Ulix Digital is never billed.
import { createHmac } from "node:crypto";
import type { RunnerJob } from "@ulixops/shared";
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
import type { RunnerClient } from "../runner/client";

const SECRET = "s".repeat(64);
const WHSEC = "whsec_testsigningsecret1234567890";
const NOW = new Date(Date.UTC(2026, 11, 10, 12, 0, 0));
const DAY = 24 * 60 * 60 * 1000;
const PRICES = {
  SITE_1: "price_ONEsite0001",
  SITE_10: "price_TENsite0010",
  SITE_25: "price_TWENTYFIVE25",
};

describe.runIf(TEST_DATABASE_URL)("company billing with Stripe (Postgres, A204)", () => {
  const ownerUrl = TEST_DATABASE_URL ?? "";
  const db = createPrisma(asAppRole(ownerUrl));
  let clock = NOW;
  const now = () => clock;
  const notifier = { alert: async () => undefined };
  let jobs: RunnerJob[] = [];
  let reply: (job: RunnerJob) => unknown = () => ({});
  const runner: RunnerClient = {
    run: async (job) => {
      jobs.push(job);
      return reply(job);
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
  const appWith = (billing: boolean) =>
    createApp({
      auth,
      db,
      now,
      notifier,
      runner,
      sessionSecret: SECRET,
      publicUrl: "https://ulixops.example.test",
      envAllowedIps: [],
      billing: billing ? { webhookSecret: WHSEC, prices: PRICES } : null,
    });
  const app = appWith(true);

  const as = (token: string) => {
    const set = (r: request.Test) =>
      r.set("authorization", `Bearer ${token}`).set("x-ulix-client-ip", "203.0.113.10");
    return {
      get: (path: string) => set(request(app).get(path)),
      post: (path: string, body: object = {}) => set(request(app).post(path)).send(body),
    };
  };
  let eventN = 0;
  const signed = (
    type: string,
    object: object,
    at = clock,
    created = Math.floor(clock.getTime() / 1000),
  ) => {
    eventN += 1;
    const body = JSON.stringify({ id: `evt_test${eventN}abc`, type, created, data: { object } });
    const t = Math.floor(at.getTime() / 1000);
    const sig = createHmac("sha256", WHSEC).update(`${t}.${body}`).digest("hex");
    return { body, header: `t=${t},v1=${sig}` };
  };
  const deliver = (event: { body: string; header: string }, target = app) =>
    request(target)
      .post("/billing/webhook")
      .set("content-type", "application/json")
      .set("stripe-signature", event.header)
      .send(event.body);
  const subscription = (orgId: string, status: string, price: string, id = "sub_FIRST12345") => ({
    id,
    object: "subscription",
    customer: "cus_ACME123456",
    status,
    metadata: { orgId },
    items: {
      data: [{ price: { id: price }, current_period_end: NOW.getTime() / 1000 + 30 * 86400 }],
    },
  });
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

  async function newCompany() {
    const org = await db.organization.create({
      data: { name: "Acme", slug: "acme", status: "INCOMPLETE", siteLimit: 0 },
    });
    const owner = await userWithSession(db, "OWNER", {
      sessionSecret: SECRET,
      now: clock,
      email: "owner@acme.example",
      orgId: org.id,
    });
    return { org, owner };
  }

  beforeEach(async () => {
    await resetData(ownerUrl);
    clock = NOW;
    jobs = [];
    reply = () => ({});
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("is only for a company's Owner; Ulix Digital is never billed", async () => {
    const ulix = await userWithSession(db, "SUPER_ADMIN", { sessionSecret: SECRET, now: NOW });
    expect((await as(ulix.token).get("/billing")).status).toBe(404);
    const { org, owner } = await newCompany();
    const admin = await userWithSession(db, "ADMIN", {
      sessionSecret: SECRET,
      now: NOW,
      email: "admin@acme.example",
      orgId: org.id,
    });
    expect((await as(admin.token).get("/billing")).status).toBe(403);
    expect((await as(owner.token).get("/billing").expect(200)).body).toEqual({
      enabled: true,
      status: "INCOMPLETE",
      plan: null,
      siteLimit: 0,
      sitesUsed: 0,
      subscribed: false,
      hasCustomer: false,
      currentPeriodEnd: null,
      graceEndsAt: null,
    });
  });

  it("starts a Stripe checkout through the runner and keeps the customer id", async () => {
    const { org, owner } = await newCompany();
    reply = () => ({ url: "https://checkout.stripe.com/c/pay/cs_1", customerId: "cus_ACME123456" });
    const res = await as(owner.token).post("/billing/checkout", { plan: "SITE_10" }).expect(200);
    expect(res.body).toEqual({ url: "https://checkout.stripe.com/c/pay/cs_1" });
    expect(jobs).toEqual([
      {
        type: "billing.checkout",
        orgId: org.id,
        companyName: "Acme",
        email: "owner@acme.example",
        customerId: null,
        priceId: PRICES.SITE_10,
        successUrl: "https://ulixops.example.test/settings/billing?checkout=done",
        cancelUrl: "https://ulixops.example.test/settings/billing",
      },
    ]);
    expect(
      (await db.organization.findUniqueOrThrow({ where: { id: org.id } })).stripeCustomerId,
    ).toBe("cus_ACME123456");
    reply = () => ({ error: "billing_not_configured", detail: "No Stripe secret key" });
    expect((await as(owner.token).post("/billing/checkout", { plan: "SITE_1" })).body).toEqual({
      error: "billing_not_configured",
    });
  });

  it("applies Stripe's signed events once: plan, limit, renewal and status", async () => {
    const { org, owner } = await newCompany();
    await deliver({ ...signed("x", {}), header: "t=1,v1=" + "0".repeat(64) }).expect(400);
    const stale = signed(
      "customer.subscription.created",
      subscription(org.id, "active", PRICES.SITE_10),
      new Date(NOW.getTime() - 10 * 60 * 1000),
    );
    await deliver(stale).expect(400);

    const created = signed(
      "customer.subscription.created",
      subscription(org.id, "active", PRICES.SITE_10),
    );
    await deliver(created).expect(200);
    const after = await db.organization.findUniqueOrThrow({ where: { id: org.id } });
    expect(after).toMatchObject({
      status: "ACTIVE",
      billingStatus: "ACTIVE",
      plan: "SITE_10",
      siteLimit: 10,
      stripeCustomerId: "cus_ACME123456",
      stripeSubscriptionId: "sub_FIRST12345",
    });
    expect(after.currentPeriodEnd?.getTime()).toBe(NOW.getTime() + 30 * DAY);
    // The same delivery again changes nothing (and isn't audited twice).
    await db.organization.update({ where: { id: org.id }, data: { siteLimit: 3 } });
    await deliver(created).expect(200);
    expect((await db.organization.findUniqueOrThrow({ where: { id: org.id } })).siteLimit).toBe(3);
    expect(await db.auditLog.count({ where: { action: "billing.subscription_updated" } })).toBe(1);
    const row = await db.auditLog.findFirstOrThrow({
      where: { action: "billing.subscription_updated" },
    });
    expect(row.orgId).toBe(org.id);

    // Upgrade to 25 through the app; Stripe's event then sets the new limit.
    reply = () => ({ ok: true });
    await as(owner.token).post("/billing/plan", { plan: "SITE_10" }).expect(409);
    await as(owner.token).post("/billing/plan", { plan: "SITE_25" }).expect(200);
    expect(jobs.at(-1)).toEqual({
      type: "billing.changePlan",
      subscriptionId: "sub_FIRST12345",
      priceId: PRICES.SITE_25,
    });
    await deliver(
      signed("customer.subscription.updated", subscription(org.id, "active", PRICES.SITE_25)),
    ).expect(200);
    expect(await db.organization.findUniqueOrThrow({ where: { id: org.id } })).toMatchObject({
      plan: "SITE_25",
      siteLimit: 25,
    });
    // Already subscribed: no second checkout.
    expect((await as(owner.token).post("/billing/checkout", { plan: "SITE_1" })).status).toBe(409);
  });

  it("never downgrades below the websites in use, and keeps a custom limit", async () => {
    const { org, owner } = await newCompany();
    await deliver(
      signed("customer.subscription.created", subscription(org.id, "active", PRICES.SITE_10)),
    ).expect(200);
    await as(owner.token).post("/sites", site(1)).expect(201);
    await as(owner.token).post("/sites", site(2)).expect(201);
    expect((await as(owner.token).post("/billing/plan", { plan: "SITE_1" })).body).toEqual({
      error: "too_many_sites",
    });
    await db.organization.update({
      where: { id: org.id },
      data: { plan: "CUSTOM", siteLimit: 60 },
    });
    expect((await as(owner.token).post("/billing/plan", { plan: "SITE_25" })).body).toEqual({
      error: "custom_plan",
    });
    await deliver(
      signed("customer.subscription.updated", subscription(org.id, "active", PRICES.SITE_1)),
    ).expect(200);
    expect(await db.organization.findUniqueOrThrow({ where: { id: org.id } })).toMatchObject({
      plan: "CUSTOM",
      siteLimit: 60,
    });
  });

  it("gives an unpaid company 7 days, then makes it read-only until it pays", async () => {
    const { org } = await newCompany();
    await deliver(
      signed("customer.subscription.created", subscription(org.id, "active", PRICES.SITE_10)),
    ).expect(200);
    await deliver(signed("invoice.payment_failed", { customer: "cus_ACME123456" })).expect(200);
    expect(await db.organization.findUniqueOrThrow({ where: { id: org.id } })).toMatchObject({
      status: "PAST_DUE",
      pastDueSince: NOW,
    });
    const during = await userWithSession(db, "OWNER", {
      sessionSecret: SECRET,
      now: clock,
      email: "o2@acme.example",
      orgId: org.id,
    });
    await as(during.token).post("/sites", site(1)).expect(201);

    clock = new Date(NOW.getTime() + 8 * DAY);
    const later = await userWithSession(db, "OWNER", {
      sessionSecret: SECRET,
      now: clock,
      email: "o3@acme.example",
      orgId: org.id,
    });
    expect((await as(later.token).post("/sites", site(2))).body).toEqual({
      error: "company_suspended",
    });
    expect((await as(later.token).get("/sites")).status).toBe(200);
    // The Owner can still reach billing to fix the payment.
    reply = () => ({ url: "https://billing.stripe.com/p/session/1" });
    await as(later.token).post("/billing/portal").expect(200);

    await deliver(signed("invoice.paid", { customer: "cus_ACME123456" })).expect(200);
    expect(await db.organization.findUniqueOrThrow({ where: { id: org.id } })).toMatchObject({
      status: "ACTIVE",
      pastDueSince: null,
    });
    await as(later.token).post("/sites", site(2)).expect(201);
  });

  it("ignores a Stripe event made before one already applied (A230)", async () => {
    const { org } = await newCompany();
    const base = Math.floor(clock.getTime() / 1000);
    const sub = (status: string) => subscription(org.id, status, PRICES.SITE_10);
    await deliver(signed("customer.subscription.created", sub("active"), clock, base)).expect(200);
    await deliver(
      signed("customer.subscription.deleted", sub("canceled"), clock, base + 60),
    ).expect(200);
    expect((await db.organization.findUniqueOrThrow({ where: { id: org.id } })).status).toBe(
      "CANCELED",
    );
    // This "updated (active)" was made before the cancellation but arrived after it.
    await deliver(signed("customer.subscription.updated", sub("active"), clock, base + 30)).expect(
      200,
    );
    expect(await db.organization.findUniqueOrThrow({ where: { id: org.id } })).toMatchObject({
      status: "CANCELED",
      billingStatus: "CANCELED",
    });
    // A genuinely newer event still applies (the company subscribed again).
    await deliver(signed("customer.subscription.updated", sub("active"), clock, base + 120)).expect(
      200,
    );
    expect((await db.organization.findUniqueOrThrow({ where: { id: org.id } })).status).toBe(
      "ACTIVE",
    );
  });

  it("keeps a Ulix suspension over Stripe, and a cancelled company can subscribe again", async () => {
    const { org } = await newCompany();
    await deliver(
      signed("customer.subscription.created", subscription(org.id, "active", PRICES.SITE_10)),
    ).expect(200);
    await db.organization.update({ where: { id: org.id }, data: { status: "SUSPENDED" } });
    await deliver(
      signed("customer.subscription.updated", subscription(org.id, "past_due", PRICES.SITE_10)),
    ).expect(200);
    expect(await db.organization.findUniqueOrThrow({ where: { id: org.id } })).toMatchObject({
      status: "SUSPENDED",
      billingStatus: "PAST_DUE",
    });
    await db.organization.update({ where: { id: org.id }, data: { status: "ACTIVE" } });
    await deliver(
      signed("customer.subscription.deleted", subscription(org.id, "canceled", PRICES.SITE_10)),
    ).expect(200);
    expect((await db.organization.findUniqueOrThrow({ where: { id: org.id } })).status).toBe(
      "CANCELED",
    );
    const fresh = await userWithSession(db, "OWNER", {
      sessionSecret: SECRET,
      now: clock,
      email: "o4@acme.example",
      orgId: org.id,
    });
    reply = () => ({ url: "https://checkout.stripe.com/c/pay/cs_2", customerId: "cus_ACME123456" });
    await as(fresh.token).post("/billing/checkout", { plan: "SITE_1" }).expect(200);
    expect(jobs.at(-1)).toMatchObject({ customerId: "cus_ACME123456" });
  });

  it("ignores a forged company id from another Stripe customer, and is off without config", async () => {
    const a = await companyOrg(db, "a-co", 1);
    await db.organization.update({
      where: { id: a.id },
      data: { stripeCustomerId: "cus_REALOWNER1" },
    });
    await deliver(
      signed("customer.subscription.created", subscription(a.id, "canceled", PRICES.SITE_25)),
    ).expect(200);
    expect((await db.organization.findUniqueOrThrow({ where: { id: a.id } })).status).toBe(
      "ACTIVE",
    );
    await deliver(
      signed("customer.subscription.created", subscription(a.id, "active", PRICES.SITE_1)),
      appWith(false),
    ).expect(404);
  });
});
