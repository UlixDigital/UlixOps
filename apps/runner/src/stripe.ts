// Stripe (Phase 5.5, A204): checkout, billing portal and plan changes for sister companies.
// The secret key is Ulix Digital's, read from the vault per job and only ever sent to
// api.stripe.com. It never appears in a result or an error. No card data passes through here:
// people pay on Stripe's own pages.
import {
  type BillingChangePlanResult,
  BillingCheckoutResult,
  BillingPortalResult,
  STRIPE_KEY_REF,
} from "@ulixops/shared";
import { z } from "zod";
import { redact } from "./redact";
import { type Vault, VaultError } from "./vault";

const API = "https://api.stripe.com/v1";
const TIMEOUT_MS = 20_000;

export interface StripeDeps {
  vault: Vault;
  fetchImpl?: typeof fetch;
}

type Failure = { error: "billing_not_configured" | "billing_failed"; detail: string };

class StripeError extends Error {}

const ErrorBody = z.object({ error: z.object({ message: z.string().optional() }).optional() });

async function secretKey(vault: Vault): Promise<string | null> {
  try {
    const value = (await vault.read(STRIPE_KEY_REF)).trim();
    return value || null;
  } catch (error) {
    if (error instanceof VaultError && error.kind === "not_found") return null;
    throw new StripeError("The vault couldn't be reached.");
  }
}

/** Stripe takes form-encoded bodies with bracketed keys (`items[0][price]`). */
function form(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString();
}

async function call(
  deps: StripeDeps,
  secret: string,
  method: "GET" | "POST",
  path: string,
  fields?: Record<string, string>,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await (deps.fetchImpl ?? fetch)(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${secret}`,
        ...(fields ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      body: fields ? form(fields) : undefined,
      signal: controller.signal,
      redirect: "error",
    });
  } catch {
    throw new StripeError(
      controller.signal.aborted ? "Stripe didn't answer in time." : "Couldn't reach Stripe.",
    );
  } finally {
    clearTimeout(timer);
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new StripeError(`Stripe answered HTTP ${res.status} without JSON.`);
  }
  if (!res.ok) {
    const message = ErrorBody.safeParse(json).data?.error?.message ?? `HTTP ${res.status}`;
    throw new StripeError(redact(`Stripe: ${message}`, [secret], 300));
  }
  return json;
}

async function withKey<T>(
  deps: StripeDeps,
  use: (secret: string) => Promise<T>,
): Promise<T | Failure> {
  let secret: string | null = null;
  try {
    secret = await secretKey(deps.vault);
    if (!secret)
      return {
        error: "billing_not_configured",
        detail: "No Stripe secret key in the vault (Settings → Credentials).",
      };
    return await use(secret);
  } catch (error) {
    const message = error instanceof StripeError ? error.message : "The Stripe request failed.";
    return { error: "billing_failed", detail: redact(message, secret ? [secret] : [], 300) };
  }
}

const Created = z.object({ id: z.string() });
const WithUrl = z.object({ url: z.string() });

export function createCheckout(
  input: {
    orgId: string;
    companyName: string;
    email: string;
    customerId: string | null;
    priceId: string;
    successUrl: string;
    cancelUrl: string;
  },
  deps: StripeDeps,
): Promise<z.infer<typeof BillingCheckoutResult> | Failure> {
  return withKey(deps, async (secret) => {
    let customerId = input.customerId;
    if (!customerId) {
      const customer = Created.parse(
        await call(deps, secret, "POST", "/customers", {
          name: input.companyName,
          email: input.email,
          "metadata[orgId]": input.orgId,
        }),
      );
      customerId = customer.id;
    }
    const session = WithUrl.parse(
      await call(deps, secret, "POST", "/checkout/sessions", {
        mode: "subscription",
        customer: customerId,
        client_reference_id: input.orgId,
        "line_items[0][price]": input.priceId,
        "line_items[0][quantity]": "1",
        "subscription_data[metadata][orgId]": input.orgId,
        "metadata[orgId]": input.orgId,
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
      }),
    );
    return BillingCheckoutResult.parse({ url: session.url, customerId });
  });
}

export function createPortal(
  input: { customerId: string; returnUrl: string },
  deps: StripeDeps,
): Promise<z.infer<typeof BillingPortalResult> | Failure> {
  return withKey(deps, async (secret) => {
    const session = WithUrl.parse(
      await call(deps, secret, "POST", "/billing_portal/sessions", {
        customer: input.customerId,
        return_url: input.returnUrl,
      }),
    );
    return BillingPortalResult.parse({ url: session.url });
  });
}

const Subscription = z.object({
  items: z.object({ data: z.array(z.object({ id: z.string() })).min(1) }),
});

/** Moves the subscription's single item to another price, prorated. Stripe's webhook follows. */
export function changePlan(
  input: { subscriptionId: string; priceId: string },
  deps: StripeDeps,
): Promise<z.infer<typeof BillingChangePlanResult> | Failure> {
  return withKey(deps, async (secret) => {
    const sub = Subscription.parse(
      await call(deps, secret, "GET", `/subscriptions/${input.subscriptionId}`),
    );
    const item = sub.items.data[0];
    if (!item) throw new StripeError("The subscription has no items.");
    await call(deps, secret, "POST", `/subscriptions/${input.subscriptionId}`, {
      "items[0][id]": item.id,
      "items[0][price]": input.priceId,
      proration_behavior: "create_prorations",
    });
    return { ok: true as const };
  });
}
