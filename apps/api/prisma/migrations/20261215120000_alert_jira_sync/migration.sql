-- Jira task state read back from Jira (A231).
ALTER TABLE "Alert" ADD COLUMN "jiraStatus" TEXT,
ADD COLUMN "jiraStatusCategory" TEXT,
ADD COLUMN "jiraAssignee" TEXT,
ADD COLUMN "jiraUpdatedAt" TIMESTAMP(3),
ADD COLUMN "jiraSyncedAt" TIMESTAMP(3),
ADD COLUMN "jiraAssignNote" TEXT;
