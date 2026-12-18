// Reports (P4-4, A165): monthly per-site PDF — issues, actions, time to fix, then ops.
import { isAdminRole, ReportsOverview } from "@ulixops/shared";
import type { Metadata } from "next";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { RecentReportsTable, SitesTable } from "./reports-tables";

export const metadata: Metadata = { title: "Reports · UlixOps" };

export default async function ReportsPage() {
  const session = await requireSession();
  const res = await apiGet("/reports/overview", ReportsOverview, await apiAuth(), {
    timeoutMs: 20_000,
  });
  const admin = isAdminRole(session.user.role);

  if (!res.ok)
    return (
      <div className="font-mac grid gap-4">
        <h1 className="text-xl font-semibold tracking-tight">Reports</h1>
        <Notice tone="error">Reports couldn&apos;t be loaded. Refresh the page.</Notice>
      </div>
    );

  const { sites, recent, previousMonth } = res.data;

  return (
    <div className="font-mac grid gap-6">
      <div className="grid gap-1.5">
        <h1 className="text-3xl font-semibold tracking-tight">Reports</h1>
        <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
          A plain-English health summary for each site: how it did, what came up and what we did
          about it. Last month&apos;s ({previousMonth.label}) is written automatically on the 1st.
          Or pick any dates (up to a year) for a custom one. Dates are UTC.
        </p>
      </div>

      <SitesTable sites={sites} admin={admin} />
      <RecentReportsTable recent={recent} />
    </div>
  );
}
