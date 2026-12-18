import { describe, expect, it } from "vitest";
import { activeSiteWhereForUser, canAccessSite, siteWhereForUser, type AccessUser } from "./access";

const staff = (role: AccessUser["role"], orgId = "org_a"): AccessUser => ({
  role,
  viewTag: null,
  orgId,
});

const client = (viewTag: string | null): AccessUser => ({
  role: "CLIENT_VIEWER",
  viewTag,
  orgId: "org_a",
});

describe("siteWhereForUser (A178)", () => {
  it("limits staff roles to their company only", () => {
    for (const role of ["SUPER_ADMIN", "ADMIN", "DEVELOPER", "VIEWER"] as const) {
      expect(siteWhereForUser(staff(role))).toEqual({ orgId: "org_a" });
      expect(activeSiteWhereForUser(staff(role))).toEqual({ archived: false, orgId: "org_a" });
    }
  });

  it("scopes Client Viewer to their tag", () => {
    expect(siteWhereForUser(client("acme"))).toEqual({ orgId: "org_a", tags: { has: "acme" } });
    expect(activeSiteWhereForUser(client("Acme Co"))).toEqual({
      archived: false,
      orgId: "org_a",
      tags: { has: "acme co" },
    });
  });

  it("uses an impossible id when viewTag is missing", () => {
    expect(siteWhereForUser(client(null))).toEqual({ orgId: "org_a", id: "__no_view_tag__" });
    expect(siteWhereForUser(client("  "))).toEqual({ orgId: "org_a", id: "__no_view_tag__" });
  });
});

describe("canAccessSite (A178)", () => {
  it("allows staff any site including archived", () => {
    expect(canAccessSite(staff("VIEWER"), { orgId: "org_a", tags: ["x"], archived: true })).toBe(
      true,
    );
  });

  it("matches tag case-insensitively and denies archived / other tags", () => {
    const user = client("Client A");
    expect(canAccessSite(user, { orgId: "org_a", tags: ["client a"], archived: false })).toBe(true);
    expect(
      canAccessSite(user, { orgId: "org_a", tags: ["CLIENT A", "other"], archived: false }),
    ).toBe(true);
    expect(canAccessSite(user, { orgId: "org_a", tags: ["other"], archived: false })).toBe(false);
    expect(canAccessSite(user, { orgId: "org_a", tags: ["client a"], archived: true })).toBe(false);
  });

  it("denies when viewTag is empty", () => {
    expect(canAccessSite(client(null), { orgId: "org_a", tags: ["x"], archived: false })).toBe(
      false,
    );
  });
});

describe("company scope (A199)", () => {
  it("scopes every role, Super Admin included, to the user's own company", () => {
    expect(siteWhereForUser(staff("SUPER_ADMIN"))).toMatchObject({ orgId: "org_a" });
    expect(siteWhereForUser(staff("ADMIN", "org_b"))).toMatchObject({ orgId: "org_b" });
    expect(siteWhereForUser(client("x"))).toMatchObject({ orgId: "org_a", tags: { has: "x" } });
  });

  it("never allows a site of another company", () => {
    const other = { orgId: "org_b", tags: ["x"], archived: false };
    expect(canAccessSite(staff("SUPER_ADMIN"), other)).toBe(false);
    expect(canAccessSite(staff("ADMIN"), other)).toBe(false);
    expect(canAccessSite(client("x"), other)).toBe(false);
  });
});
