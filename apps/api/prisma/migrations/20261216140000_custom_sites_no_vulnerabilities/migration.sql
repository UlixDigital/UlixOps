-- Custom (non-WordPress) sites have no WordPress plugins or themes, so WordPress vulnerability
-- findings do not apply to them (A231). Findings left from when such a site was registered as a
-- WordPress site are marked resolved now; later re-matches never open new ones.
UPDATE "VulnerabilityFinding" f
SET "resolvedAt" = now()
FROM "SiteEnvironment" e
JOIN "Site" s ON s."id" = e."siteId"
WHERE f."environmentId" = e."id"
  AND s."platform" = 'CUSTOM'
  AND f."resolvedAt" IS NULL;
