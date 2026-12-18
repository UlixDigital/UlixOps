// Jira tasks and email (A217): settings come from the vault, the secret never leaks.
import { describe, expect, it } from "vitest";
import {
  assignJiraTask,
  commentJiraTask,
  createJiraTask,
  jiraInfo,
  sendMail,
  readJiraComments,
  syncJiraTasks,
} from "./integrations";
import { MemoryVault } from "./vault";

const TOKEN = "ATATT3xFfGF0secrettoken1234567890";
const PASSWORD = "smtp-pass-1234";
const jira = {
  baseUrl: "https://ulix.atlassian.net",
  email: "ops@example.test",
  apiToken: TOKEN,
  projectKey: "OPS",
  issueType: "Task",
};
const smtp = {
  host: "smtp.example.test",
  port: 587,
  secure: false,
  username: "mailer",
  password: PASSWORD,
  from: "UlixOps <noreply@example.test>",
};

function vaultWith(entries: Record<string, unknown>) {
  const v = new MemoryVault();
  for (const [name, value] of Object.entries(entries))
    v.secrets.set(name, { value: JSON.stringify(value), at: new Date().toISOString() });
  return v;
}

describe("jira.create", () => {
  it("creates the task with basic auth and returns only its key", async () => {
    const calls: { url: string; auth: string | null; body: Record<string, unknown> }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({
        url: String(input),
        auth: new Headers(init?.headers).get("authorization"),
        body: JSON.parse(String(init?.body)),
      });
      return new Response(JSON.stringify({ key: "OPS-12", self: "x" }), { status: 201 });
    };
    const result = await createJiraTask(
      { summary: "Site  down", description: "line one\nline two" },
      { vault: vaultWith({ JIRA_CONFIG: jira }), fetchImpl },
    );
    expect(result).toEqual({ key: "OPS-12" });
    expect(calls[0]?.url).toBe("https://ulix.atlassian.net/rest/api/3/issue");
    expect(calls[0]?.auth).toBe(
      `Basic ${Buffer.from(`ops@example.test:${TOKEN}`).toString("base64")}`,
    );
    const fields = calls[0]?.body.fields as Record<string, unknown>;
    expect(fields.project).toEqual({ key: "OPS" });
    expect(fields.summary).toBe("Site down");
  });

  it("says the status only on failure, never the token or the response", async () => {
    const fetchImpl: typeof fetch = async () => new Response(`bad ${TOKEN}`, { status: 401 });
    await expect(
      createJiraTask(
        { summary: "x", description: "y" },
        { vault: vaultWith({ JIRA_CONFIG: jira }), fetchImpl },
      ),
    ).rejects.toThrow(/^Jira HTTP 401$/);
  });

  it("explains when it isn't set up or the saved value is damaged", async () => {
    await expect(
      createJiraTask({ summary: "x", description: "y" }, { vault: new MemoryVault() }),
    ).rejects.toThrow("Jira is not set up");
    await expect(
      createJiraTask(
        { summary: "x", description: "y" },
        { vault: vaultWith({ JIRA_CONFIG: { baseUrl: "http://evil.test" } }) },
      ),
    ).rejects.toThrow("damaged");
  });
});

describe("mail.send cc, bcc and html", () => {
  it("passes cc, bcc, the html body and an inline image through", async () => {
    const sent: Record<string, unknown>[] = [];
    await sendMail(
      {
        to: ["a@example.test"],
        cc: ["c@example.test", "d@example.test"],
        bcc: ["e@example.test"],
        subject: "Hello",
        text: "Body",
        html: "<p>Body</p>",
        attachments: [
          {
            filename: "ulixops.png",
            contentType: "image/png",
            cid: "ulixops-mark",
            contentBase64: "iVBORw==",
          },
        ],
      },
      {
        vault: vaultWith({ SMTP_CONFIG: smtp }),
        mailTransport: () =>
          ({
            sendMail: async (message: Record<string, unknown>) => {
              sent.push(message);
              return {};
            },
          }) as never,
      },
    );
    expect(sent[0]).toMatchObject({
      to: "a@example.test",
      cc: "c@example.test, d@example.test",
      bcc: "e@example.test",
      html: "<p>Body</p>",
    });
    expect(sent[0]?.attachments).toMatchObject([
      { cid: "ulixops-mark", contentDisposition: "inline" },
    ]);
  });
});

