import {
  surveyDefinitionStatuses,
  surveyDeliveryChannels,
  surveyDeliveryStatuses,
  surveyIdentityPolicies,
  surveyMarks,
  surveyRespondentAccountFact,
  surveyRespondentKinds,
  surveySessionStatuses,
} from "@service/features/survey/survey-record.ts";
import { surveyKindFact, surveyKinds, type SurveyKind } from "@service/features/survey/survey-kind.ts";
import {
  surveyQuestionFacts,
  surveyQuestionTypes,
  type SurveyQuestionType,
} from "@service/features/survey/survey-question.ts";
import { schema } from "@platform/database/schema.ts";
import { type TableDefinition } from "@platform/database/definition.ts";

function quotedList(values: readonly string[]) {
  return values.map((value) => `'${value}'`).join(",");
}

function sqlIn(column: string, values: readonly string[]) {
  return `${column} in (${quotedList(values)})`;
}

function sqlMatch(column: string, values: readonly string[]) {
  return values.length === 1 ? `${column} = '${values[0]}'` : sqlIn(column, values);
}

function typesWhere(match: (type: SurveyQuestionType) => boolean) {
  return surveyQuestionTypes.filter(match);
}

function answerOf(type: SurveyQuestionType) {
  return surveyQuestionFacts[type].answer;
}

const textAnswerTypes = typesWhere((type) => answerOf(type) === "text");
const numberAnswerTypes = typesWhere((type) => answerOf(type) === "number");
const singleOptionAnswerTypes = typesWhere(
  (type) => answerOf(type) === "option" && !surveyQuestionFacts[type].multiWhenManyOptions,
);
const multiOptionAnswerTypes = typesWhere(
  (type) => answerOf(type) === "option" && surveyQuestionFacts[type].multiWhenManyOptions,
);
const rankAnswerTypes = typesWhere((type) => answerOf(type) === "rank");
const fileAnswerTypes = typesWhere((type) => answerOf(type) === "file");
const surveyAnswerTypes = [
  ...textAnswerTypes,
  ...numberAnswerTypes,
  ...singleOptionAnswerTypes,
  ...multiOptionAnswerTypes,
  ...rankAnswerTypes,
  ...fileAnswerTypes,
];

type StoredAnswer = Exclude<(typeof surveyQuestionFacts)[SurveyQuestionType]["answer"], "display">;
type StoredAnswersAreCovered = StoredAnswer extends "text" | "number" | "option" | "rank" | "file"
  ? "text" | "number" | "option" | "rank" | "file" extends StoredAnswer
    ? true
    : never
  : never;
const storedAnswersAreCovered: StoredAnswersAreCovered = true;
void storedAnswersAreCovered;

function answerNulls(type: SurveyQuestionType) {
  const answer = answerOf(type);
  if (answer === "text" || answer === "rank") return "value_number is null and value_option is null";
  if (answer === "number") return "value_text is null and value_option is null";
  if (answer === "option") return "value_text is null and value_number is null";
  if (answer === "file") return "value_text is null and value_number is null and value_option is null";
  throw new Error(`Survey ${type} is not stored as an answer`);
}

function answerTypeClause(types: readonly SurveyQuestionType[]) {
  return `(${sqlMatch("question_type", types)} and ${answerNulls(types[0])})`;
}

function surveyAnswerValueExpression() {
  return [
    answerTypeClause([...textAnswerTypes, ...rankAnswerTypes]),
    answerTypeClause(numberAnswerTypes),
    answerTypeClause(singleOptionAnswerTypes),
    ...multiOptionAnswerTypes.map((type) => answerTypeClause([type])),
    ...fileAnswerTypes.map((type) => answerTypeClause([type])),
  ].join(" or ");
}

function accountClause(account: "member" | "guest", present: boolean) {
  const column = account === "member" ? "member_account_id" : "guest_account_id";
  return `${column} is ${present ? "not null" : "null"}`;
}

