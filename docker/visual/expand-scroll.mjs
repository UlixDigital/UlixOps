/* global window, document, getComputedStyle */
// Some sites scroll inside a wrapper (smooth-scroll libraries, `html,body{height:100%;overflow:
// hidden}` plus a scrolling <div>) so the document itself is only one screen tall and a "full
// page" screenshot captures just that screen. This runs in the page: it finds the big scrolling
// wrapper and lets it and its ancestors grow to their content height, so the document becomes as
// tall as the page really is. Returns what it did (for the check's notes), or null.
export const EXPAND_SCROLL = () => {
  const vh = window.innerHeight;
  const vw = window.innerWidth;
  const root = document.documentElement;
  const body = document.body;
  if (!body) return null;
  // The document already scrolls: nothing to do.
  if (root.scrollHeight > vh + 40 && getComputedStyle(root).overflowY !== "hidden") return null;

  let best = null;
  for (const el of body.querySelectorAll("*")) {
    const cs = getComputedStyle(el);
    if (!/(auto|scroll|overlay)/.test(cs.overflowY)) continue;
    if (el.clientHeight < vh * 0.6 || el.clientWidth < vw * 0.6) continue;
    if (el.scrollHeight <= el.clientHeight + 100) continue;
    if (!best || el.scrollHeight > best.scrollHeight) best = el;
  }
  if (!best) return null;

  const open = (el) => {
    el.style.setProperty("height", "auto", "important");
    el.style.setProperty("min-height", "0", "important");
    el.style.setProperty("max-height", "none", "important");
    el.style.setProperty("overflow", "visible", "important");
    const pos = getComputedStyle(el).position;
    if (pos === "fixed" || pos === "absolute" || pos === "sticky") {
      el.style.setProperty("position", "relative", "important");
      el.style.setProperty("inset", "auto", "important");
    }
  };
  for (let el = best; el && el !== root; el = el.parentElement) open(el);
  open(root);
  return { height: Math.max(root.scrollHeight, body.scrollHeight), from: best.tagName };
};
