// Reads the hub host's vital signs from /proc and /sys (A217). Linux only; every reader is
// injected so the parsing is tested with plain strings. Nothing here opens a connection to a site.
import { readFile, statfs } from "node:fs/promises";
import os from "node:os";
import {
  detectProvider,
  judgeServerHealth,
  type ProviderSignals,
  type ServerHealthView,
  type ServerServiceStatus,
  SERVER_HEALTH_LIMITS,
} from "@ulixops/shared";

export interface CpuTimes {
  idle: number;
  total: number;
}

/** First line of /proc/stat: "cpu  user nice system idle iowait irq softirq steal ...". */
export function parseCpuTimes(stat: string): CpuTimes | null {
  const line = stat.split("\n").find((l) => l.startsWith("cpu "));
  if (!line) return null;
  const n = line.trim().split(/\s+/).slice(1).map(Number);
  if (n.length < 5 || n.some((x) => !Number.isFinite(x))) return null;
  const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = n;
  return {
    idle: idle + iowait,
    total: user + nice + system + idle + iowait + irq + softirq + steal,
  };
}

export function cpuUsagePct(a: CpuTimes, b: CpuTimes): number {
  const total = b.total - a.total;
  if (total <= 0) return 0;
  const busy = total - (b.idle - a.idle);
  return Math.min(100, Math.max(0, (busy / total) * 100));
}

/** /proc/meminfo values are in kB. "Used" = total - available, like `free`. */
export function parseMemInfo(text: string): {
  total: number;
  used: number;
  swapTotal: number;
  swapUsed: number;
} {
  const kb = (key: string) => {
    const m = new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(text);
    return m?.[1] ? Number(m[1]) * 1024 : 0;
  };
  const total = kb("MemTotal");
  const available = text.includes("MemAvailable:") ? kb("MemAvailable") : kb("MemFree");
  const swapTotal = kb("SwapTotal");
  return {
    total,
    used: Math.max(0, total - available),
    swapTotal,
    swapUsed: Math.max(0, swapTotal - kb("SwapFree")),
  };
}

/** Sums every real interface in /proc/net/dev (not loopback). */
export function parseNetDev(text: string): { rx: number; tx: number } {
  let rx = 0;
  let tx = 0;
  for (const line of text.split("\n").slice(2)) {
    const [name, rest] = line.split(":");
    if (!name || !rest || name.trim() === "lo") continue;
    const f = rest.trim().split(/\s+/).map(Number);
    rx += f[0] ?? 0;
    tx += f[8] ?? 0;
  }
  return { rx, tx };
}

export function parseOsName(osRelease: string): string {
  const m = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(osRelease);
  return m?.[1] ?? "Linux";
}

export function parseCpuModel(cpuinfo: string): string {
  const m = /^(?:model name|Model)\s*:\s*(.+)$/m.exec(cpuinfo);
  return m?.[1]?.trim() ?? "Unknown CPU";
}

export interface HostReader {
  read(path: string): Promise<string | undefined>;
  disk(path: string): Promise<{ total: number; free: number } | undefined>;
  os: Pick<typeof os, "hostname" | "release" | "arch" | "loadavg" | "uptime" | "cpus">;
  sleep(ms: number): Promise<void>;
}

