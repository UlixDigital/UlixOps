import { describe, expect, it } from "vitest";
import { redact } from "./redact";

describe("redact (A230)", () => {
  it("removes credentials by their shape, with no known secret needed", () => {
    const cases: [string, string][] = [
      ["connect mysql://wpuser:s3cr3tPass@db.internal:3306/wp failed", "s3cr3tPass"],
      ["curl -H 'Authorization: Bearer abcdef1234567890XYZ' failed", "abcdef1234567890XYZ"],
      ["define('DB_PASSWORD', 'hunter2hunter2');", "hunter2hunter2"],
      ['{"api_key": "k_9f8e7d6c5b4a"}', "k_9f8e7d6c5b4a"],
      ["password=SuperSecret99 host=x", "SuperSecret99"],
      ["key sk_live_51Habcdefghijk1234", "sk_live_51Habcdefghijk1234"],
      ["token ya29.a0AfH6SMBx1234567890abcdefghij", "ya29.a0AfH6SMBx1234567890abcdefghij"],
      ["id GOCSPX-abcdefghij1234567", "GOCSPX-abcdefghij1234567"],
      [
        "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fw",
        "eyJhbGciOiJIUzI1NiJ9",
      ],
      ["aws AKIAIOSFODNN7EXAMPLE", "AKIAIOSFODNN7EXAMPLE"],
    ];
    for (const [text, secret] of cases) expect(redact(text), text).not.toContain(secret);
  });

  it("keeps ordinary text readable", () => {
    const text = "Error: Plugin 'ulix-forms' could not be activated (exit 1) at /sites/shop";
    expect(redact(text)).toBe(text);
  });

  it("still removes known secrets and private keys", () => {
    expect(redact("x mykey123456 y", ["mykey123456"])).toBe("x [redacted] y");
    expect(
      redact("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----"),
    ).toBe("[redacted private key]");
  });
});
