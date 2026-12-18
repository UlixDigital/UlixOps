// The environment lock stays alive while a job runs (A230).
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createPrisma } from "../db";
import { asAppRole, resetData, TEST_DATABASE_URL } from "../../test/db";
import { claimEnvLock, releaseEnvLock, startLockBeat, stopLockBeat } from "./env-lock";

describe.runIf(TEST_DATABASE_URL)("environment lock heartbeat (Postgres)", () => {
  const ownerUrl = TEST_DATABASE_URL ?? "";
  const db = createPrisma(asAppRole(ownerUrl));
  let envId = "";
  let clock = new Date("2026-12-15T10:00:00Z");
  const now = () => clock;

  beforeEach(async () => {
    await resetData(ownerUrl);
    clock = new Date("2026-12-15T10:00:00Z");
    const site = await db.site.create({
      data: {
        orgId: "org_ulix_digital",
        name: "S",
        url: "https://s.example.com",
        host: "WPENGINE",
        tags: [],
      },
    });
    const env = await db.siteEnvironment.create({
      data: {
        orgId: "org_ulix_digital",
        siteId: site.id,
        kind: "PRODUCTION",
        url: "https://s.example.com",
        sshHost: "s.ssh.example.com",
        sshPort: 22,
        sshUser: "s",
        wpPath: "/sites/s",
        credentialRef: "S_KEY",
      },
    });
    envId = env.id;
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("keeps a long job's lock fresh so nobody can take it over, and ends with release", async () => {
    const token = await claimEnvLock(db, envId, now);
    expect(token).not.toBeNull();
    // Ten minutes later the holder is still running; its beat refreshed the lock.
    clock = new Date("2026-12-15T10:10:00Z");
    startLockBeat(db, envId, token ?? "", now, 20);
    await new Promise((r) => setTimeout(r, 120));
    const lock = await db.siteEnvironmentLock.findUniqueOrThrow({
      where: { environmentId: envId },
    });
    expect(lock.lockedAt.toISOString()).toBe("2026-12-15T10:10:00.000Z");
    expect(await claimEnvLock(db, envId, now)).toBeNull(); // not stale: nobody else gets in
    await releaseEnvLock(db, envId, token ?? "");
    expect(await db.siteEnvironmentLock.count()).toBe(0);
  });

  it("lets a lock go stale once its holder is gone, and takes it over exactly once", async () => {
    const token = await claimEnvLock(db, envId, now);
    stopLockBeat(envId, token ?? ""); // the API died: no more beats
    clock = new Date("2026-12-15T10:05:00Z"); // older than the 3 minute limit
    const first = await claimEnvLock(db, envId, now);
    const second = await claimEnvLock(db, envId, now);
    expect(first).not.toBeNull();
    expect(second).toBeNull();
    await releaseEnvLock(db, envId, first ?? "");
  });
});
