"use client";
// Super Admin multi-select delete for hub quick snapshots (A188).
import type { BackupView } from "@ulixops/shared";
import Link from "next/link";
import { useMemo, useState } from "react";
import { ActionForm } from "@/components/action-form";
import { EnvBadge } from "@/components/env-badge";
import { Button } from "@/components/ui/button";
import { formatUtc, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { deleteQuickSnapshotsAction } from "./actions";

function formatBytes(n: number | null): string {
  if (n === null) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function QuickSnapshotsTable({
  backups,
  canDelete,
}: {
  backups: BackupView[];
  canDelete: boolean;
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const allSelected = backups.length > 0 && backups.every((b) => selectedIds.includes(b.id));
  const selected = useMemo(
    () => backups.filter((b) => selectedIds.includes(b.id)),
    [backups, selectedIds],
  );

  function toggle(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function selectAll() {
    setSelectedIds(backups.map((b) => b.id));
  }

  function clearSelection() {
    setSelectedIds([]);
  }

  function toggleAll() {
    if (allSelected) clearSelection();
    else selectAll();
  }

  return (
    <div className="grid gap-3">
      {canDelete && backups.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleAll}
              className="size-4 rounded border"
            />
            <span className="text-muted-foreground">
              {selected.length > 0
                ? `${selected.length} selected`
                : `Select all (${backups.length})`}
            </span>
          </label>
          {selected.length > 0 && (
            <>
              <Button type="button" variant="outline" size="sm" onClick={clearSelection}>
                Clear
              </Button>
              <ActionForm
                action={deleteQuickSnapshotsAction}
                submitLabel={`Delete ${selected.length}`}
                variant="destructive"
                pendingLabel="Deleting snapshots…"
                confirm={{
                  title: `Delete ${selected.length} quick snapshot${selected.length === 1 ? "" : "s"}?`,
                  description:
                    "Deletes these encrypted snapshots from Google Drive and from UlixOps. Full backups and WordPress sites are not touched. This cannot be undone.",
                }}
                className="inline"
              >
                {selected.map((b) => (
                  <input key={b.id} type="hidden" name="ids" value={b.id} />
                ))}
              </ActionForm>
            </>
          )}
        </div>
      )}

      <ul className="divide-y rounded-md border">
        {backups.map((b) => (
          <li
            key={b.id}
            className={cn(
              "flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm",
              selectedIds.includes(b.id) && "bg-muted/40",
            )}
          >
            <div className="flex min-w-0 flex-1 items-start gap-3">
              {canDelete && (
                <input
                  type="checkbox"
                  checked={selectedIds.includes(b.id)}
                  onChange={() => toggle(b.id)}
                  className="mt-1 size-4 shrink-0 rounded border"
                  aria-label={`Select snapshot ${b.pluginName ?? "plugin"} on ${b.siteName}`}
                />
              )}
              <div className="grid min-w-0 gap-0.5">
                <Link
                  href={`/sites/${b.siteId}/snapshots${b.environment === "STAGING" ? "?env=staging" : ""}`}
                  className="flex flex-wrap items-center gap-2 font-medium hover:underline"
                >
                  <span>{b.siteName}</span>
                  <EnvBadge kind={b.environment} />
                  <span className="font-normal text-muted-foreground">
                    {b.pluginName ?? "plugin"}
                    {b.pluginVersion ? ` ${b.pluginVersion}` : ""}
                  </span>
                </Link>
                <span className="text-xs text-muted-foreground">
                  <span title={formatUtc(b.createdAt)}>{timeAgo(b.createdAt)}</span>
                  {b.createdBy && ` · ${b.createdBy.email}`}
                  {b.includesDb && " · includes DB"}
                  {` · ${formatBytes(b.sizeBytes)} · ${b.status.toLowerCase()}`}
                  {b.expiresAt && (
                    <>
                      {" · expires "}
                      <span title={formatUtc(b.expiresAt)}>{timeAgo(b.expiresAt)}</span>
                    </>
                  )}
                </span>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
