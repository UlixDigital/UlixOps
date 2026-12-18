#!/bin/sh
# Run the hub locally on the copy of live data made by scripts/pull-live-data.sh (A197).
#
#   sh scripts/dev-live.sh      # then open http://localhost:3000 and sign in with your live password
#
# - Database: `ulixops_live` (your normal dev database is untouched).
# - No second factor: DEV_SKIP_2FA=true. The API refuses this outside NODE_ENV=development on a
#   localhost PUBLIC_URL, so it can never be switched on in production.
# - No Cloudflare Access: that only exists in front of https://ulixops.ulixdigital.com.
# - Localhost only: API and web listen on 127.0.0.1, never on the office network.
# - Schedulers off and no runner: nothing here contacts real client sites. Buttons that need the
#   runner (Test connection, updates, files...) will time out; that is expected on this copy.
set -eu
# Node and pnpm live in ~/.local/bin on the dev laptop; non-login shells may not have it on PATH.
command -v pnpm >/dev/null 2>&1 || PATH="$HOME/.local/bin:$PATH"
command -v pnpm >/dev/null 2>&1 || { echo "$(basename "$0"): pnpm not found (install Node 24 + pnpm)" >&2; exit 1; }
cd "$(dirname "$0")/.."

app_url=$(sed -n 's/^DATABASE_URL=//p' .env | head -1)
case "$app_url" in
  */ulixops) ;;
  *) echo "dev-live: expected DATABASE_URL in .env to end in /ulixops" >&2; exit 1 ;;
esac

export DATABASE_URL="${app_url%/ulixops}/ulixops_live"
export NODE_ENV=development
export PUBLIC_URL=http://localhost:3000
export DEV_SKIP_2FA=true
export SCHEDULERS_ENABLED=false
# Only this laptop: no 2FA here, so never listen on the office network (the API refuses
# DEV_SKIP_2FA unless API_HOST is loopback).
export API_HOST=127.0.0.1

echo "dev-live: API + web on the live copy (ulixops_live), 2FA skipped, schedulers off, no runner"
echo "dev-live: localhost only — http://localhost:3000"
pnpm --filter @ulixops/api dev &
api=$!
trap 'kill "$api" 2>/dev/null || true' EXIT INT TERM
pnpm --filter @ulixops/web dev --hostname 127.0.0.1
