// Fair use of the shared runner (A205): which jobs count for a company, and the per-company
// first-in-first-out slots.
import type { RunnerJob } from "@ulixops/shared";
import { describe, expect, it } from "vitest";
import { companyOfJob, KeyedLimiter } from "./fair";

const ACME = "a".repeat(25);
const target = (vaultScope: string) => ({
  host: "shop.ssh.example.test",
  port: 22,
  username: "shop",
  credentialRef: "SHOP_SSH_KEY",
  hostKey: null,
  wpPath: "/sites/shop",
  vaultScope,
});

describe("companyOfJob", () => {
  it("is the company for its SSH and vault jobs, and nobody for Ulix or hub-wide jobs", () => {
    expect(companyOfJob({ type: "site.test", target: target(ACME) } as unknown as RunnerJob)).toBe(
      ACME,
    );
    expect(
      companyOfJob({ type: "site.test", target: target("platform") } as unknown as RunnerJob),
    ).toBeNull();
    expect(companyOfJob({ type: "credentials.list", vaultScope: ACME })).toBe(ACME);
    expect(companyOfJob({ type: "credentials.list", vaultScope: "platform" })).toBeNull();
    expect(companyOfJob({ type: "dns.zones" })).toBeNull();
  });
});

describe("KeyedLimiter", () => {
  it("lets each key hold its limit and hands slots out in order", async () => {
    const limiter = new KeyedLimiter(1);
    const first = await limiter.acquire("a", 1000);
    expect(first).not.toBeNull();
    const order: string[] = [];
    const second = limiter.acquire("a", 1000).then((r) => {
      order.push("second");
      return r;
    });
    const third = limiter.acquire("a", 1000).then((r) => {
      order.push("third");
      return r;
    });
    // Another key is never held up.
    expect(await limiter.acquire("b", 10)).not.toBeNull();
    expect(limiter.inUse("a")).toBe(1);
    first?.();
    first?.(); // a second release changes nothing
    (await second)?.();
    (await third)?.();
    expect(order).toEqual(["second", "third"]);
    expect(limiter.inUse("a")).toBe(0);
  });

  it("gives up after the timeout without taking a slot later", async () => {
    const limiter = new KeyedLimiter(1);
    const held = await limiter.acquire("a", 1000);
    expect(await limiter.acquire("a", 20)).toBeNull();
    held?.();
    expect(limiter.inUse("a")).toBe(0);
    expect(await limiter.acquire("a", 20)).not.toBeNull();
  });
});
