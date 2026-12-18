// Integrations entered in Settings → Credentials: Jira, Email (SMTP) and the WP Engine API.
// Each one is a single JSON value sealed to the runner and kept only in the vault (A133 flow),
// so the host or address can't be changed without the password or token going through a second
// Admin's approval. Nothing here is ever returned, logged or stored in Postgres.
import { z } from "zod";

export const JIRA_CONFIG_REF = "JIRA_CONFIG";
export const SMTP_CONFIG_REF = "SMTP_CONFIG";
export const WPENGINE_CONFIG_REF = "WPENGINE_API_CONFIG";

const PrintableSecret = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(/^[\x21-\x7e]+$/, "No spaces or control characters");

/** Jira Cloud only (https://yourcompany.atlassian.net): the token is sent nowhere else. */
export const JiraConfig = z.object({
  baseUrl: z
    .string()
    .trim()
    .regex(
      /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net\/?$/i,
      "https://yourcompany.atlassian.net",
    )
    .transform((v) => v.replace(/\/$/, "").toLowerCase()),
  email: z.email().max(254),
  apiToken: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._=+/-]{16,500}$/, "Paste the token exactly as Atlassian shows it"),
  projectKey: z
    .string()
    .trim()
    .regex(/^[A-Z][A-Z0-9_]{1,19}$/, "Capital letters, e.g. OPS"),
  issueType: z
    .string()
    .trim()
    .regex(/^[\p{L}\p{N} _-]{1,60}$/u)
    .default("Task"),
});
export type JiraConfig = z.infer<typeof JiraConfig>;

const Hostname = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/, "A mail server name");

/** Sender: `name@domain` or `Name <name@domain>`; never a line break. */
const MailFrom = z
  .string()
  .trim()
  .max(200)
  .regex(/^(?:[^<>\r\n@]{1,80} <[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)$/);

export const SmtpConfig = z.object({
  host: Hostname,
  port: z.coerce.number().int().min(1).max(65535),
  /** true = TLS from the first byte (usually port 465); false = STARTTLS, which is required. */
  secure: z.boolean(),
  username: z.string().trim().max(254).default(""),
  password: PrintableSecret(1, 300).or(z.literal("")).default(""),
  from: MailFrom,
});
export type SmtpConfig = z.infer<typeof SmtpConfig>;

export const WpEngineConfig = z.object({
  apiUser: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._@+-]{1,120}$/),
  apiPassword: PrintableSecret(8, 200),
});
export type WpEngineConfig = z.infer<typeof WpEngineConfig>;

/** A JSON string that parses into the given config; what the vault holds. */
function jsonOf(schema: z.ZodType) {
  return z
    .string()
    .max(4000)
    .refine((text) => {
      try {
        return schema.safeParse(JSON.parse(text)).success;
      } catch {
        return false;
      }
    });
}

export const JiraConfigValue = jsonOf(JiraConfig);
export const SmtpConfigValue = jsonOf(SmtpConfig);
export const WpEngineConfigValue = jsonOf(WpEngineConfig);

export const INTEGRATION_CONFIG_REFS = [
  JIRA_CONFIG_REF,
  SMTP_CONFIG_REF,
  WPENGINE_CONFIG_REF,
] as const;

