// The one HTML layout every UlixOps email uses, so reports and alerts look like the hub:
// Ulix navy header with the shield mark, white card, Ulix blue accent, muted greys, and status
// colour only for severity. Table layout with inline styles, because mail apps ignore most CSS.
// A dark-mode block is included for the mail apps that honour it. No scripts, no remote images
// (the mark travels inside the message), nothing user-supplied is left unescaped.
import type { MailAttachment } from "../notifications/channels";
import { BRAND_MARK_BASE64 } from "./brand-mark";

export type EmailTone = "info" | "success" | "warning" | "critical";

export interface EmailContent {
  /** Grey preview line shown next to the subject in the inbox. */
  preheader?: string;
  /** Small blue label above the title, e.g. "Monthly report". */
  eyebrow?: string;
  title: string;
  tone?: EmailTone;
  /** Text of the status pill beside the eyebrow, e.g. "Critical". */
  toneLabel?: string;
  paragraphs: string[];
  /** Up to four big numbers in a row. */
  stats?: { label: string; value: string }[];
  /** Label / value rows in a soft box. */
  facts?: { label: string; value: string }[];
  button?: { label: string; url: string };
  /** Why the person is getting this. */
  footnote?: string;
}

export const EMAIL_LOGO_CID = "ulixops-mark";

// Light values mirror the design tokens in apps/web/src/app/globals.css (raw hex is unavoidable
// in email); the navy is the dark-mode sidebar colour.
const C = {
  page: "#f4f4f5",
  card: "#ffffff",
  border: "#e4e4e7",
  ink: "#09090b",
  body: "#3f3f46",
  muted: "#71717a",
  soft: "#f4f4f5",
  navy: "#0b2a6f",
  navyMuted: "#a9bfec",
  primary: "#2563eb",
  success: "#15803d",
  successBg: "#dcfce7",
  warning: "#b45309",
  warningBg: "#fef3c7",
  critical: "#b91c1c",
  criticalBg: "#fee2e2",
  infoBg: "#dbeafe",
  info: "#1e40af",
} as const;

const FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function toneColours(tone: EmailTone): { fg: string; bg: string } {
  switch (tone) {
    case "success":
      return { fg: C.success, bg: C.successBg };
    case "warning":
      return { fg: C.warning, bg: C.warningBg };
    case "critical":
      return { fg: C.critical, bg: C.criticalBg };
    default:
      return { fg: C.info, bg: C.infoBg };
  }
}

/** The shield mark as an inline image for the HTML body (`cid:` reference). */
export function emailLogoAttachment(): MailAttachment {
  return {
    filename: "ulixops.png",
    content: Buffer.from(BRAND_MARK_BASE64, "base64"),
    contentType: "image/png",
    cid: EMAIL_LOGO_CID,
  };
}

function statsHtml(stats: NonNullable<EmailContent["stats"]>): string {
  const items = stats.slice(0, 4);
  const width = Math.floor(100 / items.length);
  const cells = items
    .map(
      (s, i) => `<td width="${width}%" valign="top" style="padding:0 ${
        i === items.length - 1 ? 0 : 8
      }px 0 0;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="u-soft" style="background:${C.soft};border-radius:10px;">
    <tr><td style="padding:14px 14px 12px;">
      <div class="u-ink" style="font:700 24px/1.1 ${FONT};color:${C.ink};">${escapeHtml(s.value)}</div>
      <div class="u-muted" style="font:500 12px/1.4 ${FONT};color:${C.muted};padding-top:4px;">${escapeHtml(s.label)}</div>
    </td></tr>
  </table>
</td>`,
    )
    .join("");
  return `<tr><td style="padding:4px 32px 20px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${cells}</tr></table>
</td></tr>`;
}

function factsHtml(facts: NonNullable<EmailContent["facts"]>): string {
  const rows = facts
    .map(
      (f, i) => `<tr>
  <td class="u-muted ${i > 0 ? "u-line" : ""}" valign="top" width="38%" style="padding:10px 16px;font:500 13px/1.5 ${FONT};color:${C.muted};${
    i > 0 ? `border-top:1px solid ${C.border};` : ""
  }">${escapeHtml(f.label)}</td>
  <td class="u-ink ${i > 0 ? "u-line" : ""}" valign="top" style="padding:10px 16px;font:500 13px/1.5 ${FONT};color:${C.ink};${
    i > 0 ? `border-top:1px solid ${C.border};` : ""
  }">${escapeHtml(f.value)}</td>
</tr>`,
    )
    .join("");
  return `<tr><td style="padding:0 32px 24px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="u-soft" style="background:${C.soft};border-radius:10px;">${rows}</table>
</td></tr>`;
}

