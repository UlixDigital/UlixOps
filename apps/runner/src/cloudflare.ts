// Cloudflare API (Phase 3 step 3, A156): zones, DNS records, record changes and cache purge.
// The token is read from the vault per job and only ever sent to api.cloudflare.com; it never
// appears in a result or an error.
import {
  CF_METRIC_DAYS,
  CF_SUMMARY_DAYS,
  CfFirewall,
  CfMetrics,
  CfSettings,
  type CfInsightsResult,
  CfZone,
  CLOUDFLARE_TOKEN_REF,
  DnsRecord,
  type DnsApplyResult,
  type DnsChangeOp,
  type DnsPurgeResult,
  type DnsRecordsResult,
  type DnsRecordValue,
  type DnsZonesResult,
  MAX_DNS_RECORDS,
  MAX_DNS_ZONES,
  statusGroup,
} from "@ulixops/shared";
import { z } from "zod";
import { redact } from "./redact";
import { type Vault, VaultError } from "./vault";

const API = "https://api.cloudflare.com/client/v4";
const TIMEOUT_MS = 20_000;

export interface CloudflareDeps {
  vault: Vault;
  fetchImpl?: typeof fetch;
}

class CfError extends Error {}

const Envelope = z.object({
  success: z.boolean(),
  errors: z.array(z.object({ code: z.number().optional(), message: z.string() })).optional(),
  result: z.unknown(),
  result_info: z.object({ total_pages: z.number().int().optional() }).optional(),
});

const RawZone = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  paused: z.boolean().optional(),
  account: z.object({ name: z.string().nullish() }).nullish(),
  plan: z.object({ name: z.string().nullish() }).nullish(),
  name_servers: z.array(z.string()).nullish(),
  original_name_servers: z.array(z.string()).nullish(),
  original_registrar: z.string().nullish(),
});

const RawRecord = z.object({
  id: z.string(),
  type: z.string(),
  name: z.string(),
  content: z.string().optional(),
  ttl: z.number(),
  proxied: z.boolean().optional(),
  priority: z.number().nullish(),
  comment: z.string().nullish(),
});

async function token(vault: Vault): Promise<string | null> {
  try {
    const value = (await vault.read(CLOUDFLARE_TOKEN_REF)).trim();
    return value || null;
  } catch (error) {
    if (error instanceof VaultError && error.kind === "not_found") return null;
    throw new CfError("The vault couldn't be reached.");
  }
}

async function call(
  deps: CloudflareDeps,
  secret: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<z.infer<typeof Envelope>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await (deps.fetchImpl ?? fetch)(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${secret}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      redirect: "error",
    });
  } catch {
    throw new CfError(
      controller.signal.aborted
        ? "Cloudflare didn't answer in time."
        : "Couldn't reach Cloudflare.",
    );
  } finally {
    clearTimeout(timer);
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new CfError(`Cloudflare answered HTTP ${res.status} without JSON.`);
  }
  const parsed = Envelope.safeParse(json);
  if (!parsed.success)
    throw new CfError(`Cloudflare answered HTTP ${res.status} in an unexpected shape.`);
  if (!res.ok || !parsed.data.success) {
    const why = parsed.data.errors?.map((e) => e.message).join("; ") || `HTTP ${res.status}`;
    const hint =
      res.status === 401 || res.status === 403
        ? " Check the token's permissions (Zone Read, DNS Edit, Cache Purge) and zone list."
        : "";
    throw new CfError(redact(`Cloudflare: ${why}.${hint}`, [secret], 400));
  }
  return parsed.data;
}

/** Runs `use` with the token, turning every failure into { ok: false, error } in plain words. */
async function withToken<T>(
  deps: CloudflareDeps,
  use: (secret: string) => Promise<T>,
): Promise<T | { ok: false; error: string }> {
  let secret: string | null = null;
  try {
    secret = await token(deps.vault);
    if (!secret)
      return { ok: false, error: "No Cloudflare API token in the vault (Settings → Credentials)." };
    return await use(secret);
  } catch (error) {
    const message = error instanceof CfError ? error.message : "The Cloudflare request failed.";
    return { ok: false, error: redact(message, secret ? [secret] : [], 400) };
  }
}

export function listZones(deps: CloudflareDeps): Promise<DnsZonesResult> {
  return withToken(deps, async (secret) => {
    const zones: CfZone[] = [];
    for (let page = 1; page <= 10 && zones.length < MAX_DNS_ZONES; page++) {
      const env = await call(deps, secret, "GET", `/zones?per_page=50&page=${page}`);
      const rows = z.array(RawZone).parse(env.result);
      for (const r of rows) {
        const zone = CfZone.safeParse({
          id: r.id,
          name: r.name,
          status: r.status,
          paused: r.paused ?? false,
          accountName: r.account?.name ?? null,
          plan: r.plan?.name ?? null,
          nameServers: r.name_servers ?? [],
          originalNameServers: r.original_name_servers ?? [],
          originalRegistrar: r.original_registrar ?? null,
        });
        if (zone.success) zones.push(zone.data);
      }
      if (page >= (env.result_info?.total_pages ?? 1)) break;
    }
    return { ok: true as const, zones: zones.slice(0, MAX_DNS_ZONES) };
  });
}

