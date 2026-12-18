/**
 * True when a path has a `..` segment, i.e. could climb out of its folder. A name that merely
 * contains two dots (`Screenshot..png`, `jquery..min.js`) is harmless: refusing it made whole
 * folders unlistable and plugin snapshots fail (A225).
 */
export function hasDotDotSegment(path: string): boolean {
  return path.split(/[\\/]/).some((segment) => segment === "..");
}
