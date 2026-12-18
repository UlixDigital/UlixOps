export type JiraAssignNotice = "assigned" | "no_match" | "failed" | "none";

/** What to tell the person after a ticket was created or assigned. */
export function jiraNotice(key: string, created: boolean, assign: JiraAssignNotice): string {
  const head = created ? `Jira task ${key} created` : `Jira task ${key}`;
  if (assign === "assigned") return `${head} and assigned to you.`;
  if (assign === "no_match")
    return `${head}, but unassigned: no Jira account has your UlixOps email address.`;
  if (assign === "failed") return `${head}, but Jira refused the assignment. Assign it in Jira.`;
  return `${head}.`;
}
