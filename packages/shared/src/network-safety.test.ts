import { describe, expect, it } from "vitest";
import {
  companyHostProblem,
  companyUrlProblem,
  isBlockedAddress,
  isBlockedIPv4,
  isBlockedIPv6,
} from "./network-safety";

describe("blocked addresses (A226)", () => {
  it("blocks private, loopback, link-local and metadata IPv4", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
    ])
      expect(isBlockedIPv4(ip), ip).toBe(true);
  });
  it("allows public IPv4", () => {
    for (const ip of ["8.8.8.8", "88.223.85.205", "172.32.0.1", "172.15.0.1", "100.63.0.1"])
      expect(isBlockedIPv4(ip), ip).toBe(false);
  });
  it("blocks IPv6 loopback, ULA, link-local and embedded private IPv4", () => {
    for (const ip of [
      "::1",
      "::",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:169.254.169.254",
      "64:ff9b::a00:1",
      "2001:db8::1",
      "ff02::1",
    ])
      expect(isBlockedIPv6(ip), ip).toBe(true);
  });
  it("allows public IPv6 and rejects garbage", () => {
    expect(isBlockedIPv6("2606:4700:4700::1111")).toBe(false);
    expect(isBlockedAddress("2a00:1450:4001::200e")).toBe(false);
    expect(isBlockedIPv6("not-an-ip")).toBe(true);
    expect(isBlockedIPv4("1.2.3")).toBe(true);
  });
});

describe("companyHostProblem", () => {
  it("refuses hub service names, internal suffixes and private literals", () => {
    for (const h of [
      "redis",
      "infisical",
      "api",
      "localhost",
      "db.internal",
      "x.local",
      "printer.lan",
      "127.0.0.1",
      "169.254.169.254",
      "[::1]",
      "0x7f000001",
      "2130706433",
      "",
    ])
      expect(companyHostProblem(h), h).not.toBeNull();
  });
  it("accepts public names and addresses", () => {
    for (const h of ["example.com", "ssh.client-site.wpengine.com", "88.223.85.205", "a.b.co.uk"])
      expect(companyHostProblem(h), h).toBeNull();
  });
});

describe("companyUrlProblem", () => {
  it("checks the host of a URL", () => {
    expect(companyUrlProblem("https://example.com/")).toBeNull();
    expect(companyUrlProblem("http://169.254.169.254/latest/meta-data")).not.toBeNull();
    expect(companyUrlProblem("http://redis:6379/")).not.toBeNull();
    expect(companyUrlProblem("https://user:pw@example.com/")).not.toBeNull();
    expect(companyUrlProblem("ftp://example.com/")).not.toBeNull();
    expect(companyUrlProblem("not a url")).not.toBeNull();
  });
});
