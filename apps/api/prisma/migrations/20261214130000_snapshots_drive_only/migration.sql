-- Quick snapshots live only on Google Drive (A211). Rows written before this pointed at encrypted
-- files on the hub's own disk (`quick/...`); that volume is removed, so those restore points no
-- longer exist. Close them so the UI never offers a restore that cannot work.
UPDATE "Backup" SET "status" = 'EXPIRED'
WHERE "kind" = 'QUICK_SNAPSHOT' AND "status" = 'READY' AND "location" LIKE 'quick/%';
UPDATE "Backup" SET "status" = 'FAILED'
WHERE "kind" = 'QUICK_SNAPSHOT' AND "status" = 'PENDING' AND "location" LIKE 'quick/%';
