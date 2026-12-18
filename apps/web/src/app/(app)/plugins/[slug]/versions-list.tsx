"use client";
// Super Admin multi-select delete for registry plugin versions (A188).
import type { PluginVersionView } from "@ulixops/shared";
import { useMemo, useState } from "react";
import { ActionForm } from "@/components/action-form";
import { Button } from "@/components/ui/button";
import { formatUtc } from "@/lib/format";
import { cn } from "@/lib/utils";
import { deletePluginVersionsAction } from "../actions";
import { STATUS } from "./status";

export function VersionsList({
  slug,
  versions,
  latestVersion,
  canDelete,
}: {
  slug: string;
  versions: PluginVersionView[];
  latestVersion: string | null;
  canDelete: boolean;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const allSelected = versions.length > 0 && versions.every((v) => selectedSet.has(v.version));

  function toggle(version: string) {
    setSelected((prev) =>
      prev.includes(version) ? prev.filter((v) => v !== version) : [...prev, version],
    );
  }

  function selectAll() {
    setSelected(versions.map((v) => v.version));
  }

  function clearSelection() {
    setSelected([]);
  }

  return (
    <div className="grid gap-3">
      {canDelete && versions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={() => (allSelected ? clearSelection() : selectAll())}
              className="size-4 rounded border"
            />
            <span className="text-muted-foreground">
              {selected.length > 0
                ? `${selected.length} selected`
                : `Select all (${versions.length})`}
            </span>
          </label>
          {selected.length > 0 && (
            <>
              <Button type="button" variant="outline" onClick={clearSelection}>
                Clear
              </Button>
              <ActionForm
                action={deletePluginVersionsAction}
                submitLabel={`Delete ${selected.length}`}
                variant="destructive"
                pendingLabel="Removing versions…"
                confirm={{
                  title: `Delete ${selected.length} version${selected.length === 1 ? "" : "s"} of ${slug}?`,
                  description:
                    "Removes the ZIP(s) from the hub registry and deployment history for those versions. WordPress sites keep whatever is already installed. If every version is removed, the plugin leaves the registry. This cannot be undone.",
                }}
                className="inline"
              >
                <input type="hidden" name="slug" value={slug} />
                {selected.map((version) => (
                  <input key={version} type="hidden" name="versions" value={version} />
                ))}
              </ActionForm>
            </>
          )}
        </div>
      )}
      <ol className="grid gap-3">
        {versions.map((v) => (
          <li
            key={v.version}
            className={cn(
              "grid gap-2 rounded-lg border p-3 text-sm",
              selectedSet.has(v.version) && "bg-muted/40",
            )}
          >
            <div className="flex flex-wrap items-center gap-2">
              {canDelete && (
                <input
                  type="checkbox"
                  className="size-4 rounded border"
                  checked={selectedSet.has(v.version)}
                  onChange={() => toggle(v.version)}
                  aria-label={`Select version ${v.version}`}
                />
              )}
              <span className="font-mono font-semibold">{v.version}</span>
              {v.version === latestVersion && (
                <span
                  className={cn("rounded-md px-1.5 py-0.5 text-xs font-medium", STATUS.latest.tone)}
                >
                  Latest
                </span>
              )}
              {v.dbChanging && (
                <span className="rounded-md bg-warning/10 px-1.5 py-0.5 text-xs font-medium text-warning">
                  Changes the database
                </span>
              )}
              <span className="ml-auto text-xs text-muted-foreground">
                {formatUtc(v.createdAt)}
                {v.uploadedBy && ` · ${v.uploadedBy.email}`} · {(v.sizeBytes / 1024).toFixed(0)} KB
                {v.requiresWp && ` · WP ${v.requiresWp}+`}
                {v.requiresPhp && ` · PHP ${v.requiresPhp}+`}
              </span>
            </div>
            <p className="font-mono text-xs break-all text-muted-foreground">sha256 {v.sha256}</p>
            <p className="whitespace-pre-wrap">{v.changelog}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
