import { describe, expect, it } from "vitest";
import {
  defaultPortForFilesProtocol,
  FilesSftpConnection,
  FilesSftpConnectionUpdate,
  normalizeFilesLogonKind,
} from "./sites";

describe("Files connection (A185)", () => {
  it("maps legacy password authKind to normal logon", () => {
    expect(normalizeFilesLogonKind("password")).toBe("normal");
    expect(normalizeFilesLogonKind("key")).toBe("key");
    expect(normalizeFilesLogonKind("anonymous")).toBe("anonymous");
  });

  it("defaults ports by protocol", () => {
    expect(defaultPortForFilesProtocol("sftp")).toBe(2222);
    expect(defaultPortForFilesProtocol("ftp")).toBe(21);
    expect(defaultPortForFilesProtocol("ftps")).toBe(21);
  });

  it("accepts normal / key / anonymous connections", () => {
    expect(
      FilesSftpConnection.parse({
        protocol: "sftp",
        host: "shop.sftp.wpengine.com",
        port: 2222,
        user: "shop-ulixops",
        path: "/",
        logonType: "normal",
        password: "secret",
      }).logonType,
    ).toBe("normal");
    expect(
      FilesSftpConnection.parse({
        protocol: "sftp",
        host: "shop.sftp.wpengine.com",
        port: 2222,
        user: "shop",
        path: "/sites/shop",
        logonType: "key",
        credentialRef: "SSH_KEY_SHOP",
      }).logonType,
    ).toBe("key");
    expect(
      FilesSftpConnection.parse({
        protocol: "ftp",
        host: "ftp.example.com",
        port: 21,
        user: "anonymous",
        path: "/",
        logonType: "anonymous",
      }).logonType,
    ).toBe("anonymous");
  });

  it("rejects key logon on FTP and anonymous with wrong user", () => {
    expect(
      FilesSftpConnection.safeParse({
        protocol: "ftp",
        host: "ftp.example.com",
        port: 21,
        user: "u",
        path: "/",
        logonType: "key",
        credentialRef: "SSH_KEY_SHOP",
      }).success,
    ).toBe(false);
    expect(
      FilesSftpConnection.safeParse({
        protocol: "ftp",
        host: "ftp.example.com",
        port: 21,
        user: "bob",
        path: "/",
        logonType: "anonymous",
      }).success,
    ).toBe(false);
  });

  it("accepts legacy authKind bodies on update", () => {
    const parsed = FilesSftpConnectionUpdate.parse({
      authKind: "password",
      host: "shop.sftp.wpengine.com",
      port: 2222,
      user: "shop-ulixops",
      path: "/",
      password: "x",
    });
    expect(parsed).toMatchObject({ logonType: "normal", protocol: "sftp" });
  });
});
