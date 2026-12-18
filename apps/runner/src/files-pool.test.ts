import type { SshTarget } from "@ulixops/shared";
import { describe, expect, it, vi } from "vitest";
import { FilesOpTimeoutError, FilesSessionPool } from "./files-pool";
import type { SshConnector, SshSession } from "./ssh";
import { MemoryVault } from "./vault";

const target: SshTarget = {
  host: "sftp.example.com",
  port: 2222,
  user: "site",
  wpPath: "/sites/site",
  credentialRef: "FILES_SFTP_TEST",
  vaultScope: "platform",
  hostKey: null,
  nativeSftpOnly: true,
  authMode: "password",
};

function fakeSession(): SshSession {
  return {
    hostKey: "SHA256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    sftp: async () => {
      throw new Error("unused");
    },
    close: vi.fn(),
  };
}

describe("FilesSessionPool", () => {
  it("reuses one SSH connection across calls", async () => {
    const vault = new MemoryVault();
    await vault.create("FILES_SFTP_TEST", "secret-pass");
    const connect = vi.fn(async () => fakeSession());
    const ssh: SshConnector = { connect };
    const pool = new FilesSessionPool(ssh, vault);

    await pool.withSession(target, async () => "a");
    await pool.withSession(target, async () => "b");
    await pool.withSession(target, async () => "c");

    expect(connect).toHaveBeenCalledTimes(1);
    expect(pool.size()).toBe(1);
    pool.closeAll();
    expect(pool.size()).toBe(0);
  });

  it("reconnects after a failed op drops the slot", async () => {
    const vault = new MemoryVault();
    await vault.create("FILES_SFTP_TEST", "secret-pass");
    const connect = vi.fn(async () => fakeSession());
    const ssh: SshConnector = { connect };
    const pool = new FilesSessionPool(ssh, vault);

    await expect(
      pool.withSession(target, async () => {
        throw new Error("socket dead");
      }),
    ).rejects.toThrow("socket dead");
    expect(pool.size()).toBe(0);

    await pool.withSession(target, async () => "ok");
    expect(connect).toHaveBeenCalledTimes(2);
    pool.closeAll();
  });

  it("skips the vault for anonymous logon (A185)", async () => {
    const vault = new MemoryVault();
    const read = vi.spyOn(vault, "read");
    const connect = vi.fn(async () => fakeSession());
    const ssh: SshConnector = { connect };
    const pool = new FilesSessionPool(ssh, vault);
    const anon: SshTarget = {
      host: "sftp.example.com",
      port: 22,
      user: "anonymous",
      wpPath: "/",
      credentialRef: "FILES_SFTP_ANON",
      vaultScope: "platform",
      hostKey: null,
      authMode: "anonymous",
      protocol: "sftp",
    };
    await pool.withSession(anon, async () => "ok");
    expect(read).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledTimes(1);
    pool.closeAll();
  });
});

describe("FilesSessionPool deadline (A196)", () => {
  async function poolWith(timeoutMs: number, connect: SshConnector["connect"]) {
    const vault = new MemoryVault();
    await vault.create("FILES_SFTP_TEST", "secret-pass");
    return new FilesSessionPool({ connect }, vault, Date.now, timeoutMs);
  }

  it("rejects a hung op, closes its socket and lets the next op on the same site run", async () => {
    const session = fakeSession();
    const connect = vi.fn(async () => session);
    const pool = await poolWith(30, connect);

    const hung = pool.withSession(target, () => new Promise<string>(() => undefined));
    const next = pool.withSession(target, async () => "listed");

    await expect(hung).rejects.toBeInstanceOf(FilesOpTimeoutError);
    expect(session.close).toHaveBeenCalled();
    await expect(next).resolves.toBe("listed");
    expect(connect).toHaveBeenCalledTimes(2);
    pool.closeAll();
  });

  it("closes a socket that connects after the deadline instead of pooling it", async () => {
    const late = fakeSession();
    let finishConnect!: (s: SshSession) => void;
    const connect = vi.fn(
      () =>
        new Promise<SshSession>((resolve) => {
          finishConnect = resolve;
        }),
    );
    const pool = await poolWith(20, connect);
    const use = vi.fn(async () => "never");

    await expect(pool.withSession(target, use)).rejects.toBeInstanceOf(FilesOpTimeoutError);
    finishConnect(late);
    await new Promise((r) => setTimeout(r, 10));

    expect(late.close).toHaveBeenCalled();
    expect(use).not.toHaveBeenCalled();
    expect(pool.size()).toBe(0);
    pool.closeAll();
  });

  it("does not time out an op that finishes in time", async () => {
    const pool = await poolWith(
      1_000,
      vi.fn(async () => fakeSession()),
    );
    await expect(pool.withSession(target, async () => "ok")).resolves.toBe("ok");
    expect(pool.size()).toBe(1);
    pool.closeAll();
  });
});
