import { ServerHealthView } from "@ulixops/shared";
import { describe, expect, it } from "vitest";
import {
  collectServerHealth,
  cpuUsagePct,
  type HostReader,
  parseCpuTimes,
  parseMemInfo,
  parseNetDev,
  probeService,
} from "./collect";

const STAT1 = "cpu  100 0 100 800 0 0 0 0\ncpu0 1 1 1 1";
const STAT2 = "cpu  200 0 200 1000 0 0 0 0\ncpu0 1 1 1 1";

describe("proc parsers", () => {
  it("computes CPU usage between two samples", () => {
    const a = parseCpuTimes(STAT1);
    const b = parseCpuTimes(STAT2);
    if (!a || !b) throw new Error("parse failed");
    expect(cpuUsagePct(a, b)).toBeCloseTo(50);
  });
  it("rejects junk", () => expect(parseCpuTimes("nonsense")).toBeNull());
  it("reads memory as total minus available", () => {
    const m = parseMemInfo(
      "MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 400 kB\nSwapTotal: 200 kB\nSwapFree: 150 kB",
    );
    expect(m).toEqual({ total: 1024000, used: 614400, swapTotal: 204800, swapUsed: 51200 });
  });
  it("sums interfaces but not loopback", () => {
    const text = `h1\nh2\n    lo: 999 1 0 0 0 0 0 0 999 1 0 0 0 0 0 0\n  eth0: 100 1 0 0 0 0 0 0 50 1 0 0 0 0 0 0`;
    expect(parseNetDev(text)).toEqual({ rx: 100, tx: 50 });
  });
});

describe("probeService", () => {
  it("reports healthy, slow and failed probes without leaking the error", async () => {
    expect((await probeService("redis", "Q", async () => undefined)).level).toBe("healthy");
    let t = 0;
    const clock = () => (t += 400);
    expect((await probeService("redis", "Q", async () => undefined, clock)).level).toBe("warning");
    const failed = await probeService("database", "DB", async () => {
      throw new Error("password=hunter2");
    });
    expect(failed).toMatchObject({ level: "critical", note: "Not answering" });
    expect(JSON.stringify(failed)).not.toContain("hunter2");
  });
});

describe("collectServerHealth", () => {
  it("builds a valid view and detects AWS from DMI", async () => {
    let reads = 0;
    const files: Record<string, string> = {
      "/proc/meminfo": "MemTotal: 1000 kB\nMemAvailable: 500 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB",
      "/proc/net/dev": "h\nh\neth0: 10 0 0 0 0 0 0 0 20 0 0 0 0 0 0 0",
      "/etc/os-release": 'PRETTY_NAME="Ubuntu 24.04 LTS"',
      "/proc/cpuinfo": "model name\t: Xeon",
      "/sys/class/dmi/id/sys_vendor": "Amazon EC2",
      "/sys/class/dmi/id/product_name": "t3.xlarge",
    };
    const reader: HostReader = {
      read: async (p) => (p === "/proc/stat" ? (reads++ === 0 ? STAT1 : STAT2) : files[p]),
      disk: async () => ({ total: 1000, free: 250 }),
      sleep: async () => undefined,
      os: {
        hostname: () => "ip-10-0-1-45",
        release: () => "6.8.0-aws",
        arch: () => "x64",
        loadavg: () => [0.1, 0.1, 0.1],
        uptime: () => 3600,
        cpus: () => [{}, {}] as ReturnType<HostReader["os"]["cpus"]>,
      },
    };
    const view = await collectServerHealth(
      reader,
      { database: async () => undefined, redis: async () => undefined },
      new Date("2026-12-14T10:00:00Z"),
    );
    expect(ServerHealthView.safeParse(view).success).toBe(true);
    expect(view.provider.id).toBe("aws");
    expect(view.host.instanceType).toBe("t3.xlarge");
    expect(view.disk.usedPct).toBeCloseTo(75);
    expect(view.memory.usedPct).toBeCloseTo(50);
    expect(view.level).toBe("healthy");
  });
});
