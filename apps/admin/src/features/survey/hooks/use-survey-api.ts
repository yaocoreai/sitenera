import { useMemo } from "react";
import { surveyApi } from "@admin/api/modules/survey";
import type { SurveyKind } from "../types/survey-kind.ts";
import type { SurveyListedRespondentKind, SurveyMark } from "../types/survey-record.ts";
import type { SurveyBuilderValues, SurveyRemarkFilter } from "../lib/survey";
import { surveyNotifyEmail, toDefinitionPayload } from "../lib/survey";

export function useSurveyApi(site: {
  activeSiteId: string;
  isLoading: boolean;
  error?: Error;
}) {
  const { activeSiteId, isLoading, error } = site;
  const api = useMemo(() => {
    const requireSiteId = () => {
      if (!activeSiteId) throw new Error("Site could not be loaded");
      return activeSiteId;
    };
    return {
      list: (kind?: SurveyKind) =>
        surveyApi.definition.list({
          siteId: requireSiteId(),
          ...(kind ? { kind } : {}),
        }),
      resolve: (ids: readonly string[]) =>
        surveyApi.definition.resolve({
          siteId: requireSiteId(),
          ids,
        }),
      read: (surveyId: string) =>
        surveyApi.definition.read({
          siteId: requireSiteId(),
          surveyId,
        }),
      create: (values: SurveyBuilderValues) =>
        surveyApi.definition.create({
          siteId: requireSiteId(),
          key: values.key.trim(),
          remark: values.remark.trim(),
          kind: values.kind,
          identityPolicy: values.identityPolicy,
          duplicatePolicy: values.duplicatePolicy,
          notifyEmail: surveyNotifyEmail(values),
          definition: toDefinitionPayload(values),
        }),
      update: (surveyId: string, values: SurveyBuilderValues) =>
        surveyApi.definition.update({
          siteId: requireSiteId(),
          surveyId,
          remark: values.remark.trim(),
          kind: values.kind,
          identityPolicy: values.identityPolicy,
          duplicatePolicy: values.duplicatePolicy,
          notifyEmail: surveyNotifyEmail(values),
          definition: toDefinitionPayload(values),
        }),
      publish: (surveyId: string) =>
        surveyApi.definition.publish({
          siteId: requireSiteId(),
          surveyId,
        }),
      unpublish: (surveyId: string) =>
        surveyApi.definition.unpublish({
          siteId: requireSiteId(),
          surveyId,
        }),
      delete: (surveyId: string) =>
        surveyApi.definition.delete({
          siteId: requireSiteId(),
          surveyId,
        }),
      readSettings: () =>
        surveyApi.settings.read({ siteId: requireSiteId() }),
      updateSettings: (
        value: Omit<
          Parameters<typeof surveyApi.settings.update>[0],
          "siteId"
        >,
      ) =>
        surveyApi.settings.update({
          ...value,
          siteId: requireSiteId(),
        }),
      listRespondents: () =>
        surveyApi.respondent.list({ siteId: requireSiteId() }),
      listSubmissions: (input: {
        surveyId?: string;
        page: number;
        pageSize: number;
        keyword?: string;
        mark?: SurveyMark;
        remark?: SurveyRemarkFilter;
        accountId?: string;
        kind?: SurveyListedRespondentKind;
      }) =>
        surveyApi.submission.list({
          siteId: requireSiteId(),
          page: input.page,
          pageSize: input.pageSize,
          ...(input.surveyId ? { surveyId: input.surveyId } : {}),
          ...(input.keyword ? { keyword: input.keyword } : {}),
          ...(input.mark ? { mark: input.mark } : {}),
          ...(input.remark ? { remark: input.remark } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
          ...(input.kind ? { kind: input.kind } : {}),
        }),
      markSubmission: (input: { id: string; mark: SurveyMark }) =>
        surveyApi.submission.mark({
          siteId: requireSiteId(),
          id: input.id,
          mark: input.mark,
        }),
      remarkSubmission: (input: { id: string; remark: string }) =>
        surveyApi.submission.remark({
          siteId: requireSiteId(),
          id: input.id,
          remark: input.remark,
        }),
      deleteSubmission: (id: string) =>
        surveyApi.submission.delete({
          siteId: requireSiteId(),
          id,
        }),
      createSubmissionFileUrl: (claimId: string) =>
        surveyApi.submission["file-url"].create({
          siteId: requireSiteId(),
          claimId,
        }),
    };
  }, [activeSiteId]);
  return { siteId: activeSiteId, isLoading, error, ...api };
}
