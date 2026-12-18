// Old rows go, evidence stays (A230).
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { asAppRole, resetData, TEST_DATABASE_URL } from "../../test/db";
import { createPrisma } from "../db";
import { pruneOldRows } from "./retention";

describe.runIf(TEST_DATABASE_URL)("retention sweep (Postgres)", () => {
  const ownerUrl = TEST_DATABASE_URL ?? "";
  const db = createPrisma(asAppRole(ownerUrl));
  const NOW = new Date("2026-12-15T10:00:00Z");
  const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);

  beforeEach(async () => {
    await resetData(ownerUrl);
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("deletes old read notifications but keeps recent and unread ones", async () => {
    const user = await db.user.create({
      data: { orgId: "org_ulix_digital", email: "a@example.com", role: "ADMIN" },
    });
    const base = { userId: user.id, kind: "x", title: "t", body: "b", severity: "info" };
    await db.notification.createMany({
      data: [
        { ...base, readAt: daysAgo(200), createdAt: daysAgo(200) }, // old and read: goes
        { ...base, readAt: daysAgo(10), createdAt: daysAgo(10) }, // recent: stays
        { ...base, createdAt: daysAgo(200) }, // old but unread: stays
        { ...base, createdAt: daysAgo(400) }, // never opened for over a year: goes
      ],
    });
    const result = await pruneOldRows(db, NOW);
    expect(result.notifications).toBe(2);
    expect(await db.notification.count()).toBe(2);
  });
});
