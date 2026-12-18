// The platform organization (Ulix Digital, the system owner, A199). Hub-wide events that
// belong to no company site (feeds, the backup drive, the hub itself) are filed under it.
import type { Db } from "../db";

/** Fixed id of the platform organization (migration 20261210090000_organizations). */
export const PLATFORM_ORG_ID = "org_ulix_digital";

/** The runner vault scope for a company's jobs (A199): its id, or "platform" for Ulix. */
export function vaultScopeOf(orgId: string): string {
  return orgId === PLATFORM_ORG_ID ? "platform" : orgId;
}

let cached: string | null = null;

/** Id of the one platform organization (created by the 20261210090000 migration). */
export async function platformOrgId(db: Db): Promise<string> {
  if (cached) return cached;
  const org = await db.organization.findFirst({
    where: { isPlatform: true },
    select: { id: true },
  });
  if (!org) throw new Error("platform organization missing: run the migrations");
  cached = org.id;
  return cached;
}

/** The company that owns this site; the platform org when the site is unknown. */
export async function orgOfSites(db: Db, siteIds: readonly string[]): Promise<string> {
  const first = siteIds[0];
  if (first) {
    const site = await db.site.findUnique({ where: { id: first }, select: { orgId: true } });
    if (site) return site.orgId;
  }
  return platformOrgId(db);
}
