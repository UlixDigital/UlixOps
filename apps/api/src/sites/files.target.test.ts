import { describe, expect, it } from "vitest";
import { filesConnectionConfigured, filesTargetOf } from "./files";

const empty = {
  orgId: "org_a",
  filesSftpHost: null,
  filesSftpPort: null,
  filesSftpUser: null,
  filesSftpPath: null,
  filesSftpProtocol: null,
  filesSftpCredentialRef: null,
  filesSftpAuthKind: null,
  filesSftpHostKey: null,
};

describe("filesTargetOf (A185)", () => {
  it("reports connection_required when Files connection is unset (no SSH fallback)", () => {
    expect(filesConnectionConfigured(empty)).toBe(false);
    expect(() => filesTargetOf(empty)).toThrow(/not configured/);
    // Overview SSH fields are not even on the input — site SSH cannot satisfy Files.
    expect(
      filesConnectionConfigured({
        filesSftpHost: null,
        filesSftpUser: null,
        filesSftpPath: null,
      }),
    ).toBe(false);
  });

  it("builds an SFTP Normal target from the Files connection only", () => {
    const target = filesTargetOf({
      ...empty,
      filesSftpHost: "shop.sftp.wpengine.com",
      filesSftpPort: 2222,
      filesSftpUser: "shop-ulixops",
      filesSftpPath: "/sites/shop",
      filesSftpProtocol: "sftp",
      filesSftpCredentialRef: "FILES_SFTP_ABC",
      filesSftpAuthKind: "normal",
      filesSftpHostKey: "SHA256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    expect(target).toMatchObject({
      host: "shop.sftp.wpengine.com",
      port: 2222,
      user: "shop-ulixops",
      wpPath: "/sites/shop",
      protocol: "sftp",
      authMode: "password",
      nativeSftpOnly: true,
      credentialRef: "FILES_SFTP_ABC",
    });
  });

  it("maps legacy password authKind to Normal and anonymous to FTP without host key", () => {
    expect(
      filesTargetOf({
        ...empty,
        filesSftpHost: "shop.sftp.wpengine.com",
        filesSftpPort: 2222,
        filesSftpUser: "shop",
        filesSftpPath: "/",
        filesSftpProtocol: "sftp",
        filesSftpCredentialRef: "FILES_SFTP_X",
        filesSftpAuthKind: "password",
        filesSftpHostKey: null,
      }).authMode,
    ).toBe("password");

    expect(
      filesTargetOf({
        ...empty,
        filesSftpHost: "ftp.example.com",
        filesSftpPort: 21,
        filesSftpUser: "anonymous",
        filesSftpPath: "/",
        filesSftpProtocol: "ftps",
        filesSftpCredentialRef: null,
        filesSftpAuthKind: "anonymous",
        filesSftpHostKey: "SHA256:should-be-ignored-for-ftp",
      }),
    ).toMatchObject({
      protocol: "ftps",
      authMode: "anonymous",
      user: "anonymous",
      hostKey: null,
      nativeSftpOnly: undefined,
    });
  });
});
