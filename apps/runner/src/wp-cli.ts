// Resolve how to invoke WP-CLI on a host (A186).
// When SiteEnvironment.wpCliPhp is set, run `<php> <wpBin> …` so a shebang
// `#!/usr/bin/env php` cannot force the default CLI (which may lack mysqli).
import { type SshTarget, toArgv, WpBin } from "@ulixops/shared";
import type { SshSession } from "./ssh";

const wpBinBySession = new WeakMap<SshSession, string>();

/** Absolute path to `wp` on this SSH session (`which wp`), cached per connection. */
export async function resolveWpBin(session: SshSession): Promise<string> {
  const cached = wpBinBySession.get(session);
  if (cached) return cached;
  const result = await session.exec(["which", "wp"], 15_000);
  const candidate = result.stdout.trim().split("\n")[0]?.trim() ?? "";
  const parsed = WpBin.safeParse(candidate);
  if (result.exitCode !== 0 || !parsed.success) {
    throw new Error(
      `Could not find wp on PATH (exit ${result.exitCode}): ${result.stderr || result.stdout || candidate || "empty"}`,
    );
  }
  wpBinBySession.set(session, parsed.data);
  return parsed.data;
}

export type WpArgvOpts = {
  wpPath: string;
  wpCliPhp?: string | null;
  wpBin?: string;
};

/** Options for `toArgv` / `session.exec`, resolving `wpBin` when a PHP override is set. */
export async function wpArgvOpts(
  session: SshSession,
  target: Pick<SshTarget, "wpPath" | "wpCliPhp">,
): Promise<WpArgvOpts> {
  if (!target.wpCliPhp) return { wpPath: target.wpPath };
  return {
    wpPath: target.wpPath,
    wpCliPhp: target.wpCliPhp,
    wpBin: await resolveWpBin(session),
  };
}

export async function execWp(
  session: SshSession,
  target: Pick<SshTarget, "wpPath" | "wpCliPhp">,
  command: unknown,
  timeoutMs?: number,
) {
  const opts = await wpArgvOpts(session, target);
  return session.exec(toArgv(command, opts), timeoutMs);
}
