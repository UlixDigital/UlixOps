import { ChevronRight } from "lucide-react";
import type { ApprovalBulkItemView, VersionJumpSafety } from "@ulixops/shared";
import { cn } from "@/lib/utils";

const SAFETY_LABEL: Record<VersionJumpSafety, string> = {
  patch: "Patch",
  minor: "Minor",
  major: "Major",
  unknown: "Unknown",
};

const SAFETY_CLASS: Record<VersionJumpSafety, string> = {
  patch: "bg-success/10 text-success",
  minor: "bg-muted text-muted-foreground",
  major: "bg-destructive/10 text-destructive",
  unknown: "bg-muted text-muted-foreground",
};

/** Same review list the requester saw before submitting (A108). */
export function ApprovalBulkItems({ items }: { items: ApprovalBulkItemView[] }) {
  const count = (safety: VersionJumpSafety) => items.filter((i) => i.safety === safety).length;
  const jumps = (["major", "minor", "patch", "unknown"] as const)
    .filter((k) => count(k) > 0)
    .map((k) => `${count(k)} ${SAFETY_LABEL[k].toLowerCase()}`)
    .join(" · ");
  return (
    <details className="group rounded-md border open:[&>summary_.chevron]:rotate-90">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden
          className="chevron size-4 shrink-0 text-muted-foreground transition-transform duration-150"
        />
        <span className="font-medium">
          {items.length} item{items.length === 1 ? "" : "s"}
        </span>
        <span className="text-xs text-muted-foreground">{jumps}</span>
        <span className="ml-auto text-xs text-muted-foreground group-open:hidden">Show</span>
        <span className="ml-auto hidden text-xs text-muted-foreground group-open:inline">Hide</span>
      </summary>
      <div className="overflow-x-auto border-t">
        <table className="w-full min-w-[28rem] text-left text-sm">
          <thead className="border-b bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Name</th>
              <th className="px-3 py-2 font-medium">Type</th>
              <th className="px-3 py-2 font-medium">Current</th>
              <th className="px-3 py-2 font-medium">Target</th>
              <th className="px-3 py-2 font-medium">Jump</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {items.map((item) => (
              <tr key={`${item.asset}:${item.name}`}>
                <td className="px-3 py-2 font-mono text-xs break-all">{item.name}</td>
                <td className="px-3 py-2 capitalize text-muted-foreground">{item.asset}</td>
                <td className="px-3 py-2 font-mono text-xs">{item.version}</td>
                <td className="px-3 py-2 font-mono text-xs">{item.updateVersion}</td>
                <td className="px-3 py-2">
                  <span
                    className={cn(
                      "rounded-md px-1.5 py-0.5 text-xs font-medium",
                      SAFETY_CLASS[item.safety],
                    )}
                  >
                    {SAFETY_LABEL[item.safety]}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
