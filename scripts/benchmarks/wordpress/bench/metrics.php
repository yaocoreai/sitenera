<?php
ob_start();
remove_action("shutdown", "wp_ob_end_flush_all", 1);
$bench_cpu_start = getrusage();
add_action('shutdown', static function () use ($bench_cpu_start) {
    if (headers_sent() || is_admin()) {
        return;
    }
    global $wpdb, $wp_object_cache;
    $queries = $wpdb->queries ?? [];
    $cpu_end = getrusage();
    $cpu_ms = 0;
    foreach (['ru_utime', 'ru_stime'] as $kind) {
        $cpu_ms += ($cpu_end[$kind . '.tv_sec'] - $bench_cpu_start[$kind . '.tv_sec']) * 1000;
        $cpu_ms += ($cpu_end[$kind . '.tv_usec'] - $bench_cpu_start[$kind . '.tv_usec']) / 1000;
    }
    $metrics = [
        'php_cpu_ms_from_mu_load' => round($cpu_ms, 3),
        'sql' => $wpdb->num_queries,
        'sql_ms' => round(array_sum(array_column($queries, 1)) * 1000, 3),
        'cache_hits' => $wp_object_cache->cache_hits ?? null,
        'cache_misses' => $wp_object_cache->cache_misses ?? null,
        'php_ms' => round((microtime(true) - $_SERVER['REQUEST_TIME_FLOAT']) * 1000, 3),
        'post' => get_queried_object_id(),
    ];
    header('X-Bench: ' . json_encode($metrics));
    $status = function_exists('opcache_get_status') ? opcache_get_status(false) : false;
    if (!empty($status['memory_usage']['used_memory'])) {
        header('X-Bench-OPcache-Bytes: ' . $status['memory_usage']['used_memory']);
    }
    header('X-Bench-OPcache: ' . (! empty($status['opcache_enabled']) ? 'on' : 'off'));

    if (isset($_SERVER['HTTP_X_BENCH_TRACE'])) {
        $groups = [];
        foreach ($queries as [$query, $seconds, $caller]) {
            preg_match('/^\s*(\w+)/', $query, $operation);
            preg_match('/\b(?:FROM|INTO|UPDATE)\s+`?(\w+)/i', $query, $table);
            $frames = explode(', ', $caller);
            $component = 'WordPress/theme';
            foreach ($frames as $frame) {
                if (str_contains($frame, 'Elementor')) {
                    $component = 'Elementor';
                    break;
                }
                if (str_contains($frame, 'PLL_') || str_contains($frame, 'Polylang')) {
                    $component = 'Polylang';
                    break;
                }
            }
            $key = ($operation[1] ?? '?') . ' ' . ($table[1] ?? '?') . ' ' . $component;
            $groups[$key] = ($groups[$key] ?? 0) + 1;
        }
        arsort($groups);
        header('X-Bench-SQL: ' . json_encode($groups));
    }
}, PHP_INT_MAX);
