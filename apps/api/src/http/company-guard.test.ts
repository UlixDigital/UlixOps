import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { companyStatusGuard } from "./company-guard";

let readOnly = false;
vi.mock("./guard", () => ({ sessionOf: () => ({ org: { readOnly } }) }));

function run(method: string, originalUrl: string, ro: boolean) {
  readOnly = ro;
  const req = { method, originalUrl } as unknown as Request;
  const status = vi.fn().mockReturnThis();
  const json = vi.fn();
  const res = { status, json } as unknown as Response;
  const next = vi.fn();
  companyStatusGuard(req, res, next);
  return { allowed: next.mock.calls.length === 1, status };
}

describe("companyStatusGuard (A225)", () => {
  it("lets a read-only company read, and save its own profile", () => {
    expect(run("GET", "/sites", true).allowed).toBe(true);
    expect(run("PATCH", "/account", true).allowed).toBe(true);
    expect(run("PUT", "/account/avatar", true).allowed).toBe(true);
    expect(run("POST", "/billing/checkout", true).allowed).toBe(true);
  });
  it("blocks writes elsewhere, even with a query string", () => {
    const r = run("POST", "/sites?x=/account/", true);
    expect(r.allowed).toBe(false);
    expect(r.status).toHaveBeenCalledWith(403);
    expect(run("DELETE", "/users/abc", true).allowed).toBe(false);
  });
  it("never limits an active company", () => {
    expect(run("POST", "/sites", false).allowed).toBe(true);
  });
});
