// Polled by Settings → Server health every few seconds (A217). Ulix Digital only; the API
// answers 404 for companies, and this route passes that through.
import { ServerHealthView, canUser } from "@ulixops/shared";
import { NextResponse } from "next/server";
import { apiGet } from "@/lib/api";
import { apiAuth, readSessionPassive } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  // Background poll: never extends the idle timeout (A225).
  const session = await readSessionPassive();
  if (session.status !== "valid") {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!canUser(session.session.user, "settings.manage")) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const res = await apiGet(
    "/settings/server-health",
    ServerHealthView,
    await apiAuth({ passive: true }),
    {
      timeoutMs: 10_000,
    },
  );
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: 502 });
  return NextResponse.json(res.data, {
    headers: { "cache-control": "no-store, max-age=0, must-revalidate" },
  });
}
