import { describe, expect, it } from "vitest";
import {
  assessPosture,
  cacheRatio,
  issueLines,
  planLabel,
  type CfSettings,
  postureSummary,
  statusGroup,
} from "./cloudflare";

const base: CfSettings = {
  sslMode: "strict",
  alwaysUseHttps: true,
  minTlsVersion: "1.2",
  tls13: "on",
  automaticHttpsRewrites: true,
  securityLevel: "medium",
  browserCheck: true,
  developmentMode: false,
  botFightMode: true,
  dnssec: "active",
  managedWaf: true,
  customRules: true,
};

describe("Cloudflare posture (A218)", () => {
  it("rates a hardened zone good everywhere", () => {
    const s = postureSummary(assessPosture(base));
    expect(s).toEqual({ good: 11, warn: 0, bad: 0, unknown: 0 });
  });
  it("flags weak settings", () => {
    const f = assessPosture({
      ...base,
      sslMode: "flexible",
      minTlsVersion: "1.0",
      dnssec: "pending",
      developmentMode: true,
    });
    const level = (k: string) => f.find((x) => x.key === k)?.level;
    expect(level("ssl")).toBe("bad");
    expect(level("tls")).toBe("warn");
    expect(level("dnssec")).toBe("warn");
    expect(level("dev")).toBe("warn");
  });
  it("marks unreadable values unknown, not bad", () => {
    const nulls = Object.fromEntries(
      Object.keys(base).map((k) => [k, null]),
    ) as unknown as CfSettings;
    const s = postureSummary(assessPosture(nulls));
    expect(s.bad + s.warn).toBe(0);
  });
  it("computes cache ratio and status groups", () => {
    expect(cacheRatio([])).toBeNull();
    expect(
      cacheRatio([
        {
          date: "2026-12-01",
          requests: 10,
          cachedRequests: 4,
          bytes: 0,
          cachedBytes: 0,
          threats: 0,
          uniques: 0,
        },
      ]),
    ).toBe(0.4);
    expect(statusGroup(404)).toBe("4xx");
    expect(statusGroup(101)).toBe("other");
  });
  it("lists only the not-fine findings", () => {
    const lines = issueLines(assessPosture({ ...base, sslMode: "full", dnssec: "disabled" }));
    expect(lines).toEqual(["SSL/TLS mode: Full", "DNSSEC: disabled"]);
  });
  it("names plans", () => {
    expect(planLabel("Free Website")).toEqual({ label: "Free plan", paid: false });
    expect(planLabel("Pro Website")).toEqual({ label: "Pro plan", paid: true });
    expect(planLabel("Business")).toEqual({ label: "Business plan", paid: true });
    expect(planLabel(null).paid).toBe(false);
  });
});
