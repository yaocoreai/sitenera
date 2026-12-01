#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=${SITE_ROOT:-$(cd "$here/../../.." && pwd)}
private=/www/server/sitenera
package=$root/${SOURCE_ARCHIVE_NAME:-sitenera-source.tar.gz}
[[ -s "$package" ]] || { echo "Upload $package first." >&2; exit 1; }
umask 077
exec 8>"$private/source-publish.lock"
flock -n 8 || { echo 'Another source release is running' >&2; exit 1; }
work=$(mktemp -d "$private/source.XXXXXX")
adminwork=
trap 'rm -rf -- "$work"; [[ -z "$adminwork" ]] || rm -rf -- "$adminwork"' EXIT
if [[ -n ${SOURCE_ARCHIVE_SHA256:-} ]]; then
  printf '%s  %s\n' "$SOURCE_ARCHIVE_SHA256" "$package" | sha256sum -c -
fi
if [[ -n ${ADMIN_ARCHIVE_SHA256:-} ]]; then
  [[ ${SOURCE_ARCHIVE_SHA256:-} =~ ^[a-f0-9]{64}$ && $ADMIN_ARCHIVE_SHA256 =~ ^[a-f0-9]{64}$ ]] || { echo 'Both archive SHA-256 values are required' >&2; exit 1; }
  admin_archive=$root/sitenera-admin-prebuilt.tar.gz
  printf '%s  %s\n' "$ADMIN_ARCHIVE_SHA256" "$admin_archive" | sha256sum -c -
  adminwork=$(mktemp -d "$private/admin-source.XXXXXX")
  tar --no-same-owner -xzf "$admin_archive" -C "$adminwork"
  [[ $(cat "$adminwork/source.sha256") == "$SOURCE_ARCHIVE_SHA256" ]] || { echo 'Admin archive does not match source archive' >&2; exit 1; }
  for file in agent/package.json agent/route.ts agent/node.ts agent/container.mjs agent/container.json start-container.sh default.conf.template html/index.html; do
    test -s "$adminwork/$file"
  done
fi
tar --no-same-owner -xzf "$package" -C "$work"
demo_found=0
for demo_path in "$work/packages/platform/demo" "$work"/packages/*/mocks \
  "$work/packages/platform/theme/"{catalog-dev,template-loader-dev,mock,mock-data}.ts \
  "$work/deploy/"{demo,.demo-publish,.demo-build-*}; do
  if [[ -e "$demo_path" || -L "$demo_path" ]]; then
    printf 'Demo code or artifacts in the production source archive: %s\n' "${demo_path#"$work/"}" >&2
    demo_found=1
  fi
done
[[ "$demo_found" -eq 0 ]] || exit 1
bash "$here/check-demo-static.sh" "$work"
if [[ -n "$adminwork" ]]; then
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { pathToFileURL } from "node:url";
    const { firstServiceOrigin } = await import(pathToFileURL(process.argv[1]).href);
    const expected = firstServiceOrigin(process.env.SERVICE_ORIGINS, "");
    const { serviceOrigin } = JSON.parse(readFileSync(process.argv[2], "utf8"));
    if (!expected || serviceOrigin !== expected) {
      throw new Error("Admin archive Service origin does not match the release");
    }
  ' "$work/apps/admin/src/api/http/first-service-origin.ts" "$adminwork/agent/container.json"
  node --input-type=module -e 'import { pathToFileURL } from "node:url"; const { assertNoDemoArtifacts } = await import(pathToFileURL(process.argv[1]).href); assertNoDemoArtifacts(process.argv[2]);' "$work/scripts/production-demo-boundary.mjs" "$adminwork/html"
fi
test -s "$work/package-lock.json"
docker compose -p "${ROLL_PROJECT:?Set ROLL_PROJECT for the target deployment}" --env-file "$private/compose.env" \
  -f "$work/deploy/container/docker-compose.yml" \
  -f "$private/application-images.yml" config --quiet
for required in update.sh roll.sh publish.sh upstreams.sh check-demo-static.sh; do test -s "$work/deploy/container/scripts/$required"; done
test -s "$work/deploy/container/nginx/web-failover.conf"
: "${SERVICE_ORIGINS:?Set SERVICE_ORIGINS for the release}"
: "${SITE_HOSTS:?Set SITE_HOSTS for the public build}"
: "${ROLL_SITE_HOST:?Set ROLL_SITE_HOST for the origin health check}"
# Synchronize deletions only in packaged source directories. Exclude runtime files, private configuration, and dependencies.
backup=$(mktemp -d "$private/backup/source.XXXXXX")
excludes=(--exclude=node_modules --exclude=runtime --exclude='.env*' --exclude='.dev.vars*' --exclude=.aws --exclude=.npmrc --exclude=.yarnrc --exclude=.yarnrc.yml --exclude='*.key' --exclude='*.pem' --exclude='*.p8' --exclude='*.p12' --exclude='*.pfx' --exclude='*.jks' --exclude=wrangler.local.jsonc --exclude=.astro --exclude=.wrangler)
for folder in apps/admin apps/sitenera packages/service packages/platform packages/theme-lite database; do
  test -d "$work/$folder"
  mkdir -p "$root/$folder"
  rsync -a --delete --backup --backup-dir="$backup/$folder" "${excludes[@]}" "$work/$folder/" "$root/$folder/"
done
rsync -a --backup --backup-dir="$backup" "${excludes[@]}" "$work/" "$root/"
# Build from the complete source bundle for this release to keep old files out of the image.
SITE_ROOT="$root" ADMIN_PREBUILT_DIR="$adminwork" bash "$work/deploy/container/scripts/update.sh"
