-- A Jira task is opened once per alert that needs action (replaces Slack, A216).
ALTER TABLE "Alert" ADD COLUMN "jiraKey" TEXT;
