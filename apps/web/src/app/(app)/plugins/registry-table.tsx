"use client";
import type { PluginSummary } from "@ulixops/shared";
import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { useMemo, useState } from "react";
import { ActionForm } from "@/components/action-form";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { formatUtc } from "@/lib/format";
import { cn } from "@/lib/utils";
import { deletePluginsAction } from "./actions";

const count = (value: number, tone: string) =>
  value === 0 ? (
    <span className="text-muted-foreground">0</span>
  ) : (
    <span className={cn("rounded-md px-1.5 py-0.5 text-xs font-medium", tone)}>{value}</span>
  );

function columnsFor(canDelete: boolean, selected: Set<string>, toggle: (slug: string) => void) {
  const cols: ColumnDef<PluginSummary>[] = [];
  if (canDelete) {
    cols.push({
      id: "select",
      header: "",
      enableSorting: false,
      cell: ({ row }) => (
        <input
          type="checkbox"
          className="size-4 rounded border"
          checked={selected.has(row.original.slug)}
          onChange={() => toggle(row.original.slug)}
          aria-label={`Select ${row.original.name}`}
          onClick={(e) => e.stopPropagation()}
        />
      ),
    });
  }
  cols.push(
    {
      id: "name",
      header: "Plugin",
      accessorFn: (p) => `${p.name} ${p.slug}`,
      cell: ({ row }) => (
        <Link href={`/plugins/${row.original.slug}`} className="grid hover:underline">
          <span className="font-medium">{row.original.name}</span>
          <span className="font-mono text-xs text-muted-foreground">{row.original.slug}</span>
        </Link>
      ),
    },
    {
      id: "latest",
      header: "Latest version",
      accessorFn: (p) => p.latestVersion ?? "",
      cell: ({ row }) => (
        <span className="grid">
          <span className="font-mono">{row.original.latestVersion ?? "—"}</span>
          <span className="text-xs text-muted-foreground">{formatUtc(row.original.latestAt)}</span>
        </span>
      ),
    },
    {
      id: "onLatest",
      header: "Sites on latest",
      accessorFn: (p) => p.production.latest,
      cell: ({ getValue }) => count(getValue<number>(), "bg-success/10 text-success"),
    },
    {
      id: "outdated",
      header: "Outdated",
      accessorFn: (p) => p.production.outdated,
      cell: ({ getValue }) => count(getValue<number>(), "bg-warning/10 text-warning"),
    },
    {
      id: "other",
      header: "Not installed / unknown",
      accessorFn: (p) => p.production.notInstalled + p.production.unknown,
      cell: ({ row }) => (
        <span className="text-muted-foreground">
          {row.original.production.notInstalled} / {row.original.production.unknown}
          {row.original.production.newer > 0 && ` · ${row.original.production.newer} newer`}
        </span>
      ),
    },
  );
  return cols;
}

export function RegistryTable({
  plugins,
  canDelete = false,
}: {
  plugins: PluginSummary[];
  canDelete?: boolean;
}) {
  const [selectedSlugs, setSelectedSlugs] = useState<string[]>([]);
  const selected = useMemo(() => new Set(selectedSlugs), [selectedSlugs]);
  const allSelected = plugins.length > 0 && plugins.every((p) => selected.has(p.slug));

  function toggle(slug: string) {
    setSelectedSlugs((prev) =>
      prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug],
    );
  }

  function selectAll() {
    setSelectedSlugs(plugins.map((p) => p.slug));
  }

  function clearSelection() {
    setSelectedSlugs([]);
  }

  const columns = useMemo(() => columnsFor(canDelete, selected, toggle), [canDelete, selected]);

  return (
    <div className="grid gap-3">
      {canDelete && plugins.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={() => (allSelected ? clearSelection() : selectAll())}
              className="size-4 rounded border"
            />
            <span className="text-muted-foreground">
              {selectedSlugs.length > 0
                ? `${selectedSlugs.length} selected`
                : `Select all (${plugins.length})`}
            </span>
          </label>
          {selectedSlugs.length > 0 && (
            <>
              <Button type="button" variant="outline" onClick={clearSelection}>
                Clear
              </Button>
              <ActionForm
                action={deletePluginsAction}
                submitLabel={`Delete ${selectedSlugs.length}`}
                variant="destructive"
                pendingLabel="Removing from registry…"
                confirm={{
                  title: `Delete ${selectedSlugs.length} registry plugin${selectedSlugs.length === 1 ? "" : "s"}?`,
                  description:
                    "Removes the ZIP(s) and version history from UlixOps, including deployment records for those versions. WordPress sites keep whatever is already installed. This cannot be undone.",
                }}
                className="inline"
              >
                {selectedSlugs.map((slug) => (
                  <input key={slug} type="hidden" name="slugs" value={slug} />
                ))}
              </ActionForm>
            </>
          )}
        </div>
      )}
      <DataTable
        columns={columns}
        data={plugins}
        searchLabel="Search plugins"
        emptyText="No plugins match."
        initialSorting={[{ id: "name", desc: false }]}
      />
    </div>
  );
}
