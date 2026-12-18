// Quick snapshots exist only on Google Drive (A211): the hub keeps no local copy. The runner
// uploads and downloads them (and is the only process with the Drive credentials); the API's
// part is deleting expired or removed ones, by asking the runner to delete the Drive files.
import { DriveDeleteResult, driveFileIdOfLocation } from "@ulixops/shared";
import { vaultScopeOf } from "../orgs/platform";
import type { RunnerClient } from "../runner/client";

const DELETE_BATCH = 50;
const DELETE_TIMEOUT_MS = 120_000;

export class SnapshotStore {
  constructor(private readonly runner: Pick<RunnerClient, "run">) {}

  /** True when the location is a Drive snapshot this store can delete. */
  static isDrive(location: string): boolean {
    return driveFileIdOfLocation(location) !== null;
  }

  /**
   * Deletes the Drive files behind these locations. Returns the locations that are gone (also
   * ones that never lived on Drive, e.g. old local rows or "pending"). Locations that could not
   * be deleted are left out so the caller can retry later.
   */
  async removeMany(locations: readonly string[], vaultScope?: string): Promise<Set<string>> {
    const gone = new Set<string>();
    const byId = new Map<string, string[]>();
    for (const location of new Set(locations)) {
      const id = driveFileIdOfLocation(location);
      if (!id) gone.add(location);
      else byId.set(id, [...(byId.get(id) ?? []), location]);
    }
    const ids = [...byId.keys()];
    for (let at = 0; at < ids.length; at += DELETE_BATCH) {
      const batch = ids.slice(at, at + DELETE_BATCH);
      try {
        const result = DriveDeleteResult.parse(
          await this.runner.run(
            {
              type: "drive.delete",
              fileIds: batch,
              ...(vaultScope && vaultScope !== "platform" ? { vaultScope } : {}),
            },
            DELETE_TIMEOUT_MS,
          ),
        );
        for (const id of result.deleted) for (const loc of byId.get(id) ?? []) gone.add(loc);
      } catch {
        // Runner or Drive unavailable: nothing is marked gone, so it is retried next time.
      }
    }
    return gone;
  }

  /**
   * Like removeMany for rows of several companies: each company's files are deleted from its own
   * Drive (A226), never through Ulix's connection.
   */
  async removeRows(
    rows: readonly { location: string; site: { orgId: string } }[],
  ): Promise<Set<string>> {
    const byOrg = new Map<string, string[]>();
    for (const row of rows)
      byOrg.set(row.site.orgId, [...(byOrg.get(row.site.orgId) ?? []), row.location]);
    const gone = new Set<string>();
    for (const [orgId, locations] of byOrg)
      for (const location of await this.removeMany(locations, vaultScopeOf(orgId)))
        gone.add(location);
    return gone;
  }

  async remove(location: string): Promise<boolean> {
    return (await this.removeMany([location])).has(location);
  }
}
