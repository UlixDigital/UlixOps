"use client";
// Paged PHP error groups: a noisy log has hundreds of groups, so show a page at a time.
import type { ErrorGroup } from "@ulixops/shared";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { ErrorGroupList } from "@/components/php-errors";
import { Button } from "@/components/ui/button";

const PAGE_SIZE = 10;

export function PagedErrorGroups({ groups }: { groups: ErrorGroup[] }) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(groups.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const start = current * PAGE_SIZE;
  return (
    <div className="grid min-w-0 gap-3">
      <ErrorGroupList groups={groups.slice(start, start + PAGE_SIZE)} />
      {pages > 1 && (
        <nav
          aria-label="Error log pages"
          className="flex flex-wrap items-center justify-between gap-2 text-sm"
        >
          <span className="text-muted-foreground tabular-nums">
            {start + 1}–{Math.min(start + PAGE_SIZE, groups.length)} of {groups.length} groups
          </span>
          <span className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={current === 0}
              onClick={() => setPage(current - 1)}
            >
              <ChevronLeft aria-hidden className="size-4" />
              Previous
            </Button>
            <span className="text-muted-foreground tabular-nums">
              Page {current + 1} of {pages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={current >= pages - 1}
              onClick={() => setPage(current + 1)}
            >
              Next
              <ChevronRight aria-hidden className="size-4" />
            </Button>
          </span>
        </nav>
      )}
    </div>
  );
}
