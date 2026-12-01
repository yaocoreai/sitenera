<?php
foreach ([
    ['name' => 'English', 'slug' => 'en', 'locale' => 'en_US', 'rtl' => 0, 'flag' => 'us'],
    ['name' => '简体中文', 'slug' => 'zh', 'locale' => 'zh_CN', 'rtl' => 0, 'flag' => 'cn'],
] as $language) {
    $result = PLL()->model->add_language($language);
    if (is_wp_error($result)) {
        WP_CLI::error($result);
    }
}
