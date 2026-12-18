import { describe, expect, it, vi } from "vitest";
import type { SshTarget } from "@ulixops/shared";

const lastAccess: { args: unknown } = { args: null };

vi.mock("basic-ftp", () => {
  class Client {
    ftp = { verbose: false };
    access = vi.fn(async (opts: unknown) => {
      lastAccess.args = opts;
    });
    close = vi.fn();
    list = vi.fn(async () => [
      { name: "wp-config.php", isDirectory: false, isFile: true, size: 12, modifiedAt: null },
      { name: "wp-content", isDirectory: true, isFile: false, size: 0, modifiedAt: null },
    ]);
    size = vi.fn(async () => 12);
    pwd = vi.fn(async () => "/");
    cd = vi.fn(async () => undefined);
    downloadTo = vi.fn(
      async (writable: {
        end?: () => void;
        write: (chunk: Buffer | string, encoding?: string, cb?: () => void) => void;
      }) => {
        writable.write(Buffer.from("<?php"), "utf8", () => undefined);
        writable.end?.();
      },
    );
    uploadFrom = vi.fn(async () => undefined);
    ensureDir = vi.fn(async () => undefined);
    rename = vi.fn(async () => undefined);
    remove = vi.fn(async () => undefined);
    removeDir = vi.fn(async () => undefined);
  }
  return { Client };
});

describe("connectFtp (A185)", () => {
  it("lists over FTP with normal password auth", async () => {
    const { connectFtp } = await import("./ftp");
    const target: SshTarget = {
      host: "ftp.example.com",
      port: 21,
      user: "site",
      wpPath: "/",
      credentialRef: "FILES_SFTP_TEST",
      vaultScope: "platform",
      hostKey: null,
      protocol: "ftp",
      authMode: "password",
    };
    const session = await connectFtp(target, "secret");
    const sftp = await session.sftp();
    const entries = await sftp.listDir("/");
    expect(entries.map((e) => e.name).sort()).toEqual(["wp-config.php", "wp-content"]);
    expect(lastAccess.args).toMatchObject({
      host: "ftp.example.com",
      user: "site",
      password: "secret",
      secure: false,
    });
    session.close();
  });

  it("rejects key logon for FTP", async () => {
    const { connectFtp } = await import("./ftp");
    await expect(
      connectFtp(
        {
          host: "ftp.example.com",
          port: 21,
          user: "site",
          wpPath: "/",
          credentialRef: "SSH_KEY",
          vaultScope: "platform",
          hostKey: null,
          protocol: "ftp",
          authMode: "key",
        },
        "-----BEGIN KEY-----",
      ),
    ).rejects.toThrow(/Key file logon/);
  });

  it("opens FTPS with explicit TLS and anonymous credentials", async () => {
    const { connectFtp } = await import("./ftp");
    const session = await connectFtp(
      {
        host: "ftps.example.com",
        port: 21,
        user: "ignored",
        wpPath: "/",
        credentialRef: "FILES_SFTP_ANON",
        vaultScope: "platform",
        hostKey: null,
        protocol: "ftps",
        authMode: "anonymous",
      },
      "",
    );
    expect(lastAccess.args).toMatchObject({
      host: "ftps.example.com",
      user: "anonymous",
      password: "anonymous@",
      secure: true,
    });
    const sftp = await session.sftp();
    await expect(sftp.listDir("/")).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "wp-config.php" })]),
    );
    session.close();
  });
});
