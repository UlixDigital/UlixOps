"use client";
// Site detail tabs (spec screen 5). Keeps the chosen environment (?env=staging) across tabs.
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";

const TABS = [
  { name: "Overview", path: "" },
  { name: "Plugins & themes", path: "/plugins" },
  { name: "Deployments", path: "/deployments" },
  { name: "Snapshots & backups", path: "/snapshots" },
  { name: "Security", path: "/security" },
  { name: "Emergency", path: "/emergency" },
  { name: "Uptime & SSL", path: "/monitoring" },
  { name: "Visual checks", path: "/visual" },
  { name: "Files", path: "/files" },
  { name: "Logs", path: "/logs" },
  { name: "Cloudflare", path: "/cloudflare" },
] as const;

/** Read-only Client Viewer tabs (A178). */
const CLIENT_PATHS = new Set(["", "/security", "/monitoring", "/logs"]);

/** WordPress-only sections (A193). Custom sites keep SSH, files, health, and monitoring. */
const WORDPRESS_PATHS = new Set(["/plugins", "/deployments", "/snapshots", "/emergency"]);

const LATER_TABS: { name: string; when: string }[] = [];

export function SiteTabs({
  siteId,
  clientViewer = false,
  custom = false,
}: {
  siteId: string;
  clientViewer?: boolean;
  custom?: boolean;
}) {
  const pathname = usePathname();
  const env = useSearchParams().get("env") === "staging" ? "?env=staging" : "";
  const base = `/sites/${siteId}`;
  const tabs = TABS.filter((t) => {
    if (clientViewer && !CLIENT_PATHS.has(t.path)) return false;
    if (custom && WORDPRESS_PATHS.has(t.path)) return false;
    return true;
  });
  return (
    <nav aria-label="Site sections" className="flex flex-wrap gap-1 border-b pb-2">
      {tabs.map((tab) => {
        const href = `${base}${tab.path}`;
        const active = pathname === href;
        return (
          <Link
            key={tab.name}
            href={`${href}${env}`}
            aria-current={active ? "page" : undefined}
            className={cn(
              "rounded-md px-2.5 py-1.5 text-sm transition-colors duration-150",
              active
                ? "bg-accent font-medium text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.name}
          </Link>
        );
      })}
      {!clientViewer &&
        LATER_TABS.map((tab) => (
          <span
            key={tab.name}
            title={`${tab.name}: coming soon (${tab.when})`}
            className="rounded-md px-2.5 py-1.5 text-sm text-muted-foreground/70"
          >
            {tab.name}
            <span className="ml-1 text-[10px]">soon</span>
          </span>
        ))}
    </nav>
  );
}
