#!/bin/sh
# Deploys the image CI published for one commit: run by CI over SSH, as the forced
# command of its key (see docs/DEPLOYMENT.md, "Deploying from CI"), with the commit's
# full SHA as the only input. Also works by hand: ./deploy.sh <sha>.
#
# The image carries that commit's deploy/ directory (/app/deploy): its files are
# installed here first (compose file, Caddyfile, backup and monitor services, this
# script), so the machine always runs the configuration of the build it runs, rolling
# back included. .env is the machine's own and never touched, but for the image.
#
# The image is recorded in .env (RAWTISSERIE_IMAGE), so a later `docker compose up`
# keeps it. Fails, with the app's last logs, if it doesn't answer its health check.
set -eu

sha=${SSH_ORIGINAL_COMMAND:-${1:-}}
case $sha in
'' | *[!0-9a-f]*)
  echo "usage: deploy.sh <commit sha, 40 hex characters>" >&2
  exit 2
  ;;
esac
if [ ${#sha} -ne 40 ]; then
  echo "usage: deploy.sh <commit sha, 40 hex characters>" >&2
  exit 2
fi

cd "$(dirname "$0")"
previous=$(sed -n 's/^RAWTISSERIE_IMAGE=//p' .env)
image=ghcr.io/thibautre/rawtisserie:sha-$sha
docker pull -q "$image" >/dev/null

# The deploy files, from the image (older images have none: the files stay as they are).
staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
container=$(docker create "$image")
if docker cp "$container:/app/deploy/." "$staging" 2>/dev/null; then
  docker rm "$container" >/dev/null
  # Refused before anything changes if the new compose file doesn't work with this .env.
  docker compose -f "$staging/compose.yaml" --env-file .env config --quiet
  caddyfile=$(cat Caddyfile 2>/dev/null || true)
  # Each file replaced whole (a new inode: this script, running, keeps reading its own).
  (cd "$staging" && find . -type f) | while read -r file; do
    if ! cmp -s "$staging/$file" "$file" 2>/dev/null; then
      mkdir -p "$(dirname "$file")"
      cp -p "$staging/$file" "$file.new"
      mv "$file.new" "$file"
      echo "updated ${file#./}"
    fi
  done
  [ "$caddyfile" = "$(cat Caddyfile)" ] || caddy_changed=1
else
  docker rm "$container" >/dev/null
  echo "no deploy files in $image: keeping these" >&2
fi

sed -i "s|^RAWTISSERIE_IMAGE=.*|RAWTISSERIE_IMAGE=$image|" .env
grep -q "^RAWTISSERIE_IMAGE=$image\$" .env || echo "RAWTISSERIE_IMAGE=$image" >>.env
# Everything, so a service whose configuration changed is recreated (the others are left
# running). The database (pgvector), backup and monitor are built here: their layers are
# cached, so this is quick unless their files changed.
docker compose build -q db backup monitor
docker compose up -d
# Caddy reads its file at start: a new one is reloaded (no restart, no dropped requests).
if [ "${caddy_changed:-}" ]; then
  docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
fi

health="fetch('http://127.0.0.1:4000/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
for _ in $(seq 1 60); do
  if docker compose exec -T app node -e "$health" 2>/dev/null; then
    echo "deployed $sha"
    # Each deploy pulls an image of its own tag, which `prune` leaves (it isn't dangling):
    # all but this one and the previous (a quick rollback) go. Any other is pulled again.
    docker images --format '{{.Repository}}:{{.Tag}}' ghcr.io/thibautre/rawtisserie |
      grep -v -x -F -e "$image" -e "${previous:-$image}" |
      xargs -r docker rmi >/dev/null || true
    docker image prune -f >/dev/null
    exit 0
  fi
  sleep 2
done
echo "the app didn't come up with $image" >&2
docker compose logs --tail 50 app >&2
exit 1
