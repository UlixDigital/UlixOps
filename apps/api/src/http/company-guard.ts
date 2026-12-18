// A read-only company (suspended, cancelled, or unpaid past the grace period; A202/A204) keeps
// read access to its data but changes nothing: every write answers 403 `company_suspended`.
// People can still manage their own account, and the Owner can still pay or resubscribe
// (/billing). Ulix Digital is never affected.
import type { NextFunction, Request, Response } from "express";
import { sessionOf } from "./guard";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function companyStatusGuard(req: Request, res: Response, next: NextFunction): void {
  const { org } = sessionOf(req);
  // Without the query string, and including the bare `/account` that profile saves use (A225).
  const path = req.originalUrl.split("?")[0] ?? "";
  if (
    !org.readOnly ||
    READ_METHODS.has(req.method) ||
    path === "/account" ||
    path.startsWith("/account/") ||
    path === "/billing" ||
    path.startsWith("/billing/")
  ) {
    next();
    return;
  }
  res.status(403).json({ error: "company_suspended" });
}