export const realHostReader: HostReader = {
  read: (path) =>
    readFile(path, "utf8").then(
      (t) => t.trim(),
      () => undefined,
    ),
  disk: async (path) => {
    try {
      const s = await statfs(path);
      return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
    } catch {
      return undefined;
    }
  },
  os,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

const DMI = "/sys/class/dmi/id";

export async function readProviderSignals(r: HostReader): Promise<ProviderSignals> {
  const [
    sysVendor,
    productName,
    productVersion,
    biosVendor,
    boardVendor,
    chassisAssetTag,
    hv,
    uuid,
  ] = await Promise.all([
    r.read(`${DMI}/sys_vendor`),
    r.read(`${DMI}/product_name`),
    r.read(`${DMI}/product_version`),
    r.read(`${DMI}/bios_vendor`),
    r.read(`${DMI}/board_vendor`),
    r.read(`${DMI}/chassis_asset_tag`),
    r.read("/sys/hypervisor/uuid"),
    r.read(`${DMI}/product_uuid`),
  ]);
  const signals: ProviderSignals = {
    sysVendor,
    productName,
    productVersion,
    biosVendor,
    boardVendor,
    chassisAssetTag,
    hypervisorUuid: hv ?? uuid,
    kernelRelease: r.os.release(),
    hostname: r.os.hostname(),
  };
  return signals;
}

export type ServiceProbe = () => Promise<void>;

/** Times a probe; slow is a warning, a throw is critical. The error text never leaves. */
export async function probeService(
  key: ServerServiceStatus["key"],
  name: string,
  probe: ServiceProbe | undefined,
  now: () => number = Date.now,
): Promise<ServerServiceStatus> {
  if (!probe)
    return { key, name, level: "warning", latencyMs: null, note: "Not connected to this check" };
  const start = now();
  try {
    await probe();
    const ms = Math.max(0, now() - start);
    return ms >= SERVER_HEALTH_LIMITS.dbSlowMs
      ? { key, name, level: "warning", latencyMs: ms, note: `Slow answer (${ms} ms)` }
      : { key, name, level: "healthy", latencyMs: ms, note: "Answering" };
  } catch {
    return { key, name, level: "critical", latencyMs: null, note: "Not answering" };
  }
}

export async function collectServerHealth(
  r: HostReader,
  probes: { database?: ServiceProbe; redis?: ServiceProbe },
  nowDate: Date,
): Promise<ServerHealthView> {
  const stat1 = parseCpuTimes((await r.read("/proc/stat")) ?? "");
  await r.sleep(250);
  const stat2 = parseCpuTimes((await r.read("/proc/stat")) ?? "");
  const [meminfo, netdev, osRelease, cpuinfo, rootDisk, services, signals] = await Promise.all([
    r.read("/proc/meminfo"),
    r.read("/proc/net/dev"),
    r.read("/etc/os-release"),
    r.read("/proc/cpuinfo"),
    r.disk("/"),
    Promise.all([
      probeService("api", "API", async () => undefined),
      probeService("database", "Database (PostgreSQL)", probes.database),
      probeService("redis", "Queue (Redis)", probes.redis),
    ]),
    readProviderSignals(r),
  ]);

  const mem = parseMemInfo(meminfo ?? "");
  const net = parseNetDev(netdev ?? "");
  const cores = Math.max(1, r.os.cpus().length);
  const [load1 = 0, load5 = 0, load15 = 0] = r.os.loadavg();
  const diskTotal = rootDisk?.total ?? 0;
  const diskUsed = rootDisk ? Math.max(0, rootDisk.total - rootDisk.free) : 0;
  const provider = detectProvider(signals);

  const view = {
    cpu: {
      usagePct: stat1 && stat2 ? cpuUsagePct(stat1, stat2) : 0,
      load1,
      load5,
      load15,
    },
    memory: {
      totalBytes: mem.total,
      usedBytes: mem.used,
      usedPct: mem.total > 0 ? (mem.used / mem.total) * 100 : 0,
      swapTotalBytes: mem.swapTotal,
      swapUsedBytes: mem.swapUsed,
    },
    disk: {
      totalBytes: diskTotal,
      usedBytes: diskUsed,
      usedPct: diskTotal > 0 ? (diskUsed / diskTotal) * 100 : 0,
    },
    services,
    host: { cores },
  };
  const { level, warnings } = judgeServerHealth(view);

  return {
    collectedAt: nowDate.toISOString(),
    provider,
    host: {
      hostname: r.os.hostname(),
      os: parseOsName(osRelease ?? ""),
      kernel: r.os.release(),
      arch: r.os.arch(),
      cpuModel: parseCpuModel(cpuinfo ?? ""),
      cores,
      // On EC2 the DMI product name is the instance family only for Nitro (e.g. "t3.xlarge").
      instanceType:
        provider.id === "aws" &&
        signals.productName &&
        /^[a-z]\d\w*\.\w+$/i.test(signals.productName)
          ? signals.productName
          : null,
      uptimeSec: r.os.uptime(),
    },
    cpu: view.cpu,
    memory: view.memory,
    disk: view.disk,
    network: { rxBytes: net.rx, txBytes: net.tx },
    services,
    level,
    warnings,
  };
}
