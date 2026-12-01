EXPLAIN SELECT post_id, meta_key, meta_value
FROM wp_postmeta WHERE post_id IN (5,7,8,9,10,11) ORDER BY meta_id ASC;
EXPLAIN SELECT ID FROM wp_posts
WHERE post_type='page' AND post_status='publish' ORDER BY post_date DESC LIMIT 10;
EXPLAIN SELECT p.ID FROM wp_posts p
JOIN wp_postmeta pm ON pm.post_id=p.ID
WHERE p.post_type='page' AND pm.meta_key='_elementor_edit_mode'
AND pm.meta_value LIKE '%builder%' ORDER BY p.post_date DESC LIMIT 10;
