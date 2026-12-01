<?php
$widgets = (int) ($args[0] ?? 8);
$slug = $args[1] ?? 'elementor';
$lang = $args[2] ?? 'en';
$is_elementor = $widgets > 0;
$title = $lang === 'zh' ? '产品介绍' : 'Product overview';
$body = $lang === 'zh' ? '查看产品详情并联系我们。' : 'Explore the product and contact our team.';
$html = '';
$elements = [];
for ($i = 0; $i < max($widgets, 8); $i++) {
    $heading = $i % 4 === 0;
    $content = $heading ? $title . ' ' . ($i + 1) : $body;
    $html .= $heading ? "<!-- wp:heading --><h2 class=\"wp-block-heading\">$content</h2><!-- /wp:heading -->" :
        "<!-- wp:paragraph --><p>$content</p><!-- /wp:paragraph -->";
    $elements[] = [
        'id' => substr(md5("$slug-$i"), 0, 7),
        'elType' => 'widget',
        'widgetType' => $heading ? 'heading' : 'text-editor',
        'settings' => $heading ? ['title' => $content] : ['editor' => "<p>$content</p>"],
        'elements' => [],
    ];
}
$id = wp_insert_post([
    'post_type' => 'page',
    'post_status' => 'publish',
    'post_title' => $title,
    'post_name' => $slug,
    'post_content' => $is_elementor ? '' : $html,
], true);
if (is_wp_error($id)) {
    WP_CLI::error($id);
}
if ($is_elementor) {
    $tree = [[
        'id' => substr(md5($slug), 0, 7),
        'elType' => 'container',
        'settings' => [],
        'elements' => $elements,
    ]];
    update_post_meta($id, '_elementor_data', wp_slash(wp_json_encode($tree, JSON_UNESCAPED_UNICODE)));
    update_post_meta($id, '_elementor_edit_mode', 'builder');
    update_post_meta($id, '_elementor_template_type', 'wp-page');
    update_post_meta($id, '_elementor_version', ELEMENTOR_VERSION);
}
if (function_exists('pll_set_post_language')) {
    pll_set_post_language($id, $lang);
}
echo "$id\n";
