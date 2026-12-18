// Plain-English reading of a site report: what happened, in sentences a site owner understands
// (no jargon, no counters). The web report page shows it first; the numbers stay below it.
import type { ReportSummary } from "./reports";

export type StoryTone = "good" | "attention" | "bad";

export interface StoryPoint {
  key:
    | "uptime"
    | "malware"
    | "vulns"
    | "updates"
    | "php"
    | "integrity"
    | "ssl"
    | "fixes"
    | "errors"
    | "visual";
  title: string;
  text: string;
  tone: StoryTone;
}

export interface ReportStory {
  tone: StoryTone;
  headline: string;
  lead: string;
  points: StoryPoint[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "45 minutes", "2 hours 5 minutes", "1 day 3 hours". */
export function spokenMinutes(total: number): string {
  const m = Math.max(0, Math.round(total));
  if (m < 60) return plural(m, "minute");
  if (m < 1440) {
    const h = Math.floor(m / 60);
    const rest = m % 60;
    return rest ? `${plural(h, "hour")} ${plural(rest, "minute")}` : plural(h, "hour");
  }
  const d = Math.floor(m / 1440);
  const h = Math.round((m % 1440) / 60);
  return h ? `${plural(d, "day")} ${plural(h, "hour")}` : plural(d, "day");
}

/** "12 Mar 2027", always in UTC like every report date. */
export function spokenDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

const DAY_MS = 86_400_000;
const worst = (points: StoryPoint[]): StoryTone =>
  points.some((p) => p.tone === "bad")
    ? "bad"
    : points.some((p) => p.tone === "attention")
      ? "attention"
      : "good";

export function reportStory(summary: ReportSummary, now: Date = new Date()): ReportStory {
  const { ops, glance } = summary;
  const points: StoryPoint[] = [];

  // Availability.
  if (ops.uptimePercent === null) {
    points.push({
      key: "uptime",
      title: "Availability",
      text: "There aren't enough uptime checks in this period to say how often the site was online.",
      tone: "attention",
    });
  } else if (ops.incidents === 0) {
    points.push({
      key: "uptime",
      title: "Availability",
      text: `The site was online ${ops.uptimePercent}% of the time, with no outages.`,
      tone: "good",
    });
  } else {
    points.push({
      key: "uptime",
      title: "Availability",
      text: `The site was online ${ops.uptimePercent}% of the time. It went offline ${plural(ops.incidents, "time")}, about ${spokenMinutes(ops.downtimeMinutes)} in total.`,
      tone: ops.uptimePercent < 99 ? "bad" : "attention",
    });
  }

  // Malware.
  if (ops.malwareInfected > 0) {
    points.push({
      key: "malware",
      title: "Malware",
      text: `Malware was found in ${plural(ops.malwareInfected, "scan")} out of ${ops.malwareScans}. Open the site's Security tab to see which files.`,
      tone: "bad",
    });
  } else if (ops.malwareScans > 0) {
    points.push({
      key: "malware",
      title: "Malware",
      text: `We scanned the site ${plural(ops.malwareScans, "time")} and found nothing harmful.`,
      tone: "good",
    });
  } else {
    points.push({
      key: "malware",
      title: "Malware",
      text: "No malware scan ran in this period.",
      tone: "attention",
    });
  }

  // Known weaknesses.
  if (ops.vulnsOpen > 0) {
    points.push({
      key: "vulns",
      title: "Known security weaknesses",
      text: `${plural(ops.vulnsOpen, "known weakness", "known weaknesses")} in the site's software ${ops.vulnsOpen === 1 ? "is" : "are"} still open${ops.vulnsResolved > 0 ? `; ${ops.vulnsResolved} ${ops.vulnsResolved === 1 ? "was" : "were"} fixed` : ""}. Updating the affected plugins usually closes them.`,
      tone: "bad",
    });
  } else {
    points.push({
      key: "vulns",
      title: "Known security weaknesses",
      text:
        ops.vulnsResolved > 0
          ? `None open now. ${plural(ops.vulnsResolved, "weakness", "weaknesses")} found earlier ${ops.vulnsResolved === 1 ? "was" : "were"} fixed.`
          : "None found in the site's plugins, themes or WordPress itself.",
      tone: "good",
    });
  }

  // Updates.
  if (ops.updatesAvailable !== undefined) {
    points.push({
      key: "updates",
      title: "Software updates",
      text:
        ops.updatesAvailable === 0
          ? "Everything is up to date."
          : `${plural(ops.updatesAvailable, "update")} ${ops.updatesAvailable === 1 ? "is" : "are"} waiting to be installed.`,
      tone: ops.updatesAvailable === 0 ? "good" : "attention",
    });
  }

  // Hosting software age.
  if (ops.phpVersion) {
    const base = `The site runs PHP ${ops.phpVersion}`;
    points.push({
      key: "php",
      title: "Server software",
      text:
        ops.phpSupport === "eol"
          ? `${base}, which its makers no longer support. Upgrading is recommended.`
          : ops.phpSupport === "ending"
            ? `${base}, which stops being supported soon. Plan an upgrade.`
            : `${base}, which is supported.`,
      tone: ops.phpSupport === "eol" ? "bad" : ops.phpSupport === "ending" ? "attention" : "good",
    });
  }

  // Unexpected file changes.
  if (ops.integrityChanged > 0) {
    points.push({
      key: "integrity",
      title: "File changes",
      text: `Core or plugin files changed unexpectedly in ${plural(ops.integrityChanged, "check")}. If nobody on the team made those changes, have them looked at.`,
      tone: "attention",
    });
  }

  // Serious errors.
  if (ops.phpFatals > 0) {
    points.push({
      key: "errors",
      title: "Site errors",
      text: `${plural(ops.phpFatals, "serious error alert")} fired. These are crashes that can show visitors a broken page.`,
      tone: "attention",
    });
  }

  // Visual checks.
  if (ops.visualChanged > 0 || ops.visualFailed > 0) {
    points.push({
      key: "visual",
      title: "How pages look",
      text: `${ops.visualChanged > 0 ? `${plural(ops.visualChanged, "page check")} showed a visible change` : ""}${ops.visualChanged > 0 && ops.visualFailed > 0 ? " and " : ""}${ops.visualFailed > 0 ? `${plural(ops.visualFailed, "check")} couldn't be completed` : ""}.`,
      tone: "attention",
    });
  }

  // Certificate and domain.
  const dates = [
    ...(ops.sslExpiresAt ? [{ what: "SSL certificate", at: ops.sslExpiresAt }] : []),
    ...(ops.domainExpiresAt ? [{ what: "domain name", at: ops.domainExpiresAt }] : []),
  ];
  if (dates.length > 0) {
    const soonest = [...dates].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
    const days = soonest ? Math.floor((Date.parse(soonest.at) - now.getTime()) / DAY_MS) : 0;
    points.push({
      key: "ssl",
      title: "Certificate and domain",
      text: dates.map((d) => `The ${d.what} is paid up until ${spokenDay(d.at)}.`).join(" "),
      tone: days < 0 ? "bad" : days <= 30 ? "attention" : "good",
    });
    if (days < 0 && soonest) {
      const last = points[points.length - 1];
      if (last)
        last.text = `The ${soonest.what} expired on ${spokenDay(soonest.at)}. Renew it now.`;
    } else if (days <= 30 && soonest) {
      const last = points[points.length - 1];
      if (last)
        last.text = `The ${soonest.what} runs out on ${spokenDay(soonest.at)} (in ${plural(days, "day")}). Renew it soon.`;
    }
  }

  // Issues and how fast the team fixed them.
  if (glance.raised === 0) {
    points.push({
      key: "fixes",
      title: "Issues and fixes",
      text: "No issues needed action in this period.",
      tone: "good",
    });
  } else {
    const done = glance.fixed + glance.cleared;
    points.push({
      key: "fixes",
      title: "Issues and fixes",
      text: `${plural(glance.raised, "issue")} came up. ${done} ${done === 1 ? "was" : "were"} fixed or cleared by system${glance.medianFixLabel ? `, typically within ${glance.medianFixLabel}` : ""}${glance.open > 0 ? `; ${glance.open} ${glance.open === 1 ? "is" : "are"} still open` : ""}.`,
      tone: glance.open > 0 ? "attention" : "good",
    });
  }

  const tone = worst(points);
  const concerns = points.filter((p) => p.tone !== "good").length;
  return {
    tone,
    headline:
      tone === "good"
        ? "A healthy period"
        : tone === "attention"
          ? "Mostly healthy, with a few things to look at"
          : "Needs attention now",
    lead:
      tone === "good"
        ? `${summary.siteName} had a good ${summary.label}: online, clean and up to date.`
        : `${summary.siteName} (${summary.label}): ${plural(concerns, "thing")} ${concerns === 1 ? "needs" : "need"} a look. The details are below, most important first.`,
    points: [...points].sort(
      (a, b) =>
        ["bad", "attention", "good"].indexOf(a.tone) - ["bad", "attention", "good"].indexOf(b.tone),
    ),
  };
}
