"use client";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

const COUNT_MS = 500;
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

/** Tweens the displayed number from its old value to the new one (rAF, ease-out-cubic, 500 ms). */
function useAnimatedNumber(target: number): number {
  const [shown, setShown] = useState(target);
  const current = useRef(target);
  const frame = useRef(0);

  useEffect(() => {
    cancelAnimationFrame(frame.current);
    const from = current.current;
    if (from === target) return;
    const started = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - started) / COUNT_MS);
      current.current = Math.round(from + (target - from) * easeOutCubic(t));
      setShown(current.current);
      if (t < 1) frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, [target]);

  return shown;
}

/**
 * Branded progress bar for the loading overlay (A244): glowing blue fill with a sliding wave,
 * a shine sweep and a leading-edge dot. Styles and colour variables: `.brand-progress` in globals.css.
 */
export function BrandProgress({
  done,
  total,
  label = "Loading sites",
  className,
}: {
  done: number;
  total: number;
  label?: string;
  className?: string;
}) {
  const pct = total > 0 ? Math.min(100, Math.max(0, (done / total) * 100)) : 0;
  const finished = total > 0 && done >= total;
  const shownDone = useAnimatedNumber(done);
  return (
    <div
      role="progressbar"
      aria-label="Loading"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      data-done={finished || undefined}
      className={cn("brand-progress", className)}
    >
      <div className="brand-progress__bar">
        <div className="brand-progress__track">
          <div className="brand-progress__fill" style={{ width: `${pct}%` }} />
        </div>
        <span aria-hidden className="brand-progress__dot" style={{ left: `${pct}%` }} />
      </div>
      <div className="brand-progress__row">
        <span className="brand-progress__label">{label}</span>
        <span className="brand-progress__count">
          <span className="brand-progress__done">{shownDone}</span> of {total}
        </span>
      </div>
    </div>
  );
}

// Liquid fill, in the 448 x 192 px coordinate space of the logo image. The logo spans y 36..156
// (the rest is glow margin), so the liquid level is mapped onto that band: 50 % done puts the
// surface halfway up the logo itself. WAVE is the height of the wavy surface strip.
const IMG_H = 192;
const LOGO_TOP = 36;
const LOGO_BOTTOM = 156;
const WAVE = 10;

/**
 * The UlixOps logo filling up like a liquid by the real progress (A245): a dim copy underneath, the
 * full-colour logo showing through a rising, wavy surface. Same percentage and easing as the bar.
 * Styles: `.brand-logo-fill` in globals.css (the wave is a mask that drifts sideways).
 * Without `total` there is no real percentage, so it fills, holds, fades and repeats (the
 * "Liquid Fill Loader" used for every plain wait, A250).
 */
export function BrandLogoFill({
  done = 0,
  total,
  className,
}: {
  done?: number;
  /** Known total: the level follows done / total. Omit it for the endless fill-and-repeat loop. */
  total?: number;
  className?: string;
}) {
  const loop = total === undefined;
  const known = total ?? 0;
  const pct = known > 0 ? Math.min(100, Math.max(0, (done / known) * 100)) : 0;
  const finished = known > 0 && done >= known;
  // `t` = how far (image px) the liquid window is pushed down; the image inside is moved back up
  // by the same amount, so only the surface moves.
  const surface = LOGO_BOTTOM - (pct / 100) * (LOGO_BOTTOM - LOGO_TOP);
  const t = finished ? -(WAVE - 3) : pct === 0 ? IMG_H + WAVE : surface + WAVE / 2;
  return (
    <div aria-hidden className={cn("brand-logo-fill", loop && "brand-logo-fill--loop", className)}>
      <div className="brand-logo-fill__stage" style={{ "--t": t } as CSSProperties}>
        {/* eslint-disable @next/next/no-img-element */}
        <img src="/brand/ulixops-logo-full.png" alt="" width={448} height={192} />
        <div className="brand-logo-fill__liquid">
          <div className="brand-logo-fill__inner">
            <img src="/brand/ulixops-logo-full.png" alt="" width={448} height={192} />
          </div>
        </div>
        {/* eslint-enable @next/next/no-img-element */}
      </div>
    </div>
  );
}
