// Jira tasks and email (A217). The settings (Jira site and token, mail server and password)
// are one JSON value each in the vault, read per job and used only to talk to that service.
// They never appear in a result, a log line or an error: failures say the HTTP status or a
// short generic reason only.
import {
  JIRA_CONFIG_REF,
  JiraAssignResult,
  type JiraAssignInput,
  type JiraCommentResult,
  type JiraCommentInput,
  type JiraCommentsInput,
  type JiraCommentsResult,
  JiraConfig,
  JiraCreateResult,
  type JiraAssignOutcome,
  type JiraInfoResult,
  type JiraIssueState,
  JiraSyncResult,
  type JiraSyncInput,
  type JiraTaskInput,
  type MailSendInput,
  parseIntegrationConfig,
  SMTP_CONFIG_REF,
  SmtpConfig,
} from "@ulixops/shared";
import nodemailer, { type Transporter } from "nodemailer";
import { z } from "zod";
import { type Vault, VaultError } from "./vault";

const JIRA_TIMEOUT_MS = 15_000;

export interface IntegrationDeps {
  vault: Vault;
  fetchImpl?: typeof fetch;
  /** Test hook: replaces the real SMTP connection. */
  mailTransport?: (config: SmtpConfig) => Pick<Transporter, "sendMail">;
}

export class IntegrationError extends Error {}

async function readConfig<T extends z.ZodType>(
  vault: Vault,
  ref: string,
  schema: T,
  label: string,
): Promise<z.output<T>> {
  let text: string;
  try {
    text = await vault.read(ref);
  } catch (error) {
    if (error instanceof VaultError && error.kind === "not_found")
      throw new IntegrationError(`${label} is not set up`);
    throw new IntegrationError("The vault couldn't be reached");
  }
  const config = parseIntegrationConfig(schema, text);
  if (!config) throw new IntegrationError(`${label} settings are damaged: enter them again`);
  return config;
}

function paragraphsOf(text: string) {
  return text
    .split(/\n+/)
    .filter((line) => line.trim())
    .map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] }));
}

/**
 * One Jira Cloud REST v3 call (API token). Failures say the HTTP status or a short generic
 * reason only; the token never appears in an error. `json` is null for an empty answer.
 */
