const persistedInstantLike = "____-__-__T__:__:__.___Z";

export function normalizeTimestamp(value: string, name: string) {
  const timestamp = new Date(value);
  if (!Number.isFinite(timestamp.getTime())) throw new TypeError(`Invalid ${name}`);
  return timestamp.toISOString();
}

export const backgroundWaitingStatuses =
  "('recorded','dispatch_failed','dispatching','dispatched','consume_failed','running')";

export const backgroundStaleUpdatedAt = `(updated_at<? or ${unreadableInstant("updated_at")})`;
export const backgroundStaleDispatch =
  `(status in ('dispatching','dispatched') and ${backgroundStaleUpdatedAt} and available_at<=?)`;

export const backgroundStaleLease =
  `(lease_until is null or lease_until<=? or ${unreadableInstant("lease_until")})`;

export function observedBackgroundAttempt(attemptId: string | null | undefined) {
  return attemptId == null
    ? { predicate: "current_attempt_id is null", bindings: [] }
    : { predicate: "current_attempt_id=?", bindings: [attemptId] };
}

export const backgroundRecoverableFirst =
  `case when ${unreadableInstant("updated_at")} or (status='running' and (lease_until is null or ${unreadableInstant("lease_until")})) then 0 else 1 end`;

export const backgroundRecoverableScheduleFirst =
  `case when lease_until is null or ${unreadableInstant("lease_until")} then 0 else 1 end`;

export function unreadableInstant(column: string) {
  const nonDigit = (start: number) =>
    "substr(" + column + "," + String(start) + ",1) not between '0' and '9'";
  const nonDigits = [1, 2, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16, 18, 19, 21, 22, 23]
    .map(nonDigit)
    .join(" or ");
  return (
    "(" +
    column +
    " not like '" +
    persistedInstantLike +
    "' or " +
    nonDigits +
    " or substr(" +
    column +
    ",6,2) not between '01' and '12' or substr(" +
    column +
    ",9,2) not between '01' and '31' or substr(" +
    column +
    ",12,2) not between '00' and '23' or substr(" +
    column +
    ",15,2) not between '00' and '59' or substr(" +
    column +
    ",18,2) not between '00' and '59')"
  );
}
