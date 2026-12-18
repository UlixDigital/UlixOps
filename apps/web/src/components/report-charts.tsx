// Charts for the client report (A221). Plain SVG, no client code: the colours come from the
// theme tokens through `currentColor`, hover text from <title>, and every chart has a text twin
// (legend or table) so nothing depends on colour alone.
import { heightPct, widthPct } from "@/lib/pct-class";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type Tone = "good" | "warn" | "bad" | "info" | "muted";

export const TONE_TEXT: Record<Tone, string> = {
  good: "text-success",
  warn: "text-warning",
  bad: "text-destructive",
  info: "text-primary",
  muted: "text-muted-foreground/50",
};

export interface Segment {
  label: string;
  value: number;
  tone: Tone;
}

/** Ring split into segments, with a big number and caption in the middle. */
export function Donut({
  segments,
  value,
  caption,
  size = 132,
  title,
}: {
  segments: Segment[];
  value: ReactNode;
  caption?: string;
  size?: number;
  title: string;
}) {
  const total = segments.reduce((a, s) => a + s.value, 0);
  const r = 44;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="relative shrink-0">
      <svg
        viewBox="0 0 100 100"
        width={size}
        height={size}
        role="img"
        aria-label={title}
        className="block -rotate-90"
      >
        <title>{title}</title>
        <circle cx="50" cy="50" r={r} fill="none" strokeWidth="10" className="stroke-muted" />
        {total > 0 &&
          segments
            .filter((s) => s.value > 0)
            .map((s) => {
              const len = (s.value / total) * c;
              const el = (
                <circle
                  key={s.label}
                  cx="50"
                  cy="50"
                  r={r}
                  fill="none"
                  strokeWidth="10"
                  stroke="currentColor"
                  strokeDasharray={`${Math.max(len - 1.5, 0.5)} ${c}`}
                  strokeDashoffset={-offset}
                  className={TONE_TEXT[s.tone]}
                >
                  <title>{`${s.label}: ${s.value}`}</title>
                </circle>
              );
              offset += len;
              return el;
            })}
      </svg>
      <div className="absolute inset-0 grid place-content-center text-center">
        <span className="text-2xl leading-none font-semibold tabular-nums">{value}</span>
        {caption && <span className="mt-1 text-[11px] text-muted-foreground">{caption}</span>}
      </div>
    </div>
  );
}

export function Legend({ segments }: { segments: Segment[] }) {
  return (
    <ul className="grid gap-1.5 text-sm">
      {segments.map((s) => (
        <li key={s.label} className="flex items-center gap-2">
          <span
            aria-hidden
            className={cn("size-2.5 shrink-0 rounded-full bg-current", TONE_TEXT[s.tone])}
          />
          <span className="text-muted-foreground">{s.label}</span>
          <span className="ml-auto font-medium tabular-nums">{s.value}</span>
        </li>
      ))}
    </ul>
  );
}

/** A donut with its legend beside it, wrapped for narrow cards. */
export function DonutWithLegend(props: Parameters<typeof Donut>[0]) {
  return (
    <div className="flex flex-wrap items-center gap-5">
      <Donut {...props} />
      <div className="min-w-[10rem] flex-1">
        <Legend segments={props.segments} />
      </div>
    </div>
  );
}

const dayShort = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

export interface Point {
  date: string;
  v: number;
}

