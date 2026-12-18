import { describe, expect, it } from "vitest";
import { detectProvider, judgeServerHealth } from "./server-health";

describe("detectProvider", () => {
  it("knows an EC2 Nitro instance from its DMI strings", () => {
    const g = detectProvider({
      sysVendor: "Amazon EC2",
      productName: "t3.xlarge",
      biosVendor: "Amazon EC2",
      hostname: "ip-10-0-1-45",
    });
    expect(g).toMatchObject({ id: "aws", confidence: "certain" });
  });
  it("knows an older Xen EC2 instance by its hypervisor id", () => {
    expect(detectProvider({ hypervisorUuid: "ec2e1916-9099", hostname: "web" }).id).toBe("aws");
  });
  it("knows OVH bare metal / VPS when a string names OVH", () => {
    const g = detectProvider({ sysVendor: "OVH", productName: "SYS-1", hostname: "ns1.ovh.net" });
    expect(g).toMatchObject({ id: "ovh", confidence: "certain" });
  });
  it("guesses OVH (probable) for a plain OpenStack guest", () => {
    const g = detectProvider({ sysVendor: "OpenStack Foundation", productName: "OpenStack Nova" });
    expect(g).toMatchObject({ id: "ovh", confidence: "probable" });
  });
  it("does not claim a cloud when the signals disagree", () => {
    expect(detectProvider({ sysVendor: "Amazon EC2", hostname: "x.ovh.net" })).toMatchObject({
      id: "other",
      confidence: "none",
    });
  });
  it("says unknown with no information, other for a named foreign vendor", () => {
    expect(detectProvider({}).id).toBe("unknown");
    expect(detectProvider({ sysVendor: "Hetzner", productName: "vServer" }).id).toBe("other");
  });
});

describe("judgeServerHealth", () => {
  const ok = {
    cpu: { usagePct: 20, load1: 0.2, load5: 0.2, load15: 0.2 },
    memory: { totalBytes: 100, usedBytes: 40, usedPct: 40, swapTotalBytes: 0, swapUsedBytes: 0 },
    disk: { totalBytes: 100, usedBytes: 40, usedPct: 40 },
    services: [],
    host: { cores: 2 },
  };
  it("is healthy when everything is calm", () => {
    expect(judgeServerHealth(ok)).toEqual({ level: "healthy", warnings: [] });
  });
  it("warns, then goes critical, and keeps the worst level", () => {
    const r = judgeServerHealth({
      ...ok,
      cpu: { ...ok.cpu, usagePct: 80 },
      disk: { ...ok.disk, usedPct: 95 },
    });
    expect(r.level).toBe("critical");
    expect(r.warnings).toHaveLength(2);
  });
  it("turns a dead service critical", () => {
    const r = judgeServerHealth({
      ...ok,
      services: [
        { key: "redis", name: "Queue", level: "critical", latencyMs: null, note: "Not answering" },
      ],
    });
    expect(r.level).toBe("critical");
  });
});
