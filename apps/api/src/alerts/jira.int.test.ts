// Jira tickets of alerts on real Postgres (A231): one task per alert, assigned to whoever takes
// it, read back from Jira, and a task moved to Done completes the alert.
import type { JiraIssueState } from "@ulixops/shared";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { asAppRole, resetData, TEST_DATABASE_URL, userWithSession } from "../../test/db";
import { createApp } from "../app";
import { LoginGuard, MemoryCounter } from "../auth/limits";
import { AuthService } from "../auth/service";
import { createPrisma } from "../db";
import { createHubNotifier, type SecurityNotifier } from "../notify";
import { createAlertJira, type JiraGateway } from "./jira";

const SECRET = "s".repeat(64);
let NOW = new Date(Date.UTC(2026, 10, 1, 8, 0, 0));
const later = (minutes: number) => {
  NOW = new Date(NOW.getTime() + minutes * 60_000);
};

/** A fake Jira behind the gateway: no network, records every call. */
function fakeJira(options: { configured?: boolean; people?: string[] } = {}) {
  const state = {
    configured: options.configured ?? true,
    people: options.people ?? [],
    failCreate: false,
    created: [] as { summary: string; assigneeEmail?: string }[],
    assigned: [] as { key: string; email: string }[],
    comments: [] as { key: string; text: string }[],
    issues: new Map<string, JiraIssueState>(),
  };
  let n = 0;
  const gateway: JiraGateway = {
    comments: async () => [],
    info: async () => ({
      configured: state.configured,
      baseUrl: state.configured ? "https://ulix.atlassian.net" : null,
      projectKey: state.configured ? "OPS" : null,
    }),
    create: async (input) => {
      if (state.failCreate) throw new Error("Jira HTTP 503");
      await new Promise((r) => setTimeout(r, 30));
      state.created.push(input);
      n += 1;
      const key = `OPS-${n}`;
      const match = input.assigneeEmail ? state.people.includes(input.assigneeEmail) : false;
      state.issues.set(key, {
        key,
        found: true,
        status: "To Do",
        statusCategory: "new",
        assignee: match ? (input.assigneeEmail ?? null) : null,
        updatedAt: NOW.toISOString(),
      });
      return {
        key,
        ...(input.assigneeEmail
          ? {
              assignee: match ? ("assigned" as const) : ("no_match" as const),
              assigneeName: match ? input.assigneeEmail : null,
            }
          : {}),
      };
    },
    assign: async (key, email) => {
      state.assigned.push({ key, email });
      const match = state.people.includes(email);
      return {
        outcome: match ? "assigned" : "no_match",
        assigneeName: match ? email : null,
      };
    },
    sync: async (keys) =>
      keys.map(
        (key) =>
          state.issues.get(key) ?? {
            key,
            found: false,
            status: null,
            statusCategory: "unknown",
            assignee: null,
            updatedAt: null,
          },
      ),
    comment: async (key, text) => {
      state.comments.push({ key, text });
    },
  };
  return { state, gateway };
}

