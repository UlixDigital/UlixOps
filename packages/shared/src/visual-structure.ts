// Structural fingerprint of a page (A233). After a page has fully settled the sidecar records
// its landmarks (header, nav, main, footer…), headings, section text (hashed), size, sideways
// overflow and the largest empty gap. Two fingerprints are compared with tolerances to decide
// whether a page is Broken or Changed; screenshots only back that up. Pure functions, no I/O.
import { z } from "zod";

const Short = (max: number) => z.string().max(max);

export const FINGERPRINT_VERSION = 1;

export const VisualRect = z.object({
  x: z.number().int(),
  y: z.number().int(),
  w: z.number().int().nonnegative(),
  h: z.number().int().nonnegative(),
});
export type VisualRect = z.infer<typeof VisualRect>;

export const VISUAL_LANDMARK_KINDS = ["header", "nav", "main", "footer", "aside", "form"] as const;

export const VisualLandmark = z.object({
  kind: z.enum(VISUAL_LANDMARK_KINDS),
  /** aria-label, id or first class: how a person would call it. */
  label: Short(60),
  rect: VisualRect,
  /** Hash of the normalised visible text (digits ignored), and its length. */
  text: Short(12),
  chars: z.number().int().nonnegative(),
});
export type VisualLandmark = z.infer<typeof VisualLandmark>;

export const VisualHeading = z.object({
  level: z.number().int().min(1).max(3),
  text: Short(90),
  y: z.number().int(),
});
export type VisualHeading = z.infer<typeof VisualHeading>;

export const VisualSection = z.object({
  /** Short description, e.g. `section#services` or `div.hero`. */
  label: Short(60),
  rect: VisualRect,
  text: Short(12),
  chars: z.number().int().nonnegative(),
});
export type VisualSection = z.infer<typeof VisualSection>;

export const VisualResource = z.object({
  /** host + path, no query string. */
  url: Short(140),
  type: z.enum(["stylesheet", "script", "image", "font"]),
  ok: z.boolean(),
});
export type VisualResource = z.infer<typeof VisualResource>;

export const VisualFingerprint = z.object({
  v: z.literal(FINGERPRINT_VERSION),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  overflowPx: z.number().int().nonnegative(),
  /** Visible text length (digits ignored); how much of the page is words. */
  chars: z.number().int().nonnegative(),
  images: z.number().int().nonnegative(),
  /** Tallest stretch of the page with no text, picture or background image. */
  blankGapPx: z.number().int().nonnegative(),
  landmarks: z.array(VisualLandmark).max(30),
  headings: z.array(VisualHeading).max(40),
  sections: z.array(VisualSection).max(40),
  buttons: z.array(Short(50)).max(25),
  resources: z.array(VisualResource).max(120),
});
export type VisualFingerprint = z.infer<typeof VisualFingerprint>;

export const VISUAL_STRUCTURE_KINDS = [
  "structure_missing",
  "structure_added",
  "structure_moved",
  "structure_resized",
  "text_changed",
  "height_changed",
  "resource_failed",
  "blank_area",
] as const;
export type VisualStructureKind = (typeof VISUAL_STRUCTURE_KINDS)[number];

export interface StructureProblem {
  kind: VisualStructureKind;
  /** broken = page is broken; change = structure differs from the baseline (review). */
  severity: "broken" | "change";
  message: string;
}

/** Tolerances (pixels or fractions). Anything smaller is ignored as rendering noise. */
export const STRUCTURE_TOLERANCE = {
  /** A landmark or section moved or resized by more than this many pixels… */
  movePx: 24,
  /** …and more than this fraction of its own size (or of the page height for moves). */
  sizeFraction: 0.08,
  /** Page height change that counts as a change. */
  heightPx: 120,
  heightFraction: 0.08,
  /** Page got this much shorter: broken. */
  heightShrinkBroken: 0.4,
  /** Visible text dropped by this much: broken. */
  textDropBroken: 0.6,
  /** A new empty gap at least this tall (and the old gap was smaller than half of it). */
  blankGapPx: 600,
  /** Report at most this many messages per device. */
  maxMessages: 6,
} as const;

