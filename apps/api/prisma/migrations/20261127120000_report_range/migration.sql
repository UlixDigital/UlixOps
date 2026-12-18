-- A custom report range is its own row. A month report and a shorter range
-- that starts on the same day must both be kept.
DROP INDEX "SiteReport_siteId_periodStart_key";

CREATE UNIQUE INDEX "SiteReport_siteId_periodStart_periodEnd_key" ON "SiteReport"("siteId", "periodStart", "periodEnd");
