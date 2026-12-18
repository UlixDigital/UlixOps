-- Visual checks look at every page, on desktop and mobile, against a stored baseline (A220).
ALTER TYPE "VisualCheckStatus" ADD VALUE IF NOT EXISTS 'BROKEN';

ALTER TABLE "VisualPage"
  ADD COLUMN "verdict" TEXT NOT NULL DEFAULT 'ok',
  ADD COLUMN "problems" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "loadMs" INTEGER,
  ADD COLUMN "diffPercentMobile" DOUBLE PRECISION,
  ADD COLUMN "hasBeforeMobile" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "hasAfterMobile" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "hasDiffMobile" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "acceptedAt" TIMESTAMP(3),
  ADD COLUMN "acceptedById" TEXT;

UPDATE "VisualPage"
  SET "verdict" = CASE WHEN NOT "ok" THEN 'broken' WHEN "changed" THEN 'changed' ELSE 'ok' END;

CREATE INDEX "VisualPage_slug_idx" ON "VisualPage"("slug");

CREATE TABLE "VisualBaseline" (
  "id" TEXT NOT NULL,
  "environmentId" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "acceptedAt" TIMESTAMP(3),
  "acceptedById" TEXT,
  "checkId" TEXT,
  CONSTRAINT "VisualBaseline_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "VisualBaseline_environmentId_slug_key" ON "VisualBaseline"("environmentId", "slug");
ALTER TABLE "VisualBaseline" ADD CONSTRAINT "VisualBaseline_environmentId_fkey"
  FOREIGN KEY ("environmentId") REFERENCES "SiteEnvironment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "VisualSiteConfig" (
  "environmentId" TEXT NOT NULL,
  "discover" BOOLEAN,
  "maxPages" INTEGER,
  "include" TEXT[],
  "exclude" TEXT[],
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "updatedById" TEXT,
  CONSTRAINT "VisualSiteConfig_pkey" PRIMARY KEY ("environmentId")
);
ALTER TABLE "VisualSiteConfig" ADD CONSTRAINT "VisualSiteConfig_environmentId_fkey"
  FOREIGN KEY ("environmentId") REFERENCES "SiteEnvironment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
