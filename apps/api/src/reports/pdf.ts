// Per-site monthly report PDF (A165). Same structure as the hub report page.
import PDFDocument from "pdfkit";
import type { ReportIssue, ReportSummary } from "@ulixops/shared";

const PAGE_BOTTOM = 780;
const MARGIN = 40;

function formatUtc(iso: string | null): string {
  if (!iso) return "—";
  return `${iso.slice(0, 16).replace("T", " ")} UTC`;
}

function severityLabel(s: ReportIssue["severity"]): string {
  if (s === "critical") return "Critical";
  if (s === "warning") return "Warning";
  return "Info";
}

function statusLabel(s: ReportIssue["status"]): string {
  if (s === "open") return "Open";
  if (s === "fixed") return "Fixed";
  return "Cleared by system";
}

function severityColor(s: ReportIssue["severity"]): string {
  if (s === "critical") return "#c2362b";
  if (s === "warning") return "#9a6700";
  return "#6e6e73";
}

function statusColor(s: ReportIssue["status"]): string {
  if (s === "open") return "#c2362b";
  if (s === "fixed") return "#1d7a46";
  return "#6e6e73";
}

const CHART_COLORS = {
  good: "#2f9e5b",
  info: "#2563eb",
  warn: "#d4900a",
  bad: "#d64545",
  track: "#e7e7ea",
} as const;

/** A stacked horizontal bar with a text key under it. */
function drawStackedBar(
  doc: PdfDoc,
  title: string,
  parts: { label: string; value: number; color: string }[],
  left: number,
  width: number,
): void {
  const total = parts.reduce((a, p) => a + p.value, 0);
  ensureSpace(doc, 50);
  doc.x = left;
  doc.font("Helvetica-Bold").fontSize(9).fillColor("#1d1d1f").text(title);
  const y = doc.y + 3;
  doc.roundedRect(left, y, width, 9, 4).fill(CHART_COLORS.track);
  if (total > 0) {
    let x = left;
    for (const p of parts.filter((q) => q.value > 0)) {
      const w = (p.value / total) * width;
      doc.rect(x, y, Math.max(w - 1, 1), 9).fill(p.color);
      x += w;
    }
  }
  doc.y = y + 14;
  doc.x = left;
  doc
    .font("Helvetica")
    .fontSize(8)
    .fillColor("#515154")
    .text(parts.map((p) => `${p.label} ${p.value}`).join("   ·   "));
  doc.moveDown(0.6);
}

/** A line chart with a pale area, a first / last date and the highest value. */
function drawLineChart(
  doc: PdfDoc,
  title: string,
  points: { date: string; v: number }[],
  opts: { color: string; format: (v: number) => string; min?: number; max?: number },
  left: number,
  width: number,
): void {
  if (points.length < 2) return;
  const h = 70;
  ensureSpace(doc, h + 40);
  doc.x = left;
  doc.font("Helvetica-Bold").fontSize(9).fillColor("#1d1d1f").text(title);
  const top = doc.y + 4;
  const min = opts.min ?? 0;
  const max = opts.max ?? Math.max(...points.map((p) => p.v), min + 1);
  const x = (i: number) => left + (i / (points.length - 1)) * width;
  const y = (v: number) => top + h - ((v - min) / (max - min || 1)) * (h - 6) - 3;
  for (const f of [0, 0.5, 1]) {
    doc
      .moveTo(left, top + h * f)
      .lineTo(left + width, top + h * f)
      .lineWidth(0.4)
      .strokeColor(CHART_COLORS.track)
      .stroke();
  }
  doc.moveTo(left, top + h);
  points.forEach((p, i) => doc.lineTo(x(i), y(p.v)));
  doc
    .lineTo(left + width, top + h)
    .closePath()
    .fillOpacity(0.12)
    .fill(opts.color);
  doc.fillOpacity(1);
  points.forEach((p, i) => (i === 0 ? doc.moveTo(x(i), y(p.v)) : doc.lineTo(x(i), y(p.v))));
  doc.lineWidth(1.6).strokeColor(opts.color).stroke();
  const peak = points.reduce(
    (a, p) => (p.v > a.v ? p : a),
    points[0] as { date: string; v: number },
  );
  doc.y = top + h + 4;
  doc.x = left;
  doc
    .font("Helvetica")
    .fontSize(7.5)
    .fillColor("#86868b")
    .text(
      `${points[0]?.date} to ${points[points.length - 1]?.date}   ·   highest ${opts.format(peak.v)} on ${peak.date}`,
    );
  doc.moveDown(0.7);
}

