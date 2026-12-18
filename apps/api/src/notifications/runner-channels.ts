// Email and Jira through the runner (A217): the API never sees the mail password or the Jira
// token. "Is it set up?" is read from the vault's list of names, cached for a few seconds.
import {
  CredentialsListResult,
  JIRA_CONFIG_REF,
  JiraCreateResult,
  SMTP_CONFIG_REF,
  WPENGINE_CONFIG_REF,
} from "@ulixops/shared";
import type { RunnerClient } from "../runner/client";
import type { JiraTasks, Mailer } from "./channels";

const CACHE_MS = 15_000;

export type IntegrationStatus = () => Promise<{ smtp: boolean; jira: boolean; wpengine: boolean }>;

export function createIntegrationStatus(
  runner: RunnerClient,
  now: () => number = Date.now,
): IntegrationStatus {
  let cached: { at: number; value: Awaited<ReturnType<IntegrationStatus>> } | null = null;
  return async () => {
    if (cached && now() - cached.at < CACHE_MS) return cached.value;
    let value = { smtp: false, jira: false, wpengine: false };
    try {
      const raw = await runner.run({ type: "credentials.list", vaultScope: "platform" }, 10_000);
      const names = new Set(CredentialsListResult.parse(raw).credentials.map((c) => c.name));
      value = {
        smtp: names.has(SMTP_CONFIG_REF),
        jira: names.has(JIRA_CONFIG_REF),
        wpengine: names.has(WPENGINE_CONFIG_REF),
      };
    } catch {
      // The runner or vault is down: report "not set up" for a moment rather than fail.
    }
    cached = { at: now(), value };
    return value;
  };
}

export function createRunnerMailer(runner: RunnerClient, status: IntegrationStatus): Mailer {
  return {
    isConfigured: async () => (await status()).smtp,
    async send(message) {
      if (message.to.length === 0) return;
      await runner.run(
        {
          type: "mail.send",
          to: message.to,
          ...(message.cc?.length ? { cc: message.cc } : {}),
          ...(message.bcc?.length ? { bcc: message.bcc } : {}),
          subject: message.subject.replace(/[\r\n]+/g, " ").slice(0, 300),
          text: message.text.slice(0, 200_000),
          ...(message.html ? { html: message.html.slice(0, 400_000) } : {}),
          attachments: message.attachments?.map((a) => ({
            filename: a.filename,
            contentType: a.contentType,
            ...(a.cid ? { cid: a.cid } : {}),
            contentBase64: a.content.toString("base64"),
          })),
        },
        60_000,
      );
    },
  };
}

export function createRunnerJira(runner: RunnerClient, status: IntegrationStatus): JiraTasks {
  return {
    isConfigured: async () => (await status()).jira,
    async create(task) {
      const raw = await runner.run(
        {
          type: "jira.create",
          summary: task.summary.slice(0, 250),
          description: task.description.slice(0, 8000),
        },
        30_000,
      );
      return JiraCreateResult.parse(raw).key;
    },
  };
}

/** The base address for an email "From" line is now part of the saved mail settings. */
export function defaultMailFrom(publicUrl: string): string {
  try {
    return `UlixOps <noreply@${new URL(publicUrl).hostname}>`;
  } catch {
    return "UlixOps <noreply@localhost>";
  }
}