export function listRecords(zoneId: string, deps: CloudflareDeps): Promise<DnsRecordsResult> {
  return withToken(deps, async (secret) => {
    const records: DnsRecord[] = [];
    for (let page = 1; page <= 10 && records.length < MAX_DNS_RECORDS; page++) {
      const env = await call(
        deps,
        secret,
        "GET",
        `/zones/${zoneId}/dns_records?per_page=500&page=${page}`,
      );
      for (const r of z.array(RawRecord).parse(env.result)) {
        const record = DnsRecord.safeParse({
          id: r.id,
          type: r.type,
          name: r.name.toLowerCase(),
          content: r.content ?? "",
          ttl: r.ttl,
          proxied: r.proxied ?? false,
          priority: r.priority ?? null,
          comment: r.comment ?? null,
        });
        if (record.success) records.push(record.data);
      }
      if (page >= (env.result_info?.total_pages ?? 1)) break;
    }
    return { ok: true as const, records: records.slice(0, MAX_DNS_RECORDS) };
  });
}

const bodyOf = (r: DnsRecordValue) => ({
  type: r.type,
  name: r.name,
  content: r.content,
  ttl: r.ttl,
  proxied: r.proxied,
  ...(r.priority !== null ? { priority: r.priority } : {}),
  comment: r.comment ?? "",
});

/** Applies changes in order, stopping at the first failure. */
export async function applyChanges(
  zoneId: string,
  changes: DnsChangeOp[],
  deps: CloudflareDeps,
): Promise<DnsApplyResult> {
  const result: DnsApplyResult = { applied: 0, failed: null };
  const outcome = await withToken(deps, async (secret) => {
    for (const [index, change] of changes.entries()) {
      try {
        if (change.op === "create")
          await call(deps, secret, "POST", `/zones/${zoneId}/dns_records`, bodyOf(change.record));
        else if (change.op === "update")
          await call(
            deps,
            secret,
            "PUT",
            `/zones/${zoneId}/dns_records/${change.id}`,
            bodyOf(change.record),
          );
        else await call(deps, secret, "DELETE", `/zones/${zoneId}/dns_records/${change.id}`);
        result.applied++;
      } catch (error) {
        result.failed = {
          index,
          error: error instanceof CfError ? error.message : "The Cloudflare request failed.",
        };
        break;
      }
    }
    return { ok: true as const };
  });
  if (!outcome.ok) return { applied: 0, failed: { index: 0, error: outcome.error } };
  return result;
}

export function purgeCache(
  zoneId: string,
  everything: boolean,
  urls: string[],
  deps: CloudflareDeps,
): Promise<DnsPurgeResult> {
  return withToken(deps, async (secret) => {
    await call(
      deps,
      secret,
      "POST",
      `/zones/${zoneId}/purge_cache`,
      everything ? { purge_everything: true } : { files: urls },
    );
    return { ok: true as const };
  });
}

// ---- Insights (A218): read-only metrics, security settings, firewall events -----------------

const GraphEnvelope = z.object({
  data: z.unknown().optional(),
  errors: z.array(z.object({ message: z.string() })).nullish(),
});

/** Cloudflare's GraphQL Analytics API. Read-only queries only; the zone id is validated upstream. */
async function graphql(deps: CloudflareDeps, secret: string, query: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await (deps.fetchImpl ?? fetch)(`${API}/graphql`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify({ query }),
      signal: controller.signal,
      redirect: "error",
    });
    const parsed = GraphEnvelope.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new CfError(`Cloudflare analytics answered HTTP ${res.status}.`);
    if (parsed.data.errors?.length || !res.ok)
      throw new CfError(
        redact(
          `Cloudflare analytics: ${parsed.data.errors?.map((e) => e.message).join("; ") || `HTTP ${res.status}`}.`,
          [secret],
          300,
        ),
      );
    return parsed.data.data;
  } catch (error) {
    if (error instanceof CfError) throw error;
    throw new CfError("Couldn't reach Cloudflare analytics.");
  } finally {
    clearTimeout(timer);
  }
}

const dayStr = (d: Date) => d.toISOString().slice(0, 10);

