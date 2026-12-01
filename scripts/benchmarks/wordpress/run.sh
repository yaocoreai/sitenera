#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
until docker compose exec -T db healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1 && docker compose exec -T wp test -f /var/www/html/wp-config.php; do sleep 2; done

./wp core install --url=http://127.0.0.1:18765 --title='WordPress Benchmark' --admin_user=bench --admin_password='bench-local-only' --admin_email=bench@example.test --skip-email
./wp rewrite structure '/%postname%/' --hard
docker compose exec -T wp sh -c "mkdir -p wp-content/mu-plugins; ln -sf /bench/metrics.php wp-content/mu-plugins/bench.php; cat > .htaccess" <<'REWRITE'
RewriteEngine On
RewriteCond %{REQUEST_FILENAME} !-f
RewriteCond %{REQUEST_FILENAME} !-d
RewriteRule . /index.php [L]
REWRITE
./wp plugin install /bench/elementor.zip /bench/polylang.zip /bench/redis-cache.zip
./wp plugin activate redis-cache
plain=$(./wp eval-file /bench/seed.php 0 blocks en)
measure() {
    local stage=$1
    shift
    ./wp redis disable || true
    python3 sample.py "$stage" local "$@" | tee -a results.jsonl
    ./wp redis enable
    python3 sample.py "$stage" redis-cold "$@" | tee -a results.jsonl
    python3 sample.py "$stage" redis-warm "$@" | tee -a results.jsonl
}
: > results.jsonl
measure core /blocks/
./wp plugin activate elementor
small=$(./wp eval-file /bench/seed.php 8 elementor en)
large=$(./wp eval-file /bench/seed.php 40 elementor-large en)
measure elementor /blocks/ /elementor/ /elementor-large/
./wp plugin activate polylang
docker compose exec -T --user www-data wp php -r '$zip = new ZipArchive(); if ($zip->open("/bench/zh_CN.zip") !== true || !$zip->extractTo("wp-content/languages")) { exit(1); }'
./wp eval-file /bench/languages.php
zhplain=$(./wp eval-file /bench/seed.php 0 blocks-zh zh)
zhsmall=$(./wp eval-file /bench/seed.php 8 elementor-zh zh)
zhlarge=$(./wp eval-file /bench/seed.php 40 elementor-large-zh zh)
./wp eval "foreach ([[$plain,$zhplain],[$small,$zhsmall],[$large,$zhlarge]] as [\$en, \$zh]) { pll_set_post_language(\$en, 'en'); pll_save_post_translations(['en'=>\$en,'zh'=>\$zh]); } flush_rewrite_rules();"
./wp eval 'foreach(get_pages() as $p) { echo $p->ID . " " . pll_get_post_language($p->ID) . " " . get_permalink($p) . PHP_EOL; }'
measure polylang /blocks/ /elementor/ /elementor-large/ /zh/blocks-zh/ /zh/elementor-zh/ /zh/elementor-large-zh/
python3 sample.py polylang page /elementor/ /zh/elementor-zh/ | tee -a results.jsonl
./wp core version
./wp plugin list
