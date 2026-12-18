import type { ExecResult, SshTarget } from "@ulixops/shared";
import { describe, expect, it, vi } from "vitest";
import { decryptBackup } from "./backup-crypto";
import { openSnapshotDrive, uploadSnapshot } from "./snapshot-drive";
import { captureSnapshot, restoreSnapshot } from "./snapshots";
import type { SftpSession, SshSession } from "./ssh";
import { FakeDrive } from "./testing/fake-drive";
import { MemoryVault } from "./vault";
import { unzipStore, zipStore } from "./zip";

const KEY = "ab".repeat(32);
const target: SshTarget = {
  host: "test-wp",
  port: 22,
  user: "wpdev",
  wpPath: "/var/www/html",
  credentialRef: "SSH_KEY_TEST",
  vaultScope: "platform",
  hostKey: null,
};

function manifest(plugin = "hello", includesDb = false) {
  return Buffer.from(
    JSON.stringify({
      version: 1,
      plugin,
      pluginVersion: "1.0.0",
      includesDb,
      createdAt: "2026-10-29T12:00:00.000Z",
    }),
    "utf8",
  );
}

function vault(over: Record<string, string | null> = {}) {
  const v = new MemoryVault();
  const values: Record<string, string | null> = {
    GOOGLE_DRIVE_CLIENT_ID: "cid.apps.googleusercontent.com",
    GOOGLE_DRIVE_CLIENT_SECRET: "GOCSPX-secretvalue",
    GOOGLE_DRIVE_REFRESH_TOKEN: "1//refreshTOKENvalue",
    BACKUP_ENCRYPTION_KEY: KEY,
    ...over,
  };
  for (const [k, val] of Object.entries(values))
    if (val !== null) v.secrets.set(k, { value: val, at: new Date().toISOString() });
  return v;
}

const noSleep = async () => undefined;

