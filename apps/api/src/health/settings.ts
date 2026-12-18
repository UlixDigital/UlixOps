import {
  DEFAULT_HEALTH_THRESHOLD_MS,
  HealthCheckSettings,
  type HealthCheckSettings as HealthSettings,
} from "@ulixops/shared";
import type { Db } from "../db";
import { readOrgSetting, writeOrgSetting } from "../orgs/settings";

export const HEALTH_SETTINGS_KEY = "health.check";

const DEFAULT: HealthSettings = {
  extraPaths: [],
  thresholdMs: DEFAULT_HEALTH_THRESHOLD_MS,
  checkErrorLog: true,
  checkWpAdmin: false,
};

/** The company's health-check settings (A199). */
export async function readHealthSettings(db: Db, orgId: string): Promise<HealthSettings> {
  const value = await readOrgSetting(db, orgId, HEALTH_SETTINGS_KEY);
  const parsed = HealthCheckSettings.safeParse(value ?? {});
  return parsed.success ? HealthCheckSettings.parse(parsed.data) : DEFAULT;
}

export async function writeHealthSettings(
  db: Db,
  orgId: string,
  value: HealthSettings,
  userId: string,
): Promise<HealthSettings> {
  const next = HealthCheckSettings.parse(value);
  await writeOrgSetting(db, orgId, HEALTH_SETTINGS_KEY, next, userId);
  return next;
}
