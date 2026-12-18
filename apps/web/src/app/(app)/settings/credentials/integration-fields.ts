// The boxes on the Jira, Email and WP Engine cards (A217). Plain data so the card (a server
// component) and the save action can share it.
export interface IntegrationField {
  name: string;
  label: string;
  type?: "text" | "password" | "email" | "number" | "checkbox";
  placeholder?: string;
  help?: string;
  required?: boolean;
  defaultValue?: string;
  /** Held back from the page after saving; the vault never gives it back. */
  secret?: boolean;
}

export const INTEGRATION_FIELDS: Record<string, IntegrationField[]> = {
  JIRA_CONFIG: [
    {
      name: "baseUrl",
      label: "Jira site address",
      placeholder: "https://yourcompany.atlassian.net",
      required: true,
    },
    { name: "email", label: "Atlassian account email", type: "email", required: true },
    {
      name: "apiToken",
      label: "API token",
      type: "password",
      secret: true,
      required: true,
      help: "Atlassian account → Security → API tokens → Create API token.",
    },
    {
      name: "projectKey",
      label: "Project key",
      placeholder: "OPS",
      required: true,
      help: "The short capital-letter code in front of your task numbers, e.g. OPS-123.",
    },
    {
      name: "issueType",
      label: "Task type",
      defaultValue: "Task",
      help: "Must exist in that project. Usually Task.",
    },
  ],
  SMTP_CONFIG: [
    { name: "host", label: "Mail server", placeholder: "smtp.example.com", required: true },
    { name: "port", label: "Port", type: "number", defaultValue: "587", required: true },
    {
      name: "secure",
      label: "Use TLS from the start (usually port 465)",
      type: "checkbox",
      help: "Leave off for port 587: the connection is upgraded with STARTTLS, which is required.",
    },
    { name: "username", label: "Username", help: "Often your email address. Blank if none." },
    { name: "password", label: "Password", type: "password", secret: true },
    {
      name: "from",
      label: "Send emails from",
      placeholder: "UlixOps <noreply@yourcompany.com>",
      required: true,
    },
  ],
  WPENGINE_API_CONFIG: [
    {
      name: "apiUser",
      label: "API user",
      required: true,
      help: "WP Engine User Portal → API Access → Generate credentials.",
    },
    { name: "apiPassword", label: "API password", type: "password", secret: true, required: true },
  ],
};
