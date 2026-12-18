// Stripe webhooks (Phase 5.5, A204). Stripe → web `/api/billing/webhook` → here, raw body
// unchanged. The signature is checked with the signing secret before anything is read, each
// event is applied once (StripeEvent), and Stripe stays the source of truth for plan and status.
import { createHmac, timingSafeEqual } from "node:crypto";
import { COMPANY_PLANS, type PaidPlan } from "@ulixops/shared";
import type { Request, Response } from "express";
import { z } from "zod";
import { audit } from "../audit";
import type { Db } from "../db";
import type { BillingConfig } from "../env";
import type { OrgStatus, Organization, Prisma } from "../generated/prisma/client";

/** Stripe's default: events signed more than 5 minutes ago are refused (replay protection). */
const TOLERANCE_S = 300;

export function verifyStripeSignature(
  payload: Buffer,
  header: string | undefined,
  secret: string,
  now: Date,
): boolean {
  if (!header || header.length > 2000) return false;
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [key, value] = part.split("=", 2);
    if (key === "t" && value && /^\d{1,12}$/.test(value)) timestamp = Number(value);
    if (key === "v1" && value && /^[0-9a-f]{64}$/.test(value)) signatures.push(value);
  }
  if (timestamp === null || signatures.length === 0) return false;
  if (Math.abs(now.getTime() / 1000 - timestamp) > TOLERANCE_S) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(payload).digest();
  return signatures.some((sig) => timingSafeEqual(Buffer.from(sig, "hex"), expected));
}

const Event = z.object({
  id: z.string().regex(/^evt_[A-Za-z0-9]{6,128}$/),
  type: z.string().max(100),
  /** When Stripe created the event (unix seconds): events can arrive out of order (A230). */
  created: z.number().int().positive(),
  data: z.object({ object: z.unknown() }),
});

const CheckoutSession = z.object({
  mode: z.string().optional(),
  client_reference_id: z.string().nullish(),
  customer: z.string().nullish(),
  subscription: z.string().nullish(),
});

const Subscription = z.object({
  id: z.string(),
  customer: z.string(),
  status: z.string(),
  metadata: z.object({ orgId: z.string().optional() }).catch({}),
  current_period_end: z.number().nullish(),
  items: z.object({
    data: z.array(
      z.object({
        price: z.object({ id: z.string() }),
        current_period_end: z.number().nullish(),
      }),
    ),
  }),
});

const Invoice = z.object({ customer: z.string().nullish() });

/** Stripe's subscription status in UlixOps terms. */
export function statusOfSubscription(status: string): OrgStatus {
  switch (status) {
    case "active":
    case "trialing":
      return "ACTIVE";
    case "past_due":
    case "unpaid":
      return "PAST_DUE";
    case "incomplete":
      return "INCOMPLETE";
    default:
      // canceled, incomplete_expired, paused
      return "CANCELED";
  }
}

type Outcome = { orgId: string; action: string; meta: Record<string, string | number | null> };

export interface WebhookDeps {
  db: Db;
  now: () => Date;
  billing: BillingConfig | null;
}

function planOfPrice(billing: BillingConfig, priceId: string): PaidPlan | null {
  for (const [plan, id] of Object.entries(billing.prices))
    if (id === priceId) return plan as PaidPlan;
  return null;
}

/** The company an event is about: by our id in the metadata, else by the Stripe customer. */
async function companyOf(
  tx: Prisma.TransactionClient,
  orgId: string | null | undefined,
  customerId: string | null | undefined,
): Promise<Organization | null> {
  if (orgId) {
    const org = await tx.organization.findFirst({ where: { id: orgId, isPlatform: false } });
    // A company id from another Stripe customer is not trusted.
    if (org && (!org.stripeCustomerId || !customerId || org.stripeCustomerId === customerId))
      return org;
  }
  if (!customerId) return null;
  return tx.organization.findFirst({ where: { stripeCustomerId: customerId, isPlatform: false } });
}

/**
 * True when Stripe made this event before one already applied to the company. A late
 * `subscription.updated (active)` arriving after `subscription.deleted` would otherwise bring a
 * cancelled company back. At the very same second, a cancelled company stays cancelled.
 */
function isStale(org: Organization, eventAt: Date, type: string): boolean {
  if (!org.billingEventAt) return false;
  if (eventAt < org.billingEventAt) return true;
  return (
    eventAt.getTime() === org.billingEventAt.getTime() &&
    org.billingStatus === "CANCELED" &&
    type !== "customer.subscription.deleted"
  );
}

/** A new billing status, unless Ulix suspended the company (that stays until Ulix resumes). */
function statusFields(org: Organization, billingStatus: OrgStatus, now: Date) {
  const status = org.status === "SUSPENDED" ? "SUSPENDED" : billingStatus;
  return {
    billingStatus,
    status,
    pastDueSince: billingStatus === "PAST_DUE" ? (org.pastDueSince ?? now) : null,
  } satisfies Prisma.OrganizationUpdateInput;
}