function compactNumber(n: number): string {
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

function bytesText(n: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function slug(text: string, max: number): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, max);
}

/**
 * Download filename for a report PDF. ASCII only: it goes into the Content-Disposition header,
 * and Node rejects characters outside Latin-1 (the en dash in "1 Dec 2026 – 2 Dec 2026") with a
 * TypeError, which surfaced as a 404 on the download link.
 */
export function reportPdfFilename(siteName: string, siteId: string, rangeLabel: string): string {
  const name = slug(siteName, 40) || slug(siteId, 40) || "site";
  const range = slug(rangeLabel, 60) || "report";
  return `ulixops-${name}-${range}.pdf`;
}

type PdfDoc = InstanceType<typeof PDFDocument>;

function ensureSpace(doc: PdfDoc, need: number): void {
  if (doc.y + need > PAGE_BOTTOM) {
    doc.addPage();
    doc.x = doc.page.margins.left;
  }
}

function sectionLabel(doc: PdfDoc, text: string): void {
  doc.x = doc.page.margins.left;
  doc
    .font("Helvetica-Bold")
    .fontSize(7.5)
    .fillColor("#86868b")
    .text(text.toUpperCase(), { characterSpacing: 0.6 });
  doc.font("Helvetica");
  doc.moveDown(0.35);
}