describe("restoreSnapshot", () => {
  const drive = new FakeDrive();
  const deps = () => ({ vault: vault(), fetchImpl: drive.fetch, sleep: noSleep });
  let location = "";

  async function prep(files: Map<string, Buffer>) {
    const up = await uploadSnapshot(
      await openSnapshotDrive(deps()),
      "snapshot-bak1.zip.ulxb",
      zipStore(files),
    );
    location = up.location;
  }

  function fakeSession(opts: {
    exec?: (argv: readonly string[]) => Promise<ExecResult>;
    sftp: Partial<SftpSession> & Pick<SftpSession, "stat" | "rename" | "rmTree" | "writeFile">;
  }): SshSession {
    const sftp: SftpSession = {
      readFile: vi.fn(),
      readFileHead: vi.fn(),
      readFileTail: vi.fn(),
      mkdirp: vi.fn(),
      listDir: vi.fn(async () => []),
      readTree: vi.fn(),
      writeTree: vi.fn(),
      unlink: vi.fn(async () => undefined),
      close: vi.fn(),
      ...opts.sftp,
    };
    return {
      hostKey: `SHA256:${"B".repeat(43)}`,
      exec: opts.exec ?? (async () => ({ exitCode: 0, stdout: "", stderr: "" })),
      sftp: async () => sftp,
      close: vi.fn(),
    };
  }

  it("fails when includesDb is requested but database.sql is missing", async () => {
    await prep(
      new Map([
        ["manifest.json", manifest("hello", true)],
        ["plugin/hello.php", Buffer.from("<?php\n// Plugin Name: Hello\n")],
      ]),
    );
    const rename = vi.fn(async () => undefined);
    const rmTree = vi.fn(async () => undefined);
    const session = fakeSession({
      sftp: {
        stat: vi.fn(async (p) =>
          p.endsWith(".__ulixops_old__")
            ? { isDirectory: false, size: 1 }
            : p.endsWith("hello.php")
              ? { isDirectory: false, size: 10 }
              : null,
        ),
        rename,
        rmTree,
        writeFile: vi.fn(async () => undefined),
      },
    });
    const result = await restoreSnapshot(
      session,
      target,
      { backupId: "bak1", plugin: "hello", includesDb: true, location },
      "secret",
      deps(),
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/missing database\.sql/i);
    // Plugin upload then rolled back from bak.
    expect(rename).toHaveBeenCalled();
  });

  it("rolls plugins back and keeps bak when db.import fails", async () => {
    await prep(
      new Map([
        ["manifest.json", manifest("hello", true)],
        ["plugin/hello.php", Buffer.from("<?php\n")],
        ["database.sql", Buffer.from("SELECT 1;")],
      ]),
    );
    const paths = new Set<string>(["/var/www/html/wp-content/plugins/hello.php"]);
    const rename = vi.fn(async (from: string, to: string) => {
      paths.delete(from);
      paths.add(to);
    });
    const session = fakeSession({
      exec: async (argv) => {
        if (argv.includes("db") && argv.includes("import")) {
          return { exitCode: 1, stdout: "", stderr: "import failed" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
      sftp: {
        stat: vi.fn(async (p) => (paths.has(p) ? { isDirectory: false, size: 1 } : null)),
        rename,
        rmTree: vi.fn(async (p: string) => {
          paths.delete(p);
        }),
        writeFile: vi.fn(async (p) => {
          paths.add(p);
        }),
      },
    });
    const result = await restoreSnapshot(
      session,
      target,
      { backupId: "bak1", plugin: "hello", includesDb: true, location },
      "secret",
      deps(),
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/DB import failed/i);
    const remote = "/var/www/html/wp-content/plugins/hello.php";
    const bak = `${remote}.__ulixops_old__`;
    // On DB failure we put the pre-restore copy back (rename bak → remote).
    expect(rename.mock.calls.some(([from, to]) => from === bak && to === remote)).toBe(true);
    expect(paths.has(remote)).toBe(true);
    expect(paths.has(bak)).toBe(false);
  });

  it("returns structured failure for corrupt manifest JSON", async () => {
    await prep(
      new Map([
        ["manifest.json", Buffer.from("{not-json", "utf8")],
        ["plugin/hello.php", Buffer.from("<?php\n")],
      ]),
    );
    const session = fakeSession({
      sftp: {
        stat: vi.fn(async () => null),
        rename: vi.fn(),
        rmTree: vi.fn(),
        writeFile: vi.fn(),
      },
    });
    const result = await restoreSnapshot(
      session,
      target,
      { backupId: "bak1", plugin: "hello", includesDb: false, location },
      "secret",
      deps(),
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toBe("Snapshot manifest invalid");
  });

  it("removes the plugin when the snapshot has no plugin files (first-install rollback)", async () => {
    await prep(new Map([["manifest.json", manifest("ulixops-e2e-probe", false)]]));
    const unlink = vi.fn(async () => undefined);
    const rmTree = vi.fn(async () => undefined);
    const session = fakeSession({
      sftp: {
        stat: vi.fn(async () => null),
        rename: vi.fn(),
        rmTree,
        writeFile: vi.fn(),
        unlink,
      },
    });
    const result = await restoreSnapshot(
      session,
      target,
      { backupId: "bak1", plugin: "ulixops-e2e-probe", includesDb: false, location },
      "secret",
      deps(),
    );
    expect(result.ok).toBe(true);
    expect(result.detail).toMatch(/Removed ulixops-e2e-probe/);
    expect(rmTree).toHaveBeenCalled();
  });
});

describe("restoreSnapshot from Drive (A211)", () => {
  const session = () =>
    ({
      hostKey: `SHA256:${"B".repeat(43)}`,
      exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      sftp: async () => {
        throw new Error("must not reach the site");
      },
      close: vi.fn(),
    }) as unknown as SshSession;

  it("fails clearly when the snapshot is no longer on Drive, before touching the site", async () => {
    const drive = new FakeDrive();
    const result = await restoreSnapshot(
      session(),
      target,
      { backupId: "bak1", plugin: "hello", includesDb: false, location: "drive:gone12345" },
      "secret",
      { vault: vault(), fetchImpl: drive.fetch, sleep: noSleep },
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/no longer on Google Drive/);
  });

  it("refuses a location that is not on Drive (old local rows)", async () => {
    const drive = new FakeDrive();
    const result = await restoreSnapshot(
      session(),
      target,
      { backupId: "bak1", plugin: "hello", includesDb: false, location: "quick/bak1.bin" },
      "secret",
      { vault: vault(), fetchImpl: drive.fetch, sleep: noSleep },
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/isn't stored on Google Drive/);
  });

  it("fails with the backup-key message on a wrong key", async () => {
    const drive = new FakeDrive();
    const up = await uploadSnapshot(
      await openSnapshotDrive({ vault: vault(), fetchImpl: drive.fetch, sleep: noSleep }),
      "snapshot-bak1.zip.ulxb",
      zipStore(new Map([["manifest.json", manifest()]])),
    );
    const result = await restoreSnapshot(
      session(),
      target,
      { backupId: "bak1", plugin: "hello", includesDb: false, location: up.location },
      "secret",
      {
        vault: vault({ BACKUP_ENCRYPTION_KEY: "cd".repeat(32) }),
        fetchImpl: drive.fetch,
        sleep: noSleep,
      },
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/backup key/);
  });
});

describe("captureSnapshot to Drive only (A211)", () => {
  const files = [
    { path: "hello.php", data: Buffer.from("<?php\n/* Version: 1.2.3 */\n") },
    { path: "inc/a.php", data: Buffer.from("<?php // a") },
  ];
  function site(opts: { dumpExit?: number } = {}) {
    const calls: string[] = [];
    const sftp = {
      stat: vi.fn(async (p: string) =>
        p.endsWith("/plugins/hello") ? { isDirectory: true, size: 0 } : null,
      ),
      readTree: vi.fn(async () => files),
      readFile: vi.fn(async () => Buffer.from("-- sql")),
      unlink: vi.fn(async () => undefined),
      close: vi.fn(),
    } as unknown as SftpSession;
    const session = {
      hostKey: `SHA256:${"B".repeat(43)}`,
      exec: async (argv: readonly string[]): Promise<ExecResult> => {
        calls.push(argv.join(" "));
        return { exitCode: opts.dumpExit ?? 0, stdout: "", stderr: opts.dumpExit ? "denied" : "" };
      },
      sftp: async () => sftp,
      close: vi.fn(),
    } as unknown as SshSession;
    return { session, calls, sftp };
  }
  const opts = { backupId: "bak7", plugin: "hello", includeDb: false };

  it("uploads one encrypted file to Drive, verifies it, and returns a drive: location", async () => {
    const drive = new FakeDrive();
    const s = site();
    const r = await captureSnapshot(s.session, target, opts, "k", {
      vault: vault(),
      fetchImpl: drive.fetch,
      sleep: noSleep,
    });
    expect(r).toMatchObject({ ok: true, pluginVersion: "1.2.3", includesDb: false });
    expect(r.location).toMatch(/^drive:f\d+$|^drive:[A-Za-z0-9_-]{5,}$/);
    const id = (r.location ?? "").slice("drive:".length);
    const stored = drive.files.get(id);
    expect(stored?.name).toBe("snapshot-bak7.zip.ulxb");
    expect(stored?.data.length).toBe(r.sizeBytes);
    const zip = unzipStore(decryptBackup(stored?.data ?? Buffer.alloc(0), KEY));
    expect([...zip.keys()].sort()).toEqual([
      "manifest.json",
      "plugin/hello.php",
      "plugin/inc/a.php",
    ]);
    // Not stored in plaintext on Drive.
    expect(stored?.data.includes(Buffer.from("<?php // a"))).toBe(false);
    // In the "Quick snapshots" folder under "UlixOps Backups".
    const folder = drive.files.get(stored?.parents[0] ?? "");
    expect(folder?.name).toBe("Quick snapshots");
  });

  it("round-trips through restoreSnapshot (rollback reads only from Drive)", async () => {
    const drive = new FakeDrive();
    const cap = await captureSnapshot(site().session, target, opts, "k", {
      vault: vault(),
      fetchImpl: drive.fetch,
      sleep: noSleep,
    });
    const writeTree = vi.fn(async () => undefined);
    const sftp = {
      stat: vi.fn(async () => null),
      rename: vi.fn(),
      rmTree: vi.fn(async () => undefined),
      writeTree,
      writeFile: vi.fn(),
      unlink: vi.fn(),
      close: vi.fn(),
    } as unknown as SftpSession;
    const session = {
      hostKey: `SHA256:${"B".repeat(43)}`,
      exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      sftp: async () => sftp,
      close: vi.fn(),
    } as unknown as SshSession;
    const r = await restoreSnapshot(
      session,
      target,
      { backupId: "bak7", plugin: "hello", includesDb: false, location: cap.location ?? "" },
      "k",
      { vault: vault(), fetchImpl: drive.fetch, sleep: noSleep },
    );
    expect(r.ok).toBe(true);
    expect(writeTree).toHaveBeenCalledOnce();
  });

  it("blocks (ok:false) before reading the site when Drive isn't connected", async () => {
    const drive = new FakeDrive();
    const s = site();
    const r = await captureSnapshot(s.session, target, opts, "k", {
      vault: vault({ GOOGLE_DRIVE_REFRESH_TOKEN: null }),
      fetchImpl: drive.fetch,
      sleep: noSleep,
    });
    expect(r).toMatchObject({ ok: false, location: null });
    expect(r.detail).toMatch(/Drive isn't connected/);
    expect(s.calls).toEqual([]);
    expect(drive.files.size).toBe(0);
  });

  it("blocks when there is no backup key", async () => {
    const r = await captureSnapshot(site().session, target, opts, "k", {
      vault: vault({ BACKUP_ENCRYPTION_KEY: null }),
      fetchImpl: new FakeDrive().fetch,
      sleep: noSleep,
    });
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/backup encryption key/);
  });

  it("fails (and keeps nothing) when Drive refuses the upload", async () => {
    const drive = new FakeDrive();
    drive.failNextPuts = 1000;
    const r = await captureSnapshot(site().session, target, opts, "k", {
      vault: vault(),
      fetchImpl: drive.fetch,
      sleep: noSleep,
    });
    expect(r).toMatchObject({ ok: false, location: null, sha256: null });
    expect(r.detail).toMatch(/could not be saved to Google Drive/);
    expect([...drive.files.values()].filter((f) => !f.folder)).toHaveLength(0);
  });

  it("never leaks the Drive secrets or backup key in its result", async () => {
    const drive = new FakeDrive();
    drive.failNextPuts = 1000;
    const r = await captureSnapshot(site().session, target, opts, "k", {
      vault: vault(),
      fetchImpl: drive.fetch,
      sleep: noSleep,
    });
    const text = JSON.stringify(r);
    for (const secret of ["GOCSPX-secretvalue", "1//refreshTOKENvalue", KEY])
      expect(text).not.toContain(secret);
  });
});