/** Parses what the vault holds back into a config; null when it is missing or damaged. */
export function parseIntegrationConfig<T extends z.ZodType>(
  schema: T,
  text: string,
): z.output<T> | null {
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// ---- Runner jobs (the runner reads the config from the vault; none of it is in the job) ------

export const JiraKey = z.string().regex(/^[A-Z][A-Z0-9_]+-\d+$/);

export const JiraTaskInput = z.object({
  summary: z.string().min(1).max(250),
  description: z.string().max(8000),
  /** Assign the new task to the Jira account with this email (A231); none or no match = unassigned. */
  assigneeEmail: z.email().max(254).optional(),
});

/** How an assignment went: no Jira account for that email, or Jira refused. */
export const JiraAssignOutcome = z.enum(["assigned", "no_match", "failed"]);
export type JiraAssignOutcome = z.infer<typeof JiraAssignOutcome>;

export const JiraAssignInput = z.object({ key: JiraKey, assigneeEmail: z.email().max(254) });
export const JiraAssignResult = z.object({
  outcome: JiraAssignOutcome,
  assigneeName: z.string().max(200).nullable(),
});

export type JiraAssignResult = z.infer<typeof JiraAssignResult>;

export const JiraSyncInput = z.object({ keys: z.array(JiraKey).min(1).max(50) });
/** Jira's own status groups: to do, in progress, done. */
export const JiraStatusCategory = z.enum(["new", "indeterminate", "done", "unknown"]);
export type JiraStatusCategory = z.infer<typeof JiraStatusCategory>;
export const JiraIssueState = z.object({
  key: JiraKey,
  /** false = Jira has no such task (deleted, or the token can't see it). */
  found: z.boolean(),
  status: z.string().max(100).nullable(),
  statusCategory: JiraStatusCategory,
  assignee: z.string().max(200).nullable(),
  updatedAt: z.iso.datetime().nullable(),
});
export type JiraIssueState = z.infer<typeof JiraIssueState>;
export const JiraSyncResult = z.object({ issues: z.array(JiraIssueState).max(50) });

/** Comments on a task, newest first, as plain text (A226). */
export const JiraCommentsInput = z.object({ key: JiraKey });
export const JiraCommentView = z.object({
  id: z.string().max(40),
  author: z.string().max(120),
  createdAt: z.string().max(40),
  text: z.string().max(2000),
  /**
   * Jira Service Management: "customer" = a reply the customer sees, "internal" = an internal
   * note, "unknown" = a plain Jira task where the difference does not exist.
   */
  visibility: z.enum(["customer", "internal", "unknown"]).default("unknown"),
});
export type JiraCommentView = z.infer<typeof JiraCommentView>;
export const JiraCommentsResult = z.object({ comments: z.array(JiraCommentView).max(30) });

export const JiraCommentInput = z.object({ key: JiraKey, text: z.string().min(1).max(4000) });
export const JiraCommentResult = z.object({ ok: z.literal(true) });

/** What the hub may know about the connection: the address and project, never the token. */
export const JiraInfoResult = z.object({
  configured: z.boolean(),
  baseUrl: z.string().max(200).nullable(),
  projectKey: z.string().max(20).nullable(),
});
export type JiraInfoResult = z.infer<typeof JiraInfoResult>;

const SafeFileName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._ -]{0,100}$/);

export const MailSendInput = z.object({
  to: z.array(z.email().max(254)).min(1).max(50),
  cc: z.array(z.email().max(254)).max(50).optional(),
  bcc: z.array(z.email().max(254)).max(50).optional(),
  subject: z
    .string()
    .min(1)
    .max(300)
    .regex(/^[^\r\n]+$/),
  text: z.string().max(200_000),
  /** The designed version of the message; `text` stays as the plain-text fallback. */
  html: z.string().max(400_000).optional(),
  attachments: z
    .array(
      z.object({
        filename: SafeFileName,
        contentType: z.string().regex(/^[a-z]+\/[A-Za-z0-9.+-]{1,60}$/),
        /** Shows the file inside the HTML (`<img src="cid:...">`) instead of as an attachment. */
        cid: z
          .string()
          .regex(/^[A-Za-z0-9._-]{1,60}$/)
          .optional(),
        /** Base64, at most about 7 MB of file. */
        contentBase64: z
          .string()
          .regex(/^[A-Za-z0-9+/]*={0,2}$/)
          .max(10_000_000),
      }),
    )
    .max(3)
    .optional(),
});

export const JiraCreateResult = z.object({
  key: JiraKey,
  /** Present when an assignee was asked for. */
  assignee: JiraAssignOutcome.optional(),
  assigneeName: z.string().max(200).nullable().optional(),
});
export type JiraCreateResult = z.infer<typeof JiraCreateResult>;
export const MailSendResult = z.object({ ok: z.literal(true) });
