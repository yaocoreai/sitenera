#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/bench"

fetch() {
    local url=$1 file=$2 hash=$3
    if [[ ! -f "$file" ]]; then
        curl -fL --retry 2 --connect-timeout 10 --max-time 180 "$url" -o "$file.download"
        mv "$file.download" "$file"
    fi
    printf '%s  %s\n' "$hash" "$file" | shasum -a 256 -c -
}

fetch https://downloads.wordpress.org/plugin/elementor.4.4.2.zip elementor.zip e767e637b89254293a219d4a3e3f2db0140e392de18b027df1585cf90c4a3ed5
fetch https://downloads.wordpress.org/plugin/polylang.3.9.2.zip polylang.zip 90d695711f642efd942d9b7ce25698827b7332a7b26222dfd21719c300e5f9cb
fetch https://downloads.wordpress.org/plugin/redis-cache.3.0.2.zip redis-cache.zip 89dc9553b5014d2f752b8cc6d945a5117974eb92225f6cfe15618b7f275ec31f
fetch https://downloads.wordpress.org/translation/core/7.1.5/zh_CN.zip zh_CN.zip 8d10e63224a4c49d875637f3231a2da9c990d9a8d26f8174b8d2ba8e1a03c875
fetch https://github.com/wp-cli/wp-cli/releases/download/v2.12.0/wp-cli-2.12.0.phar wp-cli.phar ce34ddd838f7351d6759068d09793f26755463b4a4610a5a5c0a97b68220d85c
