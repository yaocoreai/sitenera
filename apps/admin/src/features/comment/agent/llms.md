# Comments, moderation, and activity

Use `/comment`, `/comment/activity`, and `/comment/settings` to manage configuration and moderation. Read settings to verify the target type and moderation rules. Use lists and activity to find the comment and its thread, then update flags, moderate, or delete by ID.

Comment activity aggregates comments and replies in the current Service over a date range. Site selection controls related links. The activity API accepts only `from`, `to`, and `timeZone`.

Verify the thread and parent comment when creating or replying. Moderation and deletion can change public content. Query the same scope afterward and check the public thread as needed. Site-wide comment settings apply independently of individual comment changes.
