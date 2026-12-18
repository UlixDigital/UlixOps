// Quick snapshots are Drive-only (A211): upload verification, and no local-disk access at all.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { downloadSnapshot, openSnapshotDrive, uploadSnapshot } from "./snapshot-drive";
import { FakeDrive } from "./testing/fake-drive";
import { MemoryVault, ScopedVault } from "./vault";

const KEY = "ab".repeat(32);
const noSleep = async () => undefined;

function vault() {
  const v = new MemoryVault();
  const at = new Date().toISOString();
  for (const [k, value] of Object.entries({
    GOOGLE_DRIVE_CLIENT_ID: "cid.apps.googleusercontent.com",
    GOOGLE_DRIVE_CLIENT_SECRET: "GOCSPX-secretvalue",
    GOOGLE_DRIVE_REFRESH_TOKEN: "1//refreshTOKENvalue",
    BACKUP_ENCRYPTION_KEY: KEY,
  }))
    v.secrets.set(k, { value, at });
  return v;
}

describe("snapshot Drive helpers", () => {
  it("round-trips a multi-chunk payload and deletes a copy Drive stored wrongly", async () => {
    const drive = new FakeDrive();
    const h = await openSnapshotDrive({ vault: vault(), fetchImpl: drive.fetch, sleep: noSleep });
    const plain = Buffer.alloc(2_500_000, 7);
    const up = await uploadSnapshot(h, "snapshot-x.zip.ulxb", plain);
    const id = up.location.slice("drive:".length);
    expect((await downloadSnapshot(h, id))?.equals(plain)).toBe(true);
    expect(await downloadSnapshot(h, "missing-file-id")).toBeNull();

    // Drive reports a different size than was sent: the upload is deleted, not trusted.
    const bad = new FakeDrive();
    const realFetch = bad.fetch;
    bad.fetch = async (input, init) => {
      const res = await realFetch(input, init);
      const url = new URL(String(input));
      if (
        /^\/drive\/v3\/files\/[^/]+$/.test(url.pathname) &&
        !init?.method &&
        !url.search.includes("alt=media")
      ) {
        const body = (await res.json()) as Record<string, string>;
        return new Response(JSON.stringify({ ...body, size: "1" }), { status: 200 });
      }
      return res;
    };
    const hb = await openSnapshotDrive({ vault: vault(), fetchImpl: bad.fetch, sleep: noSleep });
    await expect(uploadSnapshot(hb, "snapshot-y.zip.ulxb", plain)).rejects.toThrow(/didn't match/);
    expect([...bad.files.values()].filter((f) => !f.folder)).toHaveLength(0);
  });

  it("does not use the filesystem: snapshots are built and streamed in memory", () => {
    for (const file of ["snapshots.ts", "snapshot-drive.ts"]) {
      const src = readFileSync(path.join(import.meta.dirname, file), "utf8");
      expect(src, file).not.toMatch(/from "node:(fs|fs\/promises|os)"/);
      expect(src, file).not.toMatch(/(?<!sftp\.)\b(writeFile|createWriteStream|mkdtemp)\b/);
    }
  });
});

describe("company snapshot Drive (A226)", () => {
  const SCOPE = "abcdefghij0123456789";
  const at = new Date().toISOString();
  const platform = () => {
    const v = new MemoryVault();
    v.secrets.set("GOOGLE_DRIVE_CLIENT_ID", { value: "cid.apps.googleusercontent.com", at });
    v.secrets.set("GOOGLE_DRIVE_CLIENT_SECRET", { value: "GOCSPX-secretvalue", at });
    // Ulix's own refresh token and key: a company must never end up using these.
    v.secrets.set("GOOGLE_DRIVE_REFRESH_TOKEN", { value: "1//ULIXtoken", at });
    v.secrets.set("BACKUP_ENCRYPTION_KEY", { value: KEY, at });
    return v;
  };

  it("uses Ulix's OAuth client but only the company's own token and key", async () => {
    const raw = platform();
    raw.secrets.set(`ORG${SCOPE.toUpperCase()}__GOOGLE_DRIVE_REFRESH_TOKEN`, {
      value: "1//ACMEtoken",
      at,
    });
    raw.secrets.set(`ORG${SCOPE.toUpperCase()}__BACKUP_ENCRYPTION_KEY`, {
      value: "cd".repeat(32),
      at,
    });
    const h = await openSnapshotDrive({
      vault: new ScopedVault(raw, SCOPE),
      platformVault: raw,
    });
    expect(h.key).toBe("cd".repeat(32));
    expect(h.secrets).toContain("1//ACMEtoken");
    expect(h.secrets).not.toContain("1//ULIXtoken");
  });

  it("fails closed when the company has not connected its own Drive", async () => {
    const raw = platform();
    await expect(
      openSnapshotDrive({ vault: new ScopedVault(raw, SCOPE), platformVault: raw }),
    ).rejects.toThrow(/isn't connected/);
  });
});
