<?php
global $wpdb;
if ($wpdb->get_var("SELECT COUNT(*) FROM $wpdb->posts WHERE post_type = 'bench_item'")) {
    return;
}
$wpdb->query('START TRANSACTION');
for ($i = 1; $i <= 40; $i++) {
    $id = wp_insert_post([
        'post_type' => 'bench_item',
        'post_status' => 'publish',
        'post_title' => "Benchmark item $i",
    ], true, false);
    if (is_wp_error($id) || !add_post_meta($id, 'bench_label', "Item $i")) {
        $wpdb->query('ROLLBACK');
        WP_CLI::error("Unable to seed item $i");
    }
}
$wpdb->query('COMMIT');
