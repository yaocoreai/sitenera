#!/usr/bin/env bash
set -euo pipefail
: "${SERVICE_ORIGINS:?Set SERVICE_ORIGINS for the Admin build}"
source_archive=${1:?Expected source archive}
out=${2:?Expected output archive}
[[ $# == 2 && -f "$source_archive" ]] || exit 2
source_archive=$(cd "$(dirname "$source_archive")" && pwd)/$(basename "$source_archive")
out=$(cd "$(dirname "$out")" && pwd)/$(basename "$out")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/source" "$work/artifact" "$work/artifact/agent"
shasum -a 256 "$source_archive" | awk '{print $1}' > "$work/artifact/source.sha256"
tar -xzf "$source_archive" -C "$work/source"
cd "$work/source"
npm ci --cache "$work/npm-cache"
npm run build:container --prefix apps/admin
cp apps/admin/package.json apps/admin/src/features/admin/agent/{route.ts,node.ts,container.mjs} apps/admin/.agent-build/container.json "$work/artifact/agent/"
cp apps/admin/scripts/start-container.sh deploy/container/admin/default.conf.template "$work/artifact/"
cp -R deploy/container/admin/html "$work/artifact/html"
tmp=$(mktemp "${out}.XXXXXX")
trap 'rm -rf -- "$work"; rm -f -- "$tmp"' EXIT
COPYFILE_DISABLE=1 tar --exclude='._*' -czf "$tmp" -C "$work/artifact" agent html start-container.sh default.conf.template source.sha256
mv "$tmp" "$out"
printf 'Admin archive: %s\n' "$out"
shasum -a 256 "$out"
