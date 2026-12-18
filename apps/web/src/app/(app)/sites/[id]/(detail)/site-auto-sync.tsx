"use client";
// Keeps one site's data fresh while its page is open (owner request): when the page opens, and
// again shortly after anything is done to the site by hand, it runs Test connection (pinned
// hosts only), Check for updates and Run health check through the same stable route the Sites
// list buttons use (A119). Nothing runs when nobody has the page open.
import type { EnvKind } from "@ulixops/shared";
import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { timeAgo } from "@/lib/format";

type Step = "test" | "updates" | "health";
export type AutoSyncEnv = { kind: EnvKind; pinned: boolean };

/** Don't repeat the page-open sync for a site synced this recently (tab switches, reloads). */
const OPEN_THROTTLE_MS = 2 * 60_000;
/** How often the page asks whether something was done to the site. */
const WATCH_EVERY_MS = 8_000;
/** Let a manual action finish its own refresh before syncing again. */
const AFTER_ACTION_DELAY_MS = 2_500;

const label = (kind: EnvKind) => (kind === "PRODUCTION" ? "production" : "staging");

async function runStep(
  action: Step,
  siteId: string,
  siteName: string,
  kind: EnvKind,
): Promise<{ ok: boolean; detail: string }> {
  try {
    const res = await fetch("/api/sites/quick-action", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ siteId, kind, action, siteName }),
    });
    const json: unknown = await res.json().catch(() => null);
    if (!res.ok || !json || typeof json !== "object") {
      return { ok: false, detail: res.status === 401 ? "Session expired" : `HTTP ${res.status}` };
    }
    const row = json as { ok?: unknown; unhealthy?: unknown; detail?: unknown };
    return {
      ok: row.ok === true || row.unhealthy === true,
      detail: typeof row.detail === "string" ? row.detail : "",
    };
  } catch {
    return { ok: false, detail: "Request failed" };
  }
}

async function probe(siteId: string): Promise<{ running: boolean; latest: string | null } | null> {
  try {
    const res = await fetch(`/api/sites/jobs-state?siteId=${encodeURIComponent(siteId)}`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { running?: unknown; latestFinishedId?: unknown };
    return {
      running: json.running === true,
      latest: typeof json.latestFinishedId === "string" ? json.latestFinishedId : null,
    };
  } catch {
    return null;
  }
}

export function SiteAutoSync({
  siteId,
  siteName,
  envs,
  canTest,
  custom,
}: {
  siteId: string;
  siteName: string;
  envs: AutoSyncEnv[];
  /** Test connection needs sites.manage; the other two need only sites.refresh. */
  canTest: boolean;
  custom: boolean;
}) {
  const router = useRouter();
  // Props are new objects after every server refresh; read the latest through a ref so the
  // callbacks and effects below keep a stable identity and don't restart on each refresh.
  const latest = useRef({ envs, canTest, custom, siteName });
  latest.current = { envs, canTest, custom, siteName };
  const busy = useRef(false);
  const baseline = useRef<string | null | undefined>(undefined);
  const [status, setStatus] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const storageKey = `ulixops.autosync.${siteId}`;

  const sync = useCallback(async () => {
    const { envs, canTest, custom, siteName } = latest.current;
    if (busy.current || envs.length === 0) return;
    busy.current = true;
    const found: string[] = [];
    try {
      for (const env of envs) {
        // Commands only run once the host key is pinned; this never pins a key by itself.
        if (!env.pinned) continue;
        const steps: Step[] = [
          ...(canTest ? (["test"] as const) : []),
          ...(custom ? [] : (["updates"] as const)),
          "health",
        ];
        for (const step of steps) {
          setStatus(
            `Syncing ${label(env.kind)}: ${
              step === "test"
                ? "testing connection"
                : step === "updates"
                  ? "checking for updates"
                  : "running health check"
            }…`,
          );
          const result = await runStep(step, siteId, siteName, env.kind);
          if (!result.ok) found.push(`${label(env.kind)} ${step}: ${result.detail}`.slice(0, 200));
        }
      }
    } finally {
      const stamp = new Date().toISOString();
      window.sessionStorage.setItem(storageKey, String(Date.now()));
      setSyncedAt(stamp);
      setProblems(found);
      setStatus(null);
      // Our own jobs must not trigger another sync: remember the newest one as the baseline.
      const state = await probe(siteId);
      if (state) baseline.current = state.latest;
      busy.current = false;
      router.refresh();
    }
  }, [router, siteId, storageKey]);

  // On open: sync unless this site was synced a moment ago.
  useEffect(() => {
    const last = Number(window.sessionStorage.getItem(storageKey) ?? "0");
    if (Date.now() - last < OPEN_THROTTLE_MS) {
      void probe(siteId).then((state) => {
        if (state && baseline.current === undefined) baseline.current = state.latest;
      });
      return;
    }
    void sync();
  }, [siteId, storageKey, sync]);

  // While open: when a new job finished that this page didn't run, sync again.
  useEffect(() => {
    let timer: number | undefined;
    const tick = async () => {
      if (document.visibilityState === "visible" && !busy.current) {
        const state = await probe(siteId);
        if (state && !state.running) {
          if (baseline.current === undefined) baseline.current = state.latest;
          else if (state.latest !== baseline.current) {
            baseline.current = state.latest;
            await new Promise((r) => window.setTimeout(r, AFTER_ACTION_DELAY_MS));
            await sync();
          }
        }
      }
      timer = window.setTimeout(() => void tick(), WATCH_EVERY_MS);
    };
    timer = window.setTimeout(() => void tick(), WATCH_EVERY_MS);
    return () => window.clearTimeout(timer);
  }, [siteId, sync]);

  if (envs.length === 0) return null;
  const tone = status
    ? "border-warning/40 bg-warning/10 text-warning"
    : problems.length > 0
      ? "border-warning/40 bg-warning/10 text-foreground"
      : "border-success/30 bg-success/10 text-foreground";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span
        role="status"
        aria-live="polite"
        className={`inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm font-medium ${tone}`}
      >
        <RefreshCw className={`size-4 ${status ? "motion-safe:animate-spin" : ""}`} aria-hidden />
        {status ??
          (syncedAt
            ? `Synced ${timeAgo(syncedAt)}${problems.length ? " · some checks had problems" : ""}`
            : "Auto-sync on")}
      </span>
      {!status && (
        <Button type="button" variant="outline" size="sm" onClick={() => void sync()}>
          Sync now
        </Button>
      )}
      {problems.length > 0 && !status && (
        <span className="text-sm text-warning" title={problems.join("\n")}>
          {problems.length === 1 ? problems[0] : `${problems.length} checks had problems`}
        </span>
      )}
    </div>
  );
}
