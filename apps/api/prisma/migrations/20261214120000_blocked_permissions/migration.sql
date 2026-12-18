-- Access controller: permissions a Super Admin / Owner switched off for one person.
-- Only ever subtracts from the role's permissions.
ALTER TABLE "User" ADD COLUMN "blockedPermissions" TEXT[] DEFAULT ARRAY[]::TEXT[];
UPDATE "User" SET "blockedPermissions" = ARRAY[]::TEXT[] WHERE "blockedPermissions" IS NULL;
ALTER TABLE "User" ALTER COLUMN "blockedPermissions" SET NOT NULL;
