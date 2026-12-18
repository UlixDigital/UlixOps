// Settings → Server health (A217): what the hub's own host looks like right now, and which
// cloud it runs on. Read-only; nothing here is a secret.
import { z } from "zod";

export const ServerProviderId = z.enum(["aws", "ovh", "other", "unknown"]);
export type ServerProviderId = z.infer<typeof ServerProviderId>;

export const PROVIDER_LABELS: Record<ServerProviderId, string> = {
  aws: "Amazon Web Services",
  ovh: "OVHcloud",
  other: "Other / on-premises",
  unknown: "Unknown",
};

/** Facts the host tells about itself (DMI strings, kernel, hostname). Only read, never trusted blindly. */
export interface ProviderSignals {
  sysVendor?: string;
  productName?: string;
  productVersion?: string;
  biosVendor?: string;
  boardVendor?: string;
  chassisAssetTag?: string;
  /** /sys/hypervisor/uuid or product_uuid; EC2 starts both with "ec2". */
  hypervisorUuid?: string;
  kernelRelease?: string;
  hostname?: string;
}

export const ProviderGuess = z.object({
  id: ServerProviderId,
  label: z.string(),
  /** certain: the host names the provider; probable: the evidence fits but doesn't name it. */
  confidence: z.enum(["certain", "probable", "none"]),
  evidence: z.array(z.string().max(200)).max(8),
});
export type ProviderGuess = z.infer<typeof ProviderGuess>;

const has = (value: string | undefined, pattern: RegExp) =>
  value !== undefined && pattern.test(value);

/** Works out the cloud from what the host reports about itself. Pure, so it is easy to test. */
export function detectProvider(s: ProviderSignals): ProviderGuess {
  const make = (
    id: ServerProviderId,
    confidence: ProviderGuess["confidence"],
    evidence: string[],
  ): ProviderGuess => ({ id, label: PROVIDER_LABELS[id], confidence, evidence });

  const aws: string[] = [];
  if (has(s.sysVendor, /amazon/i)) aws.push(`System vendor: ${s.sysVendor}`);
  if (has(s.biosVendor, /amazon/i)) aws.push(`BIOS vendor: ${s.biosVendor}`);
  if (has(s.productVersion, /amazon/i)) aws.push("Product version mentions Amazon");
  if (has(s.productName, /^(?:[a-z]\d[a-z]*\.|.*\bec2\b)/i)) aws.push(`Instance: ${s.productName}`);
  if (has(s.hypervisorUuid, /^ec2/i)) aws.push("EC2 hypervisor id");
  if (has(s.kernelRelease, /-aws\b/i)) aws.push(`AWS kernel: ${s.kernelRelease}`);
  if (has(s.hostname, /^ip-\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}\b/)) aws.push("EC2-style hostname");
  if (has(s.hostname, /\.compute(?:-\d)?\.amazonaws\.com$/i)) aws.push("amazonaws.com hostname");

  const ovh: string[] = [];
  for (const [name, value] of [
    ["System vendor", s.sysVendor],
    ["Product", s.productName],
    ["BIOS vendor", s.biosVendor],
    ["Board vendor", s.boardVendor],
    ["Chassis tag", s.chassisAssetTag],
    ["Hostname", s.hostname],
  ] as const)
    if (has(value, /\bovh/i)) ovh.push(`${name}: ${value}`);
  const openStack =
    has(s.sysVendor, /openstack/i) ||
    has(s.productName, /openstack/i) ||
    has(s.chassisAssetTag, /openstack/i);

  // A vendor string that names the cloud settles it; two weaker hints (e.g. kernel + hostname) too.
  const awsNamed = has(s.sysVendor, /amazon/i) || has(s.biosVendor, /amazon/i);
  if (aws.length > 0 && ovh.length === 0)
    return make("aws", awsNamed || aws.length >= 2 ? "certain" : "probable", aws);
  if (ovh.length > 0 && aws.length === 0) return make("ovh", "certain", ovh);
  if (aws.length > 0 && ovh.length > 0)
    return make("other", "none", [...aws, ...ovh, "Signals from two clouds disagree"]);
  if (openStack)
    // OVH's public cloud is OpenStack; other OpenStack clouds look the same, so this is a guess.
    return make("ovh", "probable", [
      "Runs on OpenStack, which is what OVHcloud Public Cloud uses",
      ...[s.sysVendor, s.productName].filter((v): v is string => Boolean(v)),
    ]);
  const generic = [s.sysVendor, s.productName].filter((v): v is string => Boolean(v));
  if (
    generic.length > 0 &&
    !has(s.sysVendor, /^(?:to be filled|default string|system manufacturer)/i)
  )
    return make(
      "other",
      "probable",
      generic.map((v) => `Reported: ${v}`),
    );
  return make("unknown", "none", ["The host does not say where it runs"]);
}

