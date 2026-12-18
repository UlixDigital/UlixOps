import type { AlertJira } from "@ulixops/shared";
import { ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";

/** The ticket key (a link to Jira when the address is known), its status and who has it. */
export function JiraTag({ jira, className }: { jira: AlertJira | null; className?: string }) {
  if (!jira) return <span className="text-xs text-muted-foreground">—</span>;
  const done = jira.statusCategory === "done";
  return (
    <div className={cn("grid gap-0.5 text-xs", className)}>
      {jira.url ? (
        <a
          href={jira.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-medium text-link hover:underline"
        >
          {jira.key}
          <ExternalLink aria-hidden className="size-3" />
          <span className="sr-only">(opens Jira in a new tab)</span>
        </a>
      ) : (
        <span className="font-medium">{jira.key}</span>
      )}
      <span className={cn("text-muted-foreground", done && "text-success")}>
        {jira.status ?? "Not read yet"}
      </span>
      <span className="text-muted-foreground">{jira.assignee ?? "Unassigned"}</span>
    </div>
  );
}
