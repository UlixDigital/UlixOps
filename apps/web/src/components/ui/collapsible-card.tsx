import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A pulsing dot: green when active, red when not. Still for users who prefer less motion. */
export function StatusDot({ active, label }: { active: boolean; label: string }) {
  return (
    <span className="relative inline-flex size-2.5 shrink-0" role="img" aria-label={label}>
      <span
        aria-hidden
        className={cn(
          "absolute inline-flex size-full rounded-full opacity-60 motion-safe:animate-ping",
          active ? "bg-success" : "bg-destructive",
        )}
      />
      <span
        aria-hidden
        className={cn(
          "relative inline-flex size-2.5 rounded-full",
          active ? "bg-success" : "bg-destructive",
        )}
      />
    </span>
  );
}

/**
 * A card that folds away: a header row (title, optional status dot and note) that opens the body.
 * A native <details>, so it works without client code and with the keyboard.
 */
export function CollapsibleCard({
  title,
  description,
  status,
  note,
  defaultOpen = false,
  className,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  status?: { active: boolean; label: string };
  /** Short text at the right of the header, e.g. a count. */
  note?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <details
      open={defaultOpen}
      className={cn(
        "glass group text-card-foreground motion-safe:transition-transform motion-safe:duration-150 motion-safe:hover:-translate-y-0.5 open:[&>summary_.chevron]:rotate-90",
        className,
      )}
    >
      <summary className="flex cursor-pointer list-none items-start gap-3 rounded-[inherit] px-6 py-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden
          className="chevron mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-150"
        />
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="flex flex-wrap items-center gap-2 text-base leading-none font-semibold tracking-tight">
            {title}
            {status && (
              <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <StatusDot active={status.active} label={status.label} />
                {status.label}
              </span>
            )}
          </span>
          {description && (
            <span className="line-clamp-2 text-sm font-normal text-muted-foreground group-open:line-clamp-none">
              {description}
            </span>
          )}
        </span>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
      </summary>
      <div className="grid gap-4 border-t px-6 py-5">{children}</div>
    </details>
  );
}
