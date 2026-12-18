#!/usr/bin/env bash
# Encrypted daily backup of the UlixOps Postgres database (SPEC §5 break-glass, A93).
# The hub must never keep backups on its own server (owner rule, A212): run this from a machine
# that is NOT the hub host (a laptop/office machine reaching the database over an SSH tunnel) and
# keep HUB_BACKUP_DIR on that machine or on the connected drive. Never prints secrets.
set -euo pipefail

# Refuse on the hub server itself (it has ~/ulixops.env and the production compose stack).
if [ -f "${HOME}/ulixops.env" ] && [ "${HUB_BACKUP_ALLOW_ON_HUB:-}" != "i-know-this-keeps-a-copy-on-the-hub" ]; then
  echo "refusing: this looks like the hub server; the hub must not keep backups on its own disk (A212)." >&2
  echo "Run it from another machine (see docs/BREAK-GLASS.md)." >&2
  exit 1
fi

: "${DATABASE_URL:?DATABASE_URL is required}"
: "${HUB_BACKUP_DIR:?HUB_BACKUP_DIR is required (a folder on the machine you run this from, not the hub)}"
: "${HUB_BACKUP_PASSPHRASE:?HUB_BACKUP_PASSPHRASE is required}"

mkdir -p "$HUB_BACKUP_DIR"
chmod 700 "$HUB_BACKUP_DIR"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

# pg_dump via URL; openssl AES-256-CBC with a passphrase from the break-glass kit.
pg_dump --no-owner --format=custom "$DATABASE_URL" >"$tmp"
openssl enc -aes-256-cbc -pbkdf2 -salt \
  -in "$tmp" \
  -out "$HUB_BACKUP_DIR/ulixops-${stamp}.dump.enc" \
  -pass "env:HUB_BACKUP_PASSPHRASE"
chmod 600 "$HUB_BACKUP_DIR/ulixops-${stamp}.dump.enc"

# Keep the last 14 encrypted dumps.
ls -1t "$HUB_BACKUP_DIR"/ulixops-*.dump.enc 2>/dev/null | tail -n +15 | xargs -r rm -f

echo "hub backup written: ulixops-${stamp}.dump.enc"
