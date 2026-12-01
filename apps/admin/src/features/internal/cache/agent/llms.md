# Service cache

Use `/internal/cache` to inspect and clear Service caches. List keys by namespace before reading individual values. Use delete or delete-batch for identified keys. Clear affects the entire current cache, including any page cache, sessions, and Agent tokens stored there. Confirm deployment and scope first. Query again afterward and check whether ordinary requests can reach their origin when needed.
