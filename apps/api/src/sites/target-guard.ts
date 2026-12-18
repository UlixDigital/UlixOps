import { companyHostProblem, companyUrlProblem } from "@ulixops/shared";

/**
 * A company types the web address and server of its own sites, and the hub then connects to
 * them from inside its network. Refuse anything that points at a private or internal network
 * (A226). Ulix Digital's own sites are trusted and may use local test hosts. The runner checks
 * what each name resolves to right before connecting.
 */
export function targetNotAllowed(
  org: { isPlatform: boolean },
  inputs: { url?: string | undefined; sshHost?: string | undefined }[],
): boolean {
  if (org.isPlatform) return false;
  return inputs.some(
    (i) =>
      (i.url !== undefined && companyUrlProblem(i.url) !== null) ||
      (i.sshHost !== undefined && companyHostProblem(i.sshHost) !== null),
  );
}
