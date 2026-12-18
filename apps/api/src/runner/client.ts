// The API's only way to reach sites or the vault: a job on the queue, answered by the runner.
import {
  DNS_QUEUE,
  MONITOR_QUEUE,
  queueForJob,
  REMOTE_QUEUE,
  RunnerJob,
  VISUAL_QUEUE,
} from "@ulixops/shared";
import { Queue, QueueEvents } from "bullmq";
import type { Redis } from "ioredis";
import { companyOfJob, KeyedLimiter } from "./fair";

/** A job the API stopped waiting for still holds its company's slot until it ends (A205). */
const HOLD_MAX_MS = 6 * 60 * 60 * 1000;

export interface RunOptions {
  /** Progress the runner reports while the job runs (validate before use), A143. */
  onProgress?: (data: unknown) => void;
}

export interface RunnerClient {
  run(job: RunnerJob, timeoutMs?: number, options?: RunOptions): Promise<unknown>;
}

/** The runner didn't answer in time (down, or busy). */
export class RunnerUnavailableError extends Error {}
/** The runner answered with a failure; the message is already redacted by the runner. */
export class RunnerJobFailedError extends Error {}

export class BullRunnerClient implements RunnerClient {
  /** remote-ops, monitor-ops (A149), visual-ops (A163), dns-ops (A208). */
  private readonly queues: Map<string, { queue: Queue; events: QueueEvents }>;

  /** At most this many of one company's jobs on the queues at once (A205). */
  private readonly perCompany: KeyedLimiter;

  /** `connect` must return a fresh connection with maxRetriesPerRequest: null each time. */
  constructor(
    connect: () => Redis,
    /** `prefix` keeps test queues apart from a real runner's (BullMQ key prefix). */
    options: { jobsPerCompany?: number; prefix?: string } = {},
  ) {
    this.perCompany = new KeyedLimiter(options.jobsPerCompany ?? 2);
    const prefix = options.prefix ? { prefix: options.prefix } : {};
    this.queues = new Map(
      [REMOTE_QUEUE, MONITOR_QUEUE, VISUAL_QUEUE, DNS_QUEUE].map((name) => [
        name,
        {
          queue: new Queue(name, { connection: connect(), ...prefix }),
          events: new QueueEvents(name, { connection: connect(), ...prefix }),
        },
      ]),
    );
  }

  async run(job: RunnerJob, timeoutMs = 45_000, options: RunOptions = {}): Promise<unknown> {
    const target = this.queues.get(queueForJob(job.type));
    if (!target) throw new Error("No queue for this job");
    const { queue, events } = target;
    const parsed = RunnerJob.parse(job);
    // A company's job waits here for its turn; the wait counts against the same timeout.
    const company = companyOfJob(parsed);
    const startedAt = Date.now();
    const slot = company ? await this.perCompany.acquire(company, timeoutMs) : () => undefined;
    if (!slot)
      throw new RunnerUnavailableError("The runner is still busy with this company's other work");
    let release: (() => void) | null = slot;
    let added: Awaited<ReturnType<Queue["add"]>>;
    try {
      added = await queue.add(job.type, parsed, {
        attempts: 1,
        // File contents (wp-config.php, .env) pass through these jobs: drop them the moment they
        // finish instead of keeping them in Redis for an hour or a day (A229).
        ...(job.type === "site.files"
          ? { removeOnComplete: true, removeOnFail: { age: 60 } }
          : {
              removeOnComplete: { age: 3600, count: 1000 },
              removeOnFail: { age: 24 * 3600, count: 1000 },
            }),
      });
    } catch (error) {
      slot();
      throw error;
    }
    const remainingMs = Math.max(1000, timeoutMs - (Date.now() - startedAt));
    const onProgress = options.onProgress;
    const listener = ({ jobId, data }: { jobId: string; data: unknown }) => {
      if (jobId === added.id) onProgress?.(data);
    };
    if (onProgress) events.on("progress", listener);
    try {
      return await added.waitUntilFinished(events, remainingMs);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      // Only BullMQ's waitUntilFinished TTL — not a WP-CLI "Command timed out after N s"
      // from a finished failed job (that was misreported as runner_unavailable — A115).
      if (/timed out before finishing/i.test(message)) {
        // The job is still queued or running: its company keeps the slot until it ends.
        if (company) {
          const held = slot;
          release = null;
          void added
            .waitUntilFinished(events, HOLD_MAX_MS)
            .catch(() => undefined)
            .finally(held);
        }
        throw new RunnerUnavailableError("The runner did not answer in time");
      }
      throw new RunnerJobFailedError(message.slice(0, 500));
    } finally {
      if (onProgress) events.off("progress", listener);
      release?.();
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled(
      [...this.queues.values()].flatMap(({ queue, events }) => [events.close(), queue.close()]),
    );
  }
}
