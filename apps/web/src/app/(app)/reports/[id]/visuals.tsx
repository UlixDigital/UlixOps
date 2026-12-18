// The picture version of a site report (A221): rings, lines and bars with one plain sentence
// under each, so a client can see how the month went without reading the numbers.
import type { ReportSummary } from "@ulixops/shared";
import { Card } from "@/components/ui/card";
import {
  BarChart,
  Countdown,
  DonutWithLegend,
  Figure,
  LineChart,
  Meter,
  type Point,
  type Segment,
  type Tone,
} from "@/components/report-charts";

const compactFmt = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const compact = (n: number) => compactFmt.format(n);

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

function Panel({
  title,
  lead,
  children,
  className,
}: {
  title: string;
  lead: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Card className={`glass grid content-start gap-4 p-6 ${className ?? ""}`}>
      <div className="grid gap-1">
        <h2 className="text-base font-semibold tracking-tight">{title}</h2>
        <p className="text-sm text-muted-foreground">{lead}</p>
      </div>
      {children}
    </Card>
  );
}

const SECTION_LABEL = "mb-3 text-xs font-medium tracking-wide text-muted-foreground uppercase";

export function ReportVisuals({ summary, now }: { summary: ReportSummary; now: Date }) {
  const { ops, glance, severity } = summary;

  // ---- Availability
  const up = ops.uptimePercent;
  const upTone: Tone = up === null ? "muted" : up >= 99.5 ? "good" : up >= 98 ? "warn" : "bad";
  const daily = ops.uptimeDaily ?? [];
  const lowest = daily.length ? Math.min(...daily.map((d) => d.percent)) : 100;

  // ---- Issues
  const issueSegments: Segment[] = [
    { label: "Fixed", value: glance.fixed, tone: "good" },
    { label: "Cleared by system", value: glance.cleared, tone: "info" },
    { label: "Still open", value: glance.open, tone: glance.open > 0 ? "bad" : "muted" },
  ];
  const severitySegments: Segment[] = [
    { label: "Urgent", value: severity.critical, tone: "bad" },
    { label: "Important", value: severity.warning, tone: "warn" },
    { label: "For information", value: severity.info, tone: "info" },
  ];
  const perDay = new Map<string, number>();
  for (const i of summary.issues) {
    const day = i.raisedAt.slice(0, 10);
    if (day >= summary.periodStart.slice(0, 10) && day < summary.periodEnd.slice(0, 10)) {
      perDay.set(day, (perDay.get(day) ?? 0) + 1);
    }
  }
  const issueDays: Point[] = [...perDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({ date, v }));

  // ---- Security checks
  const cleanScans = Math.max(0, ops.malwareScans - ops.malwareInfected);

  // ---- Cloudflare
  const cf = summary.cloudflare;
  const cfDays = cf?.days ?? [];
  const cached = cf ? Math.round(cf.requests * (cf.cacheRatio ?? 0)) : 0;
  const cacheSegments: Segment[] = cf
    ? [
        { label: "Served from Cloudflare's cache", value: cached, tone: "good" },
        {
          label: "Fetched from your server",
          value: Math.max(0, cf.requests - cached),
          tone: "info",
        },
      ]
    : [];

  return (
    <>
      <section aria-label="The month in pictures" className="grid gap-4">
        <p className={SECTION_LABEL}>The period in pictures</p>
        <div className="grid gap-4 lg:grid-cols-3">
          <Panel
            title="Was the site online?"
            lead={
              up === null
                ? "We have no availability checks for this period."
                : up >= 99.5
                  ? "Your site was available almost all of the time."
                  : "Your site had some time offline in this period."
            }
          >
            <DonutWithLegend
              title={`Online ${up ?? "n/a"} percent of the time`}
              value={up === null ? "n/a" : `${up}%`}
              caption="online"
              segments={[
                { label: "Online", value: up === null ? 0 : up, tone: upTone },
                { label: "Offline", value: up === null ? 0 : Math.max(0, 100 - up), tone: "bad" },
              ]}
            />
            <div className="grid grid-cols-2 gap-4">
              <Figure
                label="Outages"
                value={String(ops.incidents)}
                tone={ops.incidents === 0 ? "good" : "warn"}
              />
              <Figure
                label="Total time offline"
                value={`${ops.downtimeMinutes} min`}
                tone={ops.downtimeMinutes === 0 ? "good" : "warn"}
              />
            </div>
          </Panel>

          <Panel
            title="Problems we found"
            lead={
              glance.raised === 0
                ? "Nothing needed action. That is good news."
                : glance.open === 0
                  ? `${glance.raised} came up and all of them are dealt with.`
                  : `${glance.raised} came up and ${glance.open} still ${glance.open === 1 ? "needs" : "need"} attention.`
            }
          >
            <DonutWithLegend
              title={`${glance.raised} problems: ${glance.fixed} fixed, ${glance.cleared} cleared by system, ${glance.open} open`}
              value={glance.raised}
              caption={glance.raised === 1 ? "problem" : "problems"}
              segments={issueSegments}
            />
            {glance.raised > 0 && (
              <div className="grid gap-1.5 border-t pt-3">
                <p className="text-xs text-muted-foreground">How serious they were</p>
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {severitySegments.map((s) => (
                    <li key={s.label} className="flex items-center gap-1.5">
                      <span
                        aria-hidden
                        className={`size-2 rounded-full bg-current ${s.tone === "bad" ? "text-destructive" : s.tone === "warn" ? "text-warning" : "text-primary"}`}
                      />
                      {s.label} <span className="font-medium tabular-nums">{s.value}</span>
                    </li>
                  ))}
                </ul>
                {glance.medianFixLabel && (
                  <p className="text-sm text-muted-foreground">
                    Typical time to fix: <b className="text-foreground">{glance.medianFixLabel}</b>
                  </p>
                )}
              </div>
            )}
          </Panel>

          <Panel
            title="Security checks"
            lead={
              ops.malwareInfected === 0 && ops.vulnsOpen === 0 && ops.integrityChanged === 0
                ? "Every security check came back clean."
                : "Some security checks found something. Details are below."
            }
          >
            <div className="grid gap-4">
              <Meter
                label="Malware scans that found nothing"
                value={cleanScans}
                total={ops.malwareScans}
                tone={ops.malwareInfected === 0 ? "good" : "bad"}
                note={
                  ops.malwareScans === 0
                    ? "No scan finished in this period."
                    : `${ops.malwareInfected} of ${ops.malwareScans} found malware.`
                }
              />
              <Meter
                label="Known weaknesses fixed"
                value={ops.vulnsResolved}
                total={
                  ops.vulnsNew + ops.vulnsOpen > 0
                    ? Math.max(ops.vulnsResolved + ops.vulnsOpen, 1)
                    : 0
                }
                tone={ops.vulnsOpen === 0 ? "good" : "warn"}
                note={`${ops.vulnsNew} new, ${ops.vulnsResolved} fixed, ${ops.vulnsOpen} open now.`}
              />
              <div className="grid grid-cols-2 gap-4 border-t pt-3">
                <Figure
                  label="Unexpected file changes"
                  value={String(ops.integrityChanged)}
                  tone={ops.integrityChanged === 0 ? "good" : "warn"}
                />
                <Figure
                  label="Serious error alerts"
                  value={String(ops.phpFatals)}
                  tone={ops.phpFatals === 0 ? "good" : "warn"}
                />
              </div>
            </div>
          </Panel>
        </div>

        {daily.length > 1 && (
          <Panel
            title="Availability day by day"
            lead={
              lowest >= 99.9
                ? "A flat line near the top means the site stayed up every day."
                : `Each point is one day. The lowest day was ${lowest}%.`
            }
          >
            <LineChart
              title="Share of availability checks that passed, per day"
              tone={upTone === "muted" ? "info" : upTone}
              points={daily.map((d) => ({ date: d.date, v: d.percent }))}
              format={(v) => `${Math.round(v * 10) / 10}%`}
              min={Math.max(0, Math.floor(lowest) - 2)}
              max={100}
            />
          </Panel>
        )}

        {issueDays.length > 0 && (
          <Panel
            title="When problems came up"
            lead="Each bar is a day on which at least one problem was noticed."
          >
            <BarChart
              title="Problems noticed per day"
              tone="warn"
              points={issueDays}
              format={(v) => `${v} problem${v === 1 ? "" : "s"}`}
            />
          </Panel>
        )}
      </section>

      {cf && (
        <section aria-label="Visitors and protection" className="grid gap-4">
          <p className={SECTION_LABEL}>Visitors and protection (Cloudflare)</p>
          <div className="grid gap-4 lg:grid-cols-3">
            <Panel
              className="lg:col-span-2"
              title="Visits to your site"
              lead={`${compact(cf.requests)} requests and ${bytesText(cf.bytes)} of data in this period, from about ${compact(cf.uniques)} visitors (counted per day).`}
            >
              {cfDays.length > 1 ? (
                <LineChart
                  title="Requests to the site per day"
                  points={cfDays.map((d) => ({ date: d.date, v: d.requests }))}
                  format={compact}
                />
              ) : (
                <Figure label="Requests" value={compact(cf.requests)} />
              )}
              {cf.daysCovered < cf.daysInPeriod && (
                <p className="text-xs text-muted-foreground">
                  Cloudflare keeps about a month of figures, so this shows {cf.daysCovered} of the{" "}
                  {cf.daysInPeriod} days.
                </p>
              )}
            </Panel>
            <Panel
              title="Speed boost from caching"
              lead={
                cf.cacheRatio === null
                  ? "No visits to measure."
                  : cf.cacheRatio >= 0.5
                    ? "Most visits were answered quickly from Cloudflare's copy."
                    : "Most visits went to your server. More caching could make pages faster."
              }
            >
              <DonutWithLegend
                title={`${Math.round((cf.cacheRatio ?? 0) * 100)} percent of requests served from cache`}
                value={cf.cacheRatio === null ? "–" : `${Math.round(cf.cacheRatio * 100)}%`}
                caption="cached"
                segments={cacheSegments}
              />
            </Panel>
            {cfDays.length > 1 && (
              <Panel
                className="lg:col-span-2"
                title="Threats blocked"
                lead={
                  cf.threats === 0
                    ? "Cloudflare did not need to block anything."
                    : `Cloudflare stopped ${compact(cf.threats)} harmful or suspicious requests before they reached your site.`
                }
              >
                <BarChart
                  title="Threats blocked per day"
                  tone="bad"
                  points={cfDays.map((d) => ({ date: d.date, v: d.threats }))}
                  format={compact}
                />
              </Panel>
            )}
            {cf.posture && (
              <Panel
                title="Cloudflare security settings"
                lead={
                  cf.posture.attention === 0
                    ? "Every setting we check is in good shape."
                    : `${cf.posture.attention} ${cf.posture.attention === 1 ? "setting is" : "settings are"} worth a look.`
                }
              >
                <DonutWithLegend
                  title={`${cf.posture.good} of ${cf.posture.total} settings are fine`}
                  value={`${cf.posture.good}/${cf.posture.total}`}
                  caption="fine"
                  segments={[
                    { label: "Fine", value: cf.posture.good, tone: "good" },
                    { label: "To look at", value: cf.posture.attention, tone: "warn" },
                    {
                      label: "Not readable",
                      value: Math.max(0, cf.posture.total - cf.posture.good - cf.posture.attention),
                      tone: "muted",
                    },
                  ]}
                />
              </Panel>
            )}
          </div>
        </section>
      )}

      <section aria-label="Software and renewals" className="grid gap-4">
        <p className={SECTION_LABEL}>Software and renewals</p>
        <div className="grid gap-4 lg:grid-cols-3">
          <Panel
            title="Renewals"
            lead="Certificates and domains that lapse take the site down or show a warning to visitors."
          >
            <div className="grid gap-4">
              <Countdown label="SSL certificate (the padlock)" date={ops.sslExpiresAt} now={now} />
              <Countdown label="Domain name" date={ops.domainExpiresAt} now={now} />
            </div>
          </Panel>
          <Panel
            title="Updates"
            lead={
              ops.updatesAvailable === undefined
                ? "Update information was not available."
                : ops.updatesAvailable === 0
                  ? "Everything is up to date."
                  : `${ops.updatesAvailable} ${ops.updatesAvailable === 1 ? "update is" : "updates are"} waiting to be installed.`
            }
          >
            <div className="grid grid-cols-2 gap-4">
              <Figure label="WordPress" value={ops.wpVersion ?? "—"} />
              <Figure
                label="PHP"
                value={ops.phpVersion ?? "—"}
                tone={
                  ops.phpSupport === "supported"
                    ? "good"
                    : ops.phpSupport === "eol"
                      ? "bad"
                      : ops.phpSupport
                        ? "warn"
                        : "muted"
                }
                note={
                  ops.phpSupport === "supported"
                    ? "Supported"
                    : ops.phpSupport === "security"
                      ? "Security fixes only"
                      : ops.phpSupport === "ending"
                        ? "Support ends soon"
                        : ops.phpSupport === "eol"
                          ? "No longer supported"
                          : undefined
                }
              />
            </div>
          </Panel>
          <Panel
            title="Site look checks"
            lead={
              ops.visualChanged + ops.visualFailed === 0
                ? "Pages looked the way they should."
                : "Some pages looked different from before."
            }
          >
            <div className="grid grid-cols-2 gap-4">
              <Figure
                label="Pages that changed"
                value={String(ops.visualChanged)}
                tone={ops.visualChanged === 0 ? "good" : "warn"}
              />
              <Figure
                label="Checks that failed"
                value={String(ops.visualFailed)}
                tone={ops.visualFailed === 0 ? "good" : "warn"}
              />
            </div>
          </Panel>
        </div>
      </section>
    </>
  );
}
