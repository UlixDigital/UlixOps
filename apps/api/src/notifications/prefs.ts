import {
  defaultNotificationPrefs,
  mergeNotificationPrefs,
  NotificationPrefs,
  type NotificationPrefs as Prefs,
} from "@ulixops/shared";
import type { Db } from "../db";
import { readOrgSetting, writeOrgSetting } from "../orgs/settings";

export const NOTIFICATION_PREFS_KEY = "notifications.prefs";

/** The company's notification preferences (A199). */
export async function readNotificationPrefs(db: Db, orgId: string): Promise<Prefs> {
  return mergeNotificationPrefs(await readOrgSetting(db, orgId, NOTIFICATION_PREFS_KEY));
}

export async function writeNotificationPrefs(
  db: Db,
  orgId: string,
  value: Prefs,
  userId: string,
): Promise<Prefs> {
  const next = NotificationPrefs.parse(value);
  // Re-merge so the stored shape always includes every known event key.
  const complete = mergeNotificationPrefs(next);
  await writeOrgSetting(db, orgId, NOTIFICATION_PREFS_KEY, complete, userId);
  return complete;
}

export { defaultNotificationPrefs };
