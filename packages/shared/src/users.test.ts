import { describe, expect, it } from "vitest";
import { InviteUserRequest, sniffAvatarType, UpdateUserRequest } from "./users";

describe("InviteUserRequest (A178)", () => {
  it("requires viewTag for CLIENT_VIEWER", () => {
    expect(
      InviteUserRequest.safeParse({ email: "c@example.test", role: "CLIENT_VIEWER" }).success,
    ).toBe(false);
    expect(
      InviteUserRequest.safeParse({
        email: "c@example.test",
        role: "CLIENT_VIEWER",
        viewTag: "acme",
      }).success,
    ).toBe(true);
  });

  it("forbids viewTag on other roles", () => {
    expect(
      InviteUserRequest.safeParse({
        email: "v@example.test",
        role: "VIEWER",
        viewTag: "acme",
      }).success,
    ).toBe(false);
    expect(InviteUserRequest.safeParse({ email: "v@example.test", role: "VIEWER" }).success).toBe(
      true,
    );
  });

  it("normalizes the tag", () => {
    const parsed = InviteUserRequest.parse({
      email: "c@example.test",
      role: "CLIENT_VIEWER",
      viewTag: "  Acme Co ",
    });
    expect(parsed.viewTag).toBe("acme co");
  });
});

describe("UpdateUserRequest (A178)", () => {
  it("requires viewTag when promoting to CLIENT_VIEWER", () => {
    expect(UpdateUserRequest.safeParse({ role: "CLIENT_VIEWER" }).success).toBe(false);
    expect(UpdateUserRequest.safeParse({ role: "CLIENT_VIEWER", viewTag: null }).success).toBe(
      false,
    );
    expect(UpdateUserRequest.safeParse({ role: "CLIENT_VIEWER", viewTag: "acme" }).success).toBe(
      true,
    );
  });

  it("forbids viewTag when setting a non-client role", () => {
    expect(UpdateUserRequest.safeParse({ role: "VIEWER", viewTag: "acme" }).success).toBe(false);
    expect(UpdateUserRequest.safeParse({ role: "VIEWER", viewTag: null }).success).toBe(true);
  });
});

describe("sniffAvatarType", () => {
  it("recognises PNG, JPEG and WebP by their first bytes", () => {
    expect(
      sniffAvatarType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])),
    ).toBe("image/png");
    expect(sniffAvatarType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0]))).toBe("image/jpeg");
    const webp = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");
    expect(sniffAvatarType(webp)).toBe("image/webp");
  });
  it("refuses SVG, HTML, GIF and empty input", () => {
    for (const text of [
      "<svg xmlns='http://www.w3.org/2000/svg'/>",
      "<html><script>",
      "GIF89a.....",
    ])
      expect(sniffAvatarType(new TextEncoder().encode(text))).toBeNull();
    expect(sniffAvatarType(new Uint8Array())).toBeNull();
  });
});
