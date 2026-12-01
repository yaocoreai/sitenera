import { surveyKindFact, type SurveyKind } from "@service/features/survey/survey-kind.ts";
import { cmsSiteOwnerId } from "../cms/service.ts";
import { mergeDefinition, parseCopy, parseStructure } from "./document.ts";

export type { SurveyKind };

export type DefinitionRow = {
  id: string;
  key: string;
  remark: string;
  kind: SurveyKind;
  status: string;
  identity_policy: string;
  duplicate_policy: string;
  notify_email: string | null;
  structure_json: string;
  copy_json: string;
  created_at: string;
  updated_at: string;
};

export const surveyDefinitionSource = `
  select id, key, remark, 'collection' as kind, status, identity_policy, duplicate_policy, notify_email, structure_json, copy_json, created_at, updated_at
  from survey_collection_definitions
  union all
  select id, key, remark, 'survey' as kind, status, identity_policy, duplicate_policy, notify_email, structure_json, copy_json, created_at, updated_at
  from survey_definitions
`;

export function definitionTable(kind: SurveyKind) {
  return surveyKindFact(kind).definitionTable;
}

export function presentDefinition(row: DefinitionRow) {
  const structure = parseStructure(row.structure_json);
  const copy = parseCopy(row.copy_json);
  return {
    id: row.id,
    siteId: cmsSiteOwnerId,
    key: row.key,
    remark: row.remark,
    kind: row.kind,
    status: row.status,
    identityPolicy: row.identity_policy,
    duplicatePolicy: row.duplicate_policy,
    notifyEmail: row.notify_email,
    notifications: copy.notifications,
    updatedAt: row.updated_at,
    createdAt: row.created_at,
    definition: mergeDefinition(structure, copy),
  };
}
