-- Phase 5.1 (A199): company workspaces. Every existing row belongs to Ulix Digital,
-- the platform organization, so the live hub keeps working unchanged.

CREATE TYPE "OrgStatus" AS ENUM ('INCOMPLETE', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELED');
CREATE TYPE "OrgPlan" AS ENUM ('PLATFORM', 'SITE_1', 'SITE_10', 'SITE_25', 'CUSTOM');

CREATE TABLE "Organization" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "isPlatform" BOOLEAN NOT NULL DEFAULT false,
    "status" "OrgStatus" NOT NULL DEFAULT 'INCOMPLETE',
    "plan" "OrgPlan",
    "siteLimit" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Organization_slug_key" ON "Organization"("slug");
-- At most one platform organization.
CREATE UNIQUE INDEX "Organization_one_platform" ON "Organization"("isPlatform") WHERE "isPlatform";
-- Only the platform organization may be unlimited.
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_limit_check"
    CHECK ("isPlatform" OR ("siteLimit" IS NOT NULL AND "siteLimit" >= 0));

INSERT INTO "Organization" ("id", "name", "slug", "isPlatform", "status", "plan", "siteLimit")
VALUES ('org_ulix_digital', 'Ulix Digital', 'ulix-digital', true, 'ACTIVE', 'PLATFORM', NULL);

-- Add as nullable, backfill, then require.
ALTER TABLE "User" ADD COLUMN "orgId" TEXT;
ALTER TABLE "Site" ADD COLUMN "orgId" TEXT;
ALTER TABLE "Plugin" ADD COLUMN "orgId" TEXT;
ALTER TABLE "Deployment" ADD COLUMN "orgId" TEXT;
ALTER TABLE "ApprovalRequest" ADD COLUMN "orgId" TEXT;
ALTER TABLE "Alert" ADD COLUMN "orgId" TEXT;
-- AuditLog stays append-only: old rows are not rewritten, a null orgId means Ulix Digital.
ALTER TABLE "AuditLog" ADD COLUMN "orgId" TEXT;

UPDATE "User" SET "orgId" = 'org_ulix_digital';
UPDATE "Site" SET "orgId" = 'org_ulix_digital';
UPDATE "Plugin" SET "orgId" = 'org_ulix_digital';
UPDATE "Deployment" SET "orgId" = 'org_ulix_digital';
UPDATE "ApprovalRequest" SET "orgId" = 'org_ulix_digital';
UPDATE "Alert" SET "orgId" = 'org_ulix_digital';

ALTER TABLE "User" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "Site" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "Plugin" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "Deployment" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "ApprovalRequest" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "Alert" ALTER COLUMN "orgId" SET NOT NULL;

-- Uniqueness becomes per organization.
DROP INDEX "Plugin_slug_key";
DROP INDEX "Site_url_key";
CREATE UNIQUE INDEX "Plugin_orgId_slug_key" ON "Plugin"("orgId", "slug");
CREATE UNIQUE INDEX "Site_orgId_url_key" ON "Site"("orgId", "url");

CREATE INDEX "Alert_orgId_status_idx" ON "Alert"("orgId", "status");
CREATE INDEX "ApprovalRequest_orgId_status_createdAt_idx" ON "ApprovalRequest"("orgId", "status", "createdAt");
CREATE INDEX "AuditLog_orgId_createdAt_idx" ON "AuditLog"("orgId", "createdAt");
CREATE INDEX "Deployment_orgId_createdAt_idx" ON "Deployment"("orgId", "createdAt");
CREATE INDEX "Site_orgId_archived_idx" ON "Site"("orgId", "archived");
CREATE INDEX "User_orgId_idx" ON "User"("orgId");

ALTER TABLE "User" ADD CONSTRAINT "User_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Site" ADD CONSTRAINT "Site_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Plugin" ADD CONSTRAINT "Plugin_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
