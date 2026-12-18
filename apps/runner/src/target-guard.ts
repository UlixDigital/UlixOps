// Right before the runner connects to a company's site, check where the name really points
// (A226). The API already refuses private names when a site is saved; this catches a public
// name that resolves to a private address (and a DNS record changed after saving).
import { lookup } from "node:dns/promises";
import { companyHostProblem, companyUrlProblem, isBlockedAddress } from "@ulixops/shared";

export class BlockedTargetError extends Error {
  constructor() {
    super("That address points at a private or internal network, so UlixOps won't connect to it.");
    this.name = "BlockedTargetError";
  }
}

export type Resolver = (host: string) => Promise<string[]>;

export const dnsResolver: Resolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

export async function assertPublicHost(host: string, resolve: Resolver): Promise<void> {
  if (companyHostProblem(host) !== null) throw new BlockedTargetError();
  // IP literals were fully checked above; names must resolve only to public addresses.
  if (/^[\d.]+$/.test(host) || host.includes(":")) return;
  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    return; // does not resolve: the connection fails on its own
  }
  if (addresses.some((a) => isBlockedAddress(a))) throw new BlockedTargetError();
}

/** Company jobs only: Ulix Digital's own sites (scope "platform") may use local test hosts. */
export async function guardJobTargets(job: unknown, resolve: Resolver): Promise<void> {
  const j = job as {
    target?: { host?: string; vaultScope?: string };
    urls?: string[];
    siteUrl?: string;
  };
  const target = j.target;
  if (!target?.host || !target.vaultScope || target.vaultScope === "platform") return;
  await assertPublicHost(target.host, resolve);
  for (const url of [...(j.urls ?? []), ...(j.siteUrl ? [j.siteUrl] : [])]) {
    if (companyUrlProblem(url) !== null) throw new BlockedTargetError();
    await assertPublicHost(new URL(url).hostname, resolve);
  }
}
