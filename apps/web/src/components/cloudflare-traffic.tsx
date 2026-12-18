"use client";
// Cloudflare traffic panels (A218): a 7-day tile per metric. Click a tile to see the whole month
// as a chart; select several to compare them on one chart (each scaled to its own peak, because
// requests, bytes and percentages share no unit).
import { heightPct, leftPct, topPct } from "@/lib/pct-class";
import { CF_SUMMARY_DAYS, type CfDayMetrics, cacheRatio } from "@ulixops/shared";
import { X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const percent = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);

function bytesText(n: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

type Key = "requests" | "bytes" | "cache" | "threats" | "uniques";

interface Metric {
  key: Key;
  label: string;
  hint?: string;
  /** One day's value. */
  pick: (d: CfDayMetrics) => number;
  /** A day value as text. */
  format: (v: number) => string;
  /** The headline for a set of days. */
  total: (days: CfDayMetrics[]) => string;
  /** Tailwind text colour; the chart and the tile bars draw with currentColor. */
  color: string;
  /** The tile's look while selected, in the same colour as its chart line. */
  selected: string;
}

const METRICS: Metric[] = [
  {
    key: "requests",
    label: "Requests",
    pick: (d) => d.requests,
    format: (v) => compact.format(v),
    total: (days) => compact.format(days.reduce((a, d) => a + d.requests, 0)),
    color: "text-primary",
    selected: "border-primary bg-primary/10 ring-1 ring-primary",
  },
  {
    key: "bytes",
    label: "Bandwidth",
    pick: (d) => d.bytes,
    format: bytesText,
    total: (days) => bytesText(days.reduce((a, d) => a + d.bytes, 0)),
    color: "text-success",
    selected: "border-success bg-success/10 ring-1 ring-success",
  },
  {
    key: "cache",
    label: "Cache ratio",
    pick: (d) => (d.requests ? (d.cachedRequests / d.requests) * 100 : 0),
    format: (v) => `${Math.round(v)}%`,
    total: (days) => percent(cacheRatio(days)),
    color: "text-warning",
    selected: "border-warning bg-warning/10 ring-1 ring-warning",
  },
  {
    key: "threats",
    label: "Threats blocked",
    pick: (d) => d.threats,
    format: (v) => compact.format(v),
    total: (days) => compact.format(days.reduce((a, d) => a + d.threats, 0)),
    color: "text-destructive",
    selected: "border-destructive bg-destructive/10 ring-1 ring-destructive",
  },
  {
    key: "uniques",
    label: "Unique visitors",
    hint: "Summed per day",
    pick: (d) => d.uniques,
    format: (v) => compact.format(v),
    total: (days) => compact.format(days.reduce((a, d) => a + d.uniques, 0)),
    color: "text-foreground",
    selected: "border-foreground bg-foreground/10 ring-1 ring-foreground",
  },
];

const dayLabel = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

function Tile({
  metric,
  days,
  selected,
  onToggle,
}: {
  metric: Metric;
  days: CfDayMetrics[];
  selected: boolean;
  onToggle: () => void;
}) {
  const series = days.map((d) => ({ date: d.date, v: metric.pick(d) }));
  const max = Math.max(...series.map((d) => d.v), 1);
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onToggle}
      className={cn(
        "grid gap-2 rounded-lg border p-3 text-left transition-colors duration-150 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        selected && metric.selected,
      )}
    >
      <span>
        <span className="block text-xs text-muted-foreground">{metric.label}</span>
        <span className="block text-xl font-semibold tabular-nums">{metric.total(days)}</span>
        {metric.hint && <span className="block text-xs text-muted-foreground">{metric.hint}</span>}
      </span>
      <span
        role="img"
        aria-label={`${metric.label} per day: ${series.map((d) => `${d.date} ${metric.format(d.v)}`).join(", ")}`}
        className={cn("flex h-10 items-end gap-0.5", metric.color)}
      >
        {series.map((d) => (
          <span
            key={d.date}
            title={`${d.date}: ${metric.format(d.v)}`}
            className="flex h-full flex-1 flex-col justify-end"
          >
            <span
              className={`rounded-sm bg-current opacity-70 ${heightPct(Math.max(4, (d.v / max) * 100))}`}
            />
          </span>
        ))}
      </span>
    </button>
  );
}

const W = 720;
const H = 200;
const PAD = { l: 8, r: 8, t: 8, b: 8 };

