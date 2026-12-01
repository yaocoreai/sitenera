<?php
add_action('init', static function () {
    register_post_type('bench_item', ['public' => false]);
});
add_filter('the_content', static function ($content) {
    if (!is_page('blocks') || !isset($_GET['bench_items'])) {
        return $content;
    }
    $count = max(1, min(40, (int) $_GET['bench_items']));
    $shape = ($_GET['bench_meta'] ?? '') === 'batch' ? 'batch' : 'lazy';
    $query = new WP_Query([
        'post_type' => 'bench_item',
        'post_status' => 'publish',
        'posts_per_page' => $count,
        'orderby' => 'ID',
        'order' => 'ASC',
        'no_found_rows' => true,
        'update_post_term_cache' => false,
        'update_post_meta_cache' => $shape === 'batch',
    ]);
    $content .= '<ul data-bench-items="' . count($query->posts) . '">';
    foreach ($query->posts as $post) {
        $content .= '<li>' . esc_html(get_post_meta($post->ID, 'bench_label', true)) . '</li>';
    }
    return $content . '</ul>';
});
