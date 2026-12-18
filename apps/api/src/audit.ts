import type { Db } from "./db";
import type { Prisma } from "./generated/prisma/client";

export interface AuditEntry {
  /** Company the action happened in (A199). Worked out from the user or site when left out. */
  orgId?: string | null;
  userId?: string | null;
  action: string;
  result: string;
  ip?: string | null;
  siteIds?: string[];
  meta?: Prisma.InputJsonValue;
}

/**
 * Appends one audit row. Never put secrets (passwords, tokens, codes) in `meta`.
 * Step 3 adds the database role that makes this table insert-only.
 */
export async function audit(db: Db, entry: AuditEntry, at: Date): Promise<void> {
  await db.auditLog.create({
    data: {
      orgId: entry.orgId ?? (await orgOfEntry(db, entry)),
      userId: entry.userId ?? null,
      action: entry.action,
      result: entry.result,
      ip: entry.ip ?? null,
      siteIds: entry.siteIds ?? [],
      meta: entry.meta,
      createdAt: at,
    },
  });
}

/** The company of the acting user, else of the first site; null when neither is known. */
async function orgOfEntry(db: Db, entry: AuditEntry): Promise<string | null> {
  if (entry.userId) {
    const user = await db.user.findUnique({ where: { id: entry.userId }, select: { orgId: true } });
    if (user) return user.orgId;
  }
  const siteId = entry.siteIds?.[0];
  if (siteId) {
    const site = await db.site.findUnique({ where: { id: siteId }, select: { orgId: true } });
    if (site) return site.orgId;
  }
  return null;
}
