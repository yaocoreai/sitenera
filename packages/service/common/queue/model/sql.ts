export const queueJobActiveDedupePredicate =
  "dedupe_key is not null and status in ('recorded','dispatch_failed','dispatching','dispatched','running','consume_failed','unknown_outcome')";

export const queueJobReadyPredicate = "status in ('recorded', 'dispatch_failed', 'consume_failed')";