export const HEALTH_LEVELS = ["healthy", "warning", "critical"] as const;
export const HealthLevel = z.enum(HEALTH_LEVELS);
export type HealthLevel = z.infer<typeof HealthLevel>;

const Bytes = z.number().nonnegative();
const Pct = z.number().min(0).max(100);

export const ServerServiceStatus = z.object({
  key: z.enum(["database", "redis", "api"]),
  name: z.string(),
  level: HealthLevel,
  /** Round-trip in milliseconds, when it was timed. */
  latencyMs: z.number().nonnegative().nullable(),
  note: z.string().max(200),
});
export type ServerServiceStatus = z.infer<typeof ServerServiceStatus>;

export const ServerHealthView = z.object({
  collectedAt: z.iso.datetime(),
  provider: ProviderGuess,
  /** What the host is (never contains an IP, key or environment value). */
  host: z.object({
    hostname: z.string(),
    os: z.string(),
    kernel: z.string(),
    arch: z.string(),
    cpuModel: z.string(),
    cores: z.number().int().min(1),
    instanceType: z.string().nullable(),
    uptimeSec: z.number().nonnegative(),
  }),
  cpu: z.object({ usagePct: Pct, load1: z.number(), load5: z.number(), load15: z.number() }),
  memory: z.object({
    totalBytes: Bytes,
    usedBytes: Bytes,
    usedPct: Pct,
    swapTotalBytes: Bytes,
    swapUsedBytes: Bytes,
  }),
  disk: z.object({ totalBytes: Bytes, usedBytes: Bytes, usedPct: Pct }),
  /** Running totals; the page turns two readings into a rate. Seen from the API container. */
  network: z.object({ rxBytes: Bytes, txBytes: Bytes }),
  services: z.array(ServerServiceStatus),
  level: HealthLevel,
  warnings: z.array(z.string().max(200)).max(20),
});
export type ServerHealthView = z.infer<typeof ServerHealthView>;

/** Thresholds, in one place so the API and its tests agree. */
export const SERVER_HEALTH_LIMITS = {
  cpuWarn: 75,
  cpuCritical: 90,
  memoryWarn: 80,
  memoryCritical: 92,
  diskWarn: 80,
  diskCritical: 90,
  loadWarnPerCore: 1.5,
  dbSlowMs: 250,
} as const;

/** Turns the readings into one overall level plus plain-language reasons. */
export function judgeServerHealth(
  v: Pick<ServerHealthView, "cpu" | "memory" | "disk" | "services"> & {
    host: Pick<ServerHealthView["host"], "cores">;
  },
): { level: HealthLevel; warnings: string[] } {
  const L = SERVER_HEALTH_LIMITS;
  const warnings: string[] = [];
  let level: HealthLevel = "healthy";
  const raise = (to: HealthLevel, text: string) => {
    warnings.push(text);
    if (to === "critical" || level === "healthy") level = to;
  };
  const pct = (n: number) => `${n.toFixed(0)}%`;
  if (v.cpu.usagePct >= L.cpuCritical) raise("critical", `CPU is at ${pct(v.cpu.usagePct)}`);
  else if (v.cpu.usagePct >= L.cpuWarn) raise("warning", `CPU is at ${pct(v.cpu.usagePct)}`);
  if (v.cpu.load5 / v.host.cores >= L.loadWarnPerCore)
    raise("warning", `Load average ${v.cpu.load5.toFixed(1)} is high for ${v.host.cores} core(s)`);
  if (v.memory.usedPct >= L.memoryCritical)
    raise("critical", `Memory is ${pct(v.memory.usedPct)} full`);
  else if (v.memory.usedPct >= L.memoryWarn)
    raise("warning", `Memory is ${pct(v.memory.usedPct)} full`);
  if (v.disk.usedPct >= L.diskCritical) raise("critical", `Disk is ${pct(v.disk.usedPct)} full`);
  else if (v.disk.usedPct >= L.diskWarn) raise("warning", `Disk is ${pct(v.disk.usedPct)} full`);
  for (const s of v.services)
    if (s.level === "critical") raise("critical", `${s.name}: ${s.note}`);
    else if (s.level === "warning") raise("warning", `${s.name}: ${s.note}`);
  return { level, warnings };
}
