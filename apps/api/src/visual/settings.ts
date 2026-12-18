import {
  DEFAULT_VISUAL_MAX_DIFF_PERCENT,
  DEFAULT_VISUAL_MAX_PAGES,
  DEFAULT_VISUAL_PIXEL_THRESHOLD,
  DEFAULT_VISUAL_VIEWPORT_HEIGHT,
  DEFAULT_VISUAL_VIEWPORT_WIDTH,
  VisualCheckSettings,
  type VisualCheckSettings as VisualSettings,
} from "@ulixops/shared";
import type { Db } from "../db";
import { readOrgSetting, writeOrgSetting } from "../orgs/settings";

export const VISUAL_SETTINGS_KEY = "visual.check";

const DEFAULT: VisualSettings = {
  enabled: true,
  maxDiffPercent: DEFAULT_VISUAL_MAX_DIFF_PERCENT,
  pixelThreshold: DEFAULT_VISUAL_PIXEL_THRESHOLD,
  viewportWidth: DEFAULT_VISUAL_VIEWPORT_WIDTH,
  viewportHeight: DEFAULT_VISUAL_VIEWPORT_HEIGHT,
  discover: true,
  maxPages: DEFAULT_VISUAL_MAX_PAGES,
};

/** The company's visual-check settings (A199). */
export async function readVisualSettings(db: Db, orgId: string): Promise<VisualSettings> {
  const value = await readOrgSetting(db, orgId, VISUAL_SETTINGS_KEY);
  const parsed = VisualCheckSettings.safeParse(value ?? {});
  return parsed.success ? VisualCheckSettings.parse(parsed.data) : DEFAULT;
}

export async function writeVisualSettings(
  db: Db,
  orgId: string,
  value: VisualSettings,
  userId: string,
): Promise<VisualSettings> {
  const next = VisualCheckSettings.parse(value);
  await writeOrgSetting(db, orgId, VISUAL_SETTINGS_KEY, next, userId);
  return next;
}
