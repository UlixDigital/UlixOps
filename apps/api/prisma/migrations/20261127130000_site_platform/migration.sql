-- Custom sites (A193): SSH and HTTP checks, no WordPress or WP-CLI.
CREATE TYPE "SitePlatform" AS ENUM ('WORDPRESS', 'CUSTOM');

ALTER TABLE "Site" ADD COLUMN "platform" "SitePlatform" NOT NULL DEFAULT 'WORDPRESS';
