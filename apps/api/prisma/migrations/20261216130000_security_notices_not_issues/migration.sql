-- "Account locked" and "Two-factor authentication reset" are information, not problems to fix
-- (A230). Alerts of those kinds that are still open or taken become plain information.
UPDATE "Alert"
SET "actionable" = false,
    "status" = 'INFO',
    "closedAt" = COALESCE("closedAt", "lastRaisedAt")
WHERE "kind" IN ('security.ACCOUNT_LOCKED', 'security.TWO_FACTOR_RESET')
  AND "status" IN ('OPEN', 'ACKNOWLEDGED');
