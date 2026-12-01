import type { QueryClient } from "@tanstack/react-query";

import { surveyKind, surveyKindFact } from "./types/survey-kind";
import { resolveSurveyReferences } from "./lib/resolve-surveys";

export const surveyColumnResourceLabels = {
  resource: "survey",
  async resolve(client: QueryClient, siteId: string, ids: readonly string[]) {
    const items = await resolveSurveyReferences(client, siteId, ids);
    const resolved = new Map<string, { label: string; detail?: string }>();
    for (const item of items) {
      const remark = item.remark.trim();
      const key = item.key.trim();
      const known = surveyKind(item.kind);
      const kind = known ? surveyKindFact(known).label : undefined;
      const status = item.status.trim();
      const detail = [key, kind, status].filter((part) => part?.trim()).join(" · ");
      resolved.set(item.id, {
        label: remark || item.id,
        ...(detail ? { detail } : {}),
      });
    }
    return resolved;
  },
};
