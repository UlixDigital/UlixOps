// Spec screen 13 (P1): quick snapshots across all sites. Full backups: ./full (A145).
import { BackupList, canUser } from "@ulixops/shared";
import type { Metadata } from "next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { BackupsTabs } from "./backups-tabs";
import { QuickSnapshotsTable } from "./quick-snapshots-table";

export const metadata: Metadata = { title: "Backups · UlixOps" };

export default async function BackupsPage() {
  const { user } = await requireSession();
  const res = await apiGet("/backups", BackupList, await apiAuth());
  const canDelete = canUser(user, "snapshots.delete");

  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Backups & snapshots</h1>
        <p className="text-sm text-muted-foreground">
          Quick pre-update snapshots of a plugin folder (encrypted, with retention). Weekly full
          backups of every site are under Full backups.
        </p>
      </div>
      <BackupsTabs active="/backups" />

      {!res.ok && (
        <Notice tone="error">Snapshots couldn&apos;t be loaded. Refresh the page.</Notice>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Quick snapshots</CardTitle>
          <CardDescription>
            {res.ok ? `${res.data.backups.length} recent` : "—"}. Open a site to take or restore one
            {canDelete ? "; Super Admins can delete selected hub snapshots below." : "."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {res.ok && res.data.backups.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No snapshots yet. From a site&apos;s Snapshots & backups tab, snapshot a plugin before
              updating it.
            </p>
          ) : res.ok ? (
            <QuickSnapshotsTable backups={res.data.backups} canDelete={canDelete} />
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
