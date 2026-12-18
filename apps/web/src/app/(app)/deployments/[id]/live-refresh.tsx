"use client";
import { useRouter } from "next/navigation";
import { usePoll } from "@/lib/use-poll";

/** Polls the server-rendered page while a deployment is still in flight. */
export function LiveRefresh({ intervalMs = 2_000 }: { intervalMs?: number }) {
  const router = useRouter();
  usePoll(() => router.refresh(), intervalMs);
  return null;
}