const MetricsData = z.object({
  viewer: z.object({
    zones: z.array(
      z.object({
        httpRequests1dGroups: z.array(
          z.object({
            dimensions: z.object({ date: z.string() }),
            sum: z.object({
              requests: z.number(),
              cachedRequests: z.number(),
              bytes: z.number(),
              cachedBytes: z.number(),
              threats: z.number(),
              responseStatusMap: z.array(
                z.object({ edgeResponseStatus: z.number(), requests: z.number() }),
              ),
            }),
            uniq: z.object({ uniques: z.number() }),
          }),
        ),
      }),
    ),
  }),
});

async function readMetrics(deps: CloudflareDeps, secret: string, zoneId: string, now: Date) {
  const since = dayStr(new Date(now.getTime() - (CF_METRIC_DAYS - 1) * 86_400_000));
  const data = MetricsData.parse(
    await graphql(
      deps,
      secret,
      `{ viewer { zones(filter: { zoneTag: "${zoneId}" }) { httpRequests1dGroups(limit: ${CF_METRIC_DAYS}, orderBy: [date_ASC], filter: { date_geq: "${since}" }) { dimensions { date } sum { requests cachedRequests bytes cachedBytes threats responseStatusMap { edgeResponseStatus requests } } uniq { uniques } } } } }`,
    ),
  );
  const groups = data.viewer.zones[0]?.httpRequests1dGroups ?? [];
  const status = new Map<string, number>();
  const days = groups.map((g, i) => {
    // The status split stays a 7-day figure even though the day series now covers a month.
    for (const s of i >= groups.length - CF_SUMMARY_DAYS ? g.sum.responseStatusMap : []) {
      const k = statusGroup(s.edgeResponseStatus);
      status.set(k, (status.get(k) ?? 0) + s.requests);
    }
    return {
      date: g.dimensions.date,
      requests: g.sum.requests,
      cachedRequests: g.sum.cachedRequests,
      bytes: g.sum.bytes,
      cachedBytes: g.sum.cachedBytes,
      threats: g.sum.threats,
      uniques: g.uniq.uniques,
    };
  });
  return CfMetrics.parse({
    days,
    statuses: [...status].map(([group, requests]) => ({ group, requests })),
  });
}

const SettingRows = z.array(z.object({ id: z.string(), value: z.unknown() }));
const Rulesets = z.array(z.object({ phase: z.string().optional(), kind: z.string().optional() }));

const str = (v: unknown) => (typeof v === "string" ? v : null);
const on = (v: unknown) => (typeof v === "string" ? v === "on" : null);

async function readSettings(deps: CloudflareDeps, secret: string, zoneId: string) {
  const out: z.infer<typeof CfSettings> = {
    sslMode: null,
    alwaysUseHttps: null,
    minTlsVersion: null,
    tls13: null,
    automaticHttpsRewrites: null,
    securityLevel: null,
    browserCheck: null,
    developmentMode: null,
    botFightMode: null,
    dnssec: null,
    managedWaf: null,
    customRules: null,
  };
  // Each piece is its own call: a token without one scope still shows the rest.
  const parts = await Promise.allSettled([
    call(deps, secret, "GET", `/zones/${zoneId}/settings`),
    call(deps, secret, "GET", `/zones/${zoneId}/bot_management`),
    call(deps, secret, "GET", `/zones/${zoneId}/dnssec`),
    call(deps, secret, "GET", `/zones/${zoneId}/rulesets`),
  ]);
  const [settings, bots, dnssec, rulesets] = parts;
  if (settings.status === "fulfilled") {
    const map = new Map(SettingRows.parse(settings.value.result).map((r) => [r.id, r.value]));
    out.sslMode = str(map.get("ssl"));
    out.alwaysUseHttps = on(map.get("always_use_https"));
    out.minTlsVersion = str(map.get("min_tls_version"));
    out.tls13 = str(map.get("tls_1_3"));
    out.automaticHttpsRewrites = on(map.get("automatic_https_rewrites"));
    out.securityLevel = str(map.get("security_level"));
    out.browserCheck = on(map.get("browser_check"));
    out.developmentMode = on(map.get("development_mode"));
  }
  if (bots.status === "fulfilled") {
    const parsed = z.object({ fight_mode: z.boolean().optional() }).safeParse(bots.value.result);
    if (parsed.success && parsed.data.fight_mode !== undefined)
      out.botFightMode = parsed.data.fight_mode;
  }
  if (dnssec.status === "fulfilled") {
    const parsed = z.object({ status: z.string() }).safeParse(dnssec.value.result);
    if (parsed.success) out.dnssec = parsed.data.status;
  }
  if (rulesets.status === "fulfilled") {
    const parsed = Rulesets.safeParse(rulesets.value.result);
    if (parsed.success) {
      out.managedWaf = parsed.data.some(
        (r) => r.phase === "http_request_firewall_managed" || r.kind === "managed",
      );
      out.customRules = parsed.data.some((r) => r.phase === "http_request_firewall_custom");
    }
  }
  if (parts.every((p) => p.status === "rejected")) {
    const first = parts[0];
    throw first.status === "rejected" && first.reason instanceof CfError
      ? first.reason
      : new CfError("Cloudflare settings couldn't be read.");
  }
  return CfSettings.parse(out);
}

