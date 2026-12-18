// Read-only Cloudflare picture of one zone (A218): traffic metrics, security posture and recent
// firewall events. Shared by the Cloudflare domain page and each site's Cloudflare tab.
import { widthPct } from "@/lib/pct-class";
import {
  assessPosture,
  type CfFirewall,
  type CfFirewallEvent,
  type PostureFinding,
  CfInsightsView,
  type PostureLevel,
  postureSummary,
} from "@ulixops/shared";
import { CloudflareTraffic } from "@/components/cloudflare-traffic";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth } from "@/lib/auth";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const percent = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);

const LEVEL_LABEL: Record<PostureLevel, string> = {
  good: "OK",
  warn: "Check",
  bad: "Weak",
  unknown: "Unknown",
};
const LEVEL_DOT: Record<PostureLevel, string> = {
  good: "bg-success",
  warn: "bg-warning",
  bad: "bg-destructive",
  unknown: "bg-muted-foreground/50",
};

const GROUPS: { title: string; keys: string[] }[] = [
  { title: "Encryption", keys: ["ssl", "https", "tls", "tls13", "rewrites"] },
  { title: "Protection", keys: ["level", "browser", "bot", "dnssec"] },
  { title: "Rules", keys: ["waf", "custom", "dev"] },
];

function FindingRow({ f, loud }: { f: PostureFinding; loud: boolean }) {
  return (
    <li
      className={cn(
        "flex items-start justify-between gap-3 rounded-md border px-3 py-2 text-sm",
        loud && "border-l-2 border-l-warning bg-warning/5",
      )}
    >
      <span className="grid gap-0.5">
        <span className="flex items-center gap-2">
          <span className={cn("size-2 shrink-0 rounded-full", LEVEL_DOT[f.level])} aria-hidden />
          {f.label}
        </span>
        {f.hint && <span className="pl-4 text-xs text-muted-foreground">{f.hint}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <span className="font-medium capitalize">{f.value}</span>
        <span className="sr-only">{LEVEL_LABEL[f.level]}</span>
      </span>
    </li>
  );
}

function Posture({ findings }: { findings: PostureFinding[] }) {
  const s = postureSummary(findings);
  const total = findings.length || 1;
  const attention = findings.filter((f) => f.level === "warn" || f.level === "bad");
  const unknown = findings.filter((f) => f.level === "unknown");
  return (
    <div className="grid gap-4">
      <div className="grid gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <span className="font-medium">
            {s.good} of {findings.length} settings are fine
          </span>
          {s.warn + s.bad > 0 && <span className="text-warning">{s.warn + s.bad} to look at</span>}
          {s.unknown > 0 && (
            <span className="text-muted-foreground">{s.unknown} unreadable by the token</span>
          )}
        </div>
        <div className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
          <div className={`bg-success ${widthPct((s.good / total) * 100)}`} />
          <div className={`bg-warning ${widthPct(((s.warn + s.bad) / total) * 100)}`} />
        </div>
      </div>
      {attention.length > 0 && (
        <div className="grid gap-1.5">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            To look at
          </h3>
          <ul className="grid gap-1.5 md:grid-cols-2">
            {attention.map((f) => (
              <FindingRow key={f.key} f={f} loud />
            ))}
          </ul>
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-3">
        {GROUPS.map((g) => {
          const items = findings.filter((f) => g.keys.includes(f.key) && f.level === "good");
          if (items.length === 0) return null;
          return (
            <div key={g.title} className="grid content-start gap-1.5 rounded-lg border p-3">
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {g.title} · fine
              </h3>
              <ul className="grid gap-1 text-sm">
                {items.map((f) => (
                  <li key={f.key} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <span className="size-2 rounded-full bg-success" aria-hidden />
                      {f.label}
                    </span>
                    <span className="text-muted-foreground capitalize">{f.value}</span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
      {unknown.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Unreadable: {unknown.map((f) => f.label).join(", ")}.
        </p>
      )}
    </div>
  );
}

const ACTION_STYLE: Record<string, string> = {
  block: "bg-destructive/10 text-destructive",
  challenge: "bg-warning/10 text-warning",
  managed_challenge: "bg-warning/10 text-warning",
  js_challenge: "bg-warning/10 text-warning",
  allow: "bg-success/10 text-success",
};

/** Same action, rule and path collapse into one row with a count, newest first. */
function groupEvents(events: CfFirewallEvent[]) {
  const map = new Map<string, { e: CfFirewallEvent; n: number }>();
  for (const e of events) {
    const key = [e.action, e.source, e.country ?? "", e.path ?? ""].join("|");
    const hit = map.get(key);
    if (hit) hit.n++;
    else map.set(key, { e, n: 1 });
  }
  return [...map.values()];
}

function Firewall({ data }: { data: CfFirewall }) {
  const rows = groupEvents(data.recent);
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2">
        {data.byAction.map((a) => (
          <span
            key={a.action}
            className={cn(
              "rounded-md px-2 py-1 text-xs font-medium",
              ACTION_STYLE[a.action] ?? "bg-muted text-muted-foreground",
            )}
          >
            {a.action.replaceAll("_", " ")} · {compact.format(a.count)}
          </span>
        ))}
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <table className="stack-table w-full text-left text-sm">
          <thead className="bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-1.5 font-normal">Latest</th>
              <th className="px-3 py-1.5 font-normal">Action</th>
              <th className="px-3 py-1.5 font-normal">Rule type</th>
              <th className="px-3 py-1.5 font-normal">Country</th>
              <th className="px-3 py-1.5 font-normal">Path</th>
              <th className="px-3 py-1.5 text-right font-normal">Hits</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ e, n }, i) => (
              <tr key={`${e.at}-${i}`} className="border-t">
                <td
                  data-label="Latest"
                  className="px-3 py-1.5 whitespace-nowrap text-muted-foreground"
                >
                  {timeAgo(e.at)}
                </td>
                <td data-label="Action" className="px-3 py-1.5">
                  <span
                    className={cn(
                      "rounded px-1.5 py-0.5 text-xs font-medium",
                      ACTION_STYLE[e.action] ?? "bg-muted text-muted-foreground",
                    )}
                  >
                    {e.action.replaceAll("_", " ")}
                  </span>
                </td>
                <td data-label="Rule type" className="px-3 py-1.5 text-muted-foreground">
                  {e.source}
                </td>
                <td data-label="Country" className="px-3 py-1.5 text-muted-foreground">
                  {e.country ?? "–"}
                </td>
                <td data-label="Path" className="px-3 py-1.5 font-mono text-xs break-all">
                  {e.path ?? "–"}
                </td>
                <td data-label="Hits" className="px-3 py-1.5 text-right tabular-nums">
                  {n}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">
        Counts above cover the last 24 hours. The table groups the latest {data.recent.length}{" "}
        events.
      </p>
    </div>
  );
}

export async function CloudflareInsights({ zoneId }: { zoneId: string }) {
  const res = await apiGet(`/dns/zones/${zoneId}/insights`, CfInsightsView, await apiAuth(), {
    timeoutMs: 45_000,
  });
  if (!res.ok)
    return (
      <Notice tone="error">
        Cloudflare metrics couldn&apos;t be loaded just now. Refresh the page to try again.
      </Notice>
    );
  const { insights, fetchedAt } = res.data;
  const { metrics, settings, firewall } = insights;

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Traffic, last 7 days</CardTitle>
          <CardDescription>
            From Cloudflare analytics · read {timeAgo(fetchedAt)} (cached for 5 minutes). Bars show
            each day, oldest first. Click a panel for the whole month.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {!metrics.ok ? (
            <Notice>Traffic isn&apos;t available: {metrics.error}</Notice>
          ) : metrics.data.days.length === 0 ? (
            <p className="text-sm text-muted-foreground">No traffic recorded in this period.</p>
          ) : (
            (() => {
              const days = metrics.data.days;
              const total = metrics.data.statuses.reduce((a, s) => a + s.requests, 0);
              return (
                <>
                  <CloudflareTraffic days={days} />
                  {total > 0 && (
                    <div className="grid gap-1.5">
                      <div className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
                        {metrics.data.statuses.map((s) => (
                          <div
                            key={s.group}
                            title={`${s.group}: ${percent(s.requests / total)}`}
                            className={cn(
                              s.group === "2xx"
                                ? "bg-success"
                                : s.group === "5xx"
                                  ? "bg-destructive"
                                  : s.group === "4xx"
                                    ? "bg-warning"
                                    : "bg-muted-foreground/40",
                              widthPct((s.requests / total) * 100),
                            )}
                          />
                        ))}
                      </div>
                      <p className="text-sm text-muted-foreground">
                        Responses:{" "}
                        {metrics.data.statuses
                          .map((s) => `${s.group} ${percent(s.requests / total)}`)
                          .join(" · ")}
                      </p>
                    </div>
                  )}
                </>
              );
            })()
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Security posture</CardTitle>
          <CardDescription>
            Read-only. Settings are changed in Cloudflare for now; changes from here will need an
            approval.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!settings.ok ? (
            <Notice>Security settings aren&apos;t available: {settings.error}</Notice>
          ) : (
            <Posture findings={assessPosture(settings.data)} />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Firewall events, last 24 hours</CardTitle>
          <CardDescription>
            What Cloudflare&apos;s rules did to requests to this domain.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!firewall.ok ? (
            <Notice>Firewall events aren&apos;t available: {firewall.error}</Notice>
          ) : firewall.data.recent.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No firewall events in the last 24 hours.
            </p>
          ) : (
            <Firewall data={firewall.data} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
