// Jira tickets of alerts (A216, A231). Every Jira call goes through the runner, which holds the
// token in the vault: the API only ever sees the site address, project key, task keys, status
// names and display names. One task per alert, never a second; state read back from Jira is
// kept on the alert so the follow-up screens can show it without calling Jira.
import {
  type AlertJira,
  type AlertStatus,
  type JiraAssignOutcome,
  JiraAssignResult,
  JiraCommentsResult,
  type JiraCommentView,
  JiraCreateResult,
  JiraInfoResult,
  type JiraIssueState,
  JiraStatusCategory,
  JiraSyncResult,
} from "@ulixops/shared";
import { audit } from "../audit";
import type { Db } from "../db";
import type { Alert } from "../generated/prisma/client";
import { platformOrgId } from "../orgs/platform";
import type { RunnerClient } from "../runner/client";
import { resolveFromJira } from "./followup";
import { buildTicketText } from "./jira-text";

const INFO_CACHE_MS = 30_000;
const SYNC_BATCH = 50;
/** Alerts that still need attention; closed ones are not polled. */
const POLLED: AlertStatus[] = ["OPEN", "ACKNOWLEDGED", "RESOLVED"];

/** What the API asks of Jira: all of it runs in the runner. */
export interface JiraGateway {
  info(): Promise<JiraInfoResult>;
  create(input: {
    summary: string;
    description: string;
    assigneeEmail?: string;
  }): Promise<JiraCreateResult>;
  assign(key: string, email: string): Promise<JiraAssignResult>;
  sync(keys: string[]): Promise<JiraIssueState[]>;
  comment(key: string, text: string): Promise<void>;
  comments(key: string): Promise<JiraCommentView[]>;
}

export function createRunnerJiraGateway(
  runner: RunnerClient,
  now: () => number = Date.now,
): JiraGateway {
  let cached: { at: number; value: JiraInfoResult } | null = null;
  return {
    async info() {
      if (cached && now() - cached.at < INFO_CACHE_MS) return cached.value;
      let value: JiraInfoResult = { configured: false, baseUrl: null, projectKey: null };
      try {
        value = JiraInfoResult.parse(await runner.run({ type: "jira.info" }, 10_000));
      } catch {
        // The runner or vault is down: "not set up" for a moment rather than an error.
      }
      cached = { at: now(), value };
      return value;
    },
    async create(input) {
      const raw = await runner.run(
        {
          type: "jira.create",
          summary: input.summary.slice(0, 250),
          description: input.description.slice(0, 8000),
          ...(input.assigneeEmail ? { assigneeEmail: input.assigneeEmail } : {}),
        },
        45_000,
      );
      return JiraCreateResult.parse(raw);
    },
    async assign(key, email) {
      const raw = await runner.run({ type: "jira.assign", key, assigneeEmail: email }, 30_000);
      return JiraAssignResult.parse(raw);
    },
    async sync(keys) {
      const raw = await runner.run({ type: "jira.sync", keys }, 45_000);
      return JiraSyncResult.parse(raw).issues;
    },
    async comments(key) {
      const raw = await runner.run({ type: "jira.comments", key }, 20_000);
      return JiraCommentsResult.parse(raw).comments;
    },
    async comment(key, text) {
      await runner.run({ type: "jira.comment", key, text: text.slice(0, 4000) }, 30_000);
    },
  };
}

export interface AlertJiraDeps {
  db: Db;
  jira: JiraGateway;
  now: () => Date;
  publicUrl: string;
}

export type TicketResult =
  | {
      ok: true;
      key: string;
      created: boolean;
      /** "none" = nobody to assign it to. */
      assign: JiraAssignOutcome | "none";
      assigneeName: string | null;
    }
  | { ok: false; error: "not_found" | "not_available" | "not_actionable" | "busy" | "jira_failed" };

export interface TicketActor {
  id: string;
  orgId: string;
  ip?: string | null;
}

// Alerts being given a task right now (one API process), so two clicks can't open two tasks.
const inFlight = new Set<string>();

export function browseUrl(baseUrl: string | null, key: string): string | null {
  return baseUrl ? `${baseUrl.replace(/\/$/, "")}/browse/${key}` : null;
}

