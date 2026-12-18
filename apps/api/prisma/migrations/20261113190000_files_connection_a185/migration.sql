-- A185: FileZilla-style Files connection (protocol + logon types).
ALTER TABLE "SiteEnvironment" ADD COLUMN "filesSftpProtocol" TEXT;

-- Existing dedicated Files connections are SFTP; password auth becomes "normal".
UPDATE "SiteEnvironment"
SET "filesSftpProtocol" = 'sftp'
WHERE "filesSftpHost" IS NOT NULL;

UPDATE "SiteEnvironment"
SET "filesSftpAuthKind" = 'normal'
WHERE "filesSftpAuthKind" = 'password';
