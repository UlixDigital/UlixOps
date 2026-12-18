import type { RunnerJob } from "@ulixops/shared";
import { describe, expect, it } from "vitest";
import type { RunnerClient } from "../runner/client";
import { createIntegrationStatus, createRunnerJira, createRunnerMailer } from "./runner-channels";

function fakeRunner(names: string[]) {
  const jobs: RunnerJob[] = [];
  const runner: RunnerClient = {
    async run(job) {
      jobs.push(job);
      if (job.type === "credentials.list")
        return {
          credentials: names.map((name) => ({
            name,
            createdAt: "2026-12-14T00:00:00.000Z",
            updatedAt: "2026-12-14T00:00:00.000Z",
          })),
        };
      if (job.type === "jira.create") return { key: "OPS-7" };
      return { ok: true };
    },
  };
  return { runner, jobs };
}

describe("integration status", () => {
  it("reads which integrations are saved from the vault names, cached briefly", async () => {
    const { runner, jobs } = fakeRunner(["SMTP_CONFIG", "JIRA_CONFIG", "UNRELATED"]);
    let clock = 0;
    const status = createIntegrationStatus(runner, () => clock);
    expect(await status()).toEqual({ smtp: true, jira: true, wpengine: false });
    await status();
    expect(jobs).toHaveLength(1);
    clock = 20_000;
    await status();
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toEqual({ type: "credentials.list", vaultScope: "platform" });
  });

  it("says not set up when the runner can't answer", async () => {
    const runner: RunnerClient = {
      run: async () => {
        throw new Error("down");
      },
    };
    expect(await createIntegrationStatus(runner)()).toEqual({
      smtp: false,
      jira: false,
      wpengine: false,
    });
  });
});

describe("runner-backed channels", () => {
  it("sends mail as a runner job with base64 attachments and no credentials", async () => {
    const { runner, jobs } = fakeRunner(["SMTP_CONFIG"]);
    const mailer = createRunnerMailer(runner, createIntegrationStatus(runner));
    expect(await mailer.isConfigured?.()).toBe(true);
    await mailer.send({
      to: ["a@example.test"],
      subject: "Hi\r\nBcc: x@example.test",
      text: "body",
      attachments: [
        { filename: "r.pdf", content: Buffer.from("%PDF"), contentType: "application/pdf" },
      ],
    });
    const job = jobs.find((j) => j.type === "mail.send");
    expect(job).toMatchObject({
      type: "mail.send",
      to: ["a@example.test"],
      subject: "Hi Bcc: x@example.test",
    });
    expect(job && "attachments" in job ? job.attachments?.[0]?.contentBase64 : "").toBe(
      Buffer.from("%PDF").toString("base64"),
    );
  });

  it("creates a Jira task through the runner and returns the key", async () => {
    const { runner } = fakeRunner([]);
    const jira = createRunnerJira(runner, createIntegrationStatus(runner));
    expect(await jira.isConfigured?.()).toBe(false);
    expect(await jira.create({ summary: "s", description: "d" })).toBe("OPS-7");
  });
});
