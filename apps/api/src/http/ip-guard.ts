// The IP allowlist (spec section 5) protects Ulix Digital's own team (A199). It is enforced here,
// after sign-in, instead of in the web proxy for every visitor, so companies on the hub and the
// public home page are not blocked by Ulix's office networks. Ulix users outside the list get no
// data at all: every signed-in API call answers 403.
import { allowlistPermits } from "@ulixops/shared/ip";
import type { NextFunction, Request, Response } from "express";
import type { Db } from "../db";
import { readAllowlist } from "../settings/routes";
import { clientIpOf, sessionOf } from "./guard";

const TTL_MS = 15_000;
let cached: { enabled: boolean; cidrs: string[]; at: number } | null = null;

/** Called when an Admin saves the list, so it applies to the very next request. */
export function allowlistChanged(): void {
  cached = null;
}

export function ulixIpGuard(deps: { db: Db; envAllowedIps: string[] }) {
  async function policy() {
    if (cached && Date.now() - cached.at < TTL_MS) return cached;
    const list = await readAllowlist(deps.db);
    cached = { enabled: list.enabled, cidrs: list.entries.map((e) => e.cidr), at: Date.now() };
    return cached;
  }
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!sessionOf(req).org.isPlatform) {
      next();
      return;
    }
    const { enabled, cidrs } = await policy();
    if (allowlistPermits(clientIpOf(req), { enabled, cidrs, envCidrs: deps.envAllowedIps })) {
      next();
      return;
    }
    console.warn(JSON.stringify({ event: "ip_blocked", ip: clientIpOf(req), path: req.path }));
    res.status(403).json({ error: "ip_not_allowed" });
  };
}
