#!/usr/bin/env bash
# Encrypted backup of the hub database AND the vault database, run from YOUR machine (A230).
#   DEPLOY_HOST=ulixops@3.19.16.101 HUB_BACKUP_DIR=~/ulixops-backups \
#   HUB_BACKUP_PASSPHRASE=... bash scripts/backup-hub-remote.sh
#
# The hub must never keep a backup on its own disk (owner rule, A211/A212), and its databases
# are not reachable from outside. So the dump streams over SSH from `pg_dump` inside the
# database containers straight into `openssl` on this machine: nothing is written on the server.
# The vault database (Infisical) holds every client SSH key, so it is part of the same run.
# Never prints secrets. Needs: ssh, openssl; pg_restore (optional, to verify each dump).
set -euo pipefail

# Refuse on the hub server itself: the dump would land on its disk.
if [ -f "${HOME}/ulixops.env" ] && [ "${HUB_BACKUP_ALLOW_ON_HUB:-}" != "i-know-this-keeps-a-copy-on-the-hub" ]; then
  echo "refusing: this looks like the hub server; run it from another machine (A212)." >&2
  exit 1
fi

: "${DEPLOY_HOST:?set DEPLOY_HOST, e.g. ulixops@3.19.16.101}"
: "${HUB_BACKUP_DIR:?HUB_BACKUP_DIR is required (a folder on this machine, not the hub)}"
: "${HUB_BACKUP_PASSPHRASE:?HUB_BACKUP_PASSPHRASE is required}"
case "$DEPLOY_HOST" in
  -* | *[!A-Za-z0-9@._:-]*) echo "DEPLOY_HOST must look like user@host" >&2; exit 1 ;;
esac
key="${DEPLOY_KEY:-$HOME/.ssh/ulixops_deploy_ed25519}"
keep="${HUB_BACKUP_KEEP:-14}"

umask 077
mkdir -p "$HUB_BACKUP_DIR"
chmod 700 "$HUB_BACKUP_DIR"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
compose='cd ~/ulixops && docker compose --env-file ~/ulixops.env -f docker-compose.yml -f docker-compose.prod.yml'

# name | service | database user | database
for spec in "hub|postgres|ulixops|ulixops" "vault|infisical-db|infisical|infisical"; do
  IFS='|' read -r name service dbuser db <<<"$spec"
  out="$HUB_BACKUP_DIR/${name}-${stamp}.dump.enc"
  tmp="$out.partial"
  trap 'rm -f "$tmp"' EXIT

  # Stream: pg_dump in the container -> ssh -> openssl here. A failure anywhere fails the run.
  ssh -i "$key" -o IdentitiesOnly=yes "$DEPLOY_HOST" \
    "$compose exec -T $service pg_dump -U $dbuser --no-owner --format=custom $db" \
    | openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:HUB_BACKUP_PASSPHRASE -out "$tmp"

  # A dump that is empty or cannot be read back is not a backup.
  if [ ! -s "$tmp" ]; then echo "${name}: empty dump, not kept" >&2; exit 1; fi
  if command -v pg_restore >/dev/null 2>&1; then
    if ! openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:HUB_BACKUP_PASSPHRASE -in "$tmp" \
      | pg_restore --list >/dev/null 2>&1; then
      echo "${name}: the dump could not be read back, not kept" >&2
      exit 1
    fi
  else
    echo "${name}: pg_restore not found, dump not verified" >&2
  fi
  mv "$tmp" "$out"
  trap - EXIT
  # A checksum next to it catches a damaged copy; keep the last N of each kind.
  (cd "$HUB_BACKUP_DIR" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256")
  ls -1t "$HUB_BACKUP_DIR"/${name}-*.dump.enc 2>/dev/null | tail -n +$((keep + 1)) | while read -r old; do
    rm -f "$old" "$old.sha256"
  done
  echo "${name} backup written: $(basename "$out")"
done
