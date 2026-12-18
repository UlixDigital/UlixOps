// The runner client against a real Redis queue and a stand-in runner worker (A205): one
// company's jobs never fill the queue, Ulix's work goes ahead of a company's backlog, and a job
// the API stopped waiting for still holds its company's slot until it really ends.
import { REMOTE_QUEUE, type RunnerJob } from "@ulixops/shared";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, describe, expect, it } from "vitest";
import { BullRunnerClient, RunnerUnavailableError } from "./client";

const URL = process.env.TEST_REDIS_URL;
const ACME = "a".repeat(25);

describe.runIf(URL)("runner client fairness (Redis, A205)", () => {
  const prefix = `ulxtest${Date.now()}`;
  const connect = () => new Redis(URL ?? "", { maxRetriesPerRequest: null });
  const client = new BullRunnerClient(connect, { jobsPerCompany: 1, prefix });
  const started: string[] = [];
  let running = 0;
  let maxAcmeAtOnce = 0;
  let acmeRunning = 0;
  let acmeMs = 300;
  const worker = new Worker(
    REMOTE_QUEUE,
    async (job) => {
      const data = job.data as RunnerJob & { vaultScope: string };
      const label = `${data.vaultScope === "platform" ? "ulix" : "acme"}`;
      started.push(label);
      running += 1;
      if (label === "acme") {
        acmeRunning += 1;
        maxAcmeAtOnce = Math.max(maxAcmeAtOnce, acmeRunning);
      }
      await new Promise((resolve) => setTimeout(resolve, label === "acme" ? acmeMs : 50));
      running -= 1;
      if (label === "acme") acmeRunning -= 1;
      return { credentials: [] };
    },
    { connection: connect(), prefix, concurrency: 4 },
  );
  afterAll(async () => {
    await worker.close();
    await client.close();
  });

  const acme = (): RunnerJob => ({ type: "credentials.list", vaultScope: ACME });
  const ulix = (): RunnerJob => ({ type: "credentials.list", vaultScope: "platform" });

  it("runs one company job at a time and lets Ulix's job past the backlog", async () => {
    const jobs = [
      client.run(acme(), 10_000),
      client.run(acme(), 10_000),
      client.run(acme(), 10_000),
    ];
    await new Promise((resolve) => setTimeout(resolve, 50));
    jobs.push(client.run(ulix(), 10_000));
    await Promise.all(jobs);
    expect(maxAcmeAtOnce).toBe(1);
    // Ulix's job was added after all three, but ran before the company's last two.
    expect(started.indexOf("ulix")).toBeLessThan(3);
    expect(running).toBe(0);
  });

  it("keeps the slot while a job the API gave up on still runs", async () => {
    started.length = 0;
    maxAcmeAtOnce = 0;
    // A 2 s job; the API waits at least 1 s, then stops waiting while the job carries on.
    acmeMs = 2000;
    await expect(client.run(acme(), 100)).rejects.toBeInstanceOf(RunnerUnavailableError);
    acmeMs = 50;
    const startedAt = Date.now();
    await client.run(acme(), 10_000);
    // The second job only started after the first really ended (about 1 s later).
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(700);
    expect(maxAcmeAtOnce).toBe(1);
  });
});
