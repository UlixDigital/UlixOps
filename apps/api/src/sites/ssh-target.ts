// Build runner SshTarget from a SiteEnvironment row (A186: optional wpCliPhp; A190: Files password).
import { overviewFilesPasswordAuth, type SshTarget } from "@ulixops/shared";
import { vaultScopeOf } from "../orgs/platform";

/** The runner only uses the vault secrets of the environment's company (A199). */
export function sshTargetOf(env: {
  orgId: string;
  sshHost: string;
  sshPort: number;
  sshUser: string;
  wpPath: string;
  credentialRef: string;
  hostKey: string | null;
  wpCliPhp?: string | null;
  filesSftpHost?: string | null;
  filesSftpPort?: number | null;
  filesSftpUser?: string | null;
  filesSftpProtocol?: string | null;
  filesSftpCredentialRef?: string | null;
  filesSftpAuthKind?: string | null;
  filesSftpHostKey?: string | null;
}): SshTarget {
  const password = overviewFilesPasswordAuth(env);
  return {
    host: env.sshHost,
    port: env.sshPort,
    user: env.sshUser,
    wpPath: env.wpPath,
    credentialRef: password?.credentialRef ?? env.credentialRef,
    vaultScope: vaultScopeOf(env.orgId),
    hostKey: password ? password.hostKey : env.hostKey,
    ...(password ? { authMode: "password" as const } : {}),
    ...(env.wpCliPhp ? { wpCliPhp: env.wpCliPhp } : {}),
  };
}