/** The alert's Jira task as the screens show it. */
export function jiraViewOf(alert: Alert, baseUrl: string | null): AlertJira | null {
  if (!alert.jiraKey) return null;
  const category = JiraStatusCategory.safeParse(alert.jiraStatusCategory);
  return {
    key: alert.jiraKey,
    url: browseUrl(baseUrl, alert.jiraKey),
    status: alert.jiraStatus,
    statusCategory: category.success ? category.data : null,
    assignee: alert.jiraAssignee,
    updatedAt: alert.jiraUpdatedAt?.toISOString() ?? null,
    syncedAt: alert.jiraSyncedAt?.toISOString() ?? null,
    assignNote:
      alert.jiraAssignNote === "no_match" || alert.jiraAssignNote === "failed"
        ? alert.jiraAssignNote
        : null,
  };
}

export function createAlertJira(deps: AlertJiraDeps) {
  const { db, jira, now } = deps;

  /** Jira is set up and the alert belongs to Ulix Digital (the one Jira project, A199). */
  async function available(orgId: string): Promise<boolean> {
    return orgId === (await platformOrgId(db)) && (await jira.info()).configured;
  }

  /** Applies what Jira says to one alert; returns whether its state changed. */
  async function applyState(alert: Alert, state: JiraIssueState): Promise<boolean> {
    const at = now();
    const next = state.found
      ? {
          jiraStatus: state.status,
          jiraStatusCategory: state.statusCategory,
          jiraAssignee: state.assignee,
          jiraUpdatedAt: state.updatedAt ? new Date(state.updatedAt) : null,
        }
      : {
          jiraStatus: "Not found in Jira",
          jiraStatusCategory: "unknown",
          jiraAssignee: null,
          jiraUpdatedAt: null,
        };
    const changed =
      alert.jiraStatus !== next.jiraStatus ||
      alert.jiraStatusCategory !== next.jiraStatusCategory ||
      alert.jiraAssignee !== next.jiraAssignee;
    await db.alert.update({ where: { id: alert.id }, data: { ...next, jiraSyncedAt: at } });
    if (!changed) return false;
    await audit(
      db,
      {
        orgId: alert.orgId,
        action: "alert.jira.sync",
        result: "success",
        siteIds: alert.siteIds,
        meta: {
          alertId: alert.id,
          key: alert.jiraKey ?? "",
          from: { status: alert.jiraStatus, assignee: alert.jiraAssignee },
          to: { status: next.jiraStatus, assignee: next.jiraAssignee },
        },
      },
      at,
    );
    // Done in Jira completes the alert (no Super Admin confirmation). It acts once per move to
    // Done: an alert a Super Admin later reopens is not closed again by the next poll, unless
    // Jira goes out of Done and back.
    if (
      state.found &&
      state.statusCategory === "done" &&
      (alert.status === "RESOLVED" ||
        (alert.jiraStatusCategory !== "done" &&
          (alert.status === "OPEN" || alert.status === "ACKNOWLEDGED")))
    ) {
      const result = await resolveFromJira(
        db,
        alert.id,
        { key: alert.jiraKey ?? "", status: state.status ?? "Done" },
        at,
      );
      await audit(
        db,
        {
          orgId: alert.orgId,
          action: "alert.jira.resolve",
          result: result.ok ? "success" : result.error,
          siteIds: alert.siteIds,
          meta: { alertId: alert.id, key: alert.jiraKey ?? "", status: state.status ?? "" },
        },
        at,
      );
    }
    return true;
  }

  /** Reads Jira for the given alerts (all with a task) and applies it. */
  async function syncAlerts(alerts: Alert[]): Promise<number> {
    let changed = 0;
    for (let i = 0; i < alerts.length; i += SYNC_BATCH) {
      const batch = alerts.slice(i, i + SYNC_BATCH);
      const issues = await jira.sync(batch.map((a) => a.jiraKey ?? ""));
      const byKey = new Map(issues.map((s) => [s.key, s]));
      for (const alert of batch) {
        const state = byKey.get(alert.jiraKey ?? "");
        if (state && (await applyState(alert, state))) changed += 1;
      }
    }
    return changed;
  }

  return {
    available,

    /** The site address (never the token), for building ticket links; null when not set up. */
    async baseUrl(): Promise<string | null> {
      return (await jira.info()).baseUrl;
    },

    /**
     * Makes sure the alert has a Jira task and, when someone should own it, that it is assigned
     * to them (matched by email). `actor` is the person who pressed the button; without one the
     * alert's current owner is used. Never throws.
     */
    async ensureTicket(
      alertId: string,
      opts: { orgId: string; actor?: TicketActor | null },
    ): Promise<TicketResult> {
      const first = await db.alert.findFirst({ where: { id: alertId, orgId: opts.orgId } });
      if (!first) return { ok: false, error: "not_found" };
      if (!first.actionable) return { ok: false, error: "not_actionable" };
      if (!(await available(first.orgId))) return { ok: false, error: "not_available" };
      if (inFlight.has(alertId)) return { ok: false, error: "busy" };
      inFlight.add(alertId);
      const at = now();
      const actor = opts.actor ?? null;
      try {
        // Read again inside the lock: another request may have created the task meanwhile.
        const alert = (await db.alert.findUnique({ where: { id: alertId } })) ?? first;
        const personId = actor?.id ?? alert.ownerId;
        const person = personId
          ? await db.user.findUnique({ where: { id: personId }, select: { email: true } })
          : null;
        const email = person?.email ?? null;
        let key = alert.jiraKey;
        let created = false;
        let assign: JiraAssignOutcome | "none" = "none";
        let assigneeName: string | null = null;
        try {
          if (!key) {
            const result = await jira.create({
              ...(await buildTicketText(db, alert, deps.publicUrl)),
              ...(email ? { assigneeEmail: email } : {}),
            });
            key = result.key;
            created = true;
            assign = result.assignee ?? "none";
            assigneeName = result.assigneeName ?? null;
            await db.alert.update({ where: { id: alertId }, data: { jiraKey: key } });
          } else if (email) {
            const result = await jira.assign(key, email);
            assign = result.outcome;
            assigneeName = result.assigneeName;
          }
        } catch (error) {
          // The runner's message is the HTTP status or a short generic reason, never the token.
          const reason = error instanceof Error ? error.message.slice(0, 120) : "unknown";
          await audit(
            db,
            {
              orgId: alert.orgId,
              userId: actor?.id ?? null,
              action: key ? "alert.jira.assign" : "alert.jira.create",
              result: "failure",
              ip: actor?.ip ?? null,
              siteIds: alert.siteIds,
              meta: { alertId, reason, ...(key ? { key } : {}) },
            },
            at,
          );
          return { ok: false, error: "jira_failed" };
        }
        if (assign !== "none") {
          await db.alert.update({
            where: { id: alertId },
            data: {
              jiraAssignNote: assign === "assigned" ? null : assign,
              ...(assign === "assigned" && assigneeName ? { jiraAssignee: assigneeName } : {}),
            },
          });
        }
        const meta = { alertId, key, assign, ...(email ? {} : { assignee: "nobody" }) };
        if (created)
          await audit(
            db,
            {
              orgId: alert.orgId,
              userId: actor?.id ?? null,
              action: "alert.jira.create",
              result: "success",
              ip: actor?.ip ?? null,
              siteIds: alert.siteIds,
              meta,
            },
            at,
          );
        if (assign !== "none")
          await audit(
            db,
            {
              orgId: alert.orgId,
              userId: actor?.id ?? null,
              action: "alert.jira.assign",
              result: assign === "assigned" ? "success" : assign,
              ip: actor?.ip ?? null,
              siteIds: alert.siteIds,
              meta,
            },
            at,
          );
        // Fill in status and assignee now rather than at the next poll.
        const fresh = await db.alert.findUnique({ where: { id: alertId } });
        if (fresh?.jiraKey) await syncAlerts([fresh]).catch(() => 0);
        return { ok: true, key: key ?? "", created, assign, assigneeName };
      } finally {
        inFlight.delete(alertId);
      }
    },

    /**
     * Links a task that already exists in Jira (A228) to an alert that has none, then reads it:
     * a task already moved to Done fills in "Fix reported" at once. Never replaces a task the
     * alert already has.
     */
    async linkTicket(
      alertId: string,
      key: string,
      actor: TicketActor,
    ): Promise<
      | { ok: true; status: string | null }
      | {
          ok: false;
          error: "not_found" | "not_available" | "has_ticket" | "no_such_task" | "jira_failed";
        }
    > {
      const alert = await db.alert.findFirst({ where: { id: alertId, orgId: actor.orgId } });
      if (!alert) return { ok: false, error: "not_found" };
      if (!(await available(alert.orgId))) return { ok: false, error: "not_available" };
      if (alert.jiraKey) return { ok: false, error: "has_ticket" };
      let state: JiraIssueState | undefined;
      try {
        state = (await jira.sync([key])).find((s) => s.key === key);
      } catch {
        return { ok: false, error: "jira_failed" };
      }
      if (!state?.found) return { ok: false, error: "no_such_task" };
      const linked = await db.alert.update({
        where: { id: alert.id },
        data: { jiraKey: key, jiraAssignNote: null },
      });
      await audit(
        db,
        {
          orgId: alert.orgId,
          userId: actor.id,
          action: "alert.jira.link",
          result: "success",
          ip: actor.ip ?? null,
          siteIds: alert.siteIds,
          meta: { alertId: alert.id, key },
        },
        now(),
      );
      await applyState(linked, state);
      return { ok: true, status: state.status };
    },

    /** The latest comments on an alert's task; empty when it has none or Jira can't be read. */
    async comments(alertId: string, orgId: string): Promise<JiraCommentView[]> {
      const alert = await db.alert.findFirst({
        where: { id: alertId, orgId },
        select: { jiraKey: true },
      });
      if (!alert?.jiraKey) return [];
      try {
        return await jira.comments(alert.jiraKey);
      } catch {
        return [];
      }
    },

    /** Reads one alert's task from Jira now (the "Refresh" button). */
    async refresh(alertId: string, orgId: string): Promise<"ok" | "not_found" | "failed"> {
      const alert = await db.alert.findFirst({ where: { id: alertId, orgId } });
      if (!alert?.jiraKey) return "not_found";
      try {
        await syncAlerts([alert]);
        return "ok";
      } catch {
        return "failed";
      }
    },

    /** The periodic poll: every unclosed Ulix Digital alert that has a task. */
    async syncOpen(): Promise<{ checked: number; changed: number }> {
      if (!(await jira.info()).configured) return { checked: 0, changed: 0 };
      const alerts = await db.alert.findMany({
        where: {
          orgId: await platformOrgId(db),
          jiraKey: { not: null },
          status: { in: POLLED },
        },
        orderBy: { lastRaisedAt: "desc" },
        take: 200,
      });
      return { checked: alerts.length, changed: await syncAlerts(alerts) };
    },

    /** A comment on the alert's task when UlixOps records progress. Best effort, audited. */
    async comment(
      alertId: string,
      text: string,
      who: { id: string; orgId: string; ip?: string | null },
    ): Promise<void> {
      const alert = await db.alert.findFirst({ where: { id: alertId, orgId: who.orgId } });
      if (!alert?.jiraKey || !(await available(alert.orgId))) return;
      let result = "success";
      try {
        await jira.comment(alert.jiraKey, text);
      } catch {
        result = "failure";
      }
      await audit(
        db,
        {
          orgId: alert.orgId,
          userId: who.id,
          action: "alert.jira.comment",
          result,
          ip: who.ip ?? null,
          siteIds: alert.siteIds,
          meta: { alertId, key: alert.jiraKey },
        },
        now(),
      ).catch(() => undefined);
    },
  };
}

export type AlertJiraService = ReturnType<typeof createAlertJira>;

/** Polls Jira for the tasks of open alerts every minute (A231). */
export function startJiraSyncScheduler(
  service: AlertJiraService,
  opts: { firstDelayMs?: number; intervalMs?: number } = {},
): () => void {
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    service
      .syncOpen()
      .catch((error) => {
        console.error(
          JSON.stringify({
            level: "error",
            msg: "jira sync failed",
            error: error instanceof Error ? error.name : typeof error,
          }),
        );
      })
      .finally(() => {
        running = false;
      });
  };
  const first = setTimeout(run, opts.firstDelayMs ?? 60_000);
  const every = setInterval(run, opts.intervalMs ?? 60_000);
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
