// The one-job-at-a-time lock on a site environment (A60), with a heartbeat (A230).
//
// A lock older than SITE_JOB_STALE_MS belongs to a job the API never finished, and anyone may take
// it over. Real jobs often run longer than that (a plugin update can take 7 minutes, a visual
// check 28), so without a heartbeat a second person could start WP-CLI on the same site while the
// first job was still running. The heartbeat refreshes the lock while its holder lives; if the API
// dies, the beat dies with it and the lock goes stale as before.
import { randomUUID } from "node:crypto";
import { SITE_JOB_STALE_MS } from "@ulixops/shared";
import type { Db } from "../db";
import { Prisma } from "../generated/prisma/client";

/** Well inside SITE_JOB_STALE_MS (3 min), so one missed beat is harmless. */
export const LOCK_BEAT_MS = 45_000;
/** A holder that never releases (a bug) stops being kept alive after this long. */
const MAX_HOLD_MS = 90 * 60_000;

const beats = new Map<string, NodeJS.Timeout>();
const keyOf = (environmentId: string, token: string) => `${environmentId}:${token}`;

export function startLockBeat(
  db: Db,
  environmentId: string,
  token: string,
  now: () => Date,
  beatMs = LOCK_BEAT_MS,
): void {
  const key = keyOf(environmentId, token);
  stopLockBeat(environmentId, token);
  const startedAt = Date.now();
  const timer = setInterval(() => {
    if (Date.now() - startedAt > MAX_HOLD_MS) {
      stopLockBeat(environmentId, token);
      return;
    }
    db.siteEnvironmentLock
      .updateMany({ where: { environmentId, token }, data: { lockedAt: now() } })
      .then((r) => {
        // The lock is gone or was taken over: there is nothing left to keep alive.
        if (r.count === 0) stopLockBeat(environmentId, token);
      })
      .catch(() => undefined);
  }, beatMs);
  timer.unref();
  beats.set(key, timer);
}

export function stopLockBeat(environmentId: string, token: string): void {
  const key = keyOf(environmentId, token);
  const timer = beats.get(key);
  if (timer) clearInterval(timer);
  beats.delete(key);
}

/**
 * Claims the environment for one job, atomically (A60): the lock row's primary key lets only one
 * concurrent insert win; a stale lock is taken over by one conditional update. Returns the
 * claim's token, or null when another job holds the environment. The lock stays alive until
 * `releaseEnvLock`.
 */
export async function claimEnvLock(
  db: Db,
  environmentId: string,
  now: () => Date,
): Promise<string | null> {
  const token = randomUUID();
  const at = now();
  try {
    await db.siteEnvironmentLock.create({ data: { environmentId, token, lockedAt: at } });
    startLockBeat(db, environmentId, token, now);
    return token;
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"))
      throw error;
  }
  const taken = await db.siteEnvironmentLock.updateMany({
    where: { environmentId, lockedAt: { lt: new Date(at.getTime() - SITE_JOB_STALE_MS) } },
    data: { token, lockedAt: at },
  });
  if (taken.count !== 1) return null;
  startLockBeat(db, environmentId, token, now);
  return token;
}

/** Releases a claim; a no-op if a later claimant already took over a stale lock. */
export function releaseEnvLock(db: Db, environmentId: string, token: string) {
  stopLockBeat(environmentId, token);
  return db.siteEnvironmentLock.deleteMany({ where: { environmentId, token } });
}
