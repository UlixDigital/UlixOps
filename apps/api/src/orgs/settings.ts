// Settings per company (A199). Ulix Digital (the platform org) keeps its values in the original
// `Setting` table, so the live hub's settings carry over untouched; every other company gets its
// own rows in `OrgSetting`, starting from the defaults.
import type { Db } from "../db";
import { GRACE_MS } from "./status";
import type { Prisma } from "../generated/prisma/client";
import { PLATFORM_ORG_ID } from "./platform";

export async function readOrgSetting(db: Db, orgId: string, key: string): Promise<unknown> {
  if (orgId === PLATFORM_ORG_ID) {
    return (await db.setting.findUnique({ where: { key } }))?.value;
  }
  return (await db.orgSetting.findUnique({ where: { orgId_key: { orgId, key } } }))?.value;
}

export async function writeOrgSetting(
  db: Db,
  orgId: string,
  key: string,
  value: Prisma.InputJsonValue,
  userId: string | null,
): Promise<void> {
  if (orgId === PLATFORM_ORG_ID) {
    await db.setting.upsert({
      where: { key },
      create: { key, value, updatedById: userId },
      update: { value, updatedById: userId },
    });
    return;
  }
  await db.orgSetting.upsert({
    where: { orgId_key: { orgId, key } },
    create: { orgId, key, value, updatedById: userId },
    update: { value, updatedById: userId },
  });
}

/**
 * Companies whose automatic work (scans, checks, scheduled updates) runs: Ulix Digital first,
 * then active companies and those in their payment grace period (A199, A204). Suspended,
 * cancelled, not-yet-paid and past-grace companies are skipped.
 */
export function scheduledOrgWhere(now: Date = new Date()): Prisma.OrganizationWhereInput {
  return {
    OR: [
      { isPlatform: true },
      { status: "ACTIVE" },
      // Unpaid companies only during the grace period (A204).
      { status: "PAST_DUE", pastDueSince: { gt: new Date(now.getTime() - GRACE_MS) } },
    ],
  };
}

export async function scheduledOrgIds(db: Db, now: Date = new Date()): Promise<string[]> {
  const orgs = await db.organization.findMany({
    where: scheduledOrgWhere(now),
    orderBy: [{ isPlatform: "desc" }, { createdAt: "asc" }],
    select: { id: true },
  });
  return orgs.map((o) => o.id);
}
