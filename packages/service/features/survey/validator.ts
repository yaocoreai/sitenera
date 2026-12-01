import { surveyKinds } from "@service/features/survey/survey-kind.ts";
import {
  surveyDuplicatePolicies,
  surveyIdentityPolicies,
  surveyListedRespondentKinds,
  surveyMarks,
  surveyRemarkFilters,
} from "@service/features/survey/survey-record.ts";
import { defineValidator } from "../../common/route/validator.ts";

export const surveyValidator = defineValidator((s) => {
  const page = s.single(s.coerce.integer().min(1)).default(1);
  const pageSize = s.single(s.coerce.integer().min(1).max(100)).default(20);
  const draft = {
    remark: s.string().trim().min(1).max(160),
    kind: s.enum(surveyKinds).optional(),
    identityPolicy: s.enum(surveyIdentityPolicies).optional(),
    duplicatePolicy: s.enum(surveyDuplicatePolicies).optional(),
    notifyEmail: s.string().trim().max(254).nullable().optional(),
    definition: s.unknown(),
  };
  return {
    list: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      kind: s.single(s.enum(surveyKinds)).optional(),
    }),
    resolve: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      ids: s.array(s.string().uuid()).min(1).max(100),
    }),
    read: s.object({ siteId: s.single(s.string().trim().min(1).max(64)).optional(), surveyId: s.single(s.string().uuid()) }),
    create: s.object({ siteId: s.string().trim().min(1).max(64).optional(), key: s.string().trim().min(1).max(64), ...draft }),
    update: s.object({ siteId: s.string().trim().min(1).max(64).optional(), surveyId: s.string().uuid(), ...draft }),
    identity: s.object({ siteId: s.string().trim().min(1).max(64).optional(), surveyId: s.string().uuid() }),
    settingsRead: s.object({ siteId: s.single(s.string().trim().min(1).max(64)).optional() }),
    settingsUpdate: s.object({ siteId: s.string().trim().min(1).max(64).optional() }).catchall(s.unknown()),
    submissions: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      surveyId: s.single(s.string().uuid()).optional(),
      page,
      pageSize,
      keyword: s.single(s.string().trim().max(160)).optional(),
      mark: s.single(s.enum(surveyMarks)).optional(),
      remark: s.single(s.enum(surveyRemarkFilters)).optional(),
      accountId: s.single(s.string().trim().min(1).max(36)).optional(),
      kind: s.single(s.enum(surveyListedRespondentKinds)).optional(),
    }),
    submissionMark: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      id: s.string().uuid(),
      mark: s.enum(surveyMarks),
    }),
    submissionRemark: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      id: s.string().uuid(),
      remark: s.string().trim().max(2000),
    }),
    submissionDelete: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      id: s.string().uuid(),
    }),
    submission: s.object({ siteId: s.single(s.string().trim().min(1).max(64)).optional(), submissionId: s.single(s.string().uuid()) }),
    fileUrl: s.object({ siteId: s.string().trim().min(1).max(64).optional(), claimId: s.string().uuid() }),
    respondents: s.object({ siteId: s.single(s.string().trim().min(1).max(64)).optional() }),
    activity: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      from: s.single(s.string().date()),
      to: s.single(s.string().date()),
    }),
    submit: s.object({
      surveyId: s.string().uuid(),
      clientToken: s.string().uuid(),
      ticket: s.string().trim().min(1).max(512),
      pagePath: s.string().trim().min(1).max(686),
      locale: s.string().trim().min(2).max(35),
      blockId: s.string().trim().max(64).optional(),
      entryId: s.string().uuid().optional(),
      answers: s.array(s.object({
        key: s.string().trim().min(1).max(64),
        text: s.string().max(10_000).optional(),
        number: s.number().optional(),
        option: s.string().max(64).optional(),
        options: s.array(s.string().max(64)).max(40).optional(),
      })).max(40),
    }),
  };
});
