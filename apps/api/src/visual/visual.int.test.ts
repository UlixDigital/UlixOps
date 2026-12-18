// Visual checks (A163, A220): manual checks compare every page with a stored baseline, the first
// run creates it, broken pages alert once, accepting a change updates the baseline and is
// audited, deploy checks compare with their own "before" (Postgres, stub runner, no browser).
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  RunnerJob,
  VisualCaptureResult,
  VisualPageResult,
  VisualVerdict,
} from "@ulixops/shared";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { asAppRole, resetData, TEST_DATABASE_URL, userWithSession } from "../../test/db";
import { createApp } from "../app";
import { LoginGuard, MemoryCounter } from "../auth/limits";
import { AuthService } from "../auth/service";
import { createPrisma } from "../db";
import type { NotifyInput } from "../notifications/dispatch";
import type { SecurityAlertEvent } from "../notify";
import type { RunnerClient } from "../runner/client";
import {
  failInterruptedVisualChecks,
  finishAfterVisualCheck,
  startBeforeVisualCheck,
} from "./service";
import { VisualStore } from "./store";

const SECRET = "s".repeat(64);
const MIN = 60_000;
let NOW = new Date(Date.UTC(2026, 11, 14, 12, 0, 0));

function shot(over: Partial<VisualPageResult["desktop"]> = {}): VisualPageResult["desktop"] {
  return {
    diffPercent: null,
    beforeFile: null,
    afterFile: null,
    diffFile: null,
    loadMs: 700,
    overflowPx: 0,
    baselineCreated: false,
    ...over,
  };
}