function respondentExpression() {
  return surveyRespondentKinds
    .map((kind) => {
      const fact = surveyRespondentAccountFact(kind);
      const present = { member: fact.memberAccount, guest: fact.guestAccount };
      const first = accountClause(fact.firstAccount, present[fact.firstAccount]);
      const secondAccount = fact.firstAccount === "member" ? "guest" : "member";
      const second = accountClause(secondAccount, present[secondAccount]);
      return `(respondent_kind = '${kind}' and ${first} and ${second})`;
    })
    .join(" or ");
}

function definitionTable(name: string, kind: SurveyKind): TableDefinition {
  return schema.define(name, (t) => [
    t.string("id", 36).ascii().primary(),
    t.string("key", 64).ascii(),
    t.string("remark", 160),
    t.string("status", 16).ascii(),
    t.string("identity_policy", 16).ascii(),
    t.string("duplicate_policy", 16).ascii(),
    t.string("notify_email", 254).nullable(),
    t.text("structure_json"),
    t.text("copy_json"),
    t.string("created_at", 64),
    t.string("updated_at", 64),
    t.unique(["key"], `${name}_key_idx`),
    t.index(["status"], `${name}_status_idx`),
    t.check(`${name}_status_check`, sqlIn("status", surveyDefinitionStatuses)),
    t.check(`${name}_identity_check`, sqlIn("identity_policy", surveyIdentityPolicies)),
    t.check(`${name}_duplicate_check`, sqlIn("duplicate_policy", surveyKindFact(kind).duplicates)),
  ]);
}

export const surveyCollectionTable = definitionTable("survey_collection_definitions", "collection");

export const surveySurveyTable = definitionTable("survey_definitions", "survey");

export const surveySessionTable = schema.define("survey_sessions", (t) => [
  t.string("id", 36).ascii().primary(),
  t.string("survey_kind", 16).ascii(),
  t.string("survey_id", 36).ascii(),
  t.string("status", 16).ascii(),
  t.string("respondent_kind", 16).ascii(),
  t.string("member_account_id", 36).nullable(),
  t.string("guest_account_id", 36).nullable(),
  t.string("visitor_hash", 128).ascii().nullable(),
  t.string("dedupe_key", 160).nullable(),
  t.string("client_token", 36).ascii(),
  t.string("public_code", 16).ascii(),
  t.string("mark", 16).ascii().default("pending"),
  t.string("remark", 2000).nullable(),
  t.string("locale", 35).ascii(),
  t.string("page_path", 686),
  t.string("block_id", 64).nullable(),
  t.string("entry_id", 36).ascii().nullable(),
  t.string("submitted_at", 64),
  t.string("created_at", 64),
  t.string("updated_at", 64),
  t.unique(["survey_id", "client_token"], "survey_sessions_survey_token_idx"),
  t.unique(["public_code"], "survey_sessions_public_code_idx"),
  t.unique(["survey_id", "dedupe_key"], "survey_sessions_survey_dedupe_idx", "dedupe_key is not null"),
  t.index(["survey_id", "submitted_at"], "survey_sessions_survey_submitted_idx"),
  t.index(["submitted_at"], "survey_sessions_submitted_idx"),
  t.index(["mark", "submitted_at"], "survey_sessions_mark_submitted_idx"),
  t.index(["member_account_id"], "survey_sessions_member_idx"),
  t.index(["guest_account_id"], "survey_sessions_guest_idx"),
  t.index(["survey_kind", "survey_id"], "survey_sessions_kind_idx"),
  t.check("survey_sessions_kind_check", sqlIn("survey_kind", surveyKinds)),
  t.check("survey_sessions_status_check", sqlMatch("status", surveySessionStatuses)),
  t.check("survey_sessions_mark_check", sqlIn("mark", surveyMarks)),
  t.check("survey_sessions_respondent_check", sqlIn("respondent_kind", surveyRespondentKinds)),
  t.check("survey_sessions_identity_check", respondentExpression()),
  t.foreign(["member_account_id"], "survey_sessions_member_fk", "member_accounts", ["id"], "restrict"),
  t.foreign(["guest_account_id"], "survey_sessions_guest_fk", "guest_accounts", ["id"], "restrict"),
]);

