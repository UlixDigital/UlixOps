-- Phase 5.1 (A199): each environment carries its site's company, enforced by a composite
-- foreign key, so runner jobs are scoped to the right company's vault from the row alone.
ALTER TABLE "SiteEnvironment" ADD COLUMN "orgId" TEXT;
UPDATE "SiteEnvironment" e SET "orgId" = s."orgId" FROM "Site" s WHERE s."id" = e."siteId";
ALTER TABLE "SiteEnvironment" ALTER COLUMN "orgId" SET NOT NULL;

CREATE UNIQUE INDEX "Site_id_orgId_key" ON "Site"("id", "orgId");

ALTER TABLE "SiteEnvironment" DROP CONSTRAINT "SiteEnvironment_siteId_fkey";
ALTER TABLE "SiteEnvironment" ADD CONSTRAINT "SiteEnvironment_siteId_orgId_fkey"
    FOREIGN KEY ("siteId", "orgId") REFERENCES "Site"("id", "orgId") ON DELETE CASCADE ON UPDATE CASCADE;
