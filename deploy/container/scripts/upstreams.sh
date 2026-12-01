# Rolling traffic handover through the host Nginx.
workers() {
  ps -axo pid=,ppid=,command= | awk -v master="$1" -v mode="${2:-all}" '
    $2 == master && /nginx: worker process/ && (mode == "all" || !/is shutting down/) {print $1}
  '
}
route() {
  local timeout=${NGINX_DRAIN_TIMEOUT:-60}
  if [[ ! $timeout =~ ^[1-9][0-9]*$ ]]; then
    echo 'NGINX_DRAIN_TIMEOUT must be a positive integer in seconds' >&2
    return 1
  fi
  test -f "$NGINX_INCLUDE" && test ! -L "$NGINX_INCLUDE" || return 1
  local master
  master=$(cat "${NGINX_PIDFILE:?Set NGINX_PIDFILE for the active Nginx master}")
  case "$master" in ''|*[!0-9]*) return 1;; esac
  [[ $# -ge 1 ]] || return 1
  local -a draining_ports=()
  local port active found previous_workers previous next
  for port in "$WEB_PORT" "$WEB2_PORT" "$WEB3_PORT"; do
    found=0
    for active in "$@"; do
      if [[ $active == "$port" ]]; then found=1; break; fi
    done
    if [[ $found == 0 ]]; then draining_ports+=("$port"); fi
  done
  # Workers left over from the previous reload may still use the old upstream.
  previous_workers=$(workers "$master") || return 1
  test -n "$previous_workers" || { echo "No Nginx workers for configured master" >&2; return 1; }
  previous=$(mktemp "${NGINX_INCLUDE}.previous.XXXXXX")
  cp -p "$NGINX_INCLUDE" "$previous"
  next=$(mktemp "${NGINX_INCLUDE}.next.XXXXXX")
  cp -p "$NGINX_INCLUDE" "$next"
  {
    printf 'upstream sitenera_web {\n    zone sitenera_web 64k;\n'
    for port in "$@"; do printf '    server 127.0.0.1:%s max_fails=1 fail_timeout=1s;\n' "$port"; done
    printf '}\nupstream sitenera_admin { server 127.0.0.1:%s; }\n' "$ADMIN_PORT"
  } > "$next"
  echo "Prior upstreams saved to $previous"
  mv "$next" "$NGINX_INCLUDE"
  if ! "$NGINX_BIN" -t || ! "$NGINX_BIN" -s reload; then
    cp -p "$previous" "$NGINX_INCLUDE"; "$NGINX_BIN" -t && "$NGINX_BIN" -s reload; return 1
  fi
  # Reload hands over asynchronously. Rebuild once the new workers take over and the old upstream has drained.
  local started=$SECONDS elapsed pid current active_workers connections count port_busy
  local -a new_workers pending_workers port_counts
  echo "Waiting up to ${timeout}s for Nginx reload; draining Web ports: ${draining_ports[*]:-none}"
  while :; do
    current=$(workers "$master") || return 1
    active_workers=$(workers "$master" active) || return 1
    pending_workers=()
    new_workers=()
    for pid in $current; do
      if grep -Fxq "$pid" <<< "$previous_workers"; then pending_workers+=("$pid"); fi
    done
    for pid in $active_workers; do
      if ! grep -Fxq "$pid" <<< "$previous_workers"; then new_workers+=("$pid"); fi
    done
    elapsed=$((SECONDS - started))
    port_counts=()
    if [[ ${#draining_ports[@]} -eq 0 ]]; then
      if [[ ${#new_workers[@]} -gt 0 ]]; then return 0; fi
    elif [[ ${#pending_workers[@]} -eq 0 || $elapsed -ge $timeout ]]; then
      port_busy=0
      for port in "${draining_ports[@]}"; do
        if ! connections=$(ss -tn state established "( dst 127.0.0.1 and dport = :$port )"); then
          echo "Failed to inspect connections for Web port $port; Web containers retained" >&2
          return 1
        fi
        count=$(awk 'NR > 1 {count++} END {print count+0}' <<< "$connections")
        port_counts+=("$port=$count")
        if (( count > 0 )); then port_busy=1; fi
      done
      if [[ ${#new_workers[@]} -gt 0 && ${#pending_workers[@]} -eq 0 && $port_busy == 0 ]]; then return 0; fi
    fi
    if (( elapsed >= timeout )); then
      echo "Nginx cutover timed out after ${elapsed}s; Web containers retained" >&2
      echo "New active worker PIDs: ${new_workers[*]:-none}" >&2
      echo "Remaining old worker PIDs: ${pending_workers[*]:-none}" >&2
      echo "Established connections by draining Web port: ${port_counts[*]:-none}" >&2
      return 1
    fi
    sleep 1
  done
}
