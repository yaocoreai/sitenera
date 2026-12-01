import { defineSchedule } from "../schedule/service.ts";

export const translationReconcileSchedule = defineSchedule({
  key: "translation.reconcile",
  revision: 1,
  cron: "*/5 * * * *",
  replaySafety: "idempotent",
});
