// Cloudflare insight (A218): read-only traffic metrics and security posture of one zone.
// The runner collects it (it alone holds the token); the API only relays and caches the result.
import { z } from "zod";
import { CfId } from "./dns";

/** One part of the picture. Each part can fail alone (a token scope missing, a plan limit). */
const section = <T extends z.ZodType>(data: T) =>
  z.union([
    z.object({ ok: z.literal(true), data }),
    z.object({ ok: z.literal(false), error: z.string().max(300) }),
  ]);

/** Days read from Cloudflare: the monthly detail chart. */
export const CF_METRIC_DAYS = 30;
/** Days behind the headline numbers, status split and fleet overview. */
export const CF_SUMMARY_DAYS = 7;

export const CfDayMetrics = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  requests: z.number().int().nonnegative(),
  cachedRequests: z.number().int().nonnegative(),
  bytes: z.number().nonnegative(),
  cachedBytes: z.number().nonnegative(),
  threats: z.number().int().nonnegative(),
  uniques: z.number().int().nonnegative(),
});
export type CfDayMetrics = z.infer<typeof CfDayMetrics>;

export const CfStatusClass = z.object({
  /** "2xx", "3xx", "4xx", "5xx" */
  group: z.enum(["2xx", "3xx", "4xx", "5xx", "other"]),
  requests: z.number().int().nonnegative(),
});

export const CfMetrics = z.object({
  days: z.array(CfDayMetrics).max(31),
  statuses: z.array(CfStatusClass).max(5),
});
export type CfMetrics = z.infer<typeof CfMetrics>;

export const CfSettings = z.object({
  /** off | flexible | full | strict */
  sslMode: z.string().max(40).nullable(),
  alwaysUseHttps: z.boolean().nullable(),
  minTlsVersion: z.string().max(10).nullable(),
  tls13: z.string().max(10).nullable(),
  automaticHttpsRewrites: z.boolean().nullable(),
  securityLevel: z.string().max(40).nullable(),
  browserCheck: z.boolean().nullable(),
  developmentMode: z.boolean().nullable(),
  botFightMode: z.boolean().nullable(),
  /** active | pending | disabled … */
  dnssec: z.string().max(40).nullable(),
  /** The zone has a managed ruleset deployed (Cloudflare managed / OWASP). */
  managedWaf: z.boolean().nullable(),
  /** The zone has a custom rules (WAF) ruleset. */
  customRules: z.boolean().nullable(),
});
export type CfSettings = z.infer<typeof CfSettings>;

export const CfFirewallEvent = z.object({
  at: z.string().max(40),
  action: z.string().max(40),
  source: z.string().max(60),
  country: z.string().max(10).nullable(),
  host: z.string().max(253).nullable(),
  path: z.string().max(300).nullable(),
});
export type CfFirewallEvent = z.infer<typeof CfFirewallEvent>;

export const CfFirewall = z.object({
  /** Events in the last 24 hours by action, most frequent first. */
  byAction: z
    .array(z.object({ action: z.string().max(40), count: z.number().int().nonnegative() }))
    .max(20),
  recent: z.array(CfFirewallEvent).max(15),
});
export type CfFirewall = z.infer<typeof CfFirewall>;

export const CfInsights = z.object({
  zoneId: CfId,
  metrics: section(CfMetrics),
  settings: section(CfSettings),
  firewall: section(CfFirewall),
});
export type CfInsights = z.infer<typeof CfInsights>;

export const CfInsightsResult = z.union([
  z.object({ ok: z.literal(true), insights: CfInsights }),
  z.object({ ok: z.literal(false), error: z.string().max(500) }),
]);
export type CfInsightsResult = z.infer<typeof CfInsightsResult>;

/** What the API returns for one zone: the insights plus when they were read. */
export const CfInsightsView = z.object({
  fetchedAt: z.string(),
  insights: CfInsights,
});
export type CfInsightsView = z.infer<typeof CfInsightsView>;

/** The site's Cloudflare tab: which zone matched (if any) and its summary. */
export const SiteCloudflareView = z.object({
  zone: z
    .object({
      id: CfId,
      name: z.string(),
      status: z.string(),
      paused: z.boolean(),
      plan: z.string().nullable(),
    })
    .nullable(),
  /** The hub has no token yet, so no zone can match. */
  tokenSet: z.boolean(),
});
export type SiteCloudflareView = z.infer<typeof SiteCloudflareView>;

// ---- Derived values (pure, tested) ----------------------------------------------------------

export function cacheRatio(days: CfDayMetrics[]): number | null {
  const total = days.reduce((a, d) => a + d.requests, 0);
  if (total === 0) return null;
  return days.reduce((a, d) => a + d.cachedRequests, 0) / total;
}

export function statusGroup(code: number): "2xx" | "3xx" | "4xx" | "5xx" | "other" {
  if (code >= 200 && code < 300) return "2xx";
  if (code >= 300 && code < 400) return "3xx";
  if (code >= 400 && code < 500) return "4xx";
  if (code >= 500 && code < 600) return "5xx";
  return "other";
}

export type PostureLevel = "good" | "warn" | "bad" | "unknown";
export interface PostureFinding {
  key: string;
  label: string;
  value: string;
  level: PostureLevel;
  hint: string | null;
}

const onOff = (v: boolean | null) => (v === null ? "Unknown" : v ? "On" : "Off");

