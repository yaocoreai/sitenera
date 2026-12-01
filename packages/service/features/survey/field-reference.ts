import { CmsNotFoundError } from "../cms/service.ts";
import type { CmsFieldReference } from "../cms/extension.ts";
import { listSurveyReferences } from "./reference.ts";

function formRowReference(): CmsFieldReference {
  return {
    resourceType: "survey",
    async get(database, siteId, id) {
      const rows = await this.list(database, siteId, [id]);
      return rows[0] ?? null;
    },
    async list(database, _siteId, ids) {
      const unique = [...new Set(ids)];
      if (!unique.length) return [];
      const found = new Set((await listSurveyReferences(database, unique)).map((row) => row.id));
      if (unique.some((id) => !found.has(id))) throw new CmsNotFoundError("Referenced survey not found");
      return unique.map((id) => ({ reference: "survey", id }));
    },
  };
}

export const surveyReference = formRowReference();
