// A company's billing (Phase 5.5, A204): the Owner chooses a plan and pays on Stripe's page,
// changes plan, or opens Stripe's billing portal (card, invoices, cancel). Ulix Digital is
// never billed, so it gets 404 here. Plan and status change only from Stripe's webhook.
import {
  BillingChangePlanResult,
  BillingCheckoutResult,
  BillingFailure,
  BillingPortalResult,
  type BillingView,
  ChoosePlanRequest,
  COMPANY_PLANS,
} from "@ulixops/shared";
import { type NextFunction, type Request, type Response, Router } from "express";
import type { z } from "zod";
import { audit } from "../audit";
import type { Db } from "../db";
import type { BillingConfig } from "../env";
import { authorize, clientIpOf, sessionOf } from "../http/guard";
import { graceEndsAt } from "../orgs/status";
import { RunnerUnavailableError, type RunnerClient } from "../runner/client";

const JOB_TIMEOUT_MS = 30_000;

export interface BillingDeps {
  db: Db;
  now: () => Date;
  runner?: RunnerClient;
  publicUrl: string;
  billing: BillingConfig | null;
}

export function billingRouter(deps: BillingDeps): Router {
  const { db, now } = deps;
  const router = Router();

  router.use((req: Request, res: Response, next: NextFunction) => {
    if (!sessionOf(req).org.isPlatform) {
      next();
      return;
    }
    res.status(404).json({ error: "not_found" });
  });
  router.use(authorize("billing.manage", deps));

  const orgOf = (req: Request) =>
    db.organization.findUniqueOrThrow({ where: { id: sessionOf(req).user.orgId } });
  const sitesUsed = (orgId: string) => db.site.count({ where: { orgId, archived: false } });
  const billingUrl = (query = "") =>
    new URL(`/settings/billing${query}`, deps.publicUrl).toString();

  const record = (req: Request, action: string, meta: Record<string, string | null>) =>
    audit(
      db,
      { userId: sessionOf(req).user.id, action, result: "success", ip: clientIpOf(req), meta },
      now(),
    );

  /** Runs a billing job; answers the error itself and returns null when it didn't work. */
  async function runJob<S extends z.ZodType>(
    res: Response,
    job: Parameters<RunnerClient["run"]>[0],
    schema: S,
  ): Promise<z.output<S> | null> {
    if (!deps.runner || !deps.billing) {
      res.status(503).json({ error: "billing_not_configured" });
      return null;
    }
    let result: unknown;
    try {
      result = await deps.runner.run(job, JOB_TIMEOUT_MS);
    } catch (error) {
      res.status(error instanceof RunnerUnavailableError ? 503 : 502).json({
        error: error instanceof RunnerUnavailableError ? "runner_unavailable" : "billing_failed",
      });
      return null;
    }
    const failure = BillingFailure.safeParse(result);
    if (failure.success) {
      res
        .status(failure.data.error === "billing_not_configured" ? 503 : 502)
        .json({ error: failure.data.error });
      return null;
    }
    const parsed = schema.safeParse(result);
    if (!parsed.success) {
      res.status(502).json({ error: "billing_failed" });
      return null;
    }
    return parsed.data;
  }

  router.get("/", async (req, res) => {
    const org = await orgOf(req);
    const view: BillingView = {
      enabled: deps.billing !== null,
      status: org.status === "SUSPENDED" ? "SUSPENDED" : org.status,
      plan: org.plan === "PLATFORM" ? null : org.plan,
      siteLimit: org.siteLimit,
      sitesUsed: await sitesUsed(org.id),
      subscribed: Boolean(org.stripeSubscriptionId) && org.billingStatus !== "CANCELED",
      hasCustomer: Boolean(org.stripeCustomerId),
      currentPeriodEnd: org.currentPeriodEnd?.toISOString() ?? null,
      graceEndsAt: graceEndsAt(org)?.toISOString() ?? null,
    };
    res.json(view);
  });

  // First subscription (or a new one after cancelling): Stripe's own checkout page.
  router.post("/checkout", async (req, res) => {
    const body = ChoosePlanRequest.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    const org = await orgOf(req);
    if (org.stripeSubscriptionId && org.billingStatus !== "CANCELED") {
      res.status(409).json({ error: "already_subscribed" });
      return;
    }
    if ((await sitesUsed(org.id)) > COMPANY_PLANS[body.data.plan].sites) {
      res.status(409).json({ error: "too_many_sites" });
      return;
    }
    const { user } = sessionOf(req);
    const result = await runJob(
      res,
      {
        type: "billing.checkout",
        orgId: org.id,
        companyName: org.name,
        email: user.email,
        customerId: org.stripeCustomerId,
        priceId: deps.billing?.prices[body.data.plan] ?? "",
        successUrl: billingUrl("?checkout=done"),
        cancelUrl: billingUrl(),
      },
      BillingCheckoutResult,
    );
    if (!result) return;
    if (!org.stripeCustomerId)
      await db.organization.updateMany({
        where: { id: org.id, stripeCustomerId: null },
        data: { stripeCustomerId: result.customerId },
      });
    await record(req, "billing.checkout_start", { plan: body.data.plan });
    res.json({ url: result.url });
  });

  // Upgrade or downgrade an existing subscription. Never below the sites in use.
  router.post("/plan", async (req, res) => {
    const body = ChoosePlanRequest.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    const org = await orgOf(req);
    if (!org.stripeSubscriptionId || org.billingStatus === "CANCELED") {
      res.status(409).json({ error: "not_subscribed" });
      return;
    }
    if (org.plan === "CUSTOM") {
      res.status(409).json({ error: "custom_plan" });
      return;
    }
    if (org.plan === body.data.plan) {
      res.status(409).json({ error: "same_plan" });
      return;
    }
    if ((await sitesUsed(org.id)) > COMPANY_PLANS[body.data.plan].sites) {
      res.status(409).json({ error: "too_many_sites" });
      return;
    }
    const result = await runJob(
      res,
      {
        type: "billing.changePlan",
        subscriptionId: org.stripeSubscriptionId,
        priceId: deps.billing?.prices[body.data.plan] ?? "",
      },
      BillingChangePlanResult,
    );
    if (!result) return;
    await record(req, "billing.plan_change", { from: org.plan, to: body.data.plan });
    res.json({ ok: true });
  });

  // Stripe's own page for the card, invoices and cancelling.
  router.post("/portal", async (req, res) => {
    const org = await orgOf(req);
    if (!org.stripeCustomerId) {
      res.status(409).json({ error: "not_subscribed" });
      return;
    }
    const result = await runJob(
      res,
      { type: "billing.portal", customerId: org.stripeCustomerId, returnUrl: billingUrl() },
      BillingPortalResult,
    );
    if (!result) return;
    res.json({ url: result.url });
  });

  return router;
}
