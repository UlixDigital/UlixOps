// Reports API (P4-4, A165).
import {
  EmailReportRequest,
  GenerateReportRequest,
  RecordId,
  ReportsOverview,
  SiteReportView,
} from "@ulixops/shared";
import { Router } from "express";
import { authorize, clientIpOf, sessionOf } from "../http/guard";
import { activeSiteWhereForUser } from "../sites/access";
import {
  emailReport,
  generateReport,
  getReport,
  ReportRangeError,
  reportPdfBuffer,
  reportsOverview,
  type ReportDeps,
} from "./service";

export function reportsRouter(deps: ReportDeps): Router {
  const router = Router();
  const canView = authorize("dashboard.view", deps);
  const canManage = authorize("settings.manage", deps);

  router.get("/overview", canView, async (req, res) => {
    const body: ReportsOverview = await reportsOverview(deps, sessionOf(req).user);
    res.json(ReportsOverview.parse(body));
  });

  router.post("/generate", canManage, async (req, res) => {
    const parsed = GenerateReportRequest.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_body" });
      return;
    }
    const { user } = sessionOf(req);
    // Archived sites are refused: regenerating would replace a good report with a FAILED one (A225).
    const site = await deps.db.site.findFirst({
      where: { id: parsed.data.siteId, ...activeSiteWhereForUser(user) },
      select: { id: true },
    });
    if (!site) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    let view;
    try {
      view = await generateReport(deps, parsed.data, {
        userId: user.id,
        ip: clientIpOf(req),
      });
    } catch (error) {
      if (error instanceof ReportRangeError) {
        res.status(400).json({ error: "bad_request" });
        return;
      }
      throw error;
    }
    res.status(201).json(SiteReportView.parse(view));
  });

  router.get("/:id", canView, async (req, res) => {
    const id = RecordId.safeParse(req.params.id);
    if (!id.success) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const view = await getReport(deps, id.data, sessionOf(req).user);
    if (!view) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json(SiteReportView.parse(view));
  });

  router.get("/:id/pdf", canView, async (req, res) => {
    const id = RecordId.safeParse(req.params.id);
    if (!id.success) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const pdf = await reportPdfBuffer(deps, id.data, sessionOf(req).user);
    if (!pdf) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${pdf.filename}"`);
    res.send(pdf.buffer);
  });

  router.post("/:id/email", canManage, async (req, res) => {
    const id = RecordId.safeParse(req.params.id);
    const body = EmailReportRequest.safeParse(req.body ?? {});
    if (!id.success || !body.success) {
      res.status(400).json({ error: "invalid_body" });
      return;
    }
    const { user } = sessionOf(req);
    const result = await emailReport(
      deps,
      id.data,
      { to: body.data.to, cc: body.data.cc, bcc: body.data.bcc },
      { userId: user.id, ip: clientIpOf(req) },
      user,
    );
    if (!result.ok) {
      const status =
        result.error === "smtp_not_configured"
          ? 503
          : result.error === "not_ready"
            ? 404
            : result.error === "no_recipients"
              ? 400
              : 502;
      res.status(status).json({ error: result.error });
      return;
    }
    res.json({ ok: true, to: result.to, cc: result.cc, bcc: result.bcc });
  });

  return router;
}
