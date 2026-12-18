// Email and Jira task delivery. The mail server and Jira settings are entered in Settings →
// Credentials and live only in the vault, so the runner does the actual sending (A217, see
// runner-channels.ts). Failures are logged; callers must not throw upward.

export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
  /** Inline image for the HTML body (`cid:` reference) rather than a download. */
  cid?: string;
}

export interface MailMessage {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  /** Plain-text fallback. */
  text: string;
  /** Branded HTML version (see mail/template.ts). */
  html?: string;
  /** Optional binary attachments (monthly report PDFs, A164). */
  attachments?: MailAttachment[];
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
  /** False until a mail server is saved. Absent = always ready (tests). */
  isConfigured?(): Promise<boolean>;
}

export interface JiraTask {
  summary: string;
  /** Plain text; lines become paragraphs. */
  description: string;
}

export interface JiraTasks {
  /** Creates one task and returns its key (e.g. OPS-123). */
  create(task: JiraTask): Promise<string>;
  isConfigured?(): Promise<boolean>;
}

/** True when the channel exists and, if it can say, is set up. */
export async function channelReady(
  channel: { isConfigured?(): Promise<boolean> } | null | undefined,
): Promise<boolean> {
  if (!channel) return false;
  try {
    return channel.isConfigured ? await channel.isConfigured() : true;
  } catch {
    return false;
  }
}
