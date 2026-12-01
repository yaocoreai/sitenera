#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
existing=$(./wp option get elementor_element_cache_ttl 2>/dev/null || true)
restore() {
    if [[ -z "$existing" ]]; then ./wp option delete elementor_element_cache_ttl >/dev/null 2>&1 || true
    else ./wp option update elementor_element_cache_ttl "$existing" >/dev/null; fi
    if docker compose exec -T wp test -f /usr/local/etc/php/conf.d/zz-bench-opcache.ini; then
        docker compose exec -T wp rm /usr/local/etc/php/conf.d/zz-bench-opcache.ini
        docker compose restart wp >/dev/null
    fi
}
trap restore EXIT
routes=(/elementor/ /elementor-large/ /zh/elementor-zh/)
python3 extended.py default "${routes[@]}"
./wp option update elementor_element_cache_ttl disable >&2
python3 extended.py element-cache-off "${routes[@]}"
./wp option update elementor_element_cache_ttl 24 >&2
python3 extended.py element-cache-on "${routes[@]}"
docker compose exec -T wp sh -c 'echo opcache.enable=0 > /usr/local/etc/php/conf.d/zz-bench-opcache.ini'
docker compose restart wp >&2
until curl -fsS -o /dev/null http://127.0.0.1:18765/elementor/; do sleep 1; done
python3 extended.py opcache-off /elementor/ /elementor-large/
