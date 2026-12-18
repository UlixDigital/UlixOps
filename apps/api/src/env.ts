import { parseEnv } from "@ulixops/shared";
import { z } from "zod";

const Database = {
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  SESSION_SECRET: z.string().min(32),
  PUBLIC_URL: z.url({ protocol: /^https?$/ }).default("http://localhost:3000"),
};

/** Unset and empty (compose passes `${X:-}`) both mean "not configured". */
const optional = (pattern: RegExp) =>
  z
    .string()
    .optional()
    .transform((v) => v?.trim() || undefined)
    .pipe(z.string().regex(pattern).optional());

const Env = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    /** Interface to listen on. Containers need 0.0.0.0; the live-data copy uses 127.0.0.1 (A197). */
    API_HOST: z.enum(["0.0.0.0", "127.0.0.1", "::1", "::"]).default("0.0.0.0"),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    ALLOWED_IPS: z.string().max(4000).default(""),
    TOTP_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, "64 hex characters (32 bytes)"),
    /** Where plugin ZIPs are kept: a volume outside any web root (agent decision A63). */
    PLUGIN_STORE_DIR: z
      .string()
      .regex(/^\/[A-Za-z0-9._/-]{0,250}$/, "an absolute path")
      .refine((p) => !p.includes(".."), "an absolute path without ..")
      .default("/data/plugins"),
    /** Before/after PNGs from the Playwright sidecar (A163); shared with the runner. */
    VISUAL_STORE_DIR: z
      .string()
      .regex(/^\/[A-Za-z0-9._/-]{0,250}$/, "an absolute path")
      .refine((p) => !p.includes(".."), "an absolute path without ..")
      .default("/data/visual"),
    /**
     * Fair use of the shared runner (A205): at most this many of one company's jobs on the
     * queue at once. Ulix Digital's own work is not limited.
     */
    RUNNER_JOBS_PER_COMPANY: z.coerce.number().int().min(1).max(16).default(2),
    /** Default retention when Settings has no override (spec §6.5). */
    SNAPSHOT_RETENTION_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    /**
     * Local copy of live data only (A197): log in with email + password, no second factor.
     * Refused unless NODE_ENV is development and PUBLIC_URL is localhost, so it can't reach live.
     */
    DEV_SKIP_2FA: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    /** false on a local copy of live data so nothing contacts real client sites (A197). */
    SCHEDULERS_ENABLED: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    /**
     * Stripe billing for companies (A204): all four or none. The webhook signing secret and the
     * three monthly price ids; the Stripe secret key itself lives in the runner's vault.
     */
    STRIPE_WEBHOOK_SECRET: optional(/^whsec_[A-Za-z0-9]{16,128}$/),
    STRIPE_PRICE_SITE_1: optional(/^price_[A-Za-z0-9]{6,64}$/),
    STRIPE_PRICE_SITE_10: optional(/^price_[A-Za-z0-9]{6,64}$/),
    STRIPE_PRICE_SITE_25: optional(/^price_[A-Za-z0-9]{6,64}$/),
    ...Database,
  })
  .superRefine((env, ctx) => {
    const stripe = [
      env.STRIPE_WEBHOOK_SECRET,
      env.STRIPE_PRICE_SITE_1,
      env.STRIPE_PRICE_SITE_10,
      env.STRIPE_PRICE_SITE_25,
    ];
    if (stripe.some(Boolean) && !stripe.every(Boolean)) {
      ctx.addIssue({
        code: "custom",
        path: ["STRIPE_WEBHOOK_SECRET"],
        message: "set all of STRIPE_WEBHOOK_SECRET and STRIPE_PRICE_SITE_1/10/25, or none",
      });
    }
    if (!env.DEV_SKIP_2FA) return;
    const host = new URL(env.PUBLIC_URL).hostname;
    const local = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
    const loopback = env.API_HOST === "127.0.0.1" || env.API_HOST === "::1";
    if (env.NODE_ENV !== "development" || !local || !loopback) {
      ctx.addIssue({
        code: "custom",
        path: ["DEV_SKIP_2FA"],
        message:
          "only allowed with NODE_ENV=development, a localhost PUBLIC_URL and API_HOST=127.0.0.1",
      });
    }
  });
export type Env = z.infer<typeof Env>;

/** The admin CLI only needs the database and the token key. */
const CliEnv = z.object(Database);
export type CliEnv = z.infer<typeof CliEnv>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  return parseEnv(Env, source);
}

export function loadCliEnv(source: Record<string, string | undefined> = process.env): CliEnv {
  return parseEnv(CliEnv, source);
}

/** The Stripe settings the API uses, or null when billing isn't set up (A204). */
export function billingConfigOf(env: Env): BillingConfig | null {
  if (
    !env.STRIPE_WEBHOOK_SECRET ||
    !env.STRIPE_PRICE_SITE_1 ||
    !env.STRIPE_PRICE_SITE_10 ||
    !env.STRIPE_PRICE_SITE_25
  )
    return null;
  return {
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
    prices: {
      SITE_1: env.STRIPE_PRICE_SITE_1,
      SITE_10: env.STRIPE_PRICE_SITE_10,
      SITE_25: env.STRIPE_PRICE_SITE_25,
    },
  };
}

export interface BillingConfig {
  webhookSecret: string;
  prices: Record<"SITE_1" | "SITE_10" | "SITE_25", string>;
}
