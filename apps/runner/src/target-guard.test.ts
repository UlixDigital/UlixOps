import { describe, expect, it } from "vitest";
import { BlockedTargetError, guardJobTargets } from "./target-guard";

const resolveTo = (addresses: string[]) => () => Promise.resolve(addresses);
const company = (host: string, extra: object = {}) => ({
  type: "site.health",
  target: { host, vaultScope: "abcdefghij0123456789" },
  ...extra,
});

describe("guardJobTargets (A226)", () => {
  it("lets a company site that resolves to a public address through", async () => {
    await expect(
      guardJobTargets(company("client.example.com"), resolveTo(["93.184.216.34"])),
    ).resolves.toBeUndefined();
  });
  it("refuses a public name that resolves to a private or metadata address", async () => {
    for (const ip of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "::1", "fd00::1"])
      await expect(
        guardJobTargets(company("evil.example.com"), resolveTo([ip])),
      ).rejects.toBeInstanceOf(BlockedTargetError);
  });
  it("refuses hub service names and private literals without a lookup", async () => {
    for (const host of ["redis", "infisical", "localhost", "127.0.0.1", "169.254.169.254"])
      await expect(
        guardJobTargets(company(host), resolveTo(["93.184.216.34"])),
      ).rejects.toBeInstanceOf(BlockedTargetError);
  });
  it("checks the URLs a health job fetches too", async () => {
    await expect(
      guardJobTargets(
        company("client.example.com", { urls: ["http://169.254.169.254/latest/"] }),
        resolveTo(["93.184.216.34"]),
      ),
    ).rejects.toBeInstanceOf(BlockedTargetError);
  });
  it("does not limit Ulix Digital's own sites", async () => {
    await expect(
      guardJobTargets(
        { type: "site.test", target: { host: "127.0.0.1", vaultScope: "platform" } },
        resolveTo(["127.0.0.1"]),
      ),
    ).resolves.toBeUndefined();
  });
});