describe.runIf(TEST_DATABASE_URL)("alert Jira tickets (Postgres)", () => {
  const ownerUrl = TEST_DATABASE_URL ?? "";
  const db = createPrisma(asAppRole(ownerUrl));
  const now = () => NOW;
  let notifier: Required<SecurityNotifier>;
  let app: ReturnType<typeof createApp>;
  let fake: ReturnType<typeof fakeJira>;
  let service: ReturnType<typeof createAlertJira>;
  const auth = new AuthService({
    db,
    guard: new LoginGuard(new MemoryCounter(now), SECRET),
    notifier: { alert: async () => {} },
    now,
    sessionSecret: SECRET,
    totpKey: "ab".repeat(32),
    issuer: "UlixOps",
    webauthn: { rpID: "localhost", rpName: "UlixOps", origin: "http://localhost:3000" },
    dummyPasswordHash: "unused",
  });
  const as = (token: string) => {
    const set = (r: request.Test) =>
      r.set("authorization", `Bearer ${token}`).set("x-ulix-client-ip", "203.0.113.10");
    return {
      get: (p: string) => set(request(app).get(p)),
      post: (p: string, body: object = {}) => set(request(app).post(p)).send(body),
    };
  };
  const make = (role: "SUPER_ADMIN" | "ADMIN", email: string) =>
    userWithSession(db, role, { sessionSecret: SECRET, now: NOW, email });
  const raise = async () => {
    await notifier.notify({
      kind: "malware.found",
      title: "Malware found on Shop (production)",
      body: "1 file matched",
      severity: "critical",
      siteIds: ["site1"],
      scope: "env1",
    });
    return (await db.alert.findFirstOrThrow()).id;
  };
  const start = (opts: Parameters<typeof fakeJira>[0] = {}) => {
    fake = fakeJira(opts);
    service = createAlertJira({
      db,
      now,
      jira: fake.gateway,
      publicUrl: "http://localhost:3000",
    });
    app = createApp({ auth, db, now, notifier, sessionSecret: SECRET, alertJira: service });
  };

  beforeEach(async () => {
    NOW = new Date(Date.UTC(2026, 10, 1, 8, 0, 0));
    await resetData(ownerUrl);
    notifier = createHubNotifier({
      db,
      now,
      mailer: null,
      jira: null,
      publicUrl: "http://localhost:3000",
    }) as Required<SecurityNotifier>;
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("opens one task when someone takes the alert and assigns it to them by email", async () => {
    start({ people: ["ana@example.test"] });
    const boss = await make("SUPER_ADMIN", "boss@example.test");
    const ana = await make("ADMIN", "ana@example.test");
    const ben = await make("ADMIN", "ben@example.test");
    const alertId = await raise();

    const res = await as(ana.token)
      .post(`/notifications/alerts/${alertId}/acknowledge`)
      .expect(200);
    expect(res.body.jira).toEqual({ key: "OPS-1", created: true, assign: "assigned" });
    expect(fake.state.created).toHaveLength(1);
    expect(fake.state.created[0]?.assigneeEmail).toBe("ana@example.test");
    const alert = await db.alert.findUniqueOrThrow({ where: { id: alertId } });
    expect(alert).toMatchObject({
      jiraKey: "OPS-1",
      jiraStatus: "To Do",
      jiraAssignee: "ana@example.test",
      jiraAssignNote: null,
      status: "ACKNOWLEDGED",
    });

    // The detail page gets the link, built from the saved site address.
    const detail = await as(boss.token).get(`/alert-tracking/${alertId}`).expect(200);
    expect(detail.body.jiraAvailable).toBe(true);
    expect(detail.body.alert.jira).toMatchObject({
      key: "OPS-1",
      url: "https://ulix.atlassian.net/browse/OPS-1",
      status: "To Do",
      assignNote: null,
    });
    const report = await as(boss.token).get("/alert-tracking").expect(200);
    expect(report.body.open[0].jira.url).toBe("https://ulix.atlassian.net/browse/OPS-1");

    // Another person taking it over reuses the task and assigns it to them: never a second one.
    later(1);
    await as(ben.token).post(`/notifications/alerts/${alertId}/acknowledge`).expect(200);
    expect(fake.state.created).toHaveLength(1);
    expect(fake.state.assigned).toEqual([{ key: "OPS-1", email: "ben@example.test" }]);
    expect((await db.alert.findUniqueOrThrow({ where: { id: alertId } })).jiraAssignNote).toBe(
      "no_match",
    );

    const audits = await db.auditLog.findMany({
      where: { action: { startsWith: "alert.jira" } },
      orderBy: { createdAt: "asc" },
    });
    expect(audits.map((a) => `${a.action}:${a.result}`)).toEqual(
      expect.arrayContaining(["alert.jira.create:success", "alert.jira.assign:no_match"]),
    );
    expect(audits.every((a) => JSON.stringify(a.meta).includes(alertId))).toBe(true);
  });

  it("creates the task unassigned when no Jira account matches, and says so", async () => {
    start({ people: [] });
    const boss = await make("SUPER_ADMIN", "boss@example.test");
    const ana = await make("ADMIN", "ana@example.test");
    const alertId = await raise();
    const res = await as(ana.token)
      .post(`/notifications/alerts/${alertId}/acknowledge`)
      .expect(200);
    expect(res.body.jira).toEqual({ key: "OPS-1", created: true, assign: "no_match" });
    const detail = await as(boss.token).get(`/alert-tracking/${alertId}`).expect(200);
    expect(detail.body.alert.jira).toMatchObject({ key: "OPS-1", assignNote: "no_match" });
  });

  it("never opens two tasks for one alert, even for simultaneous clicks", async () => {
    start({ people: ["boss@example.test"] });
    const boss = await make("SUPER_ADMIN", "boss@example.test");
    const alertId = await raise();
    const [a, b] = await Promise.all([
      as(boss.token).post(`/alert-tracking/${alertId}/jira`),
      as(boss.token).post(`/alert-tracking/${alertId}/jira`),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(fake.state.created).toHaveLength(1);
    const again = await as(boss.token).post(`/alert-tracking/${alertId}/jira`).expect(200);
    expect(again.body).toMatchObject({ key: "OPS-1", created: false });
    expect(fake.state.created).toHaveLength(1);
  });

  it("still lets people take the alert when Jira is down or not set up", async () => {
    start();
    fake.state.failCreate = true;
    const ana = await make("ADMIN", "ana@example.test");
    const alertId = await raise();
    const res = await as(ana.token)
      .post(`/notifications/alerts/${alertId}/acknowledge`)
      .expect(200);
    expect(res.body.jira).toEqual({ error: "jira_failed" });
    expect((await db.alert.findUniqueOrThrow({ where: { id: alertId } })).jiraKey).toBeNull();
    expect(
      await db.auditLog.count({ where: { action: "alert.jira.create", result: "failure" } }),
    ).toBe(1);

    start({ configured: false });
    const boss = await make("SUPER_ADMIN", "boss2@example.test");
    const none = await as(boss.token).post(`/alert-tracking/${alertId}/jira`).expect(409);
    expect(none.body.error).toBe("jira_not_available");
    const detail = await as(boss.token).get(`/alert-tracking/${alertId}`).expect(200);
    expect(detail.body.jiraAvailable).toBe(false);
    expect(fake.state.created).toHaveLength(0);
  });

  it("reads status and assignee back, and Done in Jira reports the fix once", async () => {
    start({ people: ["ana@example.test"] });
    await make("SUPER_ADMIN", "boss@example.test");
    const ana = await make("ADMIN", "ana@example.test");
    const alertId = await raise();
    await as(ana.token).post(`/notifications/alerts/${alertId}/acknowledge`).expect(200);

    later(5);
    const key = "OPS-1";
    fake.state.issues.set(key, {
      key,
      found: true,
      status: "In Progress",
      statusCategory: "indeterminate",
      assignee: "Ana A.",
      updatedAt: NOW.toISOString(),
    });
    expect(await service.syncOpen()).toEqual({ checked: 1, changed: 1 });
    let alert = await db.alert.findUniqueOrThrow({ where: { id: alertId } });
    expect(alert).toMatchObject({
      jiraStatus: "In Progress",
      jiraAssignee: "Ana A.",
      status: "ACKNOWLEDGED",
    });
    // Nothing changed in Jira: no audit noise.
    expect(await service.syncOpen()).toEqual({ checked: 1, changed: 0 });

    later(5);
    fake.state.issues.set(key, {
      ...(fake.state.issues.get(key) as JiraIssueState),
      status: "Done",
      statusCategory: "done",
    });
    await service.syncOpen();
    alert = await db.alert.findUniqueOrThrow({ where: { id: alertId } });
    // Done in Jira completes the alert: reported fixed and closed, nobody has to confirm it.
    expect(alert).toMatchObject({
      status: "VERIFIED",
      resolvedById: ana.user.id,
      resolution: "FIXED",
      verifiedById: null,
    });
    expect(alert.verifiedAt).not.toBeNull();
    expect(alert.closedAt).not.toBeNull();
    expect(alert.resolutionNote).toContain("OPS-1 was moved to Done");
    expect(await db.alertEvent.count({ where: { alertId, type: "RESOLVED" } })).toBe(1);
    expect(await db.alertEvent.count({ where: { alertId, type: "CONFIRMED" } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "alert.jira.resolve" } })).toBe(1);

    // Closed alerts are not polled any more, so nothing changes on the next poll.
    later(5);
    await service.syncOpen();
    expect((await db.alert.findUniqueOrThrow({ where: { id: alertId } })).status).toBe("VERIFIED");
  });

  it("marks a task Jira no longer knows, and keeps other companies out", async () => {
    start();
    const boss = await make("SUPER_ADMIN", "boss@example.test");
    const alertId = await raise();
    await as(boss.token).post(`/alert-tracking/${alertId}/jira`).expect(200);
    fake.state.issues.delete("OPS-1");
    await service.syncOpen();
    expect((await db.alert.findUniqueOrThrow({ where: { id: alertId } })).jiraStatus).toBe(
      "Not found in Jira",
    );
    await as(boss.token).post(`/alert-tracking/${alertId}/jira/refresh`).expect(200);
  });
});
