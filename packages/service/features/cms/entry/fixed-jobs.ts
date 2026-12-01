import { defineSchedule } from "../../../common/schedule/service.ts";

export const cmsFixedTranslationReconcileSchedule = defineSchedule({
  key: "cms.fixed-translation.reconcile",
  revision: 1,
  cron: "* * * * *",
  replaySafety: "idempotent",
});
