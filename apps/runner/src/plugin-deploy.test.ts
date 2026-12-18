import { describe, expect, it } from "vitest";
import type { SshTarget } from "@ulixops/shared";
import { deployPlugin, extractPluginFiles } from "./plugin-deploy";
import type { SftpFile, SftpSession, SshSession } from "./ssh";
import { zipStore } from "./zip";

describe("extractPluginFiles", () => {
  it("accepts the registry layout slug/…", () => {
    const files = new Map<string, Buffer>([
      ["ulix-forms/ulix-forms.php", Buffer.from("<?php")],
      ["ulix-forms/includes/a.php", Buffer.from("a")],
    ]);
    const result = extractPluginFiles(files, "ulix-forms");
    expect(result).toMatchObject({ ok: true, kind: "dir" });
    if (result.ok && result.kind === "dir") {
      expect(result.files.map((f) => f.path).sort()).toEqual(["includes/a.php", "ulix-forms.php"]);
    }
  });

  it("accepts the snapshot layout plugin/slug/…", () => {
    const files = new Map<string, Buffer>([
      ["plugin/ulix-forms/ulix-forms.php", Buffer.from("<?php")],
      ["manifest.json", Buffer.from("{}")],
    ]);
    const result = extractPluginFiles(files, "ulix-forms");
    expect(result).toMatchObject({ ok: true, kind: "dir" });
  });

  it("refuses unexpected top-level folders", () => {
    const files = new Map<string, Buffer>([
      ["ulix-forms/a.php", Buffer.from("a")],
      ["other/b.php", Buffer.from("b")],
    ]);
    expect(extractPluginFiles(files, "ulix-forms")).toMatchObject({ ok: false });
  });
});

/** A tiny in-memory SFTP: directories are path prefixes, files hold bytes. */
class MemorySftp implements Partial<SftpSession> {
  files = new Map<string, Buffer>();
  dirs = new Set<string>();
  failWriteTree = false;
  stat(p: string) {
    if (this.dirs.has(p)) return Promise.resolve({ isDirectory: true, size: 0 });
    const f = this.files.get(p);
    return Promise.resolve(f ? { isDirectory: false, size: f.length } : null);
  }
  writeTree(dir: string, files: readonly SftpFile[]) {
    if (this.failWriteTree) return Promise.reject(new Error("disk full"));
    this.dirs.add(dir);
    for (const f of files) this.files.set(`${dir}/${f.path}`, f.data);
    return Promise.resolve();
  }
  writeFile(p: string, data: Buffer) {
    this.files.set(p, data);
    return Promise.resolve();
  }
  rename(from: string, to: string) {
    if (this.dirs.has(to) || this.files.has(to)) return Promise.reject(new Error("exists"));
    for (const d of [...this.dirs]) {
      if (d === from || d.startsWith(`${from}/`)) {
        this.dirs.delete(d);
        this.dirs.add(to + d.slice(from.length));
      }
    }
    for (const [k, v] of [...this.files]) {
      if (k === from || k.startsWith(`${from}/`)) {
        this.files.delete(k);
        this.files.set(to + k.slice(from.length), v);
      }
    }
    return Promise.resolve();
  }
  unlink(p: string) {
    this.files.delete(p);
    this.dirs.delete(p);
    return Promise.resolve();
  }
  rmTree(p: string) {
    for (const d of [...this.dirs]) if (d === p || d.startsWith(`${p}/`)) this.dirs.delete(d);
    for (const k of [...this.files.keys()]) if (k.startsWith(`${p}/`)) this.files.delete(k);
    return Promise.resolve();
  }
  close() {}
}

const target = { wpPath: "/www/wp" } as unknown as SshTarget;
const sessionFor = (sftp: MemorySftp, activateExit: number): SshSession =>
  ({
    hostKey: "k",
    exec: () => Promise.resolve({ exitCode: activateExit, stdout: "", stderr: "" }),
    sftp: () => Promise.resolve(sftp as unknown as SftpSession),
    close() {},
  }) as unknown as SshSession;

describe("deployPlugin rollback (A225)", () => {
  const live = "/www/wp/wp-content/plugins/ulix-forms";
  const zip = zipStore(new Map([["ulix-forms/ulix-forms.php", Buffer.from("<?php new")]]));
  const seed = () => {
    const sftp = new MemorySftp();
    sftp.dirs.add(live);
    sftp.files.set(`${live}/ulix-forms.php`, Buffer.from("<?php old"));
    return sftp;
  };

  it("leaves the live plugin alone when the upload fails before the swap", async () => {
    const sftp = seed();
    sftp.failWriteTree = true;
    const result = await deployPlugin(sessionFor(sftp, 0), target, {
      plugin: "ulix-forms",
      zipBytes: zip,
    });
    expect(result.ok).toBe(false);
    expect(sftp.files.get(`${live}/ulix-forms.php`)?.toString()).toBe("<?php old");
  });

  it("puts the original back when activation fails after the swap", async () => {
    const sftp = seed();
    const result = await deployPlugin(sessionFor(sftp, 1), target, {
      plugin: "ulix-forms",
      zipBytes: zip,
    });
    expect(result.ok).toBe(false);
    expect(sftp.files.get(`${live}/ulix-forms.php`)?.toString()).toBe("<?php old");
  });

  it("restores a copy a crashed deploy left aside when nothing is live", async () => {
    const sftp = new MemorySftp();
    sftp.dirs.add(`${live}.__ulixops_old__`);
    sftp.files.set(`${live}.__ulixops_old__/ulix-forms.php`, Buffer.from("<?php old"));
    sftp.failWriteTree = true;
    await deployPlugin(sessionFor(sftp, 0), target, { plugin: "ulix-forms", zipBytes: zip });
    expect(sftp.files.get(`${live}/ulix-forms.php`)?.toString()).toBe("<?php old");
  });
});
