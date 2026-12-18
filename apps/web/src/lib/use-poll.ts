"use client";
import { useEffect, useRef } from "react";

/** A person who has not touched the page for this long stops the polling (A225). */
const ACTIVE_WINDOW_MS = 5 * 60_000;

/**
 * Runs `fn` every `everyMs` while the tab is visible and the person was active in the last five
 * minutes. Background polling must not keep a session alive for ever: a refresh that reaches the
 * API counts as activity there, so without this an abandoned tab would never hit the 30 min idle
 * timeout. Any pointer, key, scroll or touch resumes it at once.
 */
export function usePoll(fn: () => void, everyMs: number, enabled = true): void {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  useEffect(() => {
    if (!enabled) return;
    let lastActive = Date.now();
    const mark = () => {
      lastActive = Date.now();
    };
    const events = ["pointerdown", "pointermove", "keydown", "scroll", "touchstart"] as const;
    for (const e of events) window.addEventListener(e, mark, { passive: true });
    const id = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastActive > ACTIVE_WINDOW_MS) return;
      latest.current();
    }, everyMs);
    return () => {
      window.clearInterval(id);
      for (const e of events) window.removeEventListener(e, mark);
    };
  }, [everyMs, enabled]);
}
