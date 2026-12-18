#!/bin/sh
# Copy the LIVE hub database into a separate local database, `ulixops_live`, for development (A197).
#
#   sh scripts/pull-live-data.sh            # then: sh scripts/dev-live.sh
#
# What it copies: the hub Postgres database only (sites, users, audit log, settings, reports...).
# What it never copies: the vault (site SSH keys and passwords), ulixops.env, Redis, snapshot or
# screenshot files. Without the vault the local hub cannot log in to any client site, which keeps
# the rule "never touch real client sites from dev" true by construction.
#
# Your normal dev database (`ulixops`) is not touched. Re-run any time to refresh the copy.
# Needs: the local dev stack (docker compose ... -f docker-compose.dev.yml up -d postgres redis).
set -eu
# Node and pnpm live in ~/.local/bin on the dev laptop; non-login shells may not have it on PATH.
command -v pnpm >/dev/null 2>&1 || PATH="$HOME/.local/bin:$PATH"
command -v pnpm >/dev/null 2>&1 || { echo "$(basename "$0"): pnpm not found (install Node 24 + pnpm)" >&2; exit 1; }

LIVE_HOST="${LIVE_HOST:-ulixops@3.19.16.101}"
KEY="${KEY:-$HOME/.ssh/ulixops_deploy_ed25519}"
DIR="${LIVE_COPY_DIR:-$HOME/.ulixops-live}"
LOCAL_DB=ulixops_live

cd "$(dirname "$0")/.."
DCDEV="docker compose -f docker-compose.yml -f docker-compose.dev.yml"
PSQL="$DCDEV exec -T postgres psql -U ulixops -v ON_ERROR_STOP=1 -q"

owner_url=$(sed -n 's/^MIGRATION_DATABASE_URL=//p' .env | head -1)
[ -n "$owner_url" ] || { echo "pull-live-data: MIGRATION_DATABASE_URL missing in .env" >&2; exit 1; }
case "$owner_url" in
  */ulixops) ;;
  *) echo "pull-live-data: expected MIGRATION_DATABASE_URL to end in /ulixops" >&2; exit 1 ;;
esac
live_owner_url="${owner_url%/ulixops}/$LOCAL_DB"

umask 077
mkdir -p "$DIR"
chmod 700 "$DIR"

echo "pull-live-data: dumping the live hub database from $LIVE_HOST (read-only)"
ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes "$LIVE_HOST" \
  'cd ~/ulixops && docker compose --env-file ~/ulixops.env -f docker-compose.yml -f docker-compose.prod.yml exec -T postgres pg_dump -U ulixops -d ulixops --format=custom --no-owner' \
  >"$DIR/hub.dump.part"
mv "$DIR/hub.dump.part" "$DIR/hub.dump"
echo "pull-live-data: $(du -h "$DIR/hub.dump" | cut -f1) saved to $DIR/hub.dump"

echo "pull-live-data: recreating local database $LOCAL_DB"
$PSQL -d postgres -c "DROP DATABASE IF EXISTS $LOCAL_DB WITH (FORCE)" -c "CREATE DATABASE $LOCAL_DB OWNER ulixops"
# The API's restricted role is cluster-wide; the dump's grants need it to exist.
$PSQL -d postgres -c "DO \$\$ BEGIN CREATE ROLE ulixops_app; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$"
$DCDEV exec -T postgres pg_restore -U ulixops -d "$LOCAL_DB" --no-owner --exit-on-error <"$DIR/hub.dump"

echo "pull-live-data: applying any newer local migrations"
MIGRATION_DATABASE_URL="$live_owner_url" pnpm --silent --filter @ulixops/api exec prisma migrate deploy

echo "pull-live-data: removing live-only state"
# Live sessions, login challenges and setup links are useless here (different SESSION_SECRET) and
# the live IP allowlist would block localhost.
$PSQL -d "$LOCAL_DB" \
  -c 'DELETE FROM "Session"' \
  -c 'DELETE FROM "AuthChallenge"' \
  -c 'DELETE FROM "SetupToken"' \
  -c "DELETE FROM \"Setting\" WHERE key = 'ip_allowlist'"

counts=$($PSQL -d "$LOCAL_DB" -At -c 'SELECT (SELECT count(*) FROM "Site") || '"' sites, '"' || (SELECT count(*) FROM "User") || '"' users, '"' || (SELECT count(*) FROM "AuditLog") || '"' audit rows'"'')
echo "pull-live-data: done — $counts in $LOCAL_DB"
echo "pull-live-data: start it with: sh scripts/dev-live.sh"
