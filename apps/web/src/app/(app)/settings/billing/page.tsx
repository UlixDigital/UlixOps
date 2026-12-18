import { BillingView, COMPANY_PLANS, PaidPlan, canUser } from "@ulixops/shared";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { NoAccess } from "@/components/no-access";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { changePlanAction, checkoutAction, portalAction } from "./actions";

export const metadata: Metadata = { title: "Billing · UlixOps" };
export const dynamic = "force-dynamic";

const STATUS: Record<BillingView["status"], string> = {
  INCOMPLETE: "No plan yet",
  ACTIVE: "Active",
  PAST_DUE: "Payment overdue",
  SUSPENDED: "Suspended by Ulix Digital",
  CANCELED: "Cancelled",
};

const date = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

const price = (usd: number) => `$${usd}`;

// The company's plan and payment (A204). Card details are entered on Stripe's pages only.
export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { user, org } = await requireSession();
  if (org.isPlatform) notFound();
  if (!canUser(user, "billing.manage"))
    return <NoAccess role={user.role} what="billing (your company's Owner manages it)" />;
  const res = await apiGet("/billing", BillingView, await apiAuth());
  if (!res.ok)
    return <Notice tone="error">Billing couldn&apos;t be loaded. Refresh the page.</Notice>;
  const billing = res.data;
  const { checkout } = await searchParams;
  const plans = PaidPlan.options.map((key) => ({ key, ...COMPANY_PLANS[key] }));
  const planText =
    billing.plan === null
      ? "None"
      : billing.plan === "CUSTOM"
        ? "Custom (set by Ulix Digital)"
        : `${COMPANY_PLANS[billing.plan].label} · ${price(COMPANY_PLANS[billing.plan].priceUsd)}/month`;

  return (
    <div className="grid gap-6">
      {checkout === "done" && (
        <Notice>
          Thank you. Stripe has your payment; your plan appears here as soon as Stripe confirms it
          (usually within a minute). Refresh the page if it hasn&apos;t yet.
        </Notice>
      )}
      {!billing.enabled && (
        <Notice>
          Online payment isn&apos;t set up yet. Contact Ulix Digital to choose your plan.
        </Notice>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Your plan</CardTitle>
          <CardDescription>
            {org.name}: {STATUS[billing.status]}
            {billing.graceEndsAt
              ? `. Update your payment details before ${date(billing.graceEndsAt)}, or your workspace becomes read-only.`
              : "."}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <dl className="grid gap-4 text-sm sm:grid-cols-3">
            <div className="grid gap-1">
              <dt className="text-muted-foreground">Plan</dt>
              <dd className="font-medium">{planText}</dd>
            </div>
            <div className="grid gap-1">
              <dt className="text-muted-foreground">Websites</dt>
              <dd className="font-medium">
                {billing.sitesUsed} of {billing.siteLimit ?? 0}
              </dd>
            </div>
            <div className="grid gap-1">
              <dt className="text-muted-foreground">Renews</dt>
              <dd className="font-medium">
                {billing.currentPeriodEnd && billing.subscribed
                  ? date(billing.currentPeriodEnd)
                  : "Not subscribed"}
              </dd>
            </div>
          </dl>
          {billing.hasCustomer && billing.enabled && (
            <ActionForm
              action={portalAction}
              submitLabel="Manage billing"
              variant="outline"
              pendingLabel="Opening Stripe…"
            >
              <p className="text-sm text-muted-foreground">
                Opens Stripe&apos;s page to update your card, download invoices or cancel.
              </p>
            </ActionForm>
          )}
        </CardContent>
      </Card>

      {billing.plan !== "CUSTOM" && billing.enabled && (
        <section className="grid gap-3">
          <div>
            <h2 className="text-base font-semibold">
              {billing.subscribed ? "Change plan" : "Choose a plan"}
            </h2>
            <p className="text-sm text-muted-foreground">
              Monthly, in US dollars. Every plan has every feature.{" "}
              {billing.subscribed
                ? "Stripe prorates a change on your next invoice."
                : "You pay on Stripe's secure page."}{" "}
              More than 25 websites? Contact Ulix Digital for a custom price.
            </p>
          </div>
          <ul className="grid gap-4 md:grid-cols-3">
            {plans.map((plan) => {
              const current = billing.subscribed && billing.plan === plan.key;
              const tooSmall = billing.sitesUsed > plan.sites;
              return (
                <li
                  key={plan.key}
                  className={cn(
                    "grid content-start gap-3 rounded-lg border bg-card p-5",
                    current && "border-primary ring-1 ring-primary",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-medium">{plan.label}</h3>
                    {current && (
                      <span className="rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium text-link">
                        Current
                      </span>
                    )}
                  </div>
                  <p>
                    <span className="text-3xl font-semibold tracking-tight">
                      {price(plan.priceUsd)}
                    </span>
                    <span className="text-sm text-muted-foreground"> / month</span>
                  </p>
                  {current ? null : tooSmall ? (
                    <p className="text-sm text-muted-foreground">
                      You have {billing.sitesUsed} websites: archive some first to use this plan.
                    </p>
                  ) : billing.subscribed ? (
                    <ActionForm
                      action={changePlanAction}
                      submitLabel={`Switch to ${plan.label}`}
                      variant="outline"
                      confirm={{
                        title: `Switch to ${plan.label}?`,
                        description: `Your plan becomes ${plan.label} at ${price(plan.priceUsd)}/month. Stripe prorates the difference on your next invoice.`,
                      }}
                    >
                      <input type="hidden" name="plan" value={plan.key} />
                    </ActionForm>
                  ) : (
                    <ActionForm
                      action={checkoutAction}
                      submitLabel={`Choose ${plan.label}`}
                      pendingLabel="Opening Stripe…"
                    >
                      <input type="hidden" name="plan" value={plan.key} />
                    </ActionForm>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
