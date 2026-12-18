"use client";

// Settings → Server health (A217): a macOS-style window of live vital signs. History lives only
// in this tab (it restarts on reload); nothing is stored. Colours come from design tokens.
import { widthPct } from "@/lib/pct-class";
import { type HealthLevel, ServerHealthView, SERVER_HEALTH_LIMITS } from "@ulixops/shared";
import { Pause, Play, RefreshCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { usePoll } from "@/lib/use-poll";
import { cn } from "@/lib/utils";

const MAX_POINTS = 60;
const INTERVALS = [5, 10, 30] as const;

interface Point {
  t: number;
  cpu: number;
  mem: number;
  rx: number;
  tx: number;
}

const TONE: Record<HealthLevel, { text: string; bg: string; label: string }> = {
  healthy: { text: "text-success", bg: "bg-success", label: "Healthy" },
  warning: { text: "text-warning", bg: "bg-warning", label: "Needs attention" },
  critical: { text: "text-destructive", bg: "bg-destructive", label: "Critical" },
};

function bytes(n: number, digits = 1): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(i === 0 ? 0 : digits)} ${units[i]}`;
}

function uptime(sec: number): string {
  const d = Math.floor(sec / 86_400);
  const h = Math.floor((sec % 86_400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function levelFor(value: number, warn: number, critical: number): HealthLevel {
  return value >= critical ? "critical" : value >= warn ? "warning" : "healthy";
}

function Sparkline({
  values,
  max = 100,
  className,
}: {
  values: number[];
  max?: number;
  className?: string;
}) {
  const w = 120;
  const h = 32;
  if (values.length < 2) return <svg viewBox={`0 0 ${w} ${h}`} className={className} aria-hidden />;
  const top = Math.max(max, 1);
  const pts = values.map((v, i) => [
    (i / (values.length - 1)) * w,
    h - 2 - (Math.min(v, top) / top) * (h - 4),
  ]);
  const line = pts.map(([x, y]) => `${x?.toFixed(1)},${y?.toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={className} aria-hidden preserveAspectRatio="none">
      <polygon points={`0,${h} ${line} ${w},${h}`} fill="currentColor" opacity="0.12" />
      <polyline
        points={line}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function Bar({ pct, level }: { pct: number; level: HealthLevel }) {
  return (
    <div
      className="h-2 w-full overflow-hidden rounded-full bg-foreground/10"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
    >
      <div
        className={cn(
          "h-full rounded-full transition-[width] duration-200",
          TONE[level].bg,
          widthPct(pct),
        )}
      />
    </div>
  );
}

function Tile({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="glass grid gap-3 p-4" aria-label={title}>
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function Pill({ level, children }: { level: HealthLevel; children: ReactNode }) {
  return (
    <span
      className={cn(
        "glass-pill inline-flex items-center gap-1.5 bg-foreground/5",
        TONE[level].text,
      )}
    >
      <span className={cn("size-1.5 rounded-full", TONE[level].bg)} aria-hidden />
      {children}
    </span>
  );
}

/** Two lines (CPU, memory) over the last readings, like Activity Monitor's graph. */
function History({ points }: { points: Point[] }) {
  const w = 600;
  const h = 160;
  const path = (key: "cpu" | "mem") =>
    points
      .map((p, i) => {
        const x =
          points.length < 2
            ? 0
            : (i / (MAX_POINTS - 1)) * w + (MAX_POINTS - points.length) * (w / (MAX_POINTS - 1));
        return `${x.toFixed(1)},${(h - (Math.min(p[key], 100) / 100) * h).toFixed(1)}`;
      })
      .join(" ");
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="h-44 w-full"
      role="img"
      aria-label="CPU and memory over the last readings"
      preserveAspectRatio="none"
    >
      {[0, 25, 50, 75, 100].map((g) => (
        <line
          key={g}
          x1="0"
          x2={w}
          y1={h - (g / 100) * h}
          y2={h - (g / 100) * h}
          stroke="currentColor"
          opacity="0.1"
          strokeDasharray="3 4"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {points.length > 1 && (
        <>
          <polyline
            points={path("mem")}
            fill="none"
            className="text-success"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          <polyline
            points={path("cpu")}
            fill="none"
            className="text-primary"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </>
      )}
    </svg>
  );
}

export function ServerHealthDashboard({ initial }: { initial: ServerHealthView }) {
  const [view, setView] = useState(initial);
  const [points, setPoints] = useState<Point[]>(() => [
    {
      t: Date.parse(initial.collectedAt),
      cpu: initial.cpu.usagePct,
      mem: initial.memory.usedPct,
      rx: 0,
      tx: 0,
    },
  ]);
  const [every, setEvery] = useState<(typeof INTERVALS)[number]>(5);
  const [live, setLive] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  const last = useRef(initial);

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/server-health", { cache: "no-store" });
      const parsed = ServerHealthView.safeParse(await res.json().catch(() => null));
      if (!res.ok || !parsed.success) throw new Error("bad answer");
      const next = parsed.data;
      const dt = Math.max(
        1,
        (Date.parse(next.collectedAt) - Date.parse(last.current.collectedAt)) / 1000,
      );
      const rx = Math.max(0, (next.network.rxBytes - last.current.network.rxBytes) / dt);
      const tx = Math.max(0, (next.network.txBytes - last.current.network.txBytes) / dt);
      last.current = next;
      setView(next);
      setPoints((prev) =>
        [
          ...prev,
          {
            t: Date.parse(next.collectedAt),
            cpu: next.cpu.usagePct,
            mem: next.memory.usedPct,
            rx,
            tx,
          },
        ].slice(-MAX_POINTS),
      );
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }, []);

  // Stops after five quiet minutes so an abandoned tab can still reach the idle timeout (A225).
  usePoll(
    () => {
      if (!busy) void refresh();
    },
    every * 1000,
    live,
  );

  // Re-render each second so "updated Ns ago" stays true between readings.
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);

  const L = SERVER_HEALTH_LIMITS;
  const lastPoint = points[points.length - 1];
  const rxRate = lastPoint?.rx ?? 0;
  const txRate = lastPoint?.tx ?? 0;
  const ago = Math.max(0, Math.round((Date.now() - Date.parse(view.collectedAt)) / 1000));
  const cpuLevel = levelFor(view.cpu.usagePct, L.cpuWarn, L.cpuCritical);
  const memLevel = levelFor(view.memory.usedPct, L.memoryWarn, L.memoryCritical);
  const diskLevel = levelFor(view.disk.usedPct, L.diskWarn, L.diskCritical);
  const { provider } = view;

  return (
    <div className="font-mac glass overflow-hidden" aria-live="off">
      {/* Title bar */}
      <div className="glass-head flex flex-wrap items-center gap-3 border-b px-4 py-3">
        <div
          className="flex gap-1.5"
          role="img"
          aria-label={live && !failed ? "Live, updating" : "Not updating"}
        >
          {["", "[animation-delay:200ms]", "[animation-delay:400ms]"].map((delay, i) => (
            <span
              key={i}
              aria-hidden
              className={cn(
                "size-2.5 rounded-full",
                live && !failed
                  ? cn(TONE[view.level].bg, "motion-safe:animate-pulse", delay)
                  : "bg-muted-foreground/40",
              )}
            />
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">Server health</h2>
          <p className="truncate text-xs text-muted-foreground">
            {view.host.hostname} · updated {ago}s ago{failed ? " · connection lost, retrying" : ""}
          </p>
        </div>
        <Pill level={view.level}>{TONE[view.level].label}</Pill>
        <div className="flex items-center gap-1" role="group" aria-label="Refresh">
          {INTERVALS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setEvery(s)}
              aria-pressed={every === s}
              className={cn(
                "glass-pill transition-colors duration-150",
                every === s
                  ? "bg-primary text-primary-foreground"
                  : "bg-foreground/5 text-muted-foreground hover:text-foreground",
              )}
            >
              {s}s
            </button>
          ))}
          <button
            type="button"
            onClick={() => setLive((v) => !v)}
            aria-label={live ? "Pause live updates" : "Resume live updates"}
            className="ml-1 grid size-7 place-items-center rounded-full bg-foreground/5 text-muted-foreground transition-colors duration-150 hover:text-foreground"
          >
            {live ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={busy}
            aria-label="Refresh now"
            className="grid size-7 place-items-center rounded-full bg-foreground/5 text-muted-foreground transition-colors duration-150 hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className={cn("size-3.5", busy && "motion-safe:animate-spin")} />
          </button>
        </div>
      </div>

      <div className="grid gap-4 p-4">
        {/* Where it runs */}
        <section
          className="glass grid gap-3 p-4 sm:grid-cols-[auto_1fr] sm:items-center"
          aria-label="Hosting provider"
        >
          <div className="grid gap-1">
            <p className="text-xs font-medium text-muted-foreground">Main server runs on</p>
            <p className="text-2xl font-semibold tracking-tight">{provider.label}</p>
            <p className="text-xs text-muted-foreground">
              {provider.confidence === "certain"
                ? "Detected automatically"
                : provider.confidence === "probable"
                  ? "Best guess from the host's own details"
                  : "Could not be detected"}
              {view.host.instanceType ? ` · ${view.host.instanceType}` : ""}
            </p>
          </div>
          <dl className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2 sm:justify-self-end">
            <Detail k="System" v={view.host.os} />
            <Detail k="Kernel" v={view.host.kernel} />
            <Detail
              k="CPU"
              v={`${view.host.cores} core${view.host.cores === 1 ? "" : "s"} · ${view.host.cpuModel}`}
            />
            <Detail k="Uptime" v={uptime(view.host.uptimeSec)} />
            <Detail k="Detected from" v={provider.evidence.slice(0, 2).join("; ") || "—"} />
          </dl>
        </section>

        {/* Tiles */}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Tile title="CPU utilisation">
            <div className="flex items-end justify-between gap-2">
              <p className={cn("text-3xl font-semibold tabular-nums", TONE[cpuLevel].text)}>
                {view.cpu.usagePct.toFixed(1)}%
              </p>
              <Sparkline values={points.map((p) => p.cpu)} className="h-8 w-24 text-primary" />
            </div>
            <p className="text-xs text-muted-foreground">
              Load {view.cpu.load1.toFixed(2)} · {view.cpu.load5.toFixed(2)} ·{" "}
              {view.cpu.load15.toFixed(2)}
            </p>
          </Tile>
          <Tile title="Memory">
            <p className="text-3xl font-semibold tabular-nums">
              {bytes(view.memory.usedBytes)}{" "}
              <span className="text-sm font-normal text-muted-foreground">
                / {bytes(view.memory.totalBytes, 0)}
              </span>
            </p>
            <Bar pct={view.memory.usedPct} level={memLevel} />
            <p className="text-xs text-muted-foreground">
              {view.memory.usedPct.toFixed(1)}% used
              {view.memory.swapTotalBytes > 0 ? ` · swap ${bytes(view.memory.swapUsedBytes)}` : ""}
            </p>
          </Tile>
          <Tile title="Disk (system volume)">
            <p className="text-3xl font-semibold tabular-nums">
              {bytes(view.disk.usedBytes)}{" "}
              <span className="text-sm font-normal text-muted-foreground">
                / {bytes(view.disk.totalBytes, 0)}
              </span>
            </p>
            <Bar pct={view.disk.usedPct} level={diskLevel} />
            <p className="text-xs text-muted-foreground">{view.disk.usedPct.toFixed(1)}% used</p>
          </Tile>
          <Tile title="Network (hub traffic)">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <p className="text-lg font-semibold tabular-nums">{bytes(rxRate)}/s</p>
                <p className="text-xs text-muted-foreground">In</p>
                <Sparkline
                  values={points.map((p) => p.rx)}
                  max={Math.max(...points.map((p) => p.rx), 1024)}
                  className="h-6 w-full text-primary"
                />
              </div>
              <div>
                <p className="text-lg font-semibold tabular-nums">{bytes(txRate)}/s</p>
                <p className="text-xs text-muted-foreground">Out</p>
                <Sparkline
                  values={points.map((p) => p.tx)}
                  max={Math.max(...points.map((p) => p.tx), 1024)}
                  className="h-6 w-full text-warning"
                />
              </div>
            </div>
          </Tile>
        </div>

        {/* History + services */}
        <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
          <section className="glass grid gap-2 p-4" aria-label="History">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold">CPU &amp; memory</h3>
              <p className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className="flex items-center gap-1">
                  <span className="size-2 rounded-full bg-primary" aria-hidden />
                  CPU
                </span>
                <span className="flex items-center gap-1">
                  <span className="size-2 rounded-full bg-success" aria-hidden />
                  Memory
                </span>
                <span>last {Math.round((points.length * every) / 60) || 1} min, this tab only</span>
              </p>
            </div>
            <History points={points} />
          </section>

          <section className="glass overflow-hidden" aria-label="Services">
            <h3 className="glass-head border-b px-4 py-3 text-sm font-semibold">Services</h3>
            <ul>
              {view.services.map((s) => (
                <li
                  key={s.key}
                  className="glass-row flex items-center justify-between gap-3 border-b px-4 py-3 text-sm last:border-b-0"
                >
                  <span className="flex items-center gap-2">
                    <span className={cn("size-2 rounded-full", TONE[s.level].bg)} aria-hidden />
                    {s.name}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {s.latencyMs !== null ? `${s.latencyMs} ms` : s.note}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>

        {view.warnings.length > 0 && (
          <section className="glass p-4" aria-label="Warnings">
            <h3 className="mb-2 text-sm font-semibold">Needs attention</h3>
            <ul className="grid gap-1 text-sm">
              {view.warnings.map((w) => (
                <li key={w} className={cn("flex gap-2", TONE[view.level].text)}>
                  <span aria-hidden>•</span>
                  <span className="text-foreground">{w}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className="text-xs text-muted-foreground">
          These readings are from the machine UlixOps itself runs on. Network shows the hub&apos;s
          own traffic. Client websites are monitored under Monitoring, not here.
        </p>
      </div>
    </div>
  );
}

function Detail({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex gap-2">
      <dt className="shrink-0 text-muted-foreground">{k}</dt>
      <dd className="min-w-0 truncate" title={v}>
        {v}
      </dd>
    </div>
  );
}