export const surveyAnswerTable = schema.define("survey_answers", (t) => [
  t.string("id", 36).ascii().primary(),
  t.string("session_id", 36).ascii(),
  t.string("question_key", 64).ascii(),
  t.string("question_type", 16).ascii(),
  t.integer("shown").default(1),
  t.text("value_text").nullable(),
  t.real("value_number").nullable(),
  t.string("value_option", 64).ascii().nullable(),
  t.string("created_at", 64),
  t.string("updated_at", 64),
  t.unique(["session_id", "question_key"], "survey_answers_session_question_idx"),
  t.index(["session_id"], "survey_answers_session_idx"),
  t.check("survey_answers_shown_check", "shown in (0,1)"),
  t.check("survey_answers_type_check", sqlIn("question_type", surveyAnswerTypes)),
  t.check("survey_answers_value_check", surveyAnswerValueExpression()),
  t.foreign(["session_id"], "survey_answers_session_fk", "survey_sessions", ["id"], "cascade"),
]);

export const surveyAnswerOptionTable = schema.define("survey_answer_options", (t) => [
  t.string("id", 36).ascii().primary(),
  t.string("answer_id", 36).ascii(),
  t.string("option_key", 64).ascii(),
  t.integer("sort_order"),
  t.string("created_at", 64),
  t.string("updated_at", 64),
  t.unique(["answer_id", "option_key"], "survey_answer_options_answer_option_idx"),
  t.check("survey_answer_options_sort_order_check", "sort_order >= 0"),
  t.foreign(["answer_id"], "survey_answer_options_answer_fk", "survey_answers", ["id"], "cascade"),
]);

export const surveyAnswerFileTable = schema.define("survey_answer_files", (t) => [
  t.string("id", 36).ascii().primary(),
  t.string("answer_id", 36).ascii(),
  t.string("object_key", 512),
  t.string("content_type", 255).ascii(),
  t.integer("byte_size"),
  t.string("logical_path", 255),
  t.string("created_at", 64),
  t.string("updated_at", 64),
  t.index(["answer_id"], "survey_answer_files_answer_idx"),
  t.check("survey_answer_files_size_check", "byte_size >= 0"),
  t.foreign(["answer_id"], "survey_answer_files_answer_fk", "survey_answers", ["id"], "cascade"),
]);

export const surveyDeliveryTable = schema.define("survey_deliveries", (t) => [
  t.string("id", 36).ascii().primary(),
  t.string("session_id", 36).ascii(),
  t.string("channel", 32).ascii(),
  t.string("status", 16).ascii(),
  t.integer("attempt_count").default(0),
  t.string("email_receipt_id", 36).ascii().nullable(),
  t.string("last_error", 500).nullable(),
  t.string("created_at", 64),
  t.string("updated_at", 64),
  t.unique(["session_id", "channel"], "survey_deliveries_session_channel_idx"),
  t.index(["status"], "survey_deliveries_status_idx"),
  t.check("survey_deliveries_channel_check", sqlIn("channel", surveyDeliveryChannels)),
  t.check("survey_deliveries_status_check", sqlIn("status", surveyDeliveryStatuses)),
  t.foreign(["session_id"], "survey_deliveries_session_fk", "survey_sessions", ["id"], "cascade"),
]);

export const surveyPublicationTable = schema.define("survey_publication_pending", (t) => [
  t.string("survey_id", 36).ascii().primary(),
  t.string("revision", 36).ascii(),
  t.string("updated_at", 64).ascii(),
  t.string("claim_id", 36).ascii().nullable(),
  t.string("claimed_until", 64).ascii().nullable(),
  t.index(["updated_at", "survey_id"], "survey_publication_pending_order_idx"),
]);

export const surveyTables = [
  surveyCollectionTable,
  surveySurveyTable,
  surveySessionTable,
  surveyAnswerTable,
  surveyAnswerOptionTable,
  surveyAnswerFileTable,
  surveyDeliveryTable,
  surveyPublicationTable,
] as const;
