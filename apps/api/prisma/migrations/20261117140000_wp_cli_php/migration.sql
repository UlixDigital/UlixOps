-- Optional PHP binary for WP-CLI when the host default lacks mysqli (A186).
ALTER TABLE "SiteEnvironment" ADD COLUMN "wpCliPhp" TEXT;
