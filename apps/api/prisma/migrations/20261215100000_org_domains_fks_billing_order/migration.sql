-- A230 (audit follow-ups). Four independent changes.

-- 1. Domain registrations per company: before, two companies with a site on the same domain
--    shared one row (manual expiry, alert state). Existing rows all belong to Ulix Digital,
--    the only owner of sites before Phase 5.
ALTER TABLE "DomainRegistration" ADD COLUMN "orgId" TEXT NOT NULL DEFAULT 'org_ulix_digital';
ALTER TABLE "DomainRegistration" DROP CONSTRAINT "DomainRegistration_pkey";
ALTER TABLE "DomainRegistration" ADD CONSTRAINT "DomainRegistration_pkey" PRIMARY KEY ("orgId", "domain");
ALTER TABLE "DomainRegistration" ALTER COLUMN "orgId" DROP DEFAULT;
ALTER TABLE "DomainRegistration"
  ADD CONSTRAINT "DomainRegistration_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 2. Foreign keys for the company id on alerts, deployments and approvals. NOT VALID: new and
--    changed rows are checked at once; existing rows are not re-read (they were backfilled to
--    real organizations in 20261210090000, but a live database is never taken for granted).
--    Run `ALTER TABLE ... VALIDATE CONSTRAINT ...` after a look at the data to finish the job.
ALTER TABLE "Alert" ADD CONSTRAINT "Alert_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- 3. Stripe sends events in no guaranteed order: remember the newest one applied.
ALTER TABLE "Organization" ADD COLUMN "billingEventAt" TIMESTAMP(3);

-- 4. Audit log: per-person and per-action views no longer scan the whole table, and nobody (not
--    even the owner role) can TRUNCATE it by accident. The row trigger already blocks UPDATE and
--    DELETE (20261029010000).
CREATE INDEX "AuditLog_userId_createdAt_idx" ON "AuditLog"("userId", "createdAt");
CREATE INDEX "AuditLog_action_idx" ON "AuditLog"("action");

CREATE FUNCTION audit_log_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only: TRUNCATE is not allowed';
END;
$$;

CREATE TRIGGER audit_log_no_truncate
  BEFORE TRUNCATE ON "AuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_no_truncate();