const KIND_WORD: Record<(typeof VISUAL_LANDMARK_KINDS)[number], string> = {
  header: "header",
  nav: "menu",
  main: "main content",
  footer: "footer",
  aside: "sidebar",
  form: "form",
};

function name(l: { kind: keyof typeof KIND_WORD; label: string }, index: number, count: number) {
  const base = KIND_WORD[l.kind];
  const suffix = count > 1 ? ` ${index + 1}` : "";
  return l.label ? `${base}${suffix} (${l.label})` : `${base}${suffix}`;
}

function keyOf(kind: string, nth: number): string {
  return `${kind}#${nth}`;
}

function nth<T extends { kind: string }>(
  items: T[],
): Map<string, { item: T; index: number; count: number }> {
  const counts = new Map<string, number>();
  for (const i of items) counts.set(i.kind, (counts.get(i.kind) ?? 0) + 1);
  const seen = new Map<string, number>();
  const out = new Map<string, { item: T; index: number; count: number }>();
  for (const item of items) {
    const n = seen.get(item.kind) ?? 0;
    seen.set(item.kind, n + 1);
    out.set(keyOf(item.kind, n), { item, index: n, count: counts.get(item.kind) ?? 1 });
  }
  return out;
}

const px = (n: number) => `${Math.abs(Math.round(n))}px`;

/** Match sections by label first, then by position among sections with the same label. */
function sectionKey(label: string, same: number): string {
  return `${label}#${same}`;
}

function keyedSections(sections: VisualSection[]): Map<string, VisualSection> {
  const seen = new Map<string, number>();
  const out = new Map<string, VisualSection>();
  for (const s of sections) {
    const n = seen.get(s.label) ?? 0;
    seen.set(s.label, n + 1);
    out.set(sectionKey(s.label, n), s);
  }
  return out;
}

const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").replace(/\d+/g, "#").trim();

function pct(from: number, to: number): string {
  if (from <= 0) return "";
  return `${Math.round((Math.abs(to - from) / from) * 100)}%`;
}

/**
 * Compare a page's current fingerprint with its baseline. Returns plain-language problems:
 * `broken` for things that stop a page working, `change` for structure that differs (review).
 */
