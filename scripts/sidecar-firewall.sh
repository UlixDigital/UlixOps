#!/usr/bin/env bash
# Host firewall for the `visual` (headless browser) and `scanner` containers (A230).
#   sudo bash scripts/sidecar-firewall.sh apply      # add the rules now
#   sudo bash scripts/sidecar-firewall.sh install    # apply, and re-apply on every boot
#   sudo bash scripts/sidecar-firewall.sh status | remove
#   DRY_RUN=1 bash scripts/sidecar-firewall.sh apply  # print the commands, change nothing
#
# Why: the browser opens pages that belong to other people, and follows their redirects. Without
# this, a hostile page could make it call the host, the AWS metadata service (169.254.169.254),
# other containers or anything else inside the VPC, and show the answer in a screenshot. The two
# containers sit on their own Docker network (docker-compose.prod.yml, `sidecar-out`); this drops
# whatever they send to private or link-local addresses. DNS stays open; the public internet stays
# open; replies to anything else are not affected because only NEW outgoing traffic is matched.
#
# Also set the instance's metadata hop limit to 1 so no container can reach IMDS at all:
#   aws ec2 modify-instance-metadata-options --instance-id <id> --http-tokens required \
#     --http-put-response-hop-limit 1 --http-endpoint enabled
set -euo pipefail

SUBNET="${SIDECAR_SUBNET:-172.29.250.0/24}"
CHAIN="ULIXOPS-SIDECAR"
PRIVATE_RANGES=(10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10 192.0.0.0/24 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4)

case "$SUBNET" in *[!0-9./]*) echo "SIDECAR_SUBNET must be a CIDR like 172.29.250.0/24" >&2; exit 1 ;; esac

run() { if [ "${DRY_RUN:-}" = "1" ]; then echo "+ $*"; else "$@"; fi; }

apply() {
  # Own chain, jumped to from DOCKER-USER (Docker never touches DOCKER-USER, so it survives
  # container restarts). Re-running is safe: the chain is rebuilt each time.
  run iptables -N "$CHAIN" 2>/dev/null || run iptables -F "$CHAIN"
  run iptables -F "$CHAIN"
  # DNS first: the resolver may itself be a private address (the VPC resolver).
  run iptables -A "$CHAIN" -p udp --dport 53 -j RETURN
  run iptables -A "$CHAIN" -p tcp --dport 53 -j RETURN
  for range in "${PRIVATE_RANGES[@]}"; do
    run iptables -A "$CHAIN" -d "$range" -j DROP
  done
  run iptables -A "$CHAIN" -j RETURN
  if ! iptables -C DOCKER-USER -s "$SUBNET" -m conntrack --ctstate NEW -j "$CHAIN" 2>/dev/null; then
    run iptables -I DOCKER-USER -s "$SUBNET" -m conntrack --ctstate NEW -j "$CHAIN"
  fi
  echo "sidecar firewall applied for $SUBNET"
}

remove() {
  while iptables -C DOCKER-USER -s "$SUBNET" -m conntrack --ctstate NEW -j "$CHAIN" 2>/dev/null; do
    run iptables -D DOCKER-USER -s "$SUBNET" -m conntrack --ctstate NEW -j "$CHAIN"
  done
  run iptables -F "$CHAIN" 2>/dev/null || true
  run iptables -X "$CHAIN" 2>/dev/null || true
  echo "sidecar firewall removed"
}

install_unit() {
  apply
  src="$(readlink -f "$0")"
  unit=/etc/systemd/system/ulixops-sidecar-firewall.service
  if [ "${DRY_RUN:-}" = "1" ]; then echo "+ write $unit and enable it"; return; fi
  cat >"$unit" <<UNIT
[Unit]
Description=UlixOps sidecar egress firewall
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
Environment=SIDECAR_SUBNET=$SUBNET
ExecStart=/usr/bin/env bash $src apply

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable ulixops-sidecar-firewall.service
  echo "installed: $unit"
}

case "${1:-}" in
  apply) apply ;;
  remove) remove ;;
  install) install_unit ;;
  status) iptables -S "$CHAIN" 2>/dev/null || echo "not applied"; iptables -S DOCKER-USER | grep "$CHAIN" || true ;;
  *) echo "usage: $0 apply|install|remove|status" >&2; exit 1 ;;
esac
