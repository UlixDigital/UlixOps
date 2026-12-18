"use client";
// Marks the listed notifications as seen once the Notifications page is shown (A158).
import { useEffect } from "react";
import { markSeenAction } from "./actions";

/** Counts the listed notifications as seen once the page is actually shown. */
export function MarkSeenOnView({ ids }: { ids: string[] }) {
  const key = ids.join(",");
  useEffect(() => {
    if (!key) return;
    const send = () => {
      if (document.visibilityState !== "visible") return false;
      void markSeenAction(key.split(","));
      return true;
    };
    if (send()) return;
    const onVisible = () => {
      if (send()) document.removeEventListener("visibilitychange", onVisible);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [key]);
  return null;
}
