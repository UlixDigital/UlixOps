// Site scoping. Every user sees only the sites of their own company (A199); a CLIENT_VIEWER
// additionally sees only the sites carrying their tag (A178). There is no unscoped path for
// signed-in users: even Ulix Digital's Super Admin sees only Ulix Digital's sites.
import { isClientViewer, type SessionInfo } from "@ulixops/shared";
import type { Db } from "../db";
import type { Prisma } from "../generated/prisma/client";

export type AccessUser = Pick<SessionInfo["user"], "role" | "viewTag" | "orgId">;

export function siteWhereForUser(user: AccessUser): Prisma.SiteWhereInput {
  const org = { orgId: user.orgId };
  if (!isClientViewer(user.role)) return org;
  const tag = user.viewTag?.trim().toLowerCase() ?? "";
  // No tag configured → empty fleet (safe default; invite should always set a tag).
  if (!tag) return { ...org, id: "__no_view_tag__" };
  return { ...org, tags: { has: tag } };
}

/** Non-archived sites in the caller's scope (A178). */
export function activeSiteWhereForUser(user: AccessUser): Prisma.SiteWhereInput {
  return { archived: false, ...siteWhereForUser(user) };
}

export function environmentWhereForUser(user: AccessUser): Prisma.SiteEnvironmentWhereInput {
  return { site: activeSiteWhereForUser(user) };
}

/** The same scope for environments, archived sites included (staff screens). */
export function anyEnvironmentWhereForUser(user: AccessUser): Prisma.SiteEnvironmentWhereInput {
  return { site: siteWhereForUser(user) };
}

/** True when this site is in the user's scope. */
export function canAccessSite(
  user: AccessUser,
  site: { orgId: string; tags: string[]; archived?: boolean },
): boolean {
  if (site.orgId !== user.orgId) return false;
  if (!isClientViewer(user.role)) return true;
  const tag = user.viewTag?.trim().toLowerCase() ?? "";
  if (!tag) return false;
  if (site.archived) return false;
  return site.tags.map((t) => t.toLowerCase()).includes(tag);
}

/**
 * The site with this id if the user may see it, else null. Callers answer 404 for null,
 * so a site of another company looks exactly like one that does not exist.
 */
export async function findSiteForUser<I extends Prisma.SiteInclude | undefined = undefined>(
  db: Db,
  user: AccessUser,
  id: string,
  include?: I,
): Promise<Prisma.SiteGetPayload<{ include: I }> | null> {
  const site = await db.site.findFirst({ where: { id, ...siteWhereForUser(user) }, include });
  return site as Prisma.SiteGetPayload<{ include: I }> | null;
}

/** The environment with this id if its site is in the user's scope, else null. */
export async function findEnvironmentForUser<
  I extends Prisma.SiteEnvironmentInclude | undefined = undefined,
>(
  db: Db,
  user: AccessUser,
  id: string,
  include?: I,
): Promise<Prisma.SiteEnvironmentGetPayload<{ include: I }> | null> {
  const env = await db.siteEnvironment.findFirst({
    where: { id, site: siteWhereForUser(user) },
    include,
  });
  return env as Prisma.SiteEnvironmentGetPayload<{ include: I }> | null;
}
