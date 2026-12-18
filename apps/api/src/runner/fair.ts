// Fair use of the shared runner (Phase 5.6, A205). The runner takes jobs first come, first
// served. If one company could put 50 jobs on the queue at once (a bulk update of all its
// sites), everyone else's work would wait behind them. So each company may have only a few
// jobs on the queue at a time; its next job waits here, in order, until one of them finishes.
// Ulix Digital's work and hub-wide jobs (uptime, feeds, DNS) are not limited here.
import type { RunnerJob } from "@ulixops/shared";

/** The company a job works for, or null for Ulix Digital and hub-wide jobs. */
export function companyOfJob(job: RunnerJob): string | null {
  const scope =
    "target" in job && job.target && "vaultScope" in job.target
      ? job.target.vaultScope
      : "vaultScope" in job
        ? job.vaultScope
        : undefined;
  return scope && scope !== "platform" ? scope : null;
}

/** A counting semaphore per key, first in first out. */
export class KeyedLimiter {
  private readonly active = new Map<string, number>();
  private readonly waiting = new Map<string, (() => void)[]>();

  constructor(private readonly limit: number) {}

  /** How many slots the key holds now (for tests and logs). */
  inUse(key: string): number {
    return this.active.get(key) ?? 0;
  }

  /**
   * Waits for a slot; resolves with its release function, or null if none was free in time.
   * The release function is safe to call more than once.
   */
  acquire(key: string, timeoutMs: number): Promise<(() => void) | null> {
    const take = () => {
      this.active.set(key, this.inUse(key) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.release(key);
      };
    };
    if (this.inUse(key) < this.limit && !this.waiting.get(key)?.length)
      return Promise.resolve(take());
    return new Promise((resolve) => {
      const queue = this.waiting.get(key) ?? [];
      const wake = () => {
        clearTimeout(timer);
        resolve(take());
      };
      const timer = setTimeout(() => {
        const list = this.waiting.get(key) ?? [];
        const at = list.indexOf(wake);
        if (at >= 0) list.splice(at, 1);
        if (list.length === 0) this.waiting.delete(key);
        resolve(null);
      }, timeoutMs);
      queue.push(wake);
      this.waiting.set(key, queue);
    });
  }

  private release(key: string): void {
    const left = this.inUse(key) - 1;
    if (left > 0) this.active.set(key, left);
    else this.active.delete(key);
    const queue = this.waiting.get(key);
    const next = queue?.shift();
    if (queue && queue.length === 0) this.waiting.delete(key);
    next?.();
  }
}