/** Plain-words findings from the settings; never advice that changes anything. */
export function assessPosture(s: CfSettings): PostureFinding[] {
  const out: PostureFinding[] = [];
  const add = (
    key: string,
    label: string,
    value: string,
    level: PostureLevel,
    hint: string | null = null,
  ) => out.push({ key, label, value, level, hint });

  const ssl = s.sslMode;
  add(
    "ssl",
    "SSL/TLS mode",
    ssl === null
      ? "Unknown"
      : ssl === "strict"
        ? "Full (strict)"
        : ssl.charAt(0).toUpperCase() + ssl.slice(1),
    ssl === null ? "unknown" : ssl === "strict" ? "good" : ssl === "full" ? "warn" : "bad",
    ssl === "strict" || ssl === null
      ? null
      : "Full (strict) checks the origin certificate too; Flexible and Off leave traffic to the origin unencrypted.",
  );
  add(
    "https",
    "Always Use HTTPS",
    onOff(s.alwaysUseHttps),
    s.alwaysUseHttps === null ? "unknown" : s.alwaysUseHttps ? "good" : "warn",
  );
  const tlsOk = s.minTlsVersion === "1.2" || s.minTlsVersion === "1.3";
  add(
    "tls",
    "Minimum TLS version",
    s.minTlsVersion ?? "Unknown",
    s.minTlsVersion === null ? "unknown" : tlsOk ? "good" : "warn",
    s.minTlsVersion !== null && !tlsOk
      ? "TLS 1.0 and 1.1 are obsolete; 1.2 is the usual minimum."
      : null,
  );
  add(
    "tls13",
    "TLS 1.3",
    s.tls13 === null ? "Unknown" : s.tls13 === "off" ? "Off" : "On",
    s.tls13 === null ? "unknown" : s.tls13 === "off" ? "warn" : "good",
  );
  add(
    "rewrites",
    "Automatic HTTPS rewrites",
    onOff(s.automaticHttpsRewrites),
    s.automaticHttpsRewrites === null ? "unknown" : s.automaticHttpsRewrites ? "good" : "warn",
  );
  const lvl = s.securityLevel;
  add(
    "level",
    "Security level",
    lvl === null ? "Unknown" : lvl.replaceAll("_", " "),
    lvl === null ? "unknown" : lvl === "off" || lvl === "essentially_off" ? "warn" : "good",
  );
  add(
    "browser",
    "Browser integrity check",
    onOff(s.browserCheck),
    s.browserCheck === null ? "unknown" : s.browserCheck ? "good" : "warn",
  );
  add(
    "bot",
    "Bot Fight Mode",
    onOff(s.botFightMode),
    s.botFightMode === null ? "unknown" : s.botFightMode ? "good" : "warn",
  );
  add(
    "dnssec",
    "DNSSEC",
    s.dnssec === null ? "Unknown" : s.dnssec,
    s.dnssec === null
      ? "unknown"
      : s.dnssec === "active"
        ? "good"
        : s.dnssec === "pending"
          ? "warn"
          : "warn",
    s.dnssec === "pending" ? "Add the DS record at the registrar to finish enabling it." : null,
  );
  add(
    "waf",
    "Managed rules (WAF)",
    onOff(s.managedWaf),
    s.managedWaf === null ? "unknown" : s.managedWaf ? "good" : "warn",
  );
  add(
    "custom",
    "Custom WAF rules",
    s.customRules === null ? "Unknown" : s.customRules ? "Present" : "None",
    s.customRules === null ? "unknown" : "good",
  );
  if (s.developmentMode === true)
    add(
      "dev",
      "Development mode",
      "On",
      "warn",
      "Caching is bypassed; it switches itself off after 3 hours.",
    );
  return out;
}

export function postureSummary(findings: PostureFinding[]): {
  good: number;
  warn: number;
  bad: number;
  unknown: number;
} {
  const n = { good: 0, warn: 0, bad: 0, unknown: 0 };
  for (const f of findings) n[f.level]++;
  return n;
}

/** One row of the all-zones security overview (A219). */
export const CfOverviewRow = z.object({
  zoneId: CfId,
  name: z.string(),
  requests: z.number().nonnegative().nullable(),
  cacheRatio: z.number().min(0).max(1).nullable(),
  threats: z.number().nonnegative().nullable(),
  /** Findings that are not fine, as short labels (at most 4). */
  issues: z.array(z.string().max(80)).max(4),
  issueCount: z.number().int().nonnegative(),
  unknownCount: z.number().int().nonnegative(),
  /** Why the zone couldn't be read at all. */
  error: z.string().max(300).nullable(),
});
export type CfOverviewRow = z.infer<typeof CfOverviewRow>;

export const CfOverview = z.object({ fetchedAt: z.string(), rows: z.array(CfOverviewRow) });
export type CfOverview = z.infer<typeof CfOverview>;

/** The not-fine findings as short "label: value" lines. */
export function issueLines(findings: PostureFinding[]): string[] {
  return findings
    .filter((f) => f.level === "warn" || f.level === "bad")
    .map((f) => `${f.label}: ${f.value}`);
}

/** "Free Website" → "Free plan", "Pro Website" → "Pro plan"; anything else keeps its own name. */
export function planLabel(plan: string | null): { label: string; paid: boolean } {
  const name = (plan ?? "").trim();
  if (!name) return { label: "Plan unknown", paid: false };
  const short = name.replace(/\s+website$/i, "").trim();
  const paid = !/^free$/i.test(short);
  return { label: /plan$/i.test(short) ? short : `${short} plan`, paid };
}
