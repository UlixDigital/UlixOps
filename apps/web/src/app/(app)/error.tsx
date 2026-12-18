"use client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

/**
 * Shown inside the app shell when a page fails to load (the API timed out, an answer was
 * malformed). The shell, sidebar and sign-out stay usable, and nothing from the error is shown:
 * the message could hold details that are not for the screen.
 */
export default function Error({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <Card role="alert" className="mx-auto grid max-w-lg gap-3 p-6 text-center">
      <h1 className="text-lg font-semibold">This page couldn&apos;t load</h1>
      <p className="text-sm text-muted-foreground">
        Something went wrong while loading it. Nothing was changed. Try again in a moment.
      </p>
      <div>
        <Button type="button" onClick={reset}>
          Try again
        </Button>
      </div>
    </Card>
  );
}
