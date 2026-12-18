-- Profile pictures: small images kept in the database (no file volume on the hub).
ALTER TABLE "User" ADD COLUMN "avatar" BYTEA,
ADD COLUMN "avatarType" TEXT,
ADD COLUMN "avatarVersion" INTEGER NOT NULL DEFAULT 0;
