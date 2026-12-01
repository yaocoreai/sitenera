#!/usr/bin/env bash
# The caller holds the deployment lock.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
private=${ROLL_PRIVATE:-/www/server/sitenera}
project=${ROLL_PROJECT:?Set ROLL_PROJECT for the target deployment}
WEB_PORT=${WEB_PORT:-19482}
WEB2_PORT=${WEB2_PORT:-19484}
WEB3_PORT=${WEB3_PORT:-19485}
ADMIN_PORT=${ADMIN_PORT:-19483}
NGINX_BIN=${NGINX_BIN:-/www/server/nginx/sbin/nginx}
NGINX_PIDFILE=${NGINX_PIDFILE:-/www/server/nginx/logs/nginx.pid}
NGINX_INCLUDE=${NGINX_INCLUDE:-/www/server/panel/vhost/nginx/$project-upstreams.conf}
export WEB2_PORT WEB3_PORT
. "$here/upstreams.sh"
override=$private/application-images.yml
args=(-f "${SITE_ROOT:-/www/wwwroot/sitenera}/deploy/container/docker-compose.yml")
args+=(-f "$override")
dc() {
  # Return the Compose exit status so the caller's ERR rollback can handle a failure.
  local status=0
  docker compose -p "$project" --env-file "$private/compose.env" "${args[@]}" "$@" || status=$?
  return "$status"
}
image_of() { docker inspect -f '{{.Config.Image}}' "$project-$1"; }
images() {
  local tmp
  tmp=$(mktemp "$private/images.XXXXXX") || return 1
  printf 'services:\n  web:\n    image: "%s"\n  web-2:\n    image: "%s"\n  admin:\n    image: "%s"\n' "$1" "$2" "$3" > "$tmp" && mv "$tmp" "$override"
}
healthy() {
  local status
  status=$(curl --noproxy '*' --fail --silent --show-error --max-time 12 -H "Host: $ROLL_SITE_HOST" "http://127.0.0.1:$1${ROLL_HEALTH_PATH:-/}" -o /dev/null -w "%{http_code}") && [[ "$status" == 200 ]]
}
state() {
  for s in mysql redis duckdb; do docker inspect -f '{{.Id}} {{.State.StartedAt}}' "$project-$s-1" || return 1; done
}
: "${ROLL_SITE_HOST:?Set ROLL_SITE_HOST for the origin health check}"
before=$(state)
one=$(image_of web-1)
adm=$(image_of admin-1)
healthy "$WEB_PORT"
case "${1:-}" in
  install)
    two=$one
    if docker inspect "$project-web-2" >/dev/null 2>&1; then two=$(image_of web-2); fi
    images "$one" "$two" "$adm"
    dc config --quiet
    dc up -d --no-deps --wait web-2
    healthy "$WEB2_PORT"
    route "$WEB_PORT" "$WEB2_PORT"
    ;;
  release)
    test "$#" = 3
    two=$(image_of web-2)
    healthy "$WEB2_PORT"
    docker image inspect "$2" "$3" >/dev/null
    backup=$(mktemp -d "$private/backup/rolling.XXXXXX")
    cp -p "$override" "$backup/application-images.yml"
    cp -p "$NGINX_INCLUDE" "$backup/upstreams.conf"
    touched2=0; touched1=0; touched_admin=0
    rollback() {
      trap - EXIT INT TERM
      set -e
      rollback_failed() { echo "Automatic rollback failed; inspect container images and Nginx upstreams. Backup: $backup" >&2; }
      trap rollback_failed ERR
      images "$one" "$two" "$adm"
      if (( touched1 )); then
        healthy "$WEB2_PORT"
        route "$WEB2_PORT"
        dc up -d --no-deps --wait web; healthy "$WEB_PORT"
      fi
      if (( touched2 )); then
        healthy "$WEB_PORT"; route "$WEB_PORT"
        dc up -d --no-deps --wait web-2; healthy "$WEB2_PORT"
      fi
      cp -p "$backup/upstreams.conf" "$NGINX_INCLUDE"
      "$NGINX_BIN" -t && "$NGINX_BIN" -s reload || { rollback_failed; exit 1; }
      if (( touched_admin )); then dc up -d --no-deps --wait admin; fi
      cp -p "$backup/application-images.yml" "$override"
      [[ "$before" == "$(state)" ]]
      trap - ERR
      echo "Restored previous release. Backup: $backup" >&2
      exit 1
    }
    trap rollback EXIT
    trap 'exit 1' INT TERM
    images "$2" "$2" "$3"
    dc config --quiet
    route "$WEB_PORT"
    touched2=1
    dc up -d --no-deps --wait web-2
    healthy "$WEB2_PORT"
    route "$WEB2_PORT"
    touched1=1
    dc up -d --no-deps --wait web
    healthy "$WEB_PORT"
    route "$WEB_PORT" "$WEB2_PORT"
    touched_admin=1
    dc up -d --no-deps --wait admin
    adminpage=$(curl --noproxy '*' -fsS --max-time 12 "http://127.0.0.1:$ADMIN_PORT/")
    [[ "$adminpage" == *'Sitenera admin console'* ]]
    [[ "$before" == "$(state)" ]]
    trap - EXIT INT TERM
    ;;
  *) exit 2;;
esac
[[ "$before" == "$(state)" ]]
if [[ $(docker inspect -f '{{.State.Running}}' "$project-web-3" 2>/dev/null) == true ]]; then
  docker stop "$project-web-3"
fi
echo 'All Web instances ready; data container identities and start times verified.'
