// Tiny "did anything happen on this site?" probe for the site page's auto-sync. It returns the
// newest finished job and whether any job is still running; no job output leaves this route.
import { RecordId, SiteJobList, canUser } from "@ulixops/shared";
import { NextResponse } from "next/server";
import { apiGet } from "@/lib/api";
import { apiAuth, readSessionPassive } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  // Background poll: never extends the idle timeout (A225).
  const session = await readSessionPassive();
  if (session.status !== "valid") {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!canUser(session.session.user, "sites.refresh")) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const siteId = RecordId.safeParse(new URL(req.url).searchParams.get("siteId"));
  if (!siteId.success) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  const res = await apiGet(
    `/sites/${siteId.data}/jobs?limit=10`,
    SiteJobList,
    await apiAuth({ passive: true }),
    {
      timeoutMs: 15_000,
    },
  );
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: 502 });
  const finished = res.data.jobs.find((j) => j.status !== "RUNNING");
  return NextResponse.json(
    {
      running: res.data.jobs.some((j) => j.status === "RUNNING" && !j.interrupted),
      latestFinishedId: finished?.id ?? null,
    },
    { headers: { "cache-control": "no-store, max-age=0, must-revalidate" } },
  );
}
