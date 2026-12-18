// Short-lived session reuse for site.files (A183/A185).
// FileZilla feels fast because it keeps one connection open; without a pool every list/read
// paid a full TCP + auth handshake through the job queue.
import type { SshTarget } from "@ulixops/shared";
import { connectFtp } from "./ftp";
import type { SshConnector, SshSession } from "./ssh";
import { ScopedVault, type Vault } from "./vault";

const IDLE_MS = 90_000;
const MAX_SESSIONS = 12;
const SWEEP_MS = 15_000;
/**
 * Upper bound for one pooled op, connect included (A196). Below the API's 120 s wait for
 * site.files, so the hub never waits on a runner slot that nobody is listening to. A host that
 * drops the socket mid-op (GoDaddy, 2026-12-04) left ssh2 callbacks pending forever, holding
 * both runner slots and the per-key chain; the deadline closes the socket and frees both.
 */
export const FILES_OP_TIMEOUT_MS = 100_000;

/** The pooled op ran past FILES_OP_TIMEOUT_MS; its socket was closed. Never retried. */
export class FilesOpTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`The file server stopped responding (gave up after ${Math.round(timeoutMs / 1000)} s)`);
    this.name = "FilesOpTimeoutError";
  }
}

interface Slot {
  session: SshSession;
  lastUsed: number;
}

function poolKey(target: SshTarget): string {
  return [
    // A199: never share an open session across companies, even for identical targets.
    target.vaultScope ?? "platform",
    target.protocol ?? "sftp",
    target.host,
    String(target.port),
    target.user,
    target.credentialRef,
    target.authMode ?? "key",
    target.hostKey ?? "tofu",
  ].join("|");
}

export class FilesSessionPool {
  private readonly slots = new Map<string, Slot>();
  /** Tail of the per-key serial chain so overlapping ops on one socket never interleave. */
  private readonly tails = new Map<string, Promise<unknown>>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly ssh: SshConnector,
    private readonly vault: Vault,
    private readonly now: () => number = Date.now,
    private readonly opTimeoutMs: number = FILES_OP_TIMEOUT_MS,
  ) {}

  /** Run `use` on a pooled SSH session; connects on miss, keeps the socket for IDLE_MS. */
  async withSession<T>(target: SshTarget, use: (session: SshSession) => Promise<T>): Promise<T> {
    this.ensureSweep();
    const key = poolKey(target);
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tails.set(
      key,
      prev.then(
        () => gate,
        () => gate,
      ),
    );
    await prev.then(
      () => undefined,
      () => undefined,
    );
    try {
      return await this.withDeadline(key, (state) => this.runOnSlot(key, target, use, state));
    } finally {
      release();
    }
  }

  /** Reject after opTimeoutMs and close the slot's socket so the hung op can't hold it. */
  private withDeadline<T>(
    key: string,
    run: (state: { timedOut: boolean }) => Promise<T>,
  ): Promise<T> {
    const state = { timedOut: false };
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        state.timedOut = true;
        this.drop(key);
        reject(new FilesOpTimeoutError(this.opTimeoutMs));
      }, this.opTimeoutMs);
      run(state).then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  }

  private async runOnSlot<T>(
    key: string,
    target: SshTarget,
    use: (session: SshSession) => Promise<T>,
    state: { timedOut: boolean },
  ): Promise<T> {
    let slot = this.slots.get(key);
    if (!slot) {
      const secret =
        target.authMode === "anonymous"
          ? ""
          : await new ScopedVault(this.vault, target.vaultScope).read(target.credentialRef);
      const protocol = target.protocol ?? "sftp";
      const session =
        protocol === "ftp" || protocol === "ftps"
          ? await connectFtp(target, secret)
          : await this.ssh.connect(target, secret);
      if (state.timedOut) {
        // The deadline already answered this job; don't pool a socket nobody will use.
        session.close();
        throw new FilesOpTimeoutError(this.opTimeoutMs);
      }
      this.evictIfFull();
      slot = { session, lastUsed: this.now() };
      this.slots.set(key, slot);
    }
    slot.lastUsed = this.now();
    try {
      return await use(slot.session);
    } catch (error) {
      this.drop(key);
      throw error;
    }
  }

  /** Test helper: how many live pooled sessions. */
  size(): number {
    return this.slots.size;
  }

  closeAll(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    for (const key of [...this.slots.keys()]) this.drop(key);
    this.tails.clear();
  }

  private drop(key: string): void {
    const slot = this.slots.get(key);
    if (!slot) return;
    this.slots.delete(key);
    try {
      slot.session.close();
    } catch {
      // already closed
    }
  }

  private evictIfFull(): void {
    while (this.slots.size >= MAX_SESSIONS) {
      let oldestKey: string | null = null;
      let oldestAt = Infinity;
      for (const [k, slot] of this.slots) {
        if (slot.lastUsed < oldestAt) {
          oldestAt = slot.lastUsed;
          oldestKey = k;
        }
      }
      if (!oldestKey) break;
      this.drop(oldestKey);
    }
  }

  private ensureSweep(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      const cutoff = this.now() - IDLE_MS;
      for (const [key, slot] of this.slots) {
        if (slot.lastUsed < cutoff) this.drop(key);
      }
    }, SWEEP_MS);
    if (typeof this.sweepTimer === "object" && "unref" in this.sweepTimer) {
      this.sweepTimer.unref();
    }
  }
}
