"use client";
import { useEffect, useState } from "react";

/** The bell announces its unread count here, so the sidebar badge follows it without a reload. */
export const UNREAD_EVENT = "ulixops:unread";

export function announceUnread(count: number): void {
  window.dispatchEvent(new CustomEvent<number>(UNREAD_EVENT, { detail: count }));
}

/** The unread count: the server's value on each page load, then whatever the bell reports. */
export function useUnread(initial: number): number {
  const [count, setCount] = useState(initial);
  useEffect(() => setCount(initial), [initial]);
  useEffect(() => {
    const on = (event: Event) => {
      const detail = (event as CustomEvent<number>).detail;
      if (typeof detail === "number") setCount(detail);
    };
    window.addEventListener(UNREAD_EVENT, on);
    return () => window.removeEventListener(UNREAD_EVENT, on);
  }, []);
  return count;
}
