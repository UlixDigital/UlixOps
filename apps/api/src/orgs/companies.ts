// Companies console (A199/A202): Ulix Digital's Super Admins invite sister companies and see
// only each company's name, plan, payment status and site count. Nothing here reads or returns
// a company's sites, users (other than its Owner's email) or records.
import { randomBytes } from "node:crypto";
import { type CompanySummary, InviteCompanyRequest, SetCompanyLimitRequest } from "@ulixops/shared";
import { type NextFunction, type Request, type Response, Router } from "express";
import { z } from "zod";
import { audit } from "../audit";
import { issueSetupToken } from "../auth/service";
import type { Db } from "../db";
import type { Organization, User } from "../generated/prisma/client";
import { authorize, clientIpOf, sessionOf } from "../http/guard";

/** Company invite links last 72 hours (owner decision A199); normal setup links 24 hours. */
export const COMPANY_INVITE_MS = 72 * 60 * 60 * 1000;

const Id = z.string().regex(/^[a-z0-9]{20,40}$/);

export interface CompaniesDeps {
  db: Db;
  now: () => Date;
  sessionSecret: string;
  publicUrl: string;
}

function slugOf(name: string): string {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${base || "company"}-${randomBytes(3).toString("hex")}`;
}

export function companiesRouter(deps: CompaniesDeps): Router {
  const { db, now } = deps;
  const router = Router();

  // Ulix Digital only, and only a Super Admin (platform.manage). Anyone else: not found.
  router.use((req: Request, res: Response, next: NextFunction) => {
    if (sessionOf(req).org.isPlatform) {
      next();
      return;
    }
    res.status(404).json({ error: "not_found" });
  });
  router.use(authorize("platform.manage", deps));

  const record = (
    req: Request,
    action: string,
    org: Pick<Organization, "id" | "name">,
    meta: Record<string, string | number | null> = {},
  ) =>
    audit(
      db,
      {
        userId: sessionOf(req).user.id,
        action,
        result: "success",
        ip: clientIpOf(req),
        meta: { orgId: org.id, company: org.name, ...meta },
      },
      now(),
    );

  const inviteLink = async (ownerId: string) => {
    // Only the newest link works: earlier unused ones are closed first.
    await db.setupToken.updateMany({
      where: { userId: ownerId, usedAt: null },
      data: { usedAt: now() },
    });
    const { token, expiresAt } = await issueSetupToken(
      db,
      ownerId,
      deps.sessionSecret,
      now(),
      COMPANY_INVITE_MS,
    );
    const link = new URL("/register", deps.publicUrl);
    link.searchParams.set("token", token);
    return { registerLink: link.toString(), expiresAt: expiresAt.toISOString() };
  };

  const ownerOf = (orgId: string) =>
    db.user.findFirst({ where: { orgId, role: "OWNER" }, orderBy: { createdAt: "asc" } });

  /** A company other than Ulix Digital, or a 404. */
  async function company(req: Request, res: Response): Promise<Organization | null> {
    const id = Id.safeParse(req.params.id);
    const org = id.success
      ? await db.organization.findFirst({ where: { id: id.data, isPlatform: false } })
      : null;
    if (!org) res.status(404).json({ error: "not_found" });
    return org;
  }

  router.get("/", async (_req, res) => {
    const orgs = await db.organization.findMany({
      where: { isPlatform: false },
      orderBy: { createdAt: "desc" },
    });
    const ids = orgs.map((o) => o.id);
    const [counts, owners] = await Promise.all([
      db.site.groupBy({
        by: ["orgId"],
        where: { orgId: { in: ids }, archived: false },
        _count: { _all: true },
      }),
      db.user.findMany({
        where: { orgId: { in: ids }, role: "OWNER" },
        orderBy: { createdAt: "asc" },
        include: {
          setupTokens: {
            where: { usedAt: null, expiresAt: { gt: now() } },
            orderBy: { expiresAt: "desc" },
            take: 1,
          },
        },
      }),
    ]);
    const used = new Map(counts.map((c) => [c.orgId, c._count._all]));
    const ownerByOrg = new Map<string, (typeof owners)[number]>();
    for (const o of owners) if (!ownerByOrg.has(o.orgId)) ownerByOrg.set(o.orgId, o);
    const companies: CompanySummary[] = orgs.map((org) => {
      const owner = ownerByOrg.get(org.id);
      const registered = Boolean(owner?.passwordHash);
      return {
        id: org.id,
        name: org.name,
        status: org.status,
        plan: org.plan === "PLATFORM" ? null : org.plan,
        siteLimit: org.siteLimit,
        sitesUsed: used.get(org.id) ?? 0,
        owner: owner
          ? {
              email: owner.email,
              name: owner.name,
              registered,
              twoFactorEnabled: owner.twoFactorEnabled,
            }
          : null,
        inviteExpiresAt:
          !registered && owner?.setupTokens[0]
            ? owner.setupTokens[0].expiresAt.toISOString()
            : null,
        createdAt: org.createdAt.toISOString(),
      };
    });
    res.json({ companies });
  });

  router.post("/", async (req, res) => {
    const body = InviteCompanyRequest.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    if (await db.user.findUnique({ where: { email: body.data.email } })) {
      res.status(409).json({ error: "email_taken" });
      return;
    }
    // The company starts unpaid with no sites allowed; the plan it pays for sets the limit.
    const { org, owner } = await db.$transaction(async (tx) => {
      const org = await tx.organization.create({
        data: {
          name: body.data.companyName,
          slug: slugOf(body.data.companyName),
          status: "INCOMPLETE",
          siteLimit: 0,
        },
      });
      const owner: User = await tx.user.create({
        data: { orgId: org.id, email: body.data.email, role: "OWNER" },
      });
      return { org, owner };
    });
    const link = await inviteLink(owner.id);
    await record(req, "company.invite", org, { email: owner.email });
    res.status(201).json({ id: org.id, ...link });
  });

  router.post("/:id/invite-link", async (req, res) => {
    const org = await company(req, res);
    if (!org) return;
    const owner = await ownerOf(org.id);
    if (!owner || owner.passwordHash || org.status !== "INCOMPLETE") {
      res.status(409).json({ error: "already_registered" });
      return;
    }
    const link = await inviteLink(owner.id);
    await record(req, "company.invite_resend", org, { email: owner.email });
    res.json({ id: org.id, ...link });
  });

  /**
   * A company Owner who lost their phone or password (A230). Nobody else in the company can
   * change an Owner, and the CLI only knows the platform, so without this the company is locked
   * out. It resets the Owner's 2FA and passkeys, ends their sessions and returns a one-time
   * link (24 hours) for a new password; the Super Admin sends it to the Owner privately. Every
   * use is audited, and the Owner's company is told in its own alerts.
   */
  router.post("/:id/owner-recovery", async (req, res) => {
    const org = await company(req, res);
    if (!org) return;
    const owner = await ownerOf(org.id);
    if (!owner || !owner.passwordHash) {
      // Never signed up: the invite link is the way in.
      res.status(409).json({ error: "not_registered" });
      return;
    }
    await db.user.update({
      where: { id: owner.id },
      data: { twoFactorEnabled: false, totpSecretEnc: null, totpLastStep: null },
    });
    await db.authChallenge.updateMany({
      where: { userId: owner.id, usedAt: null },
      data: { usedAt: now() },
    });
    await db.passkey.deleteMany({ where: { userId: owner.id } });
    await db.session.updateMany({
      where: { userId: owner.id, revokedAt: null },
      data: { revokedAt: now() },
    });
    await db.setupToken.updateMany({
      where: { userId: owner.id, usedAt: null },
      data: { usedAt: now() },
    });
    const { token, expiresAt } = await issueSetupToken(db, owner.id, deps.sessionSecret, now());
    const link = new URL("/setup", deps.publicUrl);
    link.searchParams.set("token", token);
    await record(req, "company.owner_recovery", org, { email: owner.email });
    res.json({
      setupLink: link.toString(),
      expiresAt: expiresAt.toISOString(),
      email: owner.email,
    });
  });

  // For deals above 25 sites (A199): Ulix sets the limit by hand.
  router.put("/:id/limit", async (req, res) => {
    const body = SetCompanyLimitRequest.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "bad_request" });
      return;
    }
    const org = await company(req, res);
    if (!org) return;
    await db.organization.update({
      where: { id: org.id },
      data: { plan: "CUSTOM", siteLimit: body.data.siteLimit },
    });
    await record(req, "company.limit", org, {
      before: org.siteLimit,
      after: body.data.siteLimit,
    });
    res.json({ ok: true });
  });

  // Suspended: the company can still sign in and read, but changes nothing and no automatic
  // work runs for it. Its data is kept. Its people are signed out so the change applies at once.
  router.post("/:id/suspend", async (req, res) => {
    const org = await company(req, res);
    if (!org) return;
    if (org.status === "SUSPENDED") {
      res.json({ ok: true });
      return;
    }
    await db.organization.update({ where: { id: org.id }, data: { status: "SUSPENDED" } });
    await db.session.updateMany({
      where: { user: { orgId: org.id }, revokedAt: null },
      data: { revokedAt: now() },
    });
    await record(req, "company.suspend", org, { before: org.status });
    res.json({ ok: true });
  });

  router.post("/:id/resume", async (req, res) => {
    const org = await company(req, res);
    if (!org) return;
    if (org.status !== "SUSPENDED") {
      res.status(409).json({ error: "not_suspended" });
      return;
    }
    // Back to what Stripe last said (A204); without billing, active if it has a plan.
    const status = org.billingStatus ?? (org.plan ? "ACTIVE" : "INCOMPLETE");
    await db.organization.update({ where: { id: org.id }, data: { status } });
    await record(req, "company.resume", org, { after: status });
    res.json({ ok: true });
  });

  return router;
}