export function compareFingerprints(
  base: VisualFingerprint,
  cur: VisualFingerprint,
  tol = STRUCTURE_TOLERANCE,
): StructureProblem[] {
  const out: StructureProblem[] = [];
  const add = (kind: VisualStructureKind, severity: "broken" | "change", message: string) =>
    out.push({ kind, severity, message });

  // --- Landmarks: gone (broken), new (change), moved or resized (change) ---------------------
  const bl = nth(base.landmarks);
  const cl = nth(cur.landmarks);
  const moves: { label: string; dy: number }[] = [];
  for (const [key, b] of bl) {
    const c = cl.get(key);
    const label = name(b.item, b.index, b.count);
    if (!c) {
      const critical = ["header", "nav", "main", "footer"].includes(b.item.kind);
      add(
        "structure_missing",
        critical ? "broken" : "change",
        `The ${label} disappeared (it was ${px(b.item.rect.h)} tall at ${px(b.item.rect.y)} from the top).`,
      );
      continue;
    }
    const dy = c.item.rect.y - b.item.rect.y;
    const dh = c.item.rect.h - b.item.rect.h;
    const dw = c.item.rect.w - b.item.rect.w;
    const sizeTol = (n: number) => Math.max(tol.movePx, n * tol.sizeFraction);
    if (Math.abs(dh) > sizeTol(b.item.rect.h) || Math.abs(dw) > sizeTol(b.item.rect.w)) {
      const parts: string[] = [];
      if (Math.abs(dh) > sizeTol(b.item.rect.h))
        parts.push(
          `${dh > 0 ? "taller" : "shorter"} by ${px(dh)} (${b.item.rect.h}px → ${c.item.rect.h}px)`,
        );
      if (Math.abs(dw) > sizeTol(b.item.rect.w))
        parts.push(`${dw > 0 ? "wider" : "narrower"} by ${px(dw)}`);
      add("structure_resized", "change", `The ${label} is ${parts.join(" and ")}.`);
    }
    if (Math.abs(dy) > Math.max(tol.movePx, base.height * 0.02)) moves.push({ label, dy });
    if (b.item.text !== c.item.text && b.item.chars > 0) {
      const dropped = b.item.chars > 0 ? (b.item.chars - c.item.chars) / b.item.chars : 0;
      add(
        "text_changed",
        "change",
        c.item.chars === 0
          ? `The ${label} has no text any more.`
          : `The text in the ${label} changed${Math.abs(dropped) > 0.1 ? ` (${dropped > 0 ? "−" : "+"}${pct(b.item.chars, c.item.chars)} words/characters)` : ""}.`,
      );
    }
  }
  for (const [key, c] of cl) {
    if (!bl.has(key))
      add("structure_added", "change", `A new ${name(c.item, c.index, c.count)} appeared.`);
  }
  // Several blocks moving by the same amount is one cause (something appeared above them).
  if (moves.length >= 3) {
    const first = moves[0];
    if (first && moves.every((m) => Math.abs(m.dy - first.dy) <= 12)) {
      add(
        "structure_moved",
        "change",
        `Everything below a point moved ${first.dy > 0 ? "down" : "up"} by ${px(first.dy)}: something ${first.dy > 0 ? "was added above" : "was removed above"} (${moves
          .map((m) => m.label)
          .slice(0, 3)
          .join(", ")}…).`,
      );
      moves.length = 0;
    }
  }
  for (const m of moves)
    add(
      "structure_moved",
      "change",
      `The ${m.label} moved ${m.dy > 0 ? "down" : "up"} by ${px(m.dy)}.`,
    );

  // --- Headings: gone or new (matched by text, digits ignored) -------------------------------
  const bh = new Map(base.headings.map((h) => [norm(h.text), h]));
  const ch = new Map(cur.headings.map((h) => [norm(h.text), h]));
  const goneH = [...bh].filter(([k]) => !ch.has(k)).map(([, h]) => h);
  const newH = [...ch].filter(([k]) => !bh.has(k)).map(([, h]) => h);
  if (goneH.length > 0)
    add(
      "structure_missing",
      "change",
      `${goneH.length === 1 ? "A heading" : `${goneH.length} headings`} disappeared: ${goneH
        .slice(0, 3)
        .map((h) => `“${h.text.slice(0, 50)}”`)
        .join(", ")}.`,
    );
  if (newH.length > 0)
    add(
      "structure_added",
      "change",
      `${newH.length === 1 ? "A new heading" : `${newH.length} new headings`} appeared: ${newH
        .slice(0, 3)
        .map((h) => `“${h.text.slice(0, 50)}”`)
        .join(", ")}.`,
    );

  // --- Sections of the main content ---------------------------------------------------------
  const bs = keyedSections(base.sections);
  const cs = keyedSections(cur.sections);
  const lostS = [...bs].filter(([k]) => !cs.has(k));
  const newS = [...cs].filter(([k]) => !bs.has(k));
  if (lostS.length > 0)
    add(
      "structure_missing",
      "change",
      `${lostS.length === 1 ? "A section" : `${lostS.length} sections`} disappeared: ${lostS
        .slice(0, 3)
        .map(([, s]) => s.label)
        .join(", ")}.`,
    );
  if (newS.length > 0)
    add(
      "structure_added",
      "change",
      `${newS.length === 1 ? "A new section" : `${newS.length} new sections`} appeared: ${newS
        .slice(0, 3)
        .map(([, s]) => s.label)
        .join(", ")}.`,
    );
  const textChanged: string[] = [];
  const resized: string[] = [];
  for (const [k, b] of bs) {
    const c = cs.get(k);
    if (!c) continue;
    if (b.text !== c.text && b.chars > 0) textChanged.push(b.label);
    const dh = c.rect.h - b.rect.h;
    if (Math.abs(dh) > Math.max(tol.movePx, b.rect.h * tol.sizeFraction))
      resized.push(`${b.label} ${dh > 0 ? "grew" : "shrank"} by ${px(dh)}`);
  }
  if (textChanged.length > 0)
    add(
      "text_changed",
      "change",
      `The text changed in ${textChanged.length === 1 ? "1 section" : `${textChanged.length} sections`}: ${textChanged.slice(0, 3).join(", ")}.`,
    );
  if (resized.length > 0)
    add(
      "structure_resized",
      "change",
      `${resized.slice(0, 3).join("; ")}${resized.length > 3 ? "…" : ""}.`,
    );

  // --- Whole page ----------------------------------------------------------------------------
  const dH = cur.height - base.height;
  if (base.height > 0 && -dH / base.height > tol.heightShrinkBroken) {
    add(
      "height_changed",
      "broken",
      `The page is much shorter: ${base.height}px → ${cur.height}px (${pct(base.height, cur.height)} less). Content is probably missing.`,
    );
  } else if (Math.abs(dH) > Math.max(tol.heightPx, base.height * tol.heightFraction)) {
    add(
      "height_changed",
      "change",
      `The page is ${dH > 0 ? "taller" : "shorter"} by ${px(dH)} (${base.height}px → ${cur.height}px, ${pct(base.height, cur.height)}).`,
    );
  }
  if (base.chars > 200 && (base.chars - cur.chars) / base.chars > tol.textDropBroken) {
    add(
      "text_changed",
      "broken",
      `Most of the text is gone (${pct(base.chars, cur.chars)} less than before).`,
    );
  }
  if (cur.blankGapPx >= tol.blankGapPx && base.blankGapPx < cur.blankGapPx / 2) {
    add(
      "blank_area",
      "broken",
      `A large empty area appeared (${cur.blankGapPx}px with no text or pictures; it was ${base.blankGapPx}px before).`,
    );
  }

  // --- Resources that loaded before and fail now ---------------------------------------------
  const goodBefore = new Set(base.resources.filter((r) => r.ok).map((r) => `${r.type}:${r.url}`));
  const nowFailing = cur.resources.filter((r) => !r.ok && goodBefore.has(`${r.type}:${r.url}`));
  if (nowFailing.length > 0) {
    const names = nowFailing.slice(0, 3).map((r) => r.url.split("/").pop() || r.url);
    const critical = nowFailing.some((r) => r.type === "stylesheet" || r.type === "script");
    add(
      "resource_failed",
      critical ? "broken" : "change",
      `${nowFailing.length === 1 ? "A file that loaded before" : `${nowFailing.length} files that loaded before`} now fail${nowFailing.length === 1 ? "s" : ""} (${names.join(", ")}).`,
    );
  }

  // Broken first, then in the order found; keep the list short enough to read.
  out.sort((a, b) => Number(b.severity === "broken") - Number(a.severity === "broken"));
  if (out.length > tol.maxMessages) {
    const hidden = out.length - tol.maxMessages;
    out.length = tol.maxMessages;
    out.push({
      kind: "structure_added",
      severity: "change",
      message: `…and ${hidden} more difference${hidden === 1 ? "" : "s"}.`,
    });
  }
  return out;
}

/** File name of a fingerprint in a check or baseline folder (next to the PNG of the same name). */
export function visualFingerprintFileName(
  slug: string,
  kind: "before" | "after",
  device: "desktop" | "mobile",
): string {
  return `${slug}-${kind}${device === "mobile" ? "-mobile" : ""}.json`;
}

export function visualBaselineFingerprintFileName(
  slug: string,
  device: "desktop" | "mobile",
): string {
  return `${slug}.${device}.json`;
}