export function renderEmail(content: EmailContent): { html: string; text: string } {
  const tone = content.tone ? toneColours(content.tone) : null;
  const url = content.button ? safeUrl(content.button.url) : null;

  const pill =
    tone && content.toneLabel
      ? `<span style="display:inline-block;margin-left:8px;padding:2px 10px;border-radius:999px;background:${tone.bg};color:${tone.fg};font:600 11px/1.6 ${FONT};letter-spacing:.04em;text-transform:uppercase;">${escapeHtml(content.toneLabel)}</span>`
      : "";
  const eyebrow =
    content.eyebrow || pill
      ? `<div style="padding-bottom:10px;"><span style="font:600 12px/1.6 ${FONT};letter-spacing:.08em;text-transform:uppercase;color:${C.primary};" class="u-primary">${escapeHtml(content.eyebrow ?? "")}</span>${pill}</div>`
      : "";
  const paragraphs = content.paragraphs
    .filter((p) => p.trim().length > 0)
    .map(
      (p) =>
        `<p class="u-body" style="margin:0 0 14px;font:400 15px/1.65 ${FONT};color:${C.body};">${escapeHtml(p).replace(/\n/g, "<br>")}</p>`,
    )
    .join("");
  const button =
    content.button && url
      ? `<tr><td style="padding:4px 32px 28px;">
  <table role="presentation" cellpadding="0" cellspacing="0"><tr>
    <td bgcolor="${C.primary}" style="border-radius:8px;background:${C.primary};">
      <a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 22px;font:600 14px/1 ${FONT};color:#ffffff;text-decoration:none;border-radius:8px;">${escapeHtml(content.button.label)}</a>
    </td>
  </tr></table>
</td></tr>`
      : "";
  const footnote = content.footnote
    ? `<div style="padding-bottom:6px;">${escapeHtml(content.footnote)}</div>`
    : "";

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(content.title)}</title>
<style>
  @media (max-width:640px){ .u-wrap{width:100%!important} .u-pad{padding-left:20px!important;padding-right:20px!important} }
  @media (prefers-color-scheme:dark){
    .u-page{background:#0a0f1c!important}
    .u-card{background:#141b2d!important;border-color:#1e2638!important}
    .u-soft{background:#1e2638!important}
    .u-line{border-color:#2a3550!important}
    .u-ink{color:#fafafa!important}
    .u-body{color:#d4d9e3!important}
    .u-muted{color:#9aa5b8!important}
    .u-primary{color:#60a5fa!important}
  }
</style>
</head>
<body class="u-page" style="margin:0;padding:0;background:${C.page};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(content.preheader ?? content.title)}&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="u-page" style="background:${C.page};">
<tr><td align="center" style="padding:32px 12px;">
  <table role="presentation" width="600" cellpadding="0" cellspacing="0" class="u-wrap u-card" style="width:600px;max-width:100%;background:${C.card};border:1px solid ${C.border};border-radius:14px;overflow:hidden;">
    <tr><td bgcolor="${C.navy}" style="background:${C.navy};padding:22px 32px;" class="u-pad">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td width="44" valign="middle"><img src="cid:${EMAIL_LOGO_CID}" width="36" height="36" alt="" style="display:block;border:0;"></td>
        <td valign="middle" style="font:700 20px/1 ${FONT};color:#ffffff;letter-spacing:-.01em;">UlixOps</td>
        <td align="right" valign="middle" style="font:500 12px/1 ${FONT};color:${C.navyMuted};">Operations hub</td>
      </tr></table>
    </td></tr>
    <tr><td class="u-pad" style="padding:32px 32px 8px;">
      ${eyebrow}
      <h1 class="u-ink" style="margin:0 0 16px;font:700 24px/1.25 ${FONT};color:${C.ink};letter-spacing:-.015em;">${escapeHtml(content.title)}</h1>
      ${paragraphs}
    </td></tr>
    ${content.stats?.length ? statsHtml(content.stats) : ""}
    ${content.facts?.length ? factsHtml(content.facts) : ""}
    ${button}
    <tr><td class="u-pad u-line" style="padding:20px 32px 26px;border-top:1px solid ${C.border};font:400 12px/1.6 ${FONT};color:${C.muted};">
      <div class="u-muted">${footnote}Sent by UlixOps, the secure operations hub of Ulix Digital. Please don't reply to this message.</div>
    </td></tr>
  </table>
</td></tr>
</table>
</body>
</html>`;

  const lines: string[] = [];
  if (content.eyebrow) lines.push(content.eyebrow.toUpperCase());
  lines.push(content.title, "");
  for (const p of content.paragraphs) if (p.trim()) lines.push(p, "");
  for (const s of content.stats ?? []) lines.push(`${s.label}: ${s.value}`);
  if (content.stats?.length) lines.push("");
  for (const f of content.facts ?? []) lines.push(`${f.label}: ${f.value}`);
  if (content.facts?.length) lines.push("");
  if (content.button && url) lines.push(`${content.button.label}: ${url}`, "");
  if (content.footnote) lines.push(content.footnote);
  lines.push("Sent by UlixOps, the secure operations hub of Ulix Digital.");

  return { html, text: lines.join("\n") };
}
