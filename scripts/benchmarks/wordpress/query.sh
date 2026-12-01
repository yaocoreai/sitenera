#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
restore() {
    ./wp redis enable >&2
}
trap restore EXIT
docker compose exec -T wp ln -sf /bench/query-fixture.php wp-content/mu-plugins/query-fixture.php
./wp eval-file /bench/query-seed.php
./wp redis disable >&2
cases=()
for type in lazy batch; do
    for size in 1 10 40; do
        cases+=("/blocks/?bench_items=$size&bench_meta=$type")
    done
done
python3 extended.py query-local /blocks/ "${cases[@]}"
./wp redis enable >&2
python3 extended.py query-redis /blocks/ "${cases[@]}"
