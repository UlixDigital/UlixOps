"use client";

import { useRouter } from "next/navigation";
import { usePoll } from "@/lib/use-poll";

/** Re-reads the page every few seconds while a check is still running. */
export function AutoRefresh({ active, everyMs = 4000 }: { active: boolean; everyMs?: number }) {
  const router = useRouter();
  usePoll(() => router.refresh(), everyMs, active);
  return null;
}
