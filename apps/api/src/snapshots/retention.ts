import {
  DEFAULT_SNAPSHOT_RETENTION_DAYS,
  MAX_SNAPSHOT_RETENTION_DAYS,
  MIN_SNAPSHOT_RETENTION_DAYS,
  SITE_JOB_STALE_MS,
  SnapshotRetentionSetting,
} from "@ulixops/shared";
import type { Db } from "../db";
import { readOrgSetting, writeOrgSetting } from "../orgs/settings";
import type { SnapshotStore } from "./store";

export const RETENTION_KEY = "snapshot.retentionDays";

/** The company's snapshot retention (A199). */
export async function readRetentionDays(db: Db, orgId: string, fallback: number): Promise<number> {
  const parsed = SnapshotRetentionSetting.safeParse(await readOrgSetting(db, orgId, RETENTION_KEY));
  if (parsed.success) return parsed.data.days;
  return clamp(fallback);
}

export async function writeRetentionDays(
  db: Db,
  orgId: string,
  days: number,
  userId: string,
): Promise<number> {
  const next = SnapshotRetentionSetting.parse({ days: clamp(days) });
  await writeOrgSetting(db, orgId, RETENTION_KEY, next, userId);
  return next.days;
}

function clamp(days: number): number {
  return Math.min(
    MAX_SNAPSHOT_RETENTION_DAYS,
    Math.max(MIN_SNAPSHOT_RETENTION_DAYS, Math.trunc(days) || DEFAULT_SNAPSHOT_RETENTION_DAYS),
  );
}

/**
 * Deletes expired READY snapshots from Google Drive and marks them EXPIRED. A snapshot whose
 * Drive file could not be deleted (Drive offline, runner down) stays READY and is retried on the
 * next call, so nothing is forgotten on Drive. Also marks stale PENDING rows as FAILED. Safe to
 * call often (list/create).
 */
export async function purgeExpired(
  db: Db,
  store: SnapshotStore,
  now: Date,
): Promise<{ expired: number; failedPending: number }> {
  const due = await db.backup.findMany({
    where: {
      status: "READY",
      expiresAt: { lte: now },
    },
    select: { id: true, location: true, site: { select: { orgId: true } } },
    take: 200,
  });
  const gone = due.length ? await store.removeRows(due) : new Set();
  const expired = due.filter((row) => gone.has(row.location));
  if (expired.length)
    await db.backup.updateMany({
      where: { id: { in: expired.map((row) => row.id) } },
      data: { status: "EXPIRED" },
    });

  const staleCutoff = new Date(now.getTime() - SITE_JOB_STALE_MS);
  const stale = await db.backup.findMany({
    where: { status: "PENDING", createdAt: { lt: staleCutoff } },
    select: { id: true, location: true, site: { select: { orgId: true } } },
    take: 200,
  });
  if (stale.length) {
    await db.backup.updateMany({
      where: { id: { in: stale.map((row) => row.id) } },
      data: { status: "FAILED" },
    });
    await store.removeRows(stale.filter((row) => row.location !== "pending"));
  }

  return { expired: expired.length, failedPending: stale.length };
}

export { DEFAULT_SNAPSHOT_RETENTION_DAYS };
