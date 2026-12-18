import { PLATFORM_ORG_ID } from "../orgs/platform";
import { describe, expect, it } from "vitest";
import { sshTargetOf } from "./ssh-target";

const PIN = `SHA256:${"a".repeat(43)}`;
const FILES_PIN = `SHA256:${"b".repeat(43)}`;

const base = {
  orgId: "org_a",
  sshHost: "675970.us27.ssh.myftpupload.com",
  sshPort: 22,
  sshUser: "client_508aa22dea_675970",
  wpPath: "/html",
  credentialRef: "STEELWISE2",
  hostKey: null as string | null,
  filesSftpHost: "675970.us27.ssh.myftpupload.com",
  filesSftpPort: 22,
  filesSftpUser: "client_508aa22dea_675970",
  filesSftpProtocol: "sftp",
  filesSftpCredentialRef: "FILES_SFTP_ENV1",
  filesSftpAuthKind: "normal",
  filesSftpHostKey: FILES_PIN,
};

describe("sshTargetOf (A190)", () => {
  it("uses the Files password when SFTP Normal matches host, port, and user", () => {
    expect(sshTargetOf(base)).toMatchObject({
      host: base.sshHost,
      port: 22,
      user: base.sshUser,
      wpPath: "/html",
      credentialRef: "FILES_SFTP_ENV1",
      authMode: "password",
      hostKey: FILES_PIN,
    });
  });

  it("keeps the Overview host key when one is already pinned", () => {
    expect(sshTargetOf({ ...base, hostKey: PIN }).hostKey).toBe(PIN);
  });

  it("keeps the vault SSH key when Files is a different host", () => {
    const target = sshTargetOf({ ...base, filesSftpHost: "shop.sftp.wpengine.com" });
    expect(target.credentialRef).toBe("STEELWISE2");
    expect(target.authMode).toBeUndefined();
    expect(target.hostKey).toBeNull();
  });

  it("keeps key auth for FTP and for key logon", () => {
    expect(sshTargetOf({ ...base, filesSftpProtocol: "ftp" }).authMode).toBeUndefined();
    expect(sshTargetOf({ ...base, filesSftpAuthKind: "key" }).credentialRef).toBe("STEELWISE2");
  });

  it("stays on the SSH key when Files is unset", () => {
    expect(
      sshTargetOf({
        orgId: PLATFORM_ORG_ID,
        sshHost: base.sshHost,
        sshPort: 22,
        sshUser: base.sshUser,
        wpPath: "/html",
        credentialRef: "STEELWISE2",
        hostKey: null,
      }),
    ).toMatchObject({ credentialRef: "STEELWISE2", hostKey: null, vaultScope: "platform" });
  });

  it("scopes a company's job to its own vault secrets (A199)", () => {
    expect(sshTargetOf({ ...base, orgId: "cmacmecompanyaaaaaaaaaaaa" }).vaultScope).toBe(
      "cmacmecompanyaaaaaaaaaaaa",
    );
  });
});