function pageResult(p: string, verdict: VisualVerdict, detail = "Looks fine."): VisualPageResult {
  const slug = p === "/" ? "home" : p.replace(/\//g, "");
  const created = verdict === "new";
  const files = {
    afterFile: `${slug}-after.png`,
    diffPercent: verdict === "changed" ? 4.2 : created ? null : 0,
    baselineCreated: created,
  };
  return {
    path: p,
    slug,
    role: p === "/" ? "home" : "extra",
    url: `https://shop.example.test${p}`,
    verdict,
    status: verdict === "broken" ? 500 : 200,
    durationMs: 700,
    detail,
    problems:
      verdict === "changed"
        ? [
            {
              kind: "structure_moved",
              severity: "change",
              device: "desktop",
              message: "The footer moved down by 80px.",
            },
          ]
        : verdict === "broken"
          ? [{ kind: "http_error", severity: "broken", device: "desktop", message: detail }]
          : [],
    desktop: shot(files),
    mobile: shot({ ...files, afterFile: `${slug}-after-mobile.png` }),
  };
}

function result(
  pages: VisualPageResult[],
  status: VisualCaptureResult["status"],
  mode: "once" | "before" | "after" = "once",
): VisualCaptureResult {
  return {
    ok: true,
    mode,
    pages,
    status,
    detail: `${pages.length} pages checked`,
    durationMs: 10,
    discovery: null,
  };
}

describe.runIf(TEST_DATABASE_URL)("visual checks (Postgres)", () => {
  const ownerUrl = TEST_DATABASE_URL ?? "";
  const db = createPrisma(asAppRole(ownerUrl));
  const now = () => NOW;
  let notices: NotifyInput[] = [];
  const notifier = {
    alert: async (_e: SecurityAlertEvent) => undefined,
    notify: async (input: NotifyInput) => {
      notices.push(input);
    },
  };
  let jobs: RunnerJob[] = [];
  /** What the next capture returns. */
  let next: VisualCaptureResult = result([], "CLEAN");
  const runner: RunnerClient = {
    run: async (job) => {
      jobs.push(job);
      return next;
    },
  };
  let storeDir = "";
  let store: VisualStore;
  const auth = new AuthService({
    db,
    guard: new LoginGuard(new MemoryCounter(now), SECRET),
    notifier,
    now,
    sessionSecret: SECRET,
    totpKey: "ab".repeat(32),
    issuer: "UlixOps",
    webauthn: { rpID: "localhost", rpName: "UlixOps", origin: "http://localhost:3000" },
    dummyPasswordHash: "unused",
  });
  const app = () =>
    createApp({ auth, db, now, notifier, runner, sessionSecret: SECRET, visualStore: store });

  const as = (token: string) => {
    const set = (r: request.Test) =>
      r.set("authorization", `Bearer ${token}`).set("x-ulix-client-ip", "203.0.113.10");
    return {
      get: (p: string) => set(request(app()).get(p)),
      post: (p: string, body: object = {}) => set(request(app()).post(p)).send(body),
      put: (p: string, body: object = {}) => set(request(app()).put(p)).send(body),
    };
  };
  const user = (role: "ADMIN" | "DEVELOPER" | "VIEWER") =>
    userWithSession(db, role, {
      sessionSecret: SECRET,
      now: NOW,
      email: `${role.toLowerCase()}@example.test`,
    });

  async function site(token: string) {
    const created = await as(token)
      .post("/sites", {
        name: "Shop",
        host: "OTHER",
        tags: [],
        production: {
          url: "https://shop.example.test",
          sshHost: "shop.ssh.example.test",
          sshPort: 22,
          sshUser: "wp",
          wpPath: "/sites/x",
          credentialRef: "X_SSH_KEY",
        },
        staging: null,
      })
      .expect(201);
    return created.body.id as string;
  }

  /** Start a manual check and wait for it (the HTTP call returns straight away). */
  async function manual(token: string, siteId: string) {
    const res = await as(token).post(`/sites/${siteId}/environments/production/visual-check`);
    if (res.status !== 202) return res;
    // The capture runs in the background; wait until the row is no longer running.
    for (let i = 0; i < 200; i++) {
      const row = await db.visualCheck.findUnique({ where: { id: res.body.checkId as string } });
      if (row && !["CAPTURING_AFTER", "PENDING"].includes(row.status)) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    // Audit and alerts are written just after the status flips.
    await new Promise((r) => setTimeout(r, 150));
    NOW = new Date(NOW.getTime() + 10 * MIN);
    return res;
  }

  async function putPictures(checkId: string, slug: string) {
    const dir = path.join(storeDir, checkId);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${slug}-after.png`), "desktop-new");
    await writeFile(path.join(dir, `${slug}-after-mobile.png`), "mobile-new");
  }

  beforeEach(async () => {
    await resetData(ownerUrl);
    NOW = new Date(Date.UTC(2026, 11, 14, 12, 0, 0));
    notices = [];
    jobs = [];
    next = result([], "CLEAN");
    storeDir = await mkdtemp(path.join(tmpdir(), "visual-int-"));
    store = new VisualStore(storeDir);
  });
  afterEach(async () => {
    await rm(storeDir, { recursive: true, force: true });
  });
  afterAll(() => db.$disconnect());

  it("first manual run checks all pages, creates the baseline and says so", async () => {
    const a = await user("ADMIN");
    const id = await site(a.token);
    next = result([pageResult("/", "new"), pageResult("/about/", "new")], "CLEAN");
    const res = await manual(a.token, id);
    expect(res.status).toBe(202);

    const job = jobs[0];
    expect(job?.type).toBe("site.visual.capture");
    if (job?.type !== "site.visual.capture") return;
    expect(job.mode).toBe("once");
    expect(job.discovery.enabled).toBe(true);
    expect(job.discovery.maxPages).toBe(25);
    expect(job.environmentId).toBeTruthy();

    const detail = await as(a.token).get(`/visual-checks/${res.body.checkId}`).expect(200);
    expect(detail.body.status).toBe("CLEAN");
    expect(detail.body.comparesWith).toBe("baseline");
    expect(detail.body.pages).toHaveLength(2);
    expect(detail.body.pages.every((p: { verdict: string }) => p.verdict === "new")).toBe(true);
    expect(await db.visualBaseline.count()).toBe(2);
    expect(await db.auditLog.count({ where: { action: "site.visual.check" } })).toBe(1);
    expect(notices).toHaveLength(0);
  });

  it("lists pages worst first and counts broken and changed pages", async () => {
    const a = await user("ADMIN");
    const id = await site(a.token);
    next = result(
      [
        pageResult("/a/", "ok"),
        pageResult("/b/", "changed"),
        pageResult("/c/", "broken", "The server answered HTTP 500 (server error)."),
        pageResult("/d/", "ok"),
      ],
      "BROKEN",
    );
    const res = await manual(a.token, id);
    const detail = await as(a.token).get(`/visual-checks/${res.body.checkId}`).expect(200);
    expect(detail.body.status).toBe("BROKEN");
    expect(detail.body.pages.map((p: { verdict: string }) => p.verdict)).toEqual([
      "broken",
      "changed",
      "ok",
      "ok",
    ]);
    const overview = await as(a.token).get("/visual-checks/overview").expect(200);
    expect(overview.body.brokenOpen).toBe(1);
    expect(overview.body.recent[0]).toMatchObject({
      brokenPages: 1,
      changedPages: 1,
      pageCount: 4,
    });
  });

  it("alerts once when a page that was fine becomes broken, not again while it stays broken", async () => {
    const a = await user("ADMIN");
    const id = await site(a.token);
    next = result([pageResult("/", "ok"), pageResult("/shop/", "ok")], "CLEAN");
    await manual(a.token, id);

    next = result(
      [pageResult("/", "ok"), pageResult("/shop/", "broken", "On mobile, the page is blank.")],
      "BROKEN",
    );
    const second = await manual(a.token, id);
    const broken = notices.filter((n) => n.kind === "visual.broken");
    expect(broken).toHaveLength(1);
    expect(broken[0]?.body).toContain("/shop/");
    expect(broken[0]?.body).toContain("blank");
    expect(broken[0]?.severity).toBe("critical");

    const detail = await as(a.token).get(`/visual-checks/${second.body.checkId}`).expect(200);
    const shop = detail.body.pages.find((p: { path: string }) => p.path === "/shop/");
    expect(shop.previousVerdict).toBe("ok");

    await manual(a.token, id);
    expect(notices.filter((n) => n.kind === "visual.broken")).toHaveLength(1);
  });

  it("accepting a changed page updates the baseline, turns the check clean and is audited", async () => {
    const a = await user("ADMIN");
    const id = await site(a.token);
    next = result([pageResult("/", "ok"), pageResult("/about/", "changed")], "CHANGED");
    const res = await manual(a.token, id);
    const checkId = res.body.checkId as string;
    await putPictures(checkId, "about");

    const accepted = await as(a.token).post(`/visual-checks/${checkId}/pages/about/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.body.status).toBe("CLEAN");
    const baselineFiles = await readdir(path.join(storeDir, "_baseline"), { recursive: true });
    expect(baselineFiles.some((f) => f.endsWith("about.desktop.png"))).toBe(true);
    expect(baselineFiles.some((f) => f.endsWith("about.mobile.png"))).toBe(true);

    const row = await db.visualCheck.findUnique({ where: { id: checkId } });
    expect(row?.status).toBe("CLEAN");
    const audit = await db.auditLog.findFirst({ where: { action: "site.visual.baseline_accept" } });
    expect(audit?.userId).toBe(a.user.id);
    expect(audit?.result).toBe("success");

    // A second accept has nothing left to accept.
    await as(a.token).post(`/visual-checks/${checkId}/pages/about/accept`).expect(409);
  });

  it("refuses to accept a broken page or a viewer's request", async () => {
    const a = await user("ADMIN");
    const v = await user("VIEWER");
    const id = await site(a.token);
    next = result([pageResult("/", "broken", "The page is blank.")], "BROKEN");
    const res = await manual(a.token, id);
    const checkId = res.body.checkId as string;
    await putPictures(checkId, "home");
    const refused = await as(a.token).post(`/visual-checks/${checkId}/pages/home/accept`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe("not_changed");
    await as(v.token).post(`/visual-checks/${checkId}/pages/home/accept`).expect(403);
  });

  it("a page whose picture differs but whose structure matches can be reviewed and accepted", async () => {
    const a = await user("ADMIN");
    const id = await site(a.token);
    const review = pageResult("/promo/", "ok");
    review.problems = [
      {
        kind: "visual_diff",
        severity: "note",
        device: "desktop",
        message:
          "Visual change, review: 12% of the picture differs, but the page structure is the same.",
      },
    ];
    next = result([pageResult("/", "ok"), review], "CLEAN");
    const res = await manual(a.token, id);
    const checkId = res.body.checkId as string;
    await putPictures(checkId, "promo");
    const done = await as(a.token).post(`/visual-checks/${checkId}/pages/promo/accept`);
    expect(done.status).toBe(200);
    const row = await db.visualPage.findFirstOrThrow({ where: { checkId, slug: "promo" } });
    expect(row.verdict).toBe("ok");
    expect(JSON.stringify(row.problems)).not.toContain("visual_diff");
    // An ordinary OK page has nothing to accept.
    await as(a.token).post(`/visual-checks/${checkId}/pages/home/accept`).expect(409);
  });

  it("refuses a selector that could end a CSS rule", async () => {
    const a = await user("ADMIN");
    const id = await site(a.token);
    await as(a.token)
      .put(`/sites/${id}/environments/production/visual-config`, {
        discover: null,
        maxPages: null,
        include: [],
        exclude: [],
        ignore: [".a{display:none}"],
      })
      .expect(400);
  });

  it("does not start a second check while one is running", async () => {
    const a = await user("ADMIN");
    const id = await site(a.token);
    const env = await db.siteEnvironment.findFirstOrThrow({ where: { siteId: id } });
    await db.visualCheck.create({
      data: {
        environmentId: env.id,
        trigger: "manual",
        status: "CAPTURING_AFTER",
        maxDiffPercent: 1,
        pixelThreshold: 0.1,
        viewportWidth: 1280,
        viewportHeight: 720,
        startedAt: NOW,
      },
    });
    const res = await as(a.token).post(`/sites/${id}/environments/production/visual-check`);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("already_running");
  });

  it("marks a check that never finished as failed", async () => {
    const a = await user("ADMIN");
    const id = await site(a.token);
    const env = await db.siteEnvironment.findFirstOrThrow({ where: { siteId: id } });
    const stale = await db.visualCheck.create({
      data: {
        environmentId: env.id,
        trigger: "manual",
        status: "CAPTURING_AFTER",
        maxDiffPercent: 1,
        pixelThreshold: 0.1,
        viewportWidth: 1280,
        viewportHeight: 720,
        startedAt: new Date(NOW.getTime() - 60 * MIN),
      },
    });
    await as(a.token).get("/visual-checks/overview").expect(200);
    expect((await db.visualCheck.findUnique({ where: { id: stale.id } }))?.status).toBe("FAILED");
  });

  it("fails checks that a restart cut off, so a new one can start", async () => {
    const a = await user("ADMIN");
    const id = await site(a.token);
    const env = await db.siteEnvironment.findFirstOrThrow({ where: { siteId: id } });
    const cut = await db.visualCheck.create({
      data: {
        environmentId: env.id,
        trigger: "manual",
        status: "CAPTURING_AFTER",
        maxDiffPercent: 1,
        pixelThreshold: 0.1,
        viewportWidth: 1280,
        viewportHeight: 720,
        startedAt: NOW,
      },
    });
    expect(await failInterruptedVisualChecks(db, now)).toBe(1);
    expect((await db.visualCheck.findUnique({ where: { id: cut.id } }))?.status).toBe("FAILED");
    next = result([pageResult("/", "new")], "CLEAN");
    expect((await manual(a.token, id)).status).toBe(202);
  });

  it("per-site page rules are validated, saved, audited and sent to the runner", async () => {
    const a = await user("ADMIN");
    const id = await site(a.token);
    const url = `/sites/${id}/environments/production/visual-config`;
    await as(a.token)
      .put(url, { discover: true, maxPages: 500, include: [], exclude: [], ignore: [] })
      .expect(400);
    await as(a.token)
      .put(url, { discover: true, maxPages: 30, include: [], exclude: ["/a?b=1"], ignore: [] })
      .expect(400);
    const saved = await as(a.token)
      .put(url, {
        discover: false,
        maxPages: 12,
        include: ["/blog/*"],
        exclude: ["/shop/*"],
        ignore: [".promo-slider", "#live-counter"],
      })
      .expect(200);
    expect(saved.body.effective).toEqual({
      enabled: false,
      maxPages: 12,
      include: ["/blog/*"],
      exclude: ["/shop/*"],
    });
    expect((await as(a.token).get(url).expect(200)).body.exclude).toEqual(["/shop/*"]);
    expect(await db.auditLog.count({ where: { action: "site.visual.config" } })).toBe(1);

    next = result([pageResult("/", "new")], "CLEAN");
    await manual(a.token, id);
    const job = jobs[0];
    if (job?.type !== "site.visual.capture") throw new Error("no job");
    expect(job.discovery).toEqual({
      enabled: false,
      maxPages: 12,
      include: ["/blog/*"],
      exclude: ["/shop/*"],
    });
    expect(job.ignore).toEqual([".promo-slider", "#live-counter"]);
    // Only admins who manage settings change the rules.
    const d = await user("DEVELOPER");
    await as(d.token)
      .put(url, { discover: null, maxPages: null, include: [], exclude: [] })
      .expect(403);
  });

  it("deploy checks compare with their own before capture and alert on broken pages", async () => {
    const a = await user("ADMIN");
    const id = await site(a.token);
    const env = await db.siteEnvironment.findFirstOrThrow({
      where: { siteId: id },
      include: { site: { select: { id: true, name: true, archived: true } } },
    });
    const deps = { db, runner, store, now, notifier };

    next = result([pageResult("/", "ok"), pageResult("/about/", "ok")], "CLEAN", "before");
    const before = await startBeforeVisualCheck(deps, env, {
      trigger: "deploy",
      userId: a.user.id,
    });
    expect(before.skipped).toBe(false);
    const first = jobs[0];
    if (first?.type !== "site.visual.capture") throw new Error("no job");
    expect(first.mode).toBe("before");
    expect(first.discovery.maxPages).toBeLessThanOrEqual(10);
    expect((await db.visualCheck.findUnique({ where: { id: before.checkId } }))?.status).toBe(
      "WAITING",
    );

    next = result(
      [pageResult("/", "ok"), pageResult("/about/", "broken", "HTTP 500")],
      "BROKEN",
      "after",
    );
    const after = await finishAfterVisualCheck(deps, env, before.checkId, { userId: a.user.id });
    expect(after.status).toBe("BROKEN");
    const second = jobs[1];
    if (second?.type !== "site.visual.capture") throw new Error("no job");
    // The same pages as before, found without another round of discovery.
    expect(second.mode).toBe("after");
    expect(second.discovery.enabled).toBe(false);
    expect(second.pages.map((p) => p.path).sort()).toEqual(["/", "/about/"]);
    expect(notices.filter((n) => n.kind === "visual.broken")).toHaveLength(1);
  });
});