export async function buildReportPdf(
  summary: ReportSummary,
  opts?: { generatedAt?: string },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: MARGIN,
      info: { Title: `UlixOps report — ${summary.siteName} — ${summary.label}` },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    // Soft macOS-style canvas: pale grey page with white "glass" cards on top (A213).
    const paintPage = () => {
      doc.save();
      doc.rect(0, 0, doc.page.width, doc.page.height).fill("#f5f5f7");
      doc.restore();
      doc.x = doc.page.margins.left;
      doc.y = doc.page.margins.top;
    };
    paintPage();
    doc.on("pageAdded", paintPage);

    const left = doc.page.margins.left;
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;

    // Header — matches hub: site name + month, URL, generated
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#2563eb").text("ULIXOPS  ·  SITE REPORT");
    doc.moveDown(0.4);
    doc.font("Helvetica-Bold").fontSize(24).fillColor("#1d1d1f").text(`${summary.siteName} `, {
      continued: true,
    });
    doc.font("Helvetica").fontSize(16).fillColor("#6e6e73").text(summary.label);
    doc.moveDown(0.5);
    doc.fontSize(9).fillColor("#515154").text(summary.siteUrl);
    const meta = [
      opts?.generatedAt ? `Generated ${formatUtc(opts.generatedAt)}` : null,
      `${summary.label} (UTC)`,
    ]
      .filter(Boolean)
      .join("  ·  ");
    if (meta) doc.text(meta);
    doc.moveDown(1.4);

    // At a glance
    sectionLabel(doc, "At a glance");
    const g = summary.glance;
    const cards = [
      { label: "Issues raised", value: String(g.raised) },
      { label: "Still open", value: String(g.open) },
      { label: "Fixed or cleared by system", value: String(g.fixed + g.cleared) },
      { label: "Median time to fix", value: g.medianFixLabel ?? "—" },
    ];
    const gap = 8;
    const cardW = (width - gap * 3) / 4;
    const cardY = doc.y;
    const cardH = 52;
    cards.forEach((card, i) => {
      const x = left + i * (cardW + gap);
      doc.roundedRect(x, cardY, cardW, cardH, 10).fillAndStroke("#ffffff", "#dcdce2");
      doc
        .fontSize(8)
        .fillColor("#6e6e73")
        .text(card.label, x + 8, cardY + 8, {
          width: cardW - 16,
        });
      doc
        .font("Helvetica-Bold")
        .fontSize(17)
        .fillColor("#1d1d1f")
        .text(card.value, x + 8, cardY + 22, {
          width: cardW - 16,
        });
    });
    doc.font("Helvetica");
    doc.x = left;
    doc.y = cardY + cardH + 16;

    // Severity + Ops (two cards)
    const colGap = 10;
    const colW = (width - colGap) / 2;
    const rowY = doc.y;
    const boxPad = 10;
    const boxH = 120;

    doc.roundedRect(left, rowY, colW, boxH, 12).fillAndStroke("#ffffff", "#dcdce2");
    doc
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor("#1d1d1f")
      .text("Severity this month", left + boxPad, rowY + boxPad);
    doc.font("Helvetica");
    const sev = summary.severity;
    const sevMax = Math.max(1, sev.critical, sev.warning, sev.info);
    const bars: { label: string; n: number; color: string }[] = [
      { label: "Critical", n: sev.critical, color: "#c2362b" },
      { label: "Warning", n: sev.warning, color: "#c77700" },
      { label: "Info", n: sev.info, color: "#2563eb" },
    ];
    let by = rowY + boxPad + 18;
    for (const b of bars) {
      doc
        .fontSize(8)
        .fillColor("#3a3a3c")
        .text(b.label, left + boxPad, by, {
          width: colW - boxPad * 2 - 24,
          continued: false,
        });
      doc
        .fontSize(8)
        .fillColor("#3a3a3c")
        .text(String(b.n), left + colW - boxPad - 20, by, {
          width: 20,
          align: "right",
        });
      by += 11;
      const trackW = colW - boxPad * 2;
      const barW = (trackW * b.n) / sevMax;
      doc.roundedRect(left + boxPad, by, trackW, 6, 3).fill("#ececf1");
      if (barW > 0) doc.roundedRect(left + boxPad, by, Math.max(barW, 4), 6, 3).fill(b.color);
      by += 14;
    }

    const ox = left + colW + colGap;
    doc.roundedRect(ox, rowY, colW, boxH, 12).fillAndStroke("#ffffff", "#dcdce2");
    doc
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor("#1d1d1f")
      .text("Ops snapshot (production)", ox + boxPad, rowY + boxPad);
    const o = summary.ops;
    const up = o.uptimePercent == null ? "n/a" : `${o.uptimePercent}%`;
    const phpNote =
      o.phpSupport === "ending" ? " (ending soon)" : o.phpSupport === "eol" ? " (end of life)" : "";
    const updateNote =
      o.updatesAvailable == null
        ? ""
        : ` · ${o.updatesAvailable} update${o.updatesAvailable === 1 ? "" : "s"}`;
    const opsLines = [
      ...(o.wpVersion || o.phpVersion
        ? [`WordPress ${o.wpVersion ?? "—"} · PHP ${o.phpVersion ?? "—"}${phpNote}${updateNote}`]
        : []),
      `Uptime ${up} · ${o.incidents} incident${o.incidents === 1 ? "" : "s"} (${o.downtimeMinutes} min)`,
      `Malware scans: ${o.malwareScans}` +
        (o.malwareInfected ? ` · ${o.malwareInfected} infected` : " · clean"),
      `Vulns: ${o.vulnsOpen} open · ${o.vulnsNew} new · ${o.vulnsResolved} resolved`,
      `Integrity ${o.integrityChanged} · PHP fatals ${o.phpFatals} · Visual ${o.visualChanged}/${o.visualFailed}`,
    ];
    doc.font("Helvetica");
    let oy = rowY + boxPad + 20;
    for (const line of opsLines) {
      doc
        .fontSize(8)
        .fillColor("#515154")
        .text(`•  ${line}`, ox + boxPad, oy, {
          width: colW - boxPad * 2,
        });
      oy += 16;
    }

    doc.x = left;
    doc.y = rowY + boxH + 16;

    // Issues table — same columns as the hub UI
    sectionLabel(doc, "Issues, actions & time to fix");
    if (summary.issues.length === 0) {
      doc.fontSize(9).fillColor("#6e6e73").text("No actionable issues in this period.");
      doc.moveDown();
    } else {
      drawIssuesTable(doc, summary.issues, left, width);
    }

    // The period in pictures
    {
      const g = summary.glance;
      ensureSpace(doc, 110);
      doc.moveDown(0.6);
      doc.x = left;
      sectionLabel(doc, "The period in pictures");
      drawStackedBar(
        doc,
        "Problems we found",
        [
          { label: "Fixed", value: g.fixed, color: CHART_COLORS.good },
          { label: "Cleared by system", value: g.cleared, color: CHART_COLORS.info },
          { label: "Still open", value: g.open, color: CHART_COLORS.bad },
        ],
        left,
        width,
      );
      drawStackedBar(
        doc,
        "How serious they were",
        [
          { label: "Urgent", value: summary.severity.critical, color: CHART_COLORS.bad },
          { label: "Important", value: summary.severity.warning, color: CHART_COLORS.warn },
          { label: "For information", value: summary.severity.info, color: CHART_COLORS.info },
        ],
        left,
        width,
      );
      const daily = o.uptimeDaily ?? [];
      if (daily.length > 1) {
        const lowest = Math.min(...daily.map((d) => d.percent));
        drawLineChart(
          doc,
          "Availability day by day (share of checks that passed)",
          daily.map((d) => ({ date: d.date, v: d.percent })),
          {
            color: CHART_COLORS.good,
            format: (v) => `${Math.round(v * 10) / 10}%`,
            min: Math.max(0, Math.floor(lowest) - 2),
            max: 100,
          },
          left,
          width,
        );
      }
      const cfDays = summary.cloudflare?.days ?? [];
      if (cfDays.length > 1) {
        drawLineChart(
          doc,
          "Requests to the site per day (Cloudflare)",
          cfDays.map((d) => ({ date: d.date, v: d.requests })),
          { color: CHART_COLORS.info, format: compactNumber },
          left,
          width,
        );
        drawLineChart(
          doc,
          "Threats blocked per day (Cloudflare)",
          cfDays.map((d) => ({ date: d.date, v: d.threats })),
          { color: CHART_COLORS.bad, format: compactNumber },
          left,
          width,
        );
      }
    }

    // Full details
    ensureSpace(doc, 90);
    doc.x = left;
    sectionLabel(doc, "Full details (production)");
    doc.fontSize(9).fillColor("#3a3a3c");
    const detailLines = [
      ["Malware scans", `${o.malwareScans} finished · ${o.malwareInfected} infected.`],
      [
        "Vulnerabilities",
        `${o.vulnsNew} new, ${o.vulnsResolved} resolved, ${o.vulnsOpen} open now.`,
      ],
      [
        "File integrity",
        `${o.integrityChanged} changed check${o.integrityChanged === 1 ? "" : "s"}.`,
      ],
      [
        "SSL & domains",
        `SSL expires ${o.sslExpiresAt ? o.sslExpiresAt.slice(0, 10) : "—"} · Domain expires ${o.domainExpiresAt ? o.domainExpiresAt.slice(0, 10) : "—"}.`,
      ],
      ["PHP errors", `${o.phpFatals} fatal alert${o.phpFatals === 1 ? "" : "s"} this month.`],
      [
        "Uptime",
        `${up} · ${o.incidents} incident${o.incidents === 1 ? "" : "s"} · ${o.downtimeMinutes} min downtime.`,
      ],
      ["Visual checks", `${o.visualChanged} changed · ${o.visualFailed} failed.`],
    ] as const;
    for (const [label, body] of detailLines) {
      doc.font("Helvetica-Bold").fillColor("#1d1d1f").text(`${label} — `, { continued: true });
      doc.font("Helvetica").fillColor("#515154").text(body);
      doc.moveDown(0.25);
    }

    const cf = summary.cloudflare;
    if (cf) {
      ensureSpace(doc, 110);
      doc.moveDown(0.6);
      doc.x = left;
      sectionLabel(doc, "Cloudflare");
      doc.fontSize(9).fillColor("#3a3a3c");
      const cfLines: [string, string][] = [
        [
          "Traffic",
          `${compactNumber(cf.requests)} requests · ${bytesText(cf.bytes)} served · ${compactNumber(cf.uniques)} visitors (summed per day).`,
        ],
        [
          "Caching & threats",
          `${cf.cacheRatio === null ? "No" : `${Math.round(cf.cacheRatio * 100)}%`} of requests cached · ${compactNumber(cf.threats)} threats blocked.`,
        ],
      ];
      if (cf.posture) {
        cfLines.push([
          "Security settings",
          cf.posture.attention === 0
            ? `All ${cf.posture.total} settings look fine.`
            : `${cf.posture.good} of ${cf.posture.total} fine; to look at: ${cf.posture.issues.join("; ")}.`,
        ]);
      }
      for (const [label, body] of cfLines) {
        doc.font("Helvetica-Bold").fillColor("#1d1d1f").text(`${label} — `, { continued: true });
        doc.font("Helvetica").fillColor("#515154").text(body);
        doc.moveDown(0.25);
      }
      doc
        .fontSize(7.5)
        .fillColor("#86868b")
        .text(
          `${cf.zoneName}${cf.plan ? ` (${cf.plan})` : ""} · ${
            cf.daysCovered < cf.daysInPeriod
              ? `Cloudflare keeps about a month of analytics, so this covers ${cf.daysCovered} of the ${cf.daysInPeriod} days.`
              : "Covers the whole period."
          }`,
        );
    }

    doc.moveDown(0.8);
    doc
      .fontSize(7)
      .fillColor("#86868b")
      .text(
        "Generated by UlixOps. Issue times come from hub alert follow-up; ops figures are from hub records for this period.",
      );

    doc.end();
  });
}

