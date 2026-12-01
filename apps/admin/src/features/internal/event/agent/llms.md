# Event delivery

Use `/internal/event` to inspect events and subscriber deliveries. `registry-read` returns event keys, versions, and subscriptions. `runtime-read` returns backlog and status counts. Filter `delivery-list` by `eventId`, `eventKey`, `subscriberKey`, and `status`. Pass a listed `id` as `deliveryId` to `delivery-read` for the delivery, attempts, and available original event.

The `stats.total` and `stats.byStatus` fields cover all matching records. `limit` and `nextCursor` paginate details only. The assistant can verify scope and totals through the read-only detail report.

`POST /_/admin/event/delivery-replay` requires `statuses`. Use `deliveryId` for one delivery or `deliveryIds` for a known set. The list takes precedence if both are present. Use `eventId`, `eventKey`, or `subscriberKey` to narrow the match. Supplying only statuses matches deliveries in those states throughout the current Service. Replay restores selected deliveries and events to `recorded` and can rerun subscriber logic. Inspect `replayed`, `dispatched`, `dispatchFailed`, and `waiting`, then verify completion with `delivery-read` and downstream results.
