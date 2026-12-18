"use client";
// Sites and Recent reports tables: each has its own search box and pages of five (A220).
import type { ReportSiteRow, SiteReportView } from "@ulixops/shared";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatUtc, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ReportRangeForm } from "./range-form";

const PAGE_SIZE = 5;

function usePaged<T>(rows: T[], text: (row: T) => string) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? rows.filter((r) => text(r).toLowerCase().includes(q)) : rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  return {
    query,
    setQuery: (v: string) => {
      setQuery(v);
      setPage(0);
    },
    page: current,
    pages,
    setPage,
    total: filtered.length,
    visible: filtered.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE),
  };
}

function Toolbar({
  label,
  query,
  onQuery,
}: {
  label: string;
  query: string;
  onQuery: (v: string) => void;
}) {
  return (
    <div className="relative max-w-sm">
      <Search
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        aria-label={label}
        placeholder={label}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        className="pl-9"
      />
    </div>
  );
}

function Pager({
  page,
  pages,
  total,
  onPage,
}: {
  page: number;
  pages: number;
  total: number;
  onPage: (p: number) => void;
}) {
  if (total <= PAGE_SIZE) return null;
  const start = page * PAGE_SIZE + 1;
  return (
    <nav
      aria-label="Pages"
      className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3 text-sm"
    >
      <span className="text-muted-foreground tabular-nums">
        {start}–{Math.min(start + PAGE_SIZE - 1, total)} of {total}
      </span>
      <span className="flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={page === 0}
          onClick={() => onPage(page - 1)}
        >
          <ChevronLeft aria-hidden className="size-4" />
          Previous
        </Button>
        <span className="text-muted-foreground tabular-nums">
          Page {page + 1} of {pages}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={page >= pages - 1}
          onClick={() => onPage(page + 1)}
        >
          Next
          <ChevronRight aria-hidden className="size-4" />
        </Button>
      </span>
    </nav>
  );
}

function Panel({
  title,
  hint,
  toolbar,
  children,
}: {
  title: string;
  hint?: string;
  toolbar: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="glass overflow-hidden p-0">
      <div className="glass-row grid gap-3 border-b px-5 py-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight">{title}</h2>
          {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
        </div>
        {toolbar}
      </div>
      {children}
    </Card>
  );
}

export function SitesTable({ sites, admin }: { sites: ReportSiteRow[]; admin: boolean }) {
  const p = usePaged(sites, (s) => `${s.siteName} ${s.siteUrl}`);
  return (
    <Panel
      title="Sites"
      hint="Choose your own dates and click Generate. The last report of each site opens from its button."
      toolbar={<Toolbar label="Search sites" query={p.query} onQuery={p.setQuery} />}
    >
      {p.total === 0 ? (
        <p className="px-5 py-8 text-sm text-muted-foreground">
          {sites.length === 0 ? "No active sites yet." : "No site matches your search."}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="glass-head glass-row border-b text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-5 py-3 font-medium">Site</th>
                <th className="px-5 py-3 font-medium">Last report</th>
                <th className="px-5 py-3 font-medium" />
              </tr>
            </thead>
            <tbody>
              {p.visible.map((s) => (
                <tr key={s.siteId} className="glass-row border-b last:border-0">
                  <td className="px-5 py-3">
                    <Link
                      href={`/sites/${s.siteId}`}
                      className="font-medium text-link hover:underline"
                    >
                      {s.siteName}
                    </Link>
                    <p className="text-xs text-muted-foreground">{s.siteUrl}</p>
                  </td>
                  <td className="px-5 py-3">
                    {s.lastReport ? (
                      <Link
                        href={`/reports/${s.lastReport.id}`}
                        className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                      >
                        {s.lastReport.label}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-right">
                    {admin ? <ReportRangeForm siteId={s.siteId} /> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={p.page} pages={p.pages} total={p.total} onPage={p.setPage} />
    </Panel>
  );
}

export function RecentReportsTable({ recent }: { recent: SiteReportView[] }) {
  const p = usePaged(recent, (r) => `${r.siteName} ${r.label}`);
  return (
    <Panel
      title="Recent reports"
      toolbar={<Toolbar label="Search reports" query={p.query} onQuery={p.setQuery} />}
    >
      {p.total === 0 ? (
        <p className="px-5 py-8 text-sm text-muted-foreground">
          {recent.length === 0
            ? "No reports yet. Pick dates for a site above and click Generate to make the first one."
            : "No report matches your search."}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="glass-head glass-row border-b text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-5 py-3 font-medium">Site</th>
                <th className="px-5 py-3 font-medium">Period</th>
                <th className="px-5 py-3 font-medium">Generated</th>
                <th className="px-5 py-3 font-medium">Status</th>
                <th className="px-5 py-3 font-medium" />
              </tr>
            </thead>
            <tbody>
              {p.visible.map((r) => (
                <tr key={r.id} className="glass-row border-b last:border-0 hover:bg-foreground/5">
                  <td className="px-5 py-3 font-medium">{r.siteName}</td>
                  <td className="px-5 py-3 text-muted-foreground">{r.label}</td>
                  <td className="px-5 py-3 text-muted-foreground" title={formatUtc(r.generatedAt)}>
                    {timeAgo(r.generatedAt)}
                  </td>
                  <td className="px-5 py-3">
                    <span
                      className={
                        r.status === "READY"
                          ? "glass-pill bg-success/15 text-success"
                          : r.status === "FAILED"
                            ? "glass-pill bg-destructive/15 text-destructive"
                            : "glass-pill bg-muted text-muted-foreground"
                      }
                    >
                      {r.status === "READY"
                        ? "Ready"
                        : r.status === "FAILED"
                          ? "Failed"
                          : "Being prepared"}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-right">
                    <Link
                      href={`/reports/${r.id}`}
                      className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                    >
                      Open report
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={p.page} pages={p.pages} total={p.total} onPage={p.setPage} />
    </Panel>
  );
}
