#!/usr/bin/env bash
set -euo pipefail
source_sha=${1:?Expected source archive SHA-256}
admin_sha=${2:-}
[[ $# -le 2 && "$source_sha" =~ ^[a-f0-9]{64}$ ]] || { echo 'Invalid source SHA-256' >&2; exit 2; }
[[ -z "$admin_sha" || "$admin_sha" =~ ^[a-f0-9]{64}$ ]] || { echo 'Invalid Admin SHA-256' >&2; exit 2; }
: "${SERVICE_ORIGINS:?Set SERVICE_ORIGINS for the release}"
: "${SITE_HOSTS:?Set SITE_HOSTS for the public build}"
project=${ROLL_PROJECT:?Set ROLL_PROJECT for the target deployment}
source_archive=${SOURCE_ARCHIVE_NAME:-sitenera-source.tar.gz}
: "${ROLL_SITE_HOST:?Set ROLL_SITE_HOST for the origin health check}"
public_origin=${RELEASE_PUBLIC_ORIGIN:-${SERVICE_ORIGINS%%,*}}
public_host=${public_origin#https://}
public_host=${public_host%/}
[[ "$public_origin" == https://* && "$public_host" =~ ^[a-zA-Z0-9.-]+$ ]] || { echo "Expected an HTTPS public origin on port 443" >&2; exit 2; }
root=/www/wwwroot/sitenera
private=/www/server/sitenera
if [[ -n ${RELEASE_NODE_BIN:-} ]]; then export PATH="$RELEASE_NODE_BIN:$PATH"; fi
cd "$root"
umask 077
printf '%s  %s\n' "$source_sha" "$source_archive" | sha256sum -c -
if [[ -n "$admin_sha" ]]; then
  printf '%s  %s\n' "$admin_sha" sitenera-admin-prebuilt.tar.gz | sha256sum -c -
fi
audit=$(mktemp -d "$private/backup/release-check.XXXXXX")
printf 'Release audit: %s\n' "$audit"
state() { docker inspect --format '{{.Name}} {{.Id}} {{.State.StartedAt}}' "$project"-{mysql,redis,duckdb}-1; }
state > "$audit/before"
df -h / "$(docker info --format '{{.DockerRootDir}}')"
docker ps --filter "name=$project" --format '{{.Names}} {{.Image}} {{.Status}}'
probe() {
  local label=$1 path=$2
  shift 2
  while [[ ! -f "$audit/done" ]]; do
    curl -s --max-time 8 "$@" -o /dev/null -w "$label %{http_code}\n" "${public_origin%/}$path" || true
    sleep 1
  done
}
bootstrap=$(mktemp -d "$private/release-bootstrap.XXXXXX")
finish() { touch "$audit/done"; wait || true; rm -rf -- "$bootstrap"; }
on_exit() { local status=$?; finish; printf '%s\n' "$status" > "$audit/status"; }
trap on_exit EXIT
trap 'exit 130' INT TERM
probe public / > "$audit/public.probe" &
probe origin / --resolve "$public_host:443:127.0.0.1" > "$audit/origin.probe" &
if [[ -n ${RELEASE_PROBE_PATH:-} ]]; then
  probe detail "$RELEASE_PROBE_PATH" --resolve "$public_host:443:127.0.0.1" > "$audit/detail.probe" &
fi
rc=0
tar --no-same-owner -xzf "$source_archive" -C "$bootstrap" ./deploy/container/scripts/publish.sh ./deploy/container/scripts/check-demo-static.sh
SITE_ROOT="$root" SOURCE_ARCHIVE_SHA256="$source_sha" ADMIN_ARCHIVE_SHA256="$admin_sha" NGINX_DRAIN_TIMEOUT=180 bash "$bootstrap/deploy/container/scripts/publish.sh" > "$audit/deploy.log" 2>&1 || rc=$?
finish
trap - EXIT INT TERM
tail -n 20 "$audit/deploy.log"
sort "$audit"/*.probe | uniq -c
state > "$audit/after"
if ! cmp "$audit/before" "$audit/after"; then
  echo 'Data container identity or start time changed' >&2
  rc=1
fi
printf '%s\n' "$rc" > "$audit/status"
printf 'Release exit code: %s; audit: %s\n' "$rc" "$audit"
exit "$rc"
