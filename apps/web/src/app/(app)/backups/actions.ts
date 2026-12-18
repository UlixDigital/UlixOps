"use server";
import { DeleteQuickSnapshotsResponse } from "@ulixops/shared";
import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/action-form";
import { apiSend } from "@/lib/api";
import { apiAuth } from "@/lib/auth";
import { setFlash } from "@/lib/flash";
import { errorMessage } from "@/lib/messages";

/** Super Admin: delete selected hub quick snapshots (A188). */
export async function deleteQuickSnapshotsAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const ids = form
    .getAll("ids")
    .map((v) => String(v))
    .filter(Boolean);
  if (ids.length === 0) return { error: "Select at least one quick snapshot." };
  const res = await apiSend(
    "POST",
    "/backups/delete",
    { ids },
    DeleteQuickSnapshotsResponse,
    await apiAuth(),
    { timeoutMs: 60_000 },
  );
  if (!res.ok) return { error: errorMessage(res.error) };
  const skip =
    res.data.skipped > 0 ? ` (${res.data.skipped} unknown or not a quick snapshot skipped)` : "";
  await setFlash(
    res.data.deleted === 0
      ? `No quick snapshots deleted${skip}.`
      : `Deleted ${res.data.deleted} quick snapshot${res.data.deleted === 1 ? "" : "s"}${skip}.`,
  );
  revalidatePath("/backups");
  return {};
}