async function jiraCall(
  config: JiraConfig,
  deps: IntegrationDeps,
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: unknown,
): Promise<unknown> {
  const auth = `Basic ${Buffer.from(`${config.email}:${config.apiToken}`).toString("base64")}`;
  let res: Response;
  try {
    res = await (deps.fetchImpl ?? fetch)(`${config.baseUrl}${path}`, {
      method,
      headers: {
        authorization: auth,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(JIRA_TIMEOUT_MS),
    });
  } catch {
    throw new IntegrationError("Jira couldn't be reached");
  }
  if (!res.ok) throw new IntegrationError(`Jira HTTP ${res.status}`);
  return res.json().catch(() => null);
}

/** Creates one Jira Cloud task (REST v3, API token), optionally assigned, and returns its key. */
export async function createJiraTask(
  input: z.infer<typeof JiraTaskInput>,
  deps: IntegrationDeps,
): Promise<z.infer<typeof JiraCreateResult>> {
  const config = await readConfig(deps.vault, JIRA_CONFIG_REF, JiraConfig, "Jira");
  const json = await jiraCall(config, deps, "POST", "/rest/api/3/issue", {
    fields: {
      project: { key: config.projectKey },
      issuetype: { name: config.issueType },
      summary: input.summary.replace(/\s+/g, " ").trim().slice(0, 250),
      description: { type: "doc", version: 1, content: paragraphsOf(input.description) },
    },
  });
  const key = JiraCreateResult.safeParse(json);
  if (!key.success) throw new IntegrationError("Jira gave no task key");
  if (!input.assigneeEmail) return { key: key.data.key };
  // The task exists now: a failed assignment must not lose its key.
  const assigned = await assignWith(config, deps, key.data.key, input.assigneeEmail);
  return { key: key.data.key, assignee: assigned.outcome, assigneeName: assigned.assigneeName };
}

const AccountId = /^[A-Za-z0-9:_-]{1,128}$/;

/** Finds the one active Jira user for an email (Jira user search). */
async function findAccount(
  config: JiraConfig,
  deps: IntegrationDeps,
  email: string,
): Promise<{ accountId: string; name: string } | null> {
  const json = await jiraCall(
    config,
    deps,
    "GET",
    `/rest/api/3/user/search?query=${encodeURIComponent(email)}&maxResults=10`,
  );
  const users = z
    .array(
      z.object({
        accountId: z.string().regex(AccountId),
        displayName: z.string().max(200).optional(),
        emailAddress: z.string().optional(),
        active: z.boolean().optional(),
        accountType: z.string().optional(),
      }),
    )
    .safeParse(json);
  if (!users.success) return null;
  const people = users.data.filter((u) => u.active !== false && u.accountType !== "app");
  const wanted = email.toLowerCase();
  const exact = people.filter((u) => u.emailAddress?.toLowerCase() === wanted);
  // Atlassian may hide email addresses: then a single hit for the email query is the person.
  const hidden = people.filter((u) => u.emailAddress === undefined);
  const pick =
    exact.length === 1
      ? exact[0]
      : exact.length === 0 && hidden.length === 1 && people.length === 1
        ? hidden[0]
        : undefined;
  return pick ? { accountId: pick.accountId, name: pick.displayName ?? "" } : null;
}

async function assignWith(
  config: JiraConfig,
  deps: IntegrationDeps,
  key: string,
  email: string,
): Promise<{ outcome: JiraAssignOutcome; assigneeName: string | null }> {
  try {
    const account = await findAccount(config, deps, email);
    if (!account) return { outcome: "no_match", assigneeName: null };
    await jiraCall(config, deps, "PUT", `/rest/api/3/issue/${key}/assignee`, {
      accountId: account.accountId,
    });
    return { outcome: "assigned", assigneeName: account.name || null };
  } catch {
    return { outcome: "failed", assigneeName: null };
  }
}

/** Assigns an existing task to the Jira account with this email. */
export async function assignJiraTask(
  input: z.infer<typeof JiraAssignInput>,
  deps: IntegrationDeps,
): Promise<z.infer<typeof JiraAssignResult>> {
  const config = await readConfig(deps.vault, JIRA_CONFIG_REF, JiraConfig, "Jira");
  return JiraAssignResult.parse(await assignWith(config, deps, input.key, input.assigneeEmail));
}

const IssueFields = z.object({
  key: z.string(),
  fields: z
    .object({
      status: z
        .object({
          name: z.string().max(100).optional(),
          statusCategory: z.object({ key: z.string().optional() }).optional(),
        })
        .optional(),
      assignee: z.object({ displayName: z.string().max(200).optional() }).nullish(),
      updated: z.string().optional(),
    })
    .optional(),
});

/** Jira writes `2026-12-15T10:00:00.000+0000`; make that a standard ISO instant. */
function isoOf(text: string | undefined): string | null {
  if (!text) return null;
  const ms = Date.parse(text.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function stateOf(issue: z.infer<typeof IssueFields>): JiraIssueState | null {
  const parsed = JiraSyncResult.shape.issues.element.safeParse({
    key: issue.key,
    found: true,
    status: issue.fields?.status?.name ?? null,
    statusCategory: ["new", "indeterminate", "done"].includes(
      issue.fields?.status?.statusCategory?.key ?? "",
    )
      ? issue.fields?.status?.statusCategory?.key
      : "unknown",
    assignee: issue.fields?.assignee?.displayName ?? null,
    updatedAt: isoOf(issue.fields?.updated),
  });
  return parsed.success ? parsed.data : null;
}

const SYNC_FIELDS = ["status", "assignee", "updated"];

/** Reads the status, assignee and last update of up to 50 tasks (one JQL search by key). */
export async function syncJiraTasks(
  input: z.infer<typeof JiraSyncInput>,
  deps: IntegrationDeps,
): Promise<z.infer<typeof JiraSyncResult>> {
  const config = await readConfig(deps.vault, JIRA_CONFIG_REF, JiraConfig, "Jira");
  const found = new Map<string, JiraIssueState>();
  try {
    const json = await jiraCall(config, deps, "POST", "/rest/api/3/search/jql", {
      jql: `key in (${input.keys.join(",")})`,
      fields: SYNC_FIELDS,
      maxResults: 50,
    });
    const list = z.object({ issues: z.array(IssueFields) }).safeParse(json);
    if (!list.success) throw new IntegrationError("Jira gave an unexpected answer");
    for (const issue of list.data.issues) {
      const state = stateOf(issue);
      if (state) found.set(state.key, state);
    }
  } catch (error) {
    // A key Jira no longer knows makes the whole search fail with 400: ask one by one instead.
    if (!(error instanceof IntegrationError && error.message === "Jira HTTP 400")) throw error;
    for (const key of input.keys) {
      try {
        const json = await jiraCall(
          config,
          deps,
          "GET",
          `/rest/api/3/issue/${key}?fields=${SYNC_FIELDS.join(",")}`,
        );
        const issue = IssueFields.safeParse(json);
        const state = issue.success ? stateOf(issue.data) : null;
        if (state) found.set(state.key, state);
      } catch (inner) {
        const gone = inner instanceof IntegrationError && /HTTP (404|403)$/.test(inner.message);
        if (!gone) throw inner;
      }
    }
  }
  return {
    issues: input.keys.map(
      (key) =>
        found.get(key) ?? {
          key,
          found: false,
          status: null,
          statusCategory: "unknown" as const,
          assignee: null,
          updatedAt: null,
        },
    ),
  };
}

/** Plain text of an Atlassian Document Format node (comments come in that format). */
function adfText(node: unknown): string {
  if (node === null || typeof node !== "object") return "";
  const n = node as {
    type?: string;
    text?: string;
    attrs?: { text?: string; url?: string };
    content?: unknown[];
  };
  if (n.type === "text") return n.text ?? "";
  if (n.type === "hardBreak") return "\n";
  if (n.type === "mention") return n.attrs?.text ?? "@someone";
  if (n.type === "inlineCard") return n.attrs?.url ?? "";
  const inner = (n.content ?? []).map(adfText).join("");
  return ["paragraph", "heading", "listItem", "codeBlock", "blockquote"].includes(n.type ?? "")
    ? `${inner}\n`
    : inner;
}

const CommentsPayload = z.object({
  comments: z.array(
    z.object({
      id: z.string(),
      created: z.string(),
      author: z.object({ displayName: z.string().optional() }).optional(),
      body: z.unknown(),
      /** Service desk only: true = the customer can see it, false = internal note. */
      jsdPublic: z.boolean().optional(),
    }),
  ),
});

/** The latest comments on a task (read-only), as plain text. */
export async function readJiraComments(
  input: z.infer<typeof JiraCommentsInput>,
  deps: IntegrationDeps,
): Promise<z.infer<typeof JiraCommentsResult>> {
  const config = await readConfig(deps.vault, JIRA_CONFIG_REF, JiraConfig, "Jira");
  const json = await jiraCall(
    config,
    deps,
    "GET",
    `/rest/api/3/issue/${input.key}/comment?orderBy=-created&maxResults=30`,
  );
  const parsed = CommentsPayload.safeParse(json);
  if (!parsed.success) throw new IntegrationError("Jira gave an unexpected answer");
  return {
    comments: parsed.data.comments.map((c) => ({
      id: c.id.slice(0, 40),
      author: (c.author?.displayName ?? "Someone").slice(0, 120),
      createdAt: c.created.slice(0, 40),
      text: adfText(c.body).trim().slice(0, 2000),
      visibility:
        c.jsdPublic === undefined
          ? ("unknown" as const)
          : c.jsdPublic
            ? ("customer" as const)
            : ("internal" as const),
    })),
  };
}

/** Adds one comment to a task. */
export async function commentJiraTask(
  input: z.infer<typeof JiraCommentInput>,
  deps: IntegrationDeps,
): Promise<z.infer<typeof JiraCommentResult>> {
  const config = await readConfig(deps.vault, JIRA_CONFIG_REF, JiraConfig, "Jira");
  await jiraCall(config, deps, "POST", `/rest/api/3/issue/${input.key}/comment`, {
    body: { type: "doc", version: 1, content: paragraphsOf(input.text) },
  });
  return { ok: true };
}

/** The saved Jira site address and project (never the email or token), or "not set up". */
export async function jiraInfo(deps: IntegrationDeps): Promise<z.infer<typeof JiraInfoResult>> {
  try {
    const config = await readConfig(deps.vault, JIRA_CONFIG_REF, JiraConfig, "Jira");
    return { configured: true, baseUrl: config.baseUrl, projectKey: config.projectKey };
  } catch (error) {
    if (error instanceof IntegrationError && /not set up|damaged/.test(error.message))
      return { configured: false, baseUrl: null, projectKey: null };
    throw error;
  }
}

function transportFor(config: SmtpConfig) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    // Without TLS from the first byte, STARTTLS is required so the password is never sent in clear.
    requireTLS: !config.secure,
    auth:
      config.username || config.password
        ? { user: config.username, pass: config.password }
        : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
}

/** Sends one email through the configured mail server. */
export async function sendMail(
  input: z.infer<typeof MailSendInput>,
  deps: IntegrationDeps,
): Promise<{ ok: true }> {
  const config = await readConfig(deps.vault, SMTP_CONFIG_REF, SmtpConfig, "Email");
  const transport = (deps.mailTransport ?? transportFor)(config);
  try {
    await transport.sendMail({
      from: config.from,
      to: input.to.join(", "),
      ...(input.cc?.length ? { cc: input.cc.join(", ") } : {}),
      ...(input.bcc?.length ? { bcc: input.bcc.join(", ") } : {}),
      subject: input.subject,
      text: input.text,
      ...(input.html ? { html: input.html } : {}),
      attachments: input.attachments?.map((a) => ({
        filename: a.filename,
        content: Buffer.from(a.contentBase64, "base64"),
        contentType: a.contentType,
        ...(a.cid ? { cid: a.cid, contentDisposition: "inline" as const } : {}),
      })),
    });
  } catch {
    throw new IntegrationError("The mail server refused or couldn't be reached");
  }
  return { ok: true };
}
