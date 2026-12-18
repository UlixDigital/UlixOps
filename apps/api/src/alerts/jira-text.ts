// The text of a Jira ticket opened for an alert (A229): which website, what happened in plain
// words, why it matters, what to do first, and the link back. Used by both ways a ticket opens
// (a new alert with Jira switched on, and "I'm on it" / Create Jira ticket).
import { NOTIFICATION_EVENT_LABELS, type NotificationEvent } from "@ulixops/shared";
import type { Db } from "../db";

interface Explanation {
  /** What this kind of alert means. */
  what: string;
  /** Why someone should care. */
  why: string;
  /** The first thing to do. */
  first: string;
}

const EXPLAIN: Partial<Record<NotificationEvent, Explanation>> = {
  "uptime.down": {
    what: "The website did not answer two checks in a row (UlixOps checks every minute).",
    why: "Visitors may see an error page or nothing at all, and the site can lose sales or leads.",
    first:
      "Open the website to confirm, then check the host (WP Engine / server status, PHP workers, recent changes). UlixOps closes the alert when the site answers again.",
  },
  "deployment.failed": {
    what: "A plugin or theme update failed on one or more sites and the rest of the deployment was paused.",
    why: "Sites in the deployment may be on different versions, and a failed one may be broken or rolled back.",
    first:
      "Open the deployment in UlixOps to see which site failed and why, fix or retry it, then resume the remaining sites.",
  },
  "deployment.rolled_back": {
    what: "An update made the site fail its health check, so UlixOps put the previous version back.",
    why: "The site is safe, but it is still on the old version and the update did not apply.",
    first:
      "Check why the update broke the site (plugin conflict, PHP version) before trying again.",
  },
  "malware.found": {
    what: "A malware scan found files on the website that look infected.",
    why: "Infected sites can be defaced, redirect visitors, send spam or leak data, and search engines may blacklist them.",
    first:
      "Take a backup, review the infected files listed in UlixOps, remove or replace them, and change the site's passwords.",
  },
  "integrity.changed": {
    what: "WordPress core or plugin files differ from the official versions.",
    why: "Unexpected changed or extra files are a common sign of a hacked site (backdoors).",
    first:
      "Review the changed files in UlixOps. Remove files that should not be there and reinstall core and plugins from clean copies.",
  },
  "vulnerability.found": {
    what: "A plugin, theme or WordPress version on the site has a known security weakness.",
    why: "Attackers actively scan for known weaknesses.",
    first: "Update the affected plugin, theme or WordPress to the fixed version.",
  },
  "ssl.expiring": {
    what: "The website's SSL certificate (the padlock) is about to expire.",
    why: "Browsers show a security warning when it expires, and visitors leave.",
    first: "Renew the certificate or check why auto-renewal is not working.",
  },
  "ssl.invalid": {
    what: "The website's SSL certificate is not trusted, has the wrong name, or could not be reached.",
    why: "Visitors see a browser security warning.",
    first: "Check the certificate at the host or in Cloudflare and fix or reissue it.",
  },
  "domain.expiring": {
    what: "The domain name registration is about to expire.",
    why: "If it lapses the website and its email stop working.",
    first: "Renew the domain at the registrar.",
  },
  "php.fatal": {
    what: "The website's PHP error log shows a new fatal error.",
    why: "A fatal error can break pages or the whole site.",
    first:
      "Open the error log in UlixOps, find the plugin or theme named in the error, and fix or update it.",
  },
  "visual.broken": {
    what: "A page that looked fine in the last check is now broken (missing images, errors or a blank page).",
    why: "Visitors see a broken page.",
    first: "Open the visual check in UlixOps, compare before and after, and fix the cause.",
  },
  "visual.changed": {
    what: "Pages look different from their saved screenshot after a deploy or update.",
    why: "It may be a harmless design change or an unwanted side effect of an update.",
    first: "Open the visual check, review the differences, and accept them or fix the page.",
  },
  "visual.failed": {
    what: "The visual check could not take screenshots of the site.",
    why: "The site's look is not being checked.",
    first: "Check that the site loads, then run the visual check again.",
  },
  "backup.failed": {
    what: "The Google Drive backup of the site failed.",
    why: "There is no fresh backup to restore from.",
    first: "Check the Google Drive connection and the site's health, then run the backup again.",
  },
  "restore.failed": {
    what: "Restoring the site from a backup failed.",
    why: "The site may be in a half-restored state.",
    first: "Check the site immediately and retry or restore a different backup.",
  },
  "bulk_update.failed": {
    what: "A bulk plugin or theme update failed on at least one site.",
    why: "Some sites may still be out of date or have been rolled back.",
    first: "Open the update in UlixOps to see which sites failed and why.",
  },
  "autoupdate.problems": {
    what: "Scheduled updates were rolled back, failed or skipped on at least one site.",
    why: "Those sites are not getting their updates.",
    first: "Open the scheduled updates page to see the sites and reasons.",
  },
  "dns.changed": {
    what: "DNS records changed in Cloudflare outside UlixOps.",
    why: "A wrong or malicious DNS change can take the site or its email down.",
    first: "Check who changed the records and whether the change was intended.",
  },
  "security.HOST_KEY_MISMATCH": {
    what: "The server's SSH identity changed since UlixOps last connected.",
    why: "It can mean the host moved servers, or that someone is intercepting the connection.",
    first: "Confirm with the host that the server changed before resetting the pinned key.",
  },
};

export interface TicketInput {
  id: string;
  kind: string;
  title: string;
  body: string;
  severity: string;
  siteIds: string[];
}

/** Summary and description for the Jira ticket of one alert. */
export async function buildTicketText(
  db: Db,
  alert: TicketInput,
  publicUrl: string,
): Promise<{ summary: string; description: string }> {
  const sites = alert.siteIds.length
    ? await db.site.findMany({
        where: { id: { in: alert.siteIds } },
        select: { name: true, url: true },
        orderBy: { name: "asc" },
        take: 20,
      })
    : [];
  const kind = alert.kind as NotificationEvent;
  const label = NOTIFICATION_EVENT_LABELS[kind] ?? alert.kind;
  const explain = EXPLAIN[kind];
  const lines: string[] = [];
  lines.push(
    sites.length === 0
      ? "Website: (not tied to one website)"
      : sites.length === 1
        ? `Website: ${sites[0]?.name} - ${sites[0]?.url}`
        : `Websites (${sites.length}):`,
  );
  if (sites.length > 1) for (const s of sites) lines.push(`- ${s.name} - ${s.url}`);
  lines.push(`Severity: ${alert.severity}`);
  lines.push(`Type: ${label}`);
  lines.push("");
  lines.push("What happened:");
  lines.push(alert.body.trim() || alert.title);
  if (explain) {
    lines.push("");
    lines.push("What this means:");
    lines.push(explain.what);
    lines.push("");
    lines.push("Why it matters:");
    lines.push(explain.why);
    lines.push("");
    lines.push("What to do first:");
    lines.push(explain.first);
  }
  lines.push("");
  lines.push(`Open in UlixOps: ${publicUrl.replace(/\/$/, "")}/follow-up/${alert.id}`);
  const first = sites[0]?.name;
  return {
    summary:
      `[UlixOps] ${alert.title}${first && sites.length === 1 && !alert.title.includes(first) ? ` (${first})` : ""}`.slice(
        0,
        250,
      ),
    description: lines.join("\n").slice(0, 8000),
  };
}