function drawIssuesTable(doc: PdfDoc, issues: ReportIssue[], left: number, width: number): void {
  // Column fractions match the hub table: Issue | Severity | Action | Raised→fixed | Status
  const cols = [
    { key: "issue", label: "Issue", w: width * 0.28 },
    { key: "severity", label: "Severity", w: width * 0.1 },
    { key: "action", label: "Action", w: width * 0.22 },
    { key: "when", label: "Raised -> fixed", w: width * 0.26 },
    { key: "status", label: "Status", w: width * 0.14 },
  ] as const;

  const drawHeader = () => {
    const y = doc.y;
    doc.roundedRect(left, y, width, 20, 6).fill("#f2f2f7");
    let x = left;
    for (const c of cols) {
      doc
        .fontSize(7)
        .fillColor("#6e6e73")
        .text(c.label, x + 4, y + 5, { width: c.w - 8, lineBreak: false });
      x += c.w;
    }
    doc.y = y + 20;
    doc.x = left;
  };

  drawHeader();

  for (const issue of issues) {
    const action = issue.action ?? "—";
    const whenLines = [
      formatUtc(issue.raisedAt),
      `-> ${issue.fixedAt ? formatUtc(issue.fixedAt) : "open"}`,
      issue.durationLabel,
    ];
    doc.fontSize(8);
    const titleH = doc.heightOfString(issue.title, { width: cols[0].w - 8 });
    const actionH = doc.heightOfString(action, { width: cols[2].w - 8 });
    const rowH = Math.max(28, titleH, 10, actionH, whenLines.length * 10) + 10;

    if (doc.y + rowH > PAGE_BOTTOM) {
      doc.addPage();
      doc.x = left;
      drawHeader();
    }

    const y = doc.y;
    doc
      .moveTo(left, y + rowH)
      .lineTo(left + width, y + rowH)
      .strokeColor("#e5e5ea")
      .lineWidth(0.5)
      .stroke();

    let x = left;
    doc
      .fontSize(8)
      .fillColor("#1d1d1f")
      .text(issue.title, x + 4, y + 4, { width: cols[0].w - 8 });
    x += cols[0].w;

    doc
      .fontSize(8)
      .fillColor(severityColor(issue.severity))
      .text(severityLabel(issue.severity), x + 4, y + 4, {
        width: cols[1].w - 8,
      });
    x += cols[1].w;

    doc
      .fontSize(8)
      .fillColor("#515154")
      .text(action, x + 4, y + 4, { width: cols[2].w - 8 });
    x += cols[2].w;

    let wy = y + 4;
    for (const line of whenLines) {
      doc
        .fontSize(7)
        .fillColor("#515154")
        .text(line, x + 4, wy, { width: cols[3].w - 8, lineBreak: false });
      wy += 10;
    }
    x += cols[3].w;

    doc
      .fontSize(8)
      .fillColor(statusColor(issue.status))
      .text(statusLabel(issue.status), x + 4, y + 4, {
        width: cols[4].w - 8,
      });

    doc.y = y + rowH;
    doc.x = left;
  }
  doc.moveDown(0.6);
}
