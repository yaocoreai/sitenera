#!/usr/bin/env bash
set -euo pipefail

container=${1:?Expected Redis container}
database=${2:?Expected cache database number}
namespace=${3:?Expected Redis application namespace}
budget_mib=${4:?Expected snapshot budget in MiB}
mode=${5:---dry-run}
[[ $# -le 5 && $database =~ ^[0-9]+$ && $namespace =~ ^[[:alnum:]_.-]+$ &&
   $budget_mib =~ ^[1-9][0-9]{0,5}$ && ( $mode == --dry-run || $mode == --apply ) ]]

docker exec -i "$container" sh -s -- "$database" "${namespace}:cache:public-page-snapshot:" "$((budget_mib * 1048576))" "$mode" <<'REDIS_SHELL'
set -eu
database=$1
prefix=$2
budget=$3
mode=$4
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

candidate='
local function age(key)
  local suffix = key:sub(#ARGV[1] + 1)
  if key:sub(1,#ARGV[1]) ~= ARGV[1] or
     not (suffix:match("^v1:%x+$") or suffix:match("^v2:%x+:[%w_:%-]+$") or suffix:match("^archive:v2:%x+$")) or
     redis.call("PTTL",key) <= 0 then return nil end
  if redis.call("TYPE",key).ok ~= "string" then return nil end
  return redis.call("OBJECT","IDLETIME",key)
end
'
scan=$candidate'
local page = redis.call("SCAN",ARGV[2],"MATCH",ARGV[1].."*","COUNT","256")
local result = {page[1]}
for _,key in ipairs(page[2]) do
  local idle = age(key)
  if idle then
    local bytes = redis.call("MEMORY","USAGE",key)
    if bytes then result[#result+1] = key.." "..idle.." "..bytes end
  end
end
return result
'
remove=$candidate'
local removed, bytes = 0, 0
for i=1,#KEYS do
  local idle = age(KEYS[i])
  if idle and idle > 0 and idle >= tonumber(ARGV[i+1]) then
    local size = redis.call("MEMORY","USAGE",KEYS[i]) or 0
    removed = removed + redis.call("UNLINK",KEYS[i])
    bytes = bytes + size
  end
end
return {removed,bytes}
'
cursor=0
while :; do
  response=$(redis-cli -e --raw -n "$database" EVAL_RO "$scan" 0 "$prefix" "$cursor")
  cursor=$(printf '%s\n' "$response" | head -n 1)
  case "$cursor" in ''|*[!0-9]*) exit 1;; esac
  printf '%s\n' "$response" | tail -n +2 >> "$work/snapshot-keys"
  [ "$cursor" != 0 ] || break
  sleep 0.03
done

awk '!seen[$1]++ && NF == 3 { print }' "$work/snapshot-keys" > "$work/unique"
total=$(awk '{ total+=$3 } END { printf "%.0f\n", total }' "$work/unique")
printf 'Snapshot bytes=%s budget=%s mode=%s\n' "$total" "$budget" "$mode"
[ "$total" -gt "$budget" ] || exit 0
LC_ALL=C sort -k2,2nr -k3,3nr "$work/unique" |
  awk -v excess="$((total - budget))" '$2 > 0 && selected < excess { print; selected+=$3 }' > "$work/trim"
if [ "$mode" = --dry-run ]; then
  awk '{ bytes+=$3 } END { printf "Eligible to trim keys=%s bytes=%.0f\n", NR, bytes }' "$work/trim"
  exit 0
fi

removed=0
released=0
trim_batch() {
  count=$(( $# / 2 ))
  keys=
  ages=
  while [ "$#" -gt 0 ]; do
    keys="$keys $1"
    ages="$ages $2"
    shift 2
  done
  # Candidate keys are validated to contain only the configured prefix and version tokens.
  result=$(redis-cli -e --raw -n "$database" EVAL "$remove" "$count" $keys "$prefix" $ages)
  set -- $result
  [ "$#" -eq 2 ]
  removed=$((removed+$1))
  released=$((released+$2))
}
set --
while read -r key idle bytes; do
  set -- "$@" "$key" "$idle"
  if [ "$#" -ge 32 ]; then
    trim_batch "$@"
    set --
    sleep 0.04
  fi
done < "$work/trim"
if [ "$#" -gt 0 ]; then
  trim_batch "$@"
fi
printf 'Trimmed snapshot keys=%s estimated_bytes=%s\n' "$removed" "$released"
REDIS_SHELL
