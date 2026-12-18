import { describe, expect, it } from "vitest";
import { hasDotDotSegment } from "./path-safety";

describe("hasDotDotSegment", () => {
  it("catches real traversal", () => {
    expect(hasDotDotSegment("..")).toBe(true);
    expect(hasDotDotSegment("a/../b")).toBe(true);
    expect(hasDotDotSegment("a\\..\\b")).toBe(true);
    expect(hasDotDotSegment("/etc/../passwd")).toBe(true);
  });
  it("allows names that only contain two dots", () => {
    expect(hasDotDotSegment("Screenshot..png")).toBe(false);
    expect(hasDotDotSegment("js/jquery..min.js")).toBe(false);
    expect(hasDotDotSegment("...hidden")).toBe(false);
  });
});
