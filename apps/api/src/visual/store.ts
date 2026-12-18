// PNG files for visual checks live on the shared visual-store volume (A163).
import { createReadStream } from "node:fs";
import { access, copyFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import {
  visualBaselineFileName,
  visualBaselineFingerprintFileName,
  visualFileName,
  visualFingerprintFileName,
  type VisualDevice,
} from "@ulixops/shared";

const SAFE_ID = /^[a-z0-9]{1,64}$/;
const SAFE_FILE = /^[A-Za-z0-9._-]{1,120}\.png$/;
const SAFE_SLUG = /^[A-Za-z0-9._-]{1,80}$/;
/** Per-environment baseline pictures live here; the name never matches a check id. */
export const BASELINE_FOLDER = "_baseline";

export class VisualStore {
  constructor(private readonly root: string) {}

  private checkDir(checkId: string): string {
    if (!SAFE_ID.test(checkId)) throw new Error("invalid check id");
    return path.join(this.root, checkId);
  }

  async exists(checkId: string, file: string): Promise<boolean> {
    if (!SAFE_FILE.test(file)) return false;
    try {
      await access(path.join(this.checkDir(checkId), file));
      return true;
    } catch {
      return false;
    }
  }

  open(checkId: string, file: string): Readable {
    if (!SAFE_FILE.test(file)) throw new Error("invalid file");
    return createReadStream(path.join(this.checkDir(checkId), file));
  }

  private baselineDir(environmentId: string): string {
    if (!SAFE_ID.test(environmentId)) throw new Error("invalid environment id");
    return path.join(this.root, BASELINE_FOLDER, environmentId);
  }

  /**
   * Make a check's "after" pictures the page's baseline (A220). Returns the devices copied;
   * empty when the check has no pictures for the page.
   */
  async acceptBaseline(
    checkId: string,
    environmentId: string,
    slug: string,
  ): Promise<VisualDevice[]> {
    if (!SAFE_SLUG.test(slug)) throw new Error("invalid slug");
    const dir = this.baselineDir(environmentId);
    await mkdir(dir, { recursive: true, mode: 0o750 });
    const copied: VisualDevice[] = [];
    for (const device of ["desktop", "mobile"] as const) {
      const from = visualFileName(slug, "after", device);
      if (!(await this.exists(checkId, from))) continue;
      await copyFile(
        path.join(this.checkDir(checkId), from),
        path.join(dir, visualBaselineFileName(slug, device)),
      );
      // The structure the page had in that check becomes the baseline structure too.
      const fp = visualFingerprintFileName(slug, "after", device);
      await copyFile(
        path.join(this.checkDir(checkId), fp),
        path.join(dir, visualBaselineFingerprintFileName(slug, device)),
      ).catch(() => undefined);
      copied.push(device);
    }
    return copied;
  }

  async removeCheck(checkId: string): Promise<void> {
    await rm(this.checkDir(checkId), { recursive: true, force: true });
  }

  /** Delete check folders older than `keepDays`, keeping at most `keepPerEnv` newest by mtime. */
  async purge(keepDays: number, keepNewest = 200): Promise<number> {
    let entries;
    try {
      entries = await readdir(this.root, { withFileTypes: true });
    } catch {
      return 0;
    }
    const dirs = (
      await Promise.all(
        entries
          .filter((e) => e.isDirectory() && SAFE_ID.test(e.name))
          .map(async (e) => {
            const p = path.join(this.root, e.name);
            const s = await stat(p);
            return { id: e.name, mtime: s.mtimeMs };
          }),
      )
    ).sort((a, b) => b.mtime - a.mtime);

    const cutoff = Date.now() - keepDays * 24 * 60 * 60_000;
    let removed = 0;
    for (let i = 0; i < dirs.length; i++) {
      const d = dirs[i];
      if (!d) continue;
      if (i >= keepNewest || d.mtime < cutoff) {
        await this.removeCheck(d.id);
        removed++;
      }
    }
    return removed;
  }
}
