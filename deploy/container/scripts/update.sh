#!/usr/bin/env bash
# Pack includes only release sources.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$root"
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
# Use explicit source paths so old deployments, credentials, and runtime data stay outside the bundle.
paths=(deploy/container/docker-compose.yml deploy/container/scripts/release.sh package.json package-lock.json tsconfig.json wrangler.jsonc .dockerignore apps/admin apps/sitenera database packages/platform packages/service packages/theme-lite scripts/production-demo-boundary.mjs scripts/production-demo-boundary.d.mts scripts/dev-private-files.mjs scripts/slider-captcha-english.mjs deploy/container/admin/default.conf.template deploy/container/sitenera/Dockerfile deploy/container/scripts/update.sh deploy/container/admin/build.Dockerfile deploy/container/admin/prebuilt.Dockerfile deploy/container/duckdb/telemetry.mjs deploy/container/scripts/roll.sh deploy/container/scripts/upstreams.sh deploy/container/nginx/web-failover.conf deploy/container/scripts/publish.sh deploy/container/scripts/check-demo-static.sh deploy/container/scripts/browser-release.sh deploy/container/scripts/pack-admin.sh)
paths+=(deploy/container/compose.2c4g.yml deploy/container/scripts/public-snapshot-budget.sh)
rsync -aR --exclude='._*' --exclude=node_modules --exclude=.env\* --exclude=.dev.vars\* --exclude=.aws --exclude=.npmrc --exclude=.yarnrc --exclude=.yarnrc.yml --exclude='*.key' --exclude='*.pem' --exclude='*.p8' --exclude='*.p12' --exclude='*.pfx' --exclude='*.jks' --exclude=wrangler.local.jsonc --exclude=.wrangler --exclude=.agent-build --exclude=.astro --exclude='*.tsbuildinfo' --exclude=.DS_Store \
  --exclude='/apps/sitenera/tests/.*/' --exclude='/apps/admin/tests/.*/' --exclude='/packages/platform/demo' --exclude='/packages/*/mocks' --exclude='/packages/theme-lite/tests' \
  --exclude='/packages/platform/theme/catalog-dev.ts' --exclude='/packages/platform/theme/template-loader-dev.ts' \
  --exclude='/packages/platform/theme/mock.ts' --exclude='/packages/platform/theme/mock-data.ts' \
  --include=/packages/platform/runtime/deployment.ts --exclude='/packages/platform/runtime/*' "${paths[@]}" "$stage/"
bash "$root/deploy/container/scripts/check-demo-static.sh" "$stage"
if [[ ${1:-} == pack ]]; then
  out=${2:-/tmp/${SOURCE_ARCHIVE_NAME:-sitenera-source.tar.gz}}
  tmp=$(mktemp "${out}.XXXXXX")
  COPYFILE_DISABLE=1 tar --exclude='._*' -czf "$tmp" -C "$stage" . && mv "$tmp" "$out"
  printf 'Source archive: %s\n' "$out"
  exit
fi
[[ $# == 0 ]]
: "${SERVICE_ORIGINS:?Set SERVICE_ORIGINS for the release}"
: "${SITE_HOSTS:?Set SITE_HOSTS for the public build}"
: "${ROLL_PROJECT:?Set ROLL_PROJECT for the target deployment}"
: "${ROLL_SITE_HOST:?Set ROLL_SITE_HOST for the origin health check}"
private=/www/server/sitenera
envfile=$private/compose.env
exec 9>"$private/update.lock"
flock -n 9 || { echo 'Another release is running' >&2; exit 1; }
# Clear only unused build cache and keep rollback images.
echo 'Pruning unused Docker build cache older than 24 hours.'
docker builder prune --force --filter 'until=24h' --keep-storage 4GB
docker_root=$(docker info --format '{{.DockerRootDir}}')
disk_usage=$(df -Pk / "$docker_root")
if ! awk 'NR > 1 && $4 < 5 * 1024 * 1024 { low = 1 } END { exit (NR < 2 || low) }' <<< "$disk_usage"; then
  printf 'Release requires at least 5 GiB free on the system and Docker filesystems after cache cleanup.\n%s\n' "$disk_usage" >&2
  exit 1
fi
release=$(date -u +%Y%m%dT%H%M%SZ)-$$
web=sitenera-web:$release
admin=sitenera-admin:$release
printf '%s\n' SERVICE_DEPLOYMENT=container "SERVICE_ORIGINS=$SERVICE_ORIGINS" > "$stage/.env.container"
docker build --build-arg SITE_HOSTS="$SITE_HOSTS" -f "$stage/deploy/container/sitenera/Dockerfile" -t "$web" "$stage"
# Admin builds with its own filtered source context.
sed -i '/^apps\/admin$/d; /^deploy\/container\/admin$/d' "$stage/.dockerignore"
if [[ -n ${ADMIN_PREBUILT_DIR:-} ]]; then
  docker build -f "$stage/deploy/container/admin/prebuilt.Dockerfile" -t "$admin" "$ADMIN_PREBUILT_DIR"
else
  docker build --build-arg SERVICE_ORIGINS="$SERVICE_ORIGINS" -f "$stage/deploy/container/admin/build.Dockerfile" -t "$admin" "$stage"
fi
ROLL_SITE_HOST="$ROLL_SITE_HOST" bash "${SITE_ROOT:?Missing project root}/deploy/container/scripts/roll.sh" release "$web" "$admin"
