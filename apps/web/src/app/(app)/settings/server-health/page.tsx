import { ServerHealthView } from "@ulixops/shared";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CollapsibleCard } from "@/components/ui/collapsible-card";
import { Notice } from "@/components/ui/notice";
import { apiGet } from "@/lib/api";
import { apiAuth, requireSession } from "@/lib/auth";
import { ServerHealthDashboard } from "./dashboard";

export const metadata: Metadata = { title: "Server health · UlixOps" };
export const dynamic = "force-dynamic";

// Live vital signs of the machine UlixOps runs on, and which cloud it is (A217).
export default async function ServerHealthPage() {
  const { org } = await requireSession();
  if (!org.isPlatform) notFound();
  const res = await apiGet("/settings/server-health", ServerHealthView, await apiAuth(), {
    timeoutMs: 10_000,
  });
  if (!res.ok)
    return <Notice tone="error">Server health couldn&apos;t be loaded. Refresh the page.</Notice>;
  return (
    <div className="grid gap-4">
      <ServerHealthDashboard initial={res.data} />
      <CollapsibleCard
        title="Clear Docker and build cache"
        description="Frees disk on this server: the Docker build cache, stopped containers, and unused images. Volumes (databases, vault, backups) and anything a running container uses are never touched. The hub itself has no access to the host's Docker (a security rule), so this runs from your laptop or on the server."
      >
        <div className="grid gap-3 text-sm">
          <div className="grid gap-1.5">
            <p className="font-medium">With your next deploy</p>
            <code className="block overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs whitespace-pre">
              PRUNE_DOCKER=1 DEPLOY_HOST=ulixops@3.19.16.101 sh scripts/deploy-direct.sh
            </code>
          </div>
          <div className="grid gap-1.5">
            <p className="font-medium">Any time, on the server</p>
            <code className="block overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs whitespace-pre">
              sh ~/ulixops/scripts/prune-docker.sh
            </code>
            <p className="text-xs text-muted-foreground">
              Add <code className="font-mono">--images</code> to also remove every image no
              container uses that is older than 7 days. The script prints the disk use before and
              after.
            </p>
          </div>
        </div>
      </CollapsibleCard>
    </div>
  );
}
