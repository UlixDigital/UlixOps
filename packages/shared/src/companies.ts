// Sister companies on the hub (Phase 5, A199/A202). Ulix Digital's Super Admins invite a company
// and see only its name, plan, payment status and site count; never its sites or data.
import { z } from "zod";
import { AuthContext, PASSWORD_MAX, Token } from "./auth";

export const CompanyStatus = z.enum(["INCOMPLETE", "ACTIVE", "PAST_DUE", "SUSPENDED", "CANCELED"]);
export type CompanyStatus = z.infer<typeof CompanyStatus>;
export const CompanyPlan = z.enum(["SITE_1", "SITE_10", "SITE_25", "CUSTOM"]);
export type CompanyPlan = z.infer<typeof CompanyPlan>;

/** Monthly plans (A199). Above 25 sites the owner sets a custom limit. */
export const COMPANY_PLANS: Record<
  Exclude<CompanyPlan, "CUSTOM">,
  { sites: number; priceUsd: number; label: string }
> = {
  SITE_1: { sites: 1, priceUsd: 39, label: "1 website" },
  SITE_10: { sites: 10, priceUsd: 290, label: "10 websites" },
  SITE_25: { sites: 25, priceUsd: 625, label: "25 websites" },
};

/** Biggest custom limit Ulix can set; far above any realistic deal, it only stops typos. */
export const MAX_SITE_LIMIT = 10_000;

const companyName = z.string().trim().min(2).max(80);

export const CompanySummary = z.object({
  id: z.string(),
  name: z.string(),
  status: CompanyStatus,
  plan: CompanyPlan.nullable(),
  siteLimit: z.number().int().nullable(),
  sitesUsed: z.number().int(),
  owner: z
    .object({
      email: z.string(),
      name: z.string().nullable(),
      /** Has used the invite link (password set). */
      registered: z.boolean(),
      twoFactorEnabled: z.boolean(),
    })
    .nullable(),
  /** When the open invite link expires; null once registered or when no link is open. */
  inviteExpiresAt: z.string().nullable(),
  createdAt: z.string(),
});
export type CompanySummary = z.infer<typeof CompanySummary>;

export const CompanyList = z.object({ companies: z.array(CompanySummary) });
export type CompanyList = z.infer<typeof CompanyList>;

export const InviteCompanyRequest = z.object({
  companyName,
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
});
export type InviteCompanyRequest = z.infer<typeof InviteCompanyRequest>;

export const CompanyInviteLink = z.object({
  id: z.string(),
  registerLink: z.string(),
  expiresAt: z.string(),
});
export type CompanyInviteLink = z.infer<typeof CompanyInviteLink>;

export const SetCompanyLimitRequest = z.object({
  siteLimit: z.number().int().min(1).max(MAX_SITE_LIMIT),
});

/** The invited Owner registers: company name (prefilled), their name and a password; 2FA next. */
export const RegisterCompanyRequest = z.object({
  setupToken: Token,
  companyName,
  name: z.string().trim().min(1).max(100),
  password: z.string().max(PASSWORD_MAX),
  context: AuthContext,
});
export type RegisterCompanyRequest = z.infer<typeof RegisterCompanyRequest>;

// ---- Billing (Phase 5.5, A204) ---------------------------------------------------------------

/** The plans a company can buy online; CUSTOM is set by Ulix Digital. */
export const PaidPlan = z.enum(["SITE_1", "SITE_10", "SITE_25"]);
export type PaidPlan = z.infer<typeof PaidPlan>;

export const BillingView = z.object({
  /** False until Ulix Digital has set up Stripe on the hub. */
  enabled: z.boolean(),
  status: CompanyStatus,
  plan: CompanyPlan.nullable(),
  siteLimit: z.number().int().nullable(),
  sitesUsed: z.number().int(),
  /** Has a Stripe subscription (change plan / manage billing instead of checkout). */
  subscribed: z.boolean(),
  /** Has a Stripe customer (the billing portal can open). */
  hasCustomer: z.boolean(),
  currentPeriodEnd: z.string().nullable(),
  graceEndsAt: z.string().nullable(),
});
export type BillingView = z.infer<typeof BillingView>;

export const ChoosePlanRequest = z.object({ plan: PaidPlan });
export const BillingRedirect = z.object({ url: z.url({ protocol: /^https$/ }) });
