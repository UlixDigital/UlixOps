-- Per-site CSS selectors of volatile content left out of the visual comparison (A233).
ALTER TABLE "VisualSiteConfig" ADD COLUMN "ignore" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
