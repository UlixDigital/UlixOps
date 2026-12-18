// Old rows that nothing reads any more (A230). Before this, notifications, scan and check
// history and DNS change history grew for ever. Conservative on purpose: anything that is
// evidence of a problem (an infected scan, changed files) stays, and the audit log and the alert
// follow-up trail are never touched (both are append-only).
import type { Db } from "../db";

const DAY_MS = 86_400_000;
const BATCH = 1000;

export const RETENTION_DAYS = {
  /** Read notifications. */
  readNotifications: 180,
  /** Unread ones that nobody ever opened. */
  anyNotification: 365,
  /** Clean, failed or cancelled malware scans and integrity checks. */
  quietScans: 365,
  /** DNS change history. */
  dnsChanges: 730,
} as const;

export interface RetentionResult {
  notifications: number;
  malwareScans: number;
  integrityChecks: number;
  dnsChanges: number;
}

/** Deletes in batches so a first big clean-up never holds a long lock. */
async function deleteInBatches(
  find: (take: number) => Promise<{ id: string }[]>,
  remove: (ids: string[]) => Promise<{ count: number }>,
): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await find(BATCH);
    if (rows.length === 0) return total;
    const { count } = await remove(rows.map((r) => r.id));
    total += count;
    if (rows.length < BATCH) return total;
  }
}

export async function pruneOldRows(db: Db, at: Date): Promise<RetentionResult> {
  const before = (days: number) => new Date(at.getTime() - days * DAY_MS);
  const notifications =
    (await deleteInBatches(
      (take) =>
        db.notification.findMany({
          where: {
            readAt: { not: null },
            createdAt: { lt: before(RETENTION_DAYS.readNotifications) },
          },
          select: { id: true },
          take,
        }),
      (ids) => db.notification.deleteMany({ where: { id: { in: ids } } }),
    )) +
    (await deleteInBatches(
      (take) =>
        db.notification.findMany({
          where: { createdAt: { lt: before(RETENTION_DAYS.anyNotification) } },
          select: { id: true },
          take,
        }),
      (ids) => db.notification.deleteMany({ where: { id: { in: ids } } }),
    ));
  const malwareScans = await deleteInBatches(
    (take) =>
      db.malwareScan.findMany({
        where: {
          status: { in: ["CLEAN", "FAILED", "CANCELLED"] },
          startedAt: { lt: before(RETENTION_DAYS.quietScans) },
        },
        select: { id: true },
        take,
      }),
    (ids) => db.malwareScan.deleteMany({ where: { id: { in: ids } } }),
  );
  const integrityChecks = await deleteInBatches(
    (take) =>
      db.integrityCheck.findMany({
        where: {
          status: { in: ["CLEAN", "FAILED"] },
          startedAt: { lt: before(RETENTION_DAYS.quietScans) },
        },
        select: { id: true },
        take,
      }),
    (ids) => db.integrityCheck.deleteMany({ where: { id: { in: ids } } }),
  );
  const dnsChanges = await deleteInBatches(
    (take) =>
      db.dnsChange.findMany({
        where: { at: { lt: before(RETENTION_DAYS.dnsChanges) } },
        select: { id: true },
        take,
      }),
    (ids) => db.dnsChange.deleteMany({ where: { id: { in: ids } } }),
  );
  return { notifications, malwareScans, integrityChecks, dnsChanges };
}

/** Runs once shortly after start and then daily; returns a stop function. */
export function startRetentionScheduler(
  db: Db,
  now: () => Date,
  opts: { firstDelayMs?: number; intervalMs?: number } = {},
): () => void {
  const run = () => {
    pruneOldRows(db, now()).catch((error) => {
      console.error(
        JSON.stringify({
          level: "error",
          msg: "retention sweep failed",
          error: error instanceof Error ? error.name : typeof error,
        }),
      );
    });
  };
  const first = setTimeout(run, opts.firstDelayMs ?? 10 * 60_000);
  const every = setInterval(run, opts.intervalMs ?? DAY_MS);
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