describe("mail.send", () => {
  it("sends with the saved sender and returns ok", async () => {
    const sent: Record<string, unknown>[] = [];
    const result = await sendMail(
      {
        to: ["a@example.test", "b@example.test"],
        subject: "Hello",
        text: "Body",
        attachments: [
          { filename: "report.pdf", contentType: "application/pdf", contentBase64: "JVBERg==" },
        ],
      },
      {
        vault: vaultWith({ SMTP_CONFIG: smtp }),
        mailTransport: () =>
          ({
            sendMail: async (message: Record<string, unknown>) => {
              sent.push(message);
              return {};
            },
          }) as never,
      },
    );
    expect(result).toEqual({ ok: true });
    expect(sent[0]).toMatchObject({
      from: "UlixOps <noreply@example.test>",
      to: "a@example.test, b@example.test",
      subject: "Hello",
    });
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
  });

  it("fails with a generic reason that never includes the password", async () => {
    const error = await sendMail(
      { to: ["a@example.test"], subject: "s", text: "t" },
      {
        vault: vaultWith({ SMTP_CONFIG: smtp }),
        mailTransport: () =>
          ({
            sendMail: async () => {
              throw new Error(`auth failed for ${PASSWORD}`);
            },
          }) as never,
      },
    ).catch((e: Error) => e);
    expect(String(error)).toContain("couldn't be reached");
    expect(String(error)).not.toContain(PASSWORD);
  });
});

/** A fake Jira: routes by method and path; records what was asked. */
function fakeJira(routes: Record<string, (body: unknown) => Response>) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: `${url.pathname}${url.search}`, body });
    const handler = routes[`${method} ${url.pathname}`];
    return handler ? handler(body) : new Response("nope", { status: 404 });
  };
  return { calls, fetchImpl };
}
const vault = () => vaultWith({ JIRA_CONFIG: jira });
const person = (over: Record<string, unknown> = {}) => ({
  accountId: "5b10a2844c20165700ede21g",
  displayName: "Wijaya",
  emailAddress: "wijaya@example.test",
  active: true,
  accountType: "atlassian",
  ...over,
});

describe("jira.create with an assignee (A231)", () => {
  it("looks the person up by email and assigns the new task", async () => {
    const { calls, fetchImpl } = fakeJira({
      "POST /rest/api/3/issue": () =>
        new Response(JSON.stringify({ key: "OPS-5" }), { status: 201 }),
      "GET /rest/api/3/user/search": () =>
        new Response(JSON.stringify([person()]), { status: 200 }),
      "PUT /rest/api/3/issue/OPS-5/assignee": () => new Response(null, { status: 204 }),
    });
    const result = await createJiraTask(
      { summary: "s", description: "d", assigneeEmail: "Wijaya@Example.test" },
      { vault: vault(), fetchImpl },
    );
    expect(result).toEqual({ key: "OPS-5", assignee: "assigned", assigneeName: "Wijaya" });
    expect(calls[1]?.path).toContain("query=Wijaya%40Example.test");
    expect(calls[2]?.body).toEqual({ accountId: "5b10a2844c20165700ede21g" });
  });

  it("keeps the key and says no_match when no Jira account has that email", async () => {
    const { fetchImpl } = fakeJira({
      "POST /rest/api/3/issue": () =>
        new Response(JSON.stringify({ key: "OPS-6" }), { status: 201 }),
      "GET /rest/api/3/user/search": () =>
        new Response(JSON.stringify([person({ emailAddress: "someone.else@example.test" })]), {
          status: 200,
        }),
    });
    const result = await createJiraTask(
      { summary: "s", description: "d", assigneeEmail: "wijaya@example.test" },
      { vault: vault(), fetchImpl },
    );
    expect(result).toEqual({ key: "OPS-6", assignee: "no_match", assigneeName: null });
  });

  it("keeps the key and says failed when Jira refuses the assignment", async () => {
    const { fetchImpl } = fakeJira({
      "POST /rest/api/3/issue": () =>
        new Response(JSON.stringify({ key: "OPS-7" }), { status: 201 }),
      "GET /rest/api/3/user/search": () =>
        new Response(JSON.stringify([person()]), { status: 200 }),
      "PUT /rest/api/3/issue/OPS-7/assignee": () => new Response("no", { status: 400 }),
    });
    const result = await createJiraTask(
      { summary: "s", description: "d", assigneeEmail: "wijaya@example.test" },
      { vault: vault(), fetchImpl },
    );
    expect(result).toMatchObject({ key: "OPS-7", assignee: "failed" });
  });
});

describe("jira.assign", () => {
  it("accepts one hit when Atlassian hides email addresses, but not several", async () => {
    const hidden = (list: unknown[]) =>
      fakeJira({
        "GET /rest/api/3/user/search": () => new Response(JSON.stringify(list), { status: 200 }),
        "PUT /rest/api/3/issue/OPS-1/assignee": () => new Response(null, { status: 204 }),
      });
    const one = hidden([person({ emailAddress: undefined })]);
    expect(
      await assignJiraTask(
        { key: "OPS-1", assigneeEmail: "wijaya@example.test" },
        { vault: vault(), fetchImpl: one.fetchImpl },
      ),
    ).toEqual({ outcome: "assigned", assigneeName: "Wijaya" });
    const two = hidden([
      person({ emailAddress: undefined }),
      person({ emailAddress: undefined, accountId: "other1" }),
    ]);
    expect(
      (
        await assignJiraTask(
          { key: "OPS-1", assigneeEmail: "wijaya@example.test" },
          { vault: vault(), fetchImpl: two.fetchImpl },
        )
      ).outcome,
    ).toBe("no_match");
  });
});

