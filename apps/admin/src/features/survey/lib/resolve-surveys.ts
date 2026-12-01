import type { QueryClient } from "@tanstack/react-query";

import { surveyApi, type SurveyResolveItem } from "@admin/api/modules/survey";
import { resolveCached } from "@admin/common/query/resolve-cached";

export function surveyResolveScope(siteId: string) {
  return ["survey-definition", siteId] as const;
}

export function loadSurveyReferences(siteId: string) {
  return (ids: readonly string[]) => surveyApi.definition.resolve({ siteId, ids });
}

export function resolveSurveyReferences(client: QueryClient, siteId: string, ids: readonly string[]) {
  return resolveCached<SurveyResolveItem>(client, {
    scope: surveyResolveScope(siteId),
    ids,
    load: loadSurveyReferences(siteId),
    idOf: (item) => item.id,
  });
}
