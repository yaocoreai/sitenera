#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
action=${1:?Expected pack or deploy}
shift
case "$action" in
  pack) exec bash "$here/update.sh" pack "$@";;
  deploy) [[ $# == 0 ]]; exec bash "$here/publish.sh";;
  *) exit 2;;
esac
