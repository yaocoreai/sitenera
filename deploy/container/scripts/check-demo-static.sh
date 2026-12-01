#!/usr/bin/env bash
set -euo pipefail
root=${1:?Expected source directory}
for directory in "$root/apps/sitenera/public" "$root/apps/admin/src/public"; do
  [[ -d "$directory" || -L "$directory" ]] || continue
  find "$directory" -type l -exec bash -c '
    for link; do
      target=$(realpath "$link" 2>/dev/null) || target=$(readlink "$link") || exit 1
      if [[ "/$target" =~ /deploy/(demo|\.demo-publish|\.demo-build-[^/]+)(/|$)|/packages/(platform/demo|platform/theme/(catalog-dev|template-loader-dev|mock|mock-data)\.ts|[^/]+/mocks)(/|$) ]]; then
        printf "Demo artifact in production static files: %s\n" "$link" >&2
        exit 1
      fi
    done
  ' bash {} +
  if matches=$(grep -RalF -- '<!-- sitenera:theme-demo -->' "$directory"); then
    printf 'Demo artifact in production static files:\n%s\n' "$matches" >&2
    exit 1
  else
    status=$?
    [[ "$status" -eq 1 ]] || exit "$status"
  fi
done
