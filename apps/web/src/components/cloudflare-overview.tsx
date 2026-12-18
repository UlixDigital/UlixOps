// All zones at a glance (A219): 7-day traffic and the security settings still worth a look.
import { CfOverview } from "@ulixops/shared";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

export async function CloudflareOverview() {
  const res = await apiGet("/dns/insights-summary", CfOverview, await apiAuth(), {
    timeoutMs: 60_000,
  });
  if (!res.ok)
    return <Notice tone="error">The security overview couldn&apos;t be loaded just now.</Notice>;
  const rows = res.data.rows;
  if (rows.length === 0) return null;
  const total = rows.reduce((n, r) => n + r.issueCount, 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Security overview</CardTitle>
        <CardDescription>
          {total === 0
            ? "Every domain passes the checks."
            : `${total} setting${total === 1 ? "" : "s"} across ${rows.filter((r) => r.issueCount > 0).length} domains worth a look.`}{" "}
          Traffic is the last 7 days. Read-only; change settings in Cloudflare for now.
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="stack-table w-full text-left text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="py-1.5 pr-3 font-normal">Domain</th>
              <th className="py-1.5 pr-3 text-right font-normal">Requests</th>
              <th className="py-1.5 pr-3 text-right font-normal">Cached</th>
              <th className="py-1.5 pr-3 text-right font-normal">Threats</th>
              <th className="py-1.5 pr-3 font-normal">To look at</th>
              <th className="py-1.5 font-normal">
                <span className="sr-only">Open</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.zoneId} className="border-t align-top">
                <td data-primary className="py-2 pr-3 font-medium break-all">
                  {r.name}
                </td>
                <td data-label="Requests" className="py-2 pr-3 text-right tabular-nums">
                  {r.requests === null ? "–" : compact.format(r.requests)}
                </td>
                <td data-label="Cached" className="py-2 pr-3 text-right tabular-nums">
                  {r.cacheRatio === null ? "–" : `${Math.round(r.cacheRatio * 100)}%`}
                </td>
                <td data-label="Threats" className="py-2 pr-3 text-right tabular-nums">
                  {r.threats === null ? "–" : compact.format(r.threats)}
                </td>
                <td
                  data-label="To look at"
                  className={cn("py-2 pr-3", r.error ? "text-muted-foreground" : "")}
                >
                  {r.error ? (
                    <span title={r.error}>Not readable</span>
                  ) : r.issueCount === 0 ? (
                    <span className="text-success">All fine</span>
                  ) : (
                    <span className="text-muted-foreground">
                      {r.issues.join(" · ")}
                      {r.issueCount > r.issues.length
                        ? ` · +${r.issueCount - r.issues.length} more`
                        : ""}
                    </span>
                  )}
                </td>
                <td className="py-2 text-right">
                  <Link
                    href={`/dns/${r.zoneId}`}
                    aria-label={`Open ${r.name}`}
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                  >
                    Open
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}