const FirewallGroups = z.object({
  viewer: z.object({
    zones: z.array(
      z.object({
        byAction: z.array(
          z.object({ count: z.number(), dimensions: z.object({ action: z.string() }) }),
        ),
      }),
    ),
  }),
});
const FirewallRecent = z.object({
  viewer: z.object({
    zones: z.array(
      z.object({
        recent: z.array(
          z.object({
            action: z.string(),
            source: z.string(),
            datetime: z.string(),
            clientCountryName: z.string().nullish(),
            clientRequestHTTPHost: z.string().nullish(),
            clientRequestPath: z.string().nullish(),
          }),
        ),
      }),
    ),
  }),
});

/** Free-plan zones don't get firewall analytics; say that instead of Cloudflare's raw error. */
const PLAN_NOTE =
  "Firewall analytics aren't included in this zone's Cloudflare plan (or the token lacks Analytics Read).";

async function readFirewall(deps: CloudflareDeps, secret: string, zoneId: string, now: Date) {
  const since = new Date(now.getTime() - 24 * 3_600_000).toISOString().replace(/\.\d+Z$/, "Z");
  const filter = `{ datetime_geq: "${since}" }`;
  const zone = `zones(filter: { zoneTag: "${zoneId}" })`;
  // Two separate queries: if the plan allows one but not the other, the allowed one still shows.
  const [groups, recent] = await Promise.allSettled([
    graphql(
      deps,
      secret,
      `{ viewer { ${zone} { byAction: firewallEventsAdaptiveGroups(limit: 20, filter: ${filter}, orderBy: [count_DESC]) { count dimensions { action } } } } }`,
    ),
    graphql(
      deps,
      secret,
      `{ viewer { ${zone} { recent: firewallEventsAdaptive(limit: 15, filter: ${filter}, orderBy: [datetime_DESC]) { action source datetime clientCountryName clientRequestHTTPHost clientRequestPath } } } }`,
    ),
  ]);
  if (groups.status === "rejected" && recent.status === "rejected") {
    const text = groups.reason instanceof Error ? groups.reason.message : "";
    throw new CfError(/does not have access/i.test(text) ? PLAN_NOTE : text || PLAN_NOTE);
  }
  const byAction =
    groups.status === "fulfilled"
      ? (FirewallGroups.parse(groups.value).viewer.zones[0]?.byAction ?? [])
      : [];
  const events =
    recent.status === "fulfilled"
      ? (FirewallRecent.parse(recent.value).viewer.zones[0]?.recent ?? [])
      : [];
  // Free plans can return events but empty groups: count what we have so the summary isn't blank.
  const counted = new Map<string, number>();
  if (byAction.length === 0)
    for (const e of events) counted.set(e.action, (counted.get(e.action) ?? 0) + 1);
  return CfFirewall.parse({
    byAction:
      byAction.length > 0
        ? byAction.map((a) => ({ action: a.dimensions.action, count: a.count }))
        : [...counted]
            .map(([action, count]) => ({ action, count }))
            .sort((a, b) => b.count - a.count),
    recent: events.map((e) => ({
      at: e.datetime,
      action: e.action,
      source: e.source,
      country: e.clientCountryName ?? null,
      host: e.clientRequestHTTPHost ?? null,
      path: e.clientRequestPath?.slice(0, 300) ?? null,
    })),
  });
}

/** Reads one zone's metrics, security settings and firewall events. Only GET and read queries. */
export function getInsights(
  zoneId: string,
  deps: CloudflareDeps & { now?: () => Date },
): Promise<CfInsightsResult> {
  const now = (deps.now ?? (() => new Date()))();
  return withToken(deps, async (secret) => {
    const part = async <T>(run: () => Promise<T>) => {
      try {
        return { ok: true as const, data: await run() };
      } catch (error) {
        const message =
          error instanceof CfError ? error.message : "Cloudflare answered in an unexpected shape.";
        return { ok: false as const, error: redact(message, [secret], 300) };
      }
    };
    const [metrics, settings, firewall] = await Promise.all([
      part(() => readMetrics(deps, secret, zoneId, now)),
      part(() => readSettings(deps, secret, zoneId)),
      part(() => readFirewall(deps, secret, zoneId, now)),
    ]);
    return { ok: true as const, insights: { zoneId, metrics, settings, firewall } };
  });
}
