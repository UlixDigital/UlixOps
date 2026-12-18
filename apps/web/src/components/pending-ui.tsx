"use client";
import type { ComponentProps, ReactNode } from "react";
import { createPortal, useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { BrandLogoFill, BrandProgress } from "@/components/brand-progress";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/**
 * Full-screen Liquid Fill Loader while a long action runs (A243, A250). With a known `progress`
 * count the logo fills by it and the branded bar sits under it; otherwise the logo alone loops.
 */
export function BusyOverlay({
  pending,
  label = "Working…",
  progress,
}: {
  pending: boolean;
  label?: string;
  /** Known count (e.g. sites done of total): shows the branded bar under the logo instead of the label (A244). */
  progress?: { done: number; total: number; label?: string };
}) {
  if (!pending) return null;
  // Portalled to <body>: cards use backdrop-filter and transforms, which would otherwise make a
  // `fixed` overlay cover only the card. The logo animation is made for a dark backdrop (white
  // "Ulix"), so the scrim is dark in light and dark mode; the animation itself is transparent, so
  // there is no panel. Plain <img>: next/image would not animate it.
  return createPortal(
    <div
      role="status"
      aria-busy="true"
      aria-live="polite"
      aria-label={label}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/80 p-4 text-white backdrop-blur-[2px]"
    >
      {progress ? (
        <>
          <BrandLogoFill done={progress.done} total={progress.total} />
          <BrandProgress
            done={progress.done}
            total={progress.total}
            label={progress.label}
            className="-mt-7"
          />
        </>
      ) : (
        // No known count: the logo alone, filling and repeating. No text; the label is only
        // announced to screen readers (aria-label on this status region).
        <BrandLogoFill />
      )}
    </div>,
    document.body,
  );
}

/**
 * Shows BusyOverlay while the parent form is submitting (useFormStatus).
 * Place inside any `<form>`.
 */
export function FormPendingOverlay({ label = "Working…" }: { label?: string }) {
  const { pending } = useFormStatus();
  return <BusyOverlay pending={pending} label={label} />;
}

/** Submit button that shows a spinner while the form is pending. */
export function PendingSubmit({
  children,
  pendingLabel = "Working…",
  className,
  variant,
  size,
  ...props
}: {
  children: ReactNode;
  pendingLabel?: string;
} & ComponentProps<typeof Button>) {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      variant={variant}
      size={size}
      className={cn(className)}
      {...props}
      // After the spread, so a caller's `disabled={false}` cannot re-enable it while pending.
      disabled={pending || props.disabled}
      aria-busy={pending}
    >
      {pending ? (
        <>
          <Spinner className="size-4" />
          <span>{pendingLabel}</span>
        </>
      ) : (
        children
      )}
    </Button>
  );
}
