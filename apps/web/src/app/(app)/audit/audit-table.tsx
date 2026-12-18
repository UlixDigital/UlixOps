"use client";
import type { AuditEntry } from "@ulixops/shared";
import type { ColumnDef } from "@tanstack/react-table";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function resultTone(result: string) {
  if (result === "success") return "bg-success/10 text-success";
  if (result === "alert") return "bg-warning/10 text-warning";
  if (["failure", "denied", "rate_limited"].includes(result))
    return "bg-destructive/10 text-destructive";
  return "bg-muted text-muted-foreground";
}

const columns: ColumnDef<AuditEntry>[] = [
  {
    id: "time",
    header: "Time (UTC)",
    accessorFn: (row) => row.createdAt,
    cell: ({ row }) => (
      <span className="font-mono text-xs whitespace-nowrap">
        {row.original.createdAt.slice(0, 19).replace("T", " ")}
      </span>
    ),
  },
  {
    id: "user",
    header: "User",
    accessorFn: (row) => row.user?.email ?? "system",
    cell: ({ getValue }) => <span className="whitespace-nowrap">{String(getValue())}</span>,
  },
  {
    accessorKey: "action",
    header: "Action",
    cell: ({ getValue }) => (
      <span className="font-mono text-xs whitespace-nowrap">{String(getValue())}</span>
    ),
  },
  {
    accessorKey: "result",
    header: "Result",
    cell: ({ getValue }) => {
      const result = String(getValue());
      return (
        <span className={cn("rounded-md px-1.5 py-0.5 text-xs font-medium", resultTone(result))}>
          {result}
        </span>
      );
    },
  },
  {
    id: "ip",
    header: "IP",
    accessorFn: (row) => row.ip ?? "—",
    cell: ({ getValue }) => (
      <span className="font-mono text-xs whitespace-nowrap">{String(getValue())}</span>
    ),
  },
];

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 sm:grid-cols-[8rem_1fr] sm:gap-3">
      <dt className="text-xs text-muted-foreground sm:pt-0.5">{label}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
    </div>
  );
}

/** Every field of one audit entry, opened by clicking its row. */
function EntryDialog({ entry, onClose }: { entry: AuditEntry | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (entry && !el.open) el.showModal();
    if (!entry && el.open) el.close();
  }, [entry]);
  const meta =
    entry && entry.meta !== null && entry.meta !== undefined
      ? JSON.stringify(entry.meta, null, 2)
      : null;
  return (
    <dialog
      ref={ref}
      aria-label="Audit entry"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="m-auto w-[min(40rem,calc(100vw-2rem))] rounded-lg border bg-popover p-0 text-popover-foreground shadow-sm backdrop:bg-black/40"
    >
      {entry && (
        <div className="grid gap-4 p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="grid gap-1">
              <h2 className="font-mono text-base font-semibold break-all">{entry.action}</h2>
              <span
                className={cn(
                  "w-fit rounded-md px-1.5 py-0.5 text-xs font-medium",
                  resultTone(entry.result),
                )}
              >
                {entry.result}
              </span>
            </div>
            <Button type="button" variant="ghost" size="sm" aria-label="Close" onClick={onClose}>
              <X aria-hidden className="size-4" />
            </Button>
          </div>
          <dl className="grid gap-3">
            <Field label="Time (UTC)">
              <span className="font-mono text-xs">
                {entry.createdAt.slice(0, 19).replace("T", " ")}
              </span>
            </Field>
            <Field label="User">{entry.user?.email ?? "system"}</Field>
            <Field label="IP address">
              <span className="font-mono text-xs">{entry.ip ?? "—"}</span>
            </Field>
            <Field label="Sites">
              {entry.siteIds.length === 0 ? (
                "—"
              ) : (
                <ul className="grid gap-0.5 font-mono text-xs">
                  {entry.siteIds.map((id) => (
                    <li key={id}>{id}</li>
                  ))}
                </ul>
              )}
            </Field>
            <Field label="Entry ID">
              <span className="font-mono text-xs">{entry.id}</span>
            </Field>
            <Field label="Details">
              {meta ? (
                <pre className="max-h-72 overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {meta}
                </pre>
              ) : (
                "—"
              )}
            </Field>
          </dl>
        </div>
      )}
    </dialog>
  );
}

export function AuditTable({ entries }: { entries: AuditEntry[] }) {
  const [open, setOpen] = useState<AuditEntry | null>(null);
  return (
    <>
      <DataTable
        columns={columns}
        data={entries}
        searchLabel="Search these entries"
        emptyText="No entries match these filters."
        initialSorting={[{ id: "time", desc: true }]}
        onRowClick={setOpen}
        pageSize={10}
      />
      <EntryDialog entry={open} onClose={() => setOpen(null)} />
    </>
  );
}
