// A person's profile picture, fetched from the API with the caller's own session (so the
// company check there applies). The browser caches it per version (?v=).
import { AVATAR_TYPES, RecordId } from "@ulixops/shared";
import { NextResponse } from "next/server";
import { apiGetBytes } from "@/lib/api";
import { apiAuth, readSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await readSession();
  if (session.status !== "valid") return new NextResponse(null, { status: 401 });
  const id = RecordId.safeParse((await ctx.params).id);
  if (!id.success) return new NextResponse(null, { status: 404 });
  const found = await apiGetBytes(`/account/avatar/${id.data}`, await apiAuth());
  const type = AVATAR_TYPES.find((t) => t === found?.type.split(";")[0]?.trim());
  if (!found || !type) return new NextResponse(null, { status: 404 });
  return new NextResponse(found.bytes, {
    headers: {
      "content-type": type,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
}
