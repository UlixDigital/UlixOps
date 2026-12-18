// Stripe jobs (A204) against a fake Stripe API: checkout creates the customer once, the portal
// and plan change call the right endpoints, and the secret key never leaks into a result.
import { describe, expect, it } from "vitest";
import { handleJob } from "./jobs";
import { MemoryVault } from "./vault";

const KEY = "sk_test_secretvalue1234567890";
const ORG = "c".repeat(25);

function vault(withKey = true) {
  const v = new MemoryVault();
  if (withKey) v.secrets.set("STRIPE_SECRET_KEY", { value: KEY, at: new Date().toISOString() });
  return v;
}

function fakeStripe(fail = false) {
  const calls: { method: string; path: string; auth: string | null; body: URLSearchParams }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
    const method = init?.method ?? "GET";
    calls.push({
      method,
      path: url.pathname,
      auth: new Headers(init?.headers).get("authorization"),
      body,
    });
    const json = (status: number, value: unknown) =>
      new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (fail) return json(402, { error: { message: `Your card was declined (${KEY})` } });
    if (url.pathname === "/v1/customers") return json(200, { id: "cus_NEW123456" });
    if (url.pathname === "/v1/checkout/sessions")
      return json(200, { id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1" });
    if (url.pathname === "/v1/billing_portal/sessions")
      return json(200, { id: "bps_1", url: "https://billing.stripe.com/p/session/1" });
    if (url.pathname === "/v1/subscriptions/sub_ABC123456" && method === "GET")
      return json(200, { id: "sub_ABC123456", items: { data: [{ id: "si_ITEM123" }] } });
    if (url.pathname === "/v1/subscriptions/sub_ABC123456")
      return json(200, { id: "sub_ABC123456" });
    return json(404, { error: { message: "no such route" } });
  };
  return { calls, fetchImpl };
}

const checkout = (customerId: string | null) => ({
  type: "billing.checkout",
  orgId: ORG,
  companyName: "Acme",
  email: "owner@acme.example",
  customerId,
  priceId: "price_SITE10abc",
  successUrl: "https://ulixops.example.test/settings/billing?checkout=done",
  cancelUrl: "https://ulixops.example.test/settings/billing",
});

describe("Stripe jobs", () => {
  it("creates the customer once, then a subscription checkout tied to the company", async () => {
    const stripe = fakeStripe();
    const result = await handleJob(checkout(null), {
      vault: vault(),
      ssh: {} as never,
      stripeFetch: stripe.fetchImpl,
    });
    expect(result).toEqual({
      url: "https://checkout.stripe.com/c/pay/cs_1",
      customerId: "cus_NEW123456",
    });
    expect(stripe.calls.map((c) => c.path)).toEqual(["/v1/customers", "/v1/checkout/sessions"]);
    expect(stripe.calls.every((c) => c.auth === `Bearer ${KEY}`)).toBe(true);
    const session = stripe.calls[1]?.body;
    expect(session?.get("mode")).toBe("subscription");
    expect(session?.get("customer")).toBe("cus_NEW123456");
    expect(session?.get("client_reference_id")).toBe(ORG);
    expect(session?.get("subscription_data[metadata][orgId]")).toBe(ORG);
    expect(session?.get("line_items[0][price]")).toBe("price_SITE10abc");

    const again = fakeStripe();
    await handleJob(checkout("cus_OLD123456"), {
      vault: vault(),
      ssh: {} as never,
      stripeFetch: again.fetchImpl,
    });
    expect(again.calls.map((c) => c.path)).toEqual(["/v1/checkout/sessions"]);
  });

  it("opens the billing portal and changes the plan with proration", async () => {
    const stripe = fakeStripe();
    const deps = { vault: vault(), ssh: {} as never, stripeFetch: stripe.fetchImpl };
    expect(
      await handleJob(
        {
          type: "billing.portal",
          customerId: "cus_OLD123456",
          returnUrl: "https://ulixops.example.test/settings/billing",
        },
        deps,
      ),
    ).toEqual({ url: "https://billing.stripe.com/p/session/1" });
    expect(
      await handleJob(
        { type: "billing.changePlan", subscriptionId: "sub_ABC123456", priceId: "price_SITE25abc" },
        deps,
      ),
    ).toEqual({ ok: true });
    const update = stripe.calls.at(-1);
    expect(update?.method).toBe("POST");
    expect(update?.body.get("items[0][id]")).toBe("si_ITEM123");
    expect(update?.body.get("items[0][price]")).toBe("price_SITE25abc");
    expect(update?.body.get("proration_behavior")).toBe("create_prorations");
  });

  it("says when Stripe isn't set up, and never returns the key in an error", async () => {
    expect(
      await handleJob(checkout(null), {
        vault: vault(false),
        ssh: {} as never,
        stripeFetch: fakeStripe().fetchImpl,
      }),
    ).toMatchObject({ error: "billing_not_configured" });
    const failed = await handleJob(checkout("cus_OLD123456"), {
      vault: vault(),
      ssh: {} as never,
      stripeFetch: fakeStripe(true).fetchImpl,
    });
    expect(failed).toMatchObject({ error: "billing_failed" });
    expect(JSON.stringify(failed)).not.toContain(KEY);
    expect(JSON.stringify(failed)).toContain("declined");
  });

  it("refuses malformed Stripe ids before calling anything", async () => {
    await expect(
      handleJob(
        {
          type: "billing.portal",
          customerId: "cus_x/../../v1/charges",
          returnUrl: "https://x.example",
        },
        { vault: vault(), ssh: {} as never },
      ),
    ).rejects.toThrow();
  });
});
