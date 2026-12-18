"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { generateReportAction } from "./actions";

function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function ReportRangeForm({ siteId }: { siteId: string }) {
  const router = useRouter();
  const today = utcDay(new Date());
  // Defaults to the month so far; pick any dates (up to a year) and click Generate.
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function generate(startDay: string, endDay: string) {
    setError(null);
    start(async () => {
      const res = await generateReportAction(siteId, startDay, endDay);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      router.push(`/reports/${res.report.id}`);
      router.refresh();
    });
  }

  return (
    <form
      className="inline-flex flex-wrap items-end justify-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        generate(from, to);
      }}
    >
      <label className="grid gap-0.5 text-left text-xs text-muted-foreground">
        From
        <input
          type="date"
          required
          value={from}
          max={today}
          onChange={(event) => setFrom(event.target.value)}
          className="h-8 rounded-lg border bg-background/60 px-2.5 text-sm text-foreground"
        />
      </label>
      <label className="grid gap-0.5 text-left text-xs text-muted-foreground">
        To
        <input
          type="date"
          required
          value={to}
          min={from}
          max={today}
          onChange={(event) => setTo(event.target.value)}
          className="h-8 rounded-lg border bg-background/60 px-2.5 text-sm text-foreground"
        />
      </label>
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? "Building…" : "Generate"}
      </Button>
      {error ? (
        <span className="basis-full text-right text-xs text-destructive">{error}</span>
      ) : null}
    </form>
  );
}