describe("jira.sync", () => {
  const issue = (key: string, category: string, assignee: string | null) => ({
    key,
    fields: {
      status: {
        name: category === "done" ? "Done" : "In Progress",
        statusCategory: { key: category },
      },
      assignee: assignee ? { displayName: assignee } : null,
      updated: "2026-12-15T10:20:30.000+0000",
    },
  });

  it("reads many tasks with one JQL search and marks missing ones", async () => {
    const { calls, fetchImpl } = fakeJira({
      "POST /rest/api/3/search/jql": () =>
        new Response(JSON.stringify({ issues: [issue("OPS-1", "done", "Wijaya")] }), {
          status: 200,
        }),
    });
    const result = await syncJiraTasks({ keys: ["OPS-1", "OPS-2"] }, { vault: vault(), fetchImpl });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toMatchObject({ jql: "key in (OPS-1,OPS-2)" });
    expect(result.issues[0]).toEqual({
      key: "OPS-1",
      found: true,
      status: "Done",
      statusCategory: "done",
      assignee: "Wijaya",
      updatedAt: "2026-12-15T10:20:30.000Z",
    });
    expect(result.issues[1]).toMatchObject({ key: "OPS-2", found: false });
  });

  it("falls back to one request per key when Jira rejects the search (deleted task)", async () => {
    const { fetchImpl } = fakeJira({
      "POST /rest/api/3/search/jql": () => new Response("bad", { status: 400 }),
      "GET /rest/api/3/issue/OPS-1": () =>
        new Response(JSON.stringify(issue("OPS-1", "new", null)), { status: 200 }),
    });
    const result = await syncJiraTasks({ keys: ["OPS-1", "OPS-9"] }, { vault: vault(), fetchImpl });
    expect(result.issues[0]).toMatchObject({
      key: "OPS-1",
      found: true,
      statusCategory: "new",
      assignee: null,
    });
    expect(result.issues[1]).toMatchObject({ key: "OPS-9", found: false });
  });

  it("fails with the status only when Jira is down", async () => {
    const { fetchImpl } = fakeJira({
      "POST /rest/api/3/search/jql": () => new Response(TOKEN, { status: 503 }),
    });
    await expect(syncJiraTasks({ keys: ["OPS-1"] }, { vault: vault(), fetchImpl })).rejects.toThrow(
      /^Jira HTTP 503$/,
    );
  });
});

describe("jira.comment and jira.info", () => {
  it("posts a comment as a document", async () => {
    const { calls, fetchImpl } = fakeJira({
      "POST /rest/api/3/issue/OPS-3/comment": () => new Response("{}", { status: 201 }),
    });
    expect(
      await commentJiraTask({ key: "OPS-3", text: "a\nb" }, { vault: vault(), fetchImpl }),
    ).toEqual({ ok: true });
    expect(JSON.stringify(calls[0]?.body)).toContain('"text":"b"');
  });

  it("gives the site address and project but never the email or token", async () => {
    const info = await jiraInfo({ vault: vault() });
    expect(info).toEqual({
      configured: true,
      baseUrl: "https://ulix.atlassian.net",
      projectKey: "OPS",
    });
    expect(JSON.stringify(info)).not.toContain(TOKEN);
    expect(await jiraInfo({ vault: new MemoryVault() })).toEqual({
      configured: false,
      baseUrl: null,
      projectKey: null,
    });
  });
});

describe("jira.comments (A226)", () => {
  it("turns Jira's rich-text comments into plain text, newest first", async () => {
    const { calls, fetchImpl } = fakeJira({
      "GET /rest/api/3/issue/OPS-1/comment": () =>
        new Response(
          JSON.stringify({
            comments: [
              {
                id: "10",
                created: "2026-12-16T09:00:00.000+0000",
                author: { displayName: "Wijaya" },
                jsdPublic: false,
                body: {
                  type: "doc",
                  version: 1,
                  content: [
                    {
                      type: "paragraph",
                      content: [
                        { type: "text", text: "Fixed the " },
                        { type: "mention", attrs: { text: "@Anupa" } },
                        { type: "text", text: " please check" },
                      ],
                    },
                    { type: "paragraph", content: [{ type: "text", text: "Second line" }] },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
    });
    const result = await readJiraComments({ key: "OPS-1" }, { vault: vault(), fetchImpl });
    expect(result.comments).toEqual([
      {
        id: "10",
        author: "Wijaya",
        createdAt: "2026-12-16T09:00:00.000+0000",
        text: "Fixed the @Anupa please check\nSecond line",
        visibility: "internal",
      },
    ]);
    expect(calls[0]?.method).toBe("GET");
  });
});
