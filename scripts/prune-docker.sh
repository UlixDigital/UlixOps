#!/bin/sh
# Frees disk on the hub host: Docker build cache, dangling and long-unused images, stopped
# containers. Never touches volumes (databases, vault, backups) or anything a running container
# uses. Run it on the server:  sh ~/ulixops/scripts/prune-docker.sh [--images]
#   --images  also remove every image no container uses that is older than 7 days
set -eu

before=$(df -P / | awk 'NR==2 {print $3}')
echo "prune-docker: disk used before: $(df -h / | awk 'NR==2 {print $3 " of " $2 " (" $5 ")"}')"

docker builder prune -f
docker container prune -f
docker image prune -f
if [ "${1:-}" = "--images" ]; then
  docker image prune -a -f --filter "until=168h"
fi

after=$(df -P / | awk 'NR==2 {print $3}')
echo "prune-docker: disk used after:  $(df -h / | awk 'NR==2 {print $3 " of " $2 " (" $5 ")"}')"
echo "prune-docker: freed about $(( (before - after) / 1024 )) MB"
