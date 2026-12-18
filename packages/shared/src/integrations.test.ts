import { describe, expect, it } from "vitest";
import {
  apiKeyValueFor,
  JIRA_CONFIG_REF,
  JiraConfig,
  SMTP_CONFIG_REF,
  SmtpConfig,
  WPENGINE_CONFIG_REF,
} from "./index";

const jira = {
  baseUrl: "https://Ulix.atlassian.net/",
  email: "ops@example.test",
  apiToken: "ATATT3xFfGF0secrettoken1234567890=ABCD",
  projectKey: "OPS",
};
const smtp = {
  host: "smtp.example.test",
  port: "587",
  secure: false,
  username: "mailer",
  password: "p@ss/word-1",
  from: "UlixOps <noreply@example.test>",
};

describe("Jira settings", () => {
  it("normalises the site address and defaults the task type", () => {
    const parsed = JiraConfig.parse(jira);
    expect(parsed.baseUrl).toBe("https://ulix.atlassian.net");
    expect(parsed.issueType).toBe("Task");
  });
  it("only accepts Jira Cloud over https, so the token can't be sent anywhere else", () => {
    for (const baseUrl of [
      "http://ulix.atlassian.net",
      "https://evil.example.test",
      "https://ulix.atlassian.net.evil.test",
      "https://ulix.atlassian.net/path",
    ])
      expect(JiraConfig.safeParse({ ...jira, baseUrl }).success).toBe(false);
    expect(JiraConfig.safeParse({ ...jira, projectKey: "ops" }).success).toBe(false);
  });
});

describe("mail settings", () => {
  it("accepts a normal server and a named sender", () => {
    expect(SmtpConfig.parse(smtp).port).toBe(587);
  });
  it("refuses line breaks in the sender and bare or odd host names", () => {
    expect(
      SmtpConfig.safeParse({ ...smtp, from: "a@example.test\nBcc: x@example.test" }).success,
    ).toBe(false);
    for (const host of ["localhost", "postgres", "10.0.0.5", "bad host.test"])
      expect(SmtpConfig.safeParse({ ...smtp, host }).success).toBe(false);
  });
});

describe("what the vault is allowed to hold", () => {
  it("checks the saved JSON against the right shape for each name", () => {
    expect(
      apiKeyValueFor(JIRA_CONFIG_REF).safeParse(JSON.stringify(JiraConfig.parse(jira))).success,
    ).toBe(true);
    expect(apiKeyValueFor(JIRA_CONFIG_REF).safeParse("not json").success).toBe(false);
    expect(apiKeyValueFor(SMTP_CONFIG_REF).safeParse(JSON.stringify(jira)).success).toBe(false);
    expect(
      apiKeyValueFor(WPENGINE_CONFIG_REF).safeParse(
        JSON.stringify({ apiUser: "ulix", apiPassword: "longenough1" }),
      ).success,
    ).toBe(true);
    // Ordinary keys still use the plain token rule.
    expect(apiKeyValueFor("WORDFENCE_API_KEY").safeParse("short").success).toBe(false);
  });
});