function MonthChart({ metrics, days }: { metrics: Metric[]; days: CfDayMetrics[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const n = days.length;
  const x = (i: number) => PAD.l + (n <= 1 ? 0 : (i / (n - 1)) * (W - PAD.l - PAD.r));
  const single = metrics.length === 1;
  const slot = (W - PAD.l - PAD.r) / n;
  const at = hover ?? n - 1;
  return (
    <div className="grid gap-3">
      <div>
        <div className="relative">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className="h-52 w-full"
            role="img"
            aria-label={`${metrics.map((m) => m.label).join(", ")} per day over the last ${n} days`}
            onMouseLeave={() => setHover(null)}
            onMouseMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const px = ((e.clientX - r.left) / r.width) * W;
              setHover(
                Math.min(
                  n - 1,
                  Math.max(0, Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * (n - 1))),
                ),
              );
            }}
          >
            {[0.25, 0.5, 0.75].map((f) => (
              <line
                key={f}
                x1={PAD.l}
                x2={W - PAD.r}
                y1={PAD.t + (1 - f) * (H - PAD.t - PAD.b)}
                y2={PAD.t + (1 - f) * (H - PAD.t - PAD.b)}
                className="stroke-border"
                strokeDasharray="3 4"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {hover !== null && (
              <line
                x1={x(hover)}
                x2={x(hover)}
                y1={PAD.t}
                y2={H - PAD.b}
                className="stroke-muted-foreground/50"
                vectorEffect="non-scaling-stroke"
              />
            )}
            {metrics.map((m) => {
              const vals = days.map(m.pick);
              const max = Math.max(...vals, 1);
              const y = (v: number) => PAD.t + (1 - v / max) * (H - PAD.t - PAD.b);
              return single ? (
                <g key={m.key} className={m.color} fill="currentColor">
                  {vals.map((v, i) => (
                    <rect
                      key={days[i]?.date}
                      x={x(i) - slot * 0.35}
                      width={slot * 0.7}
                      y={y(v)}
                      height={Math.max(2, H - PAD.b - y(v))}
                      rx={2}
                      opacity={hover === null || hover === i ? 0.85 : 0.45}
                    />
                  ))}
                </g>
              ) : (
                <g key={m.key} className={m.color}>
                  <polyline
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                    points={vals.map((v, i) => `${x(i)},${y(v)}`).join(" ")}
                  />
                </g>
              );
            })}
          </svg>
          {hover !== null &&
            !single &&
            metrics.map((m) => {
              const vals = days.map(m.pick);
              const max = Math.max(...vals, 1);
              const v = vals[hover] ?? 0;
              return (
                <span
                  key={m.key}
                  aria-hidden
                  className={cn(
                    "pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current ring-2 ring-background",
                    m.color,
                    leftPct((x(hover) / W) * 100),
                    topPct(((PAD.t + (1 - v / max) * (H - PAD.t - PAD.b)) / H) * 100),
                  )}
                />
              );
            })}
        </div>
        <div className="flex justify-between px-1 text-xs text-muted-foreground">
          {[days[0], days[Math.floor(n / 2)], days[n - 1]].map((d, i) => (
            <span key={i}>{d ? dayLabel(d.date) : ""}</span>
          ))}
        </div>
      </div>
      <dl
        aria-live="polite"
        className="grid gap-x-6 gap-y-2 rounded-md bg-muted/40 px-3 py-2 text-sm sm:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]"
      >
        <div className="sm:col-span-full">
          <dt className="sr-only">Day</dt>
          <dd className="text-xs font-medium text-muted-foreground">
            {days[at] ? dayLabel(days[at].date) : ""}
            {hover === null ? " (latest) · hover the chart for another day" : ""}
          </dd>
        </div>
        {metrics.map((m) => {
          const d = days[at];
          const vals = days.map(m.pick);
          return (
            <div key={m.key} className="flex items-center justify-between gap-2">
              <dt className="flex items-center gap-2">
                <span className={cn("size-2 rounded-full bg-current", m.color)} aria-hidden />
                {m.label}
              </dt>
              <dd className="text-right tabular-nums">
                <span className="font-medium">{d ? m.format(m.pick(d)) : "–"}</span>
                <span className="block text-xs text-muted-foreground">
                  month {m.total(days)} · peak {m.format(Math.max(...vals))}
                </span>
              </dd>
            </div>
          );
        })}
      </dl>
      {!single && (
        <p className="text-xs text-muted-foreground">
          Each line is scaled to its own highest day so different units fit one chart; read the real
          values above.
        </p>
      )}
    </div>
  );
}

export function CloudflareTraffic({ days }: { days: CfDayMetrics[] }) {
  const [picked, setPicked] = useState<Key[]>([]);
  const week = days.slice(-CF_SUMMARY_DAYS);
  const toggle = (k: Key) =>
    setPicked((cur) => (cur.includes(k) ? cur.filter((c) => c !== k) : [...cur, k]));
  const chosen = METRICS.filter((m) => picked.includes(m.key));
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {METRICS.map((m) => (
          <Tile
            key={m.key}
            metric={m}
            days={week}
            selected={picked.includes(m.key)}
            onToggle={() => toggle(m.key)}
          />
        ))}
      </div>
      {chosen.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Select a panel to see the full month. Select several to compare them on one chart.
        </p>
      ) : (
        <section aria-label="Monthly details" className="grid gap-3 rounded-lg border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">
              Last {days.length} days · {chosen.map((m) => m.label).join(" + ")}
            </h3>
            <Button type="button" variant="outline" size="sm" onClick={() => setPicked([])}>
              <X aria-hidden className="size-4" />
              Clear
            </Button>
          </div>
          <MonthChart metrics={chosen} days={days} />
        </section>
      )}
    </div>
  );
}
