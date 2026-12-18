-- "Admin role granted" is information, not a problem to fix (A230). Alerts of that kind that are
-- still open become plain information (closed, nothing to follow up); ones already confirmed or
-- reopened by someone are left as they are.
UPDATE "Alert"
SET "actionable" = false,
    "status" = 'INFO',
    "closedAt" = COALESCE("closedAt", "lastRaisedAt")
WHERE "kind" = 'security.ADMIN_ROLE_GRANTED'
  AND "status" IN ('OPEN', 'ACKNOWLEDGED');
