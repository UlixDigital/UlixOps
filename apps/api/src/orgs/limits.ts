// The hard site limit (A199): a company keeps at most `siteLimit` active (non-archived) sites.
// Ulix Digital has no limit (null). The company row is locked for the check, so two people
// adding a site at the same moment cannot both pass it.
import type { Db } from "../db";
import type { Prisma } from "../generated/prisma/client";

export async function withinSiteLimit<T>(
  db: Db,
  orgId: string,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; limit: number }> {
  return db.$transaction(async (tx) => {
    // A no-op write takes the row lock until the transaction ends.
    const org = await tx.organization.update({
      where: { id: orgId },
      data: { updatedAt: new Date() },
      select: { siteLimit: true },
    });
    if (org.siteLimit !== null) {
      const used = await tx.site.count({ where: { orgId, archived: false } });
      if (used >= org.siteLimit) return { ok: false as const, limit: org.siteLimit };
    }
    return { ok: true as const, value: await work(tx) };
  });
}