/** Line with a soft area under it, an axis maximum, and first / middle / last dates. */
export function LineChart({
  points,
  tone = "info",
  format,
  title,
  min = 0,
  max: fixedMax,
}: {
  points: Point[];
  tone?: Tone;
  format: (v: number) => string;
  title: string;
  /** Lowest value on the vertical axis (default 0). */
  min?: number;
  /** Highest value on the vertical axis (default: the highest point). */
  max?: number;
}) {
  const W = 600;
  const H = 150;
  const n = points.length;
  if (n === 0) return <p className="text-sm text-muted-foreground">Nothing recorded.</p>;
  const top = fixedMax ?? Math.max(...points.map((p) => p.v), min + 1);
  const x = (i: number) => (n === 1 ? W / 2 : (i / (n - 1)) * W);
  const y = (v: number) => H - ((v - min) / (top - min || 1)) * (H - 8) - 4;
  const line = points.map((p, i) => `${x(i)},${y(p.v)}`).join(" ");
  const area = `0,${H} ${line} ${W},${H}`;
  const peak = points.reduce((a, p) => (p.v > a.v ? p : a), points[0] as Point);
  const mid = points[Math.floor(n / 2)] as Point;
  return (
    <figure className="grid gap-1.5">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${title}. Highest ${format(peak.v)} on ${dayShort(peak.date)}.`}
        className={cn("h-36 w-full", TONE_TEXT[tone])}
      >
        <title>{title}</title>
        {[0.25, 0.5, 0.75].map((f) => (
          <line
            key={f}
            x1="0"
            x2={W}
            y1={H * f}
            y2={H * f}
            className="stroke-border"
            strokeDasharray="3 5"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <polygon points={area} fill="currentColor" opacity="0.12" />
        <polyline
          points={line}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
        {points.map((p, i) => (
          <circle key={p.date} cx={x(i)} cy={y(p.v)} r="9" fill="transparent">
            <title>{`${dayShort(p.date)}: ${format(p.v)}`}</title>
          </circle>
        ))}
      </svg>
      <figcaption className="flex justify-between text-xs text-muted-foreground">
        <span>{dayShort((points[0] as Point).date)}</span>
        <span>
          Highest {format(peak.v)} · {dayShort(peak.date)}
        </span>
        <span>{n > 2 ? dayShort(mid.date) : ""}</span>
        <span>{dayShort((points[n - 1] as Point).date)}</span>
      </figcaption>
    </figure>
  );
}

/** One bar per day (or per week), tallest = 100%. */
export function BarChart({
  points,
  tone = "info",
  format,
  title,
}: {
  points: Point[];
  tone?: Tone;
  format: (v: number) => string;
  title: string;
}) {
  const max = Math.max(...points.map((p) => p.v), 1);
  if (points.length === 0)
    return <p className="text-sm text-muted-foreground">Nothing recorded.</p>;
  return (
    <figure className="grid gap-1.5">
      <div
        role="img"
        aria-label={title}
        className={cn("flex h-32 items-end gap-0.5", TONE_TEXT[tone])}
      >
        {points.map((p) => (
          <div
            key={p.date}
            title={`${dayShort(p.date)}: ${format(p.v)}`}
            className="flex h-full min-w-0 flex-1 flex-col justify-end"
          >
            <div
              className={`rounded-sm bg-current opacity-80 transition-opacity duration-150 hover:opacity-100 ${heightPct(Math.max(p.v > 0 ? 4 : 1, (p.v / max) * 100))}`}
            />
          </div>
        ))}
      </div>
      <figcaption className="flex justify-between text-xs text-muted-foreground">
        <span>{dayShort((points[0] as Point).date)}</span>
        <span>Tallest day {format(max)}</span>
        <span>{dayShort((points[points.length - 1] as Point).date)}</span>
      </figcaption>
    </figure>
  );
}

/** A labelled horizontal bar: value out of total. */
export function Meter({
  label,
  value,
  total,
  tone,
  note,
}: {
  label: string;
  value: number;
  total: number;
  tone: Tone;
  note?: string;
}) {
  const pct = total > 0 ? Math.min(100, (value / total) * 100) : 0;
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span>{label}</span>
        <span className="font-medium tabular-nums">
          {value}
          <span className="font-normal text-muted-foreground"> / {total}</span>
        </span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={value}
        className="h-2 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn(
            "h-full rounded-full bg-current transition-[width]",
            TONE_TEXT[tone],
            widthPct(pct),
          )}
        />
      </div>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

/** Days left on a certificate or domain, as a bar that empties towards the renewal date. */
export function Countdown({
  label,
  date,
  now,
  horizonDays = 365,
}: {
  label: string;
  date: string | null;
  now: Date;
  horizonDays?: number;
}) {
  if (!date)
    return (
      <div className="grid gap-1 text-sm">
        <span>{label}</span>
        <span className="text-muted-foreground">Not known</span>
      </div>
    );
  const days = Math.floor((new Date(date).getTime() - now.getTime()) / 86_400_000);
  const tone: Tone = days < 7 ? "bad" : days < 30 ? "warn" : "good";
  const pct = Math.max(2, Math.min(100, (days / horizonDays) * 100));
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span>{label}</span>
        <span className="font-medium tabular-nums">
          {days < 0 ? `expired ${-days} days ago` : `${days} days left`}
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
        <div className={cn("h-full rounded-full bg-current", TONE_TEXT[tone], widthPct(pct))} />
      </div>
      <p className="text-xs text-muted-foreground">Until {date.slice(0, 10)}</p>
    </div>
  );
}

/** Big number with a one-line plain explanation. */
export function Figure({
  label,
  value,
  note,
  tone = "muted",
}: {
  label: string;
  value: string;
  note?: string;
  tone?: Tone;
}) {
  return (
    <div className="grid gap-0.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={cn(
          "text-2xl font-semibold tracking-tight tabular-nums",
          tone === "good" && "text-success",
          tone === "warn" && "text-warning",
          tone === "bad" && "text-destructive",
        )}
      >
        {value}
      </p>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}