async function apply(
  tx: Prisma.TransactionClient,
  billing: BillingConfig,
  type: string,
  object: unknown,
  now: Date,
  eventAt: Date,
): Promise<Outcome | null> {
  if (type === "checkout.session.completed") {
    const session = CheckoutSession.parse(object);
    if (session.mode !== "subscription" || !session.customer) return null;
    const org = await companyOf(tx, session.client_reference_id, session.customer);
    if (!org) return null;
    if (isStale(org, eventAt, type))
      return { orgId: org.id, action: "billing.event_ignored", meta: { type, reason: "older" } };
    await tx.organization.update({
      where: { id: org.id },
      data: {
        billingEventAt: eventAt,
        stripeCustomerId: session.customer,
        ...(session.subscription ? { stripeSubscriptionId: session.subscription } : {}),
      },
    });
    return { orgId: org.id, action: "billing.checkout_completed", meta: {} };
  }

  if (type.startsWith("customer.subscription.")) {
    const sub = Subscription.parse(object);
    const org = await companyOf(tx, sub.metadata.orgId, sub.customer);
    if (!org) return null;
    if (isStale(org, eventAt, type))
      return { orgId: org.id, action: "billing.event_ignored", meta: { type, reason: "older" } };
    // An old subscription ending doesn't touch the company's current one.
    if (org.stripeSubscriptionId && org.stripeSubscriptionId !== sub.id) {
      const current = statusOfSubscription(sub.status);
      if (current === "CANCELED" || current === "INCOMPLETE") return null;
    }
    const billingStatus =
      type === "customer.subscription.deleted" ? "CANCELED" : statusOfSubscription(sub.status);
    const item = sub.items.data[0];
    const plan = item ? planOfPrice(billing, item.price.id) : null;
    const periodEnd = item?.current_period_end ?? sub.current_period_end ?? null;
    // A custom limit set by Ulix stays; an unknown price changes nothing about the plan.
    const planFields =
      org.plan === "CUSTOM" || !plan ? {} : { plan, siteLimit: COMPANY_PLANS[plan].sites };
    await tx.organization.update({
      where: { id: org.id },
      data: {
        billingEventAt: eventAt,
        stripeCustomerId: sub.customer,
        stripeSubscriptionId: sub.id,
        currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
        ...planFields,
        ...statusFields(org, billingStatus, now),
      },
    });
    return {
      orgId: org.id,
      action:
        type === "customer.subscription.deleted"
          ? "billing.subscription_ended"
          : "billing.subscription_updated",
      meta: { stripeStatus: sub.status, status: billingStatus, plan: plan ?? org.plan },
    };
  }

  if (type === "invoice.payment_failed" || type === "invoice.paid") {
    const invoice = Invoice.parse(object);
    const org = await companyOf(tx, null, invoice.customer);
    if (!org) return null;
    if (isStale(org, eventAt, type))
      return { orgId: org.id, action: "billing.event_ignored", meta: { type, reason: "older" } };
    const failed = type === "invoice.payment_failed";
    const current = org.billingStatus ?? org.status;
    // Only move between active and overdue here; the subscription events carry the rest.
    if (failed && current === "ACTIVE")
      await tx.organization.update({
        where: { id: org.id },
        data: { ...statusFields(org, "PAST_DUE", now), billingEventAt: eventAt },
      });
    if (!failed && current === "PAST_DUE")
      await tx.organization.update({
        where: { id: org.id },
        data: { ...statusFields(org, "ACTIVE", now), billingEventAt: eventAt },
      });
    return {
      orgId: org.id,
      action: failed ? "billing.payment_failed" : "billing.payment_succeeded",
      meta: {},
    };
  }
  return null;
}

/** Express handler; mounted with a raw body parser before the JSON parser. */
export function stripeWebhook(deps: WebhookDeps) {
  return async (req: Request, res: Response) => {
    const { billing, db } = deps;
    if (!billing) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const raw = Buffer.isBuffer(req.body) ? req.body : null;
    const now = deps.now();
    if (
      !raw ||
      !verifyStripeSignature(raw, req.get("stripe-signature"), billing.webhookSecret, now)
    ) {
      res.status(400).json({ error: "bad_signature" });
      return;
    }
    let event: z.infer<typeof Event>;
    try {
      event = Event.parse(JSON.parse(raw.toString("utf8")));
    } catch {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    let outcome: Outcome | null;
    try {
      outcome = await db.$transaction(async (tx) => {
        const seen = await tx.stripeEvent.findUnique({ where: { id: event.id } });
        if (seen) return null;
        await tx.stripeEvent.create({ data: { id: event.id, type: event.type, receivedAt: now } });
        try {
          return await apply(
            tx,
            billing,
            event.type,
            event.data.object,
            now,
            new Date(event.created * 1000),
          );
        } catch (error) {
          // A shape we don't understand is recorded as seen and ignored, not retried forever.
          if (error instanceof z.ZodError) return null;
          throw error;
        }
      });
    } catch (error) {
      // Unique violation: the same event arrived twice at once. Anything else: let Stripe retry.
      if (error instanceof Error && "code" in error && error.code === "P2002") {
        res.json({ received: true });
        return;
      }
      console.error(JSON.stringify({ event: "stripe_webhook_failed", type: event.type }));
      res.status(500).json({ error: "failed" });
      return;
    }
    if (outcome)
      await audit(
        db,
        {
          orgId: outcome.orgId,
          userId: null,
          action: outcome.action,
          result: "success",
          meta: { eventId: event.id, ...outcome.meta },
        },
        now,
      );
    res.json({ received: true });
  };
}
