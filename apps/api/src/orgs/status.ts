// When a company is read-only (A202/A204): suspended by Ulix, its subscription ended, or unpaid
// for longer than the grace period. Ulix Digital never is.
import type { Organization } from "../generated/prisma/client";

/** Unpaid companies keep working this long after the first failed payment (owner plan A199). */
export const GRACE_MS = 7 * 24 * 60 * 60 * 1000;

type OrgState = Pick<Organization, "isPlatform" | "status" | "pastDueSince">;

export function graceEndsAt(org: OrgState): Date | null {
  if (org.isPlatform || org.status !== "PAST_DUE") return null;
  return new Date((org.pastDueSince?.getTime() ?? Date.now()) + GRACE_MS);
}

export function isReadOnly(org: OrgState, now: Date): boolean {
  if (org.isPlatform) return false;
  if (org.status === "SUSPENDED" || org.status === "CANCELED") return true;
  const ends = graceEndsAt(org);
  return ends !== null && ends.getTime() <= now.getTime();
}
