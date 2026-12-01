import type { UniqueStringList } from "@service/features/cms/contract/value-type.ts";
import { surveyKindFacts, type SurveyKind } from "./survey-kind.ts";

export const surveyFieldWidths = [1, 2, 3] as const;
export type SurveyFieldWidth = (typeof surveyFieldWidths)[number];
export const surveyFieldWidthNames = ["1", "2", "3"] as const;
type FieldWidthNamesMatch = `${SurveyFieldWidth}` extends (typeof surveyFieldWidthNames)[number]
  ? (typeof surveyFieldWidthNames)[number] extends `${SurveyFieldWidth}` ? true : never
  : never;
const fieldWidthNamesMatch: FieldWidthNamesMatch = true;
void fieldWidthNamesMatch;

export const surveyDefinitionStatuses = ["draft", "published", "closed"] as const;
export type SurveyDefinitionStatus = (typeof surveyDefinitionStatuses)[number];

export const surveyDefinitionStatus = {
  draft: "draft",
  published: "published",
  closed: "closed",
} as const satisfies Record<SurveyDefinitionStatus, SurveyDefinitionStatus>;

export const surveyIdentityPolicies = ["member", "guest", "any", "anonymous"] as const;
export type SurveyIdentityPolicy = (typeof surveyIdentityPolicies)[number];

export const surveyDuplicatePolicies = ["unlimited", "visitor", "member", "guest", "context"] as const;
export type SurveyDuplicatePolicy = (typeof surveyDuplicatePolicies)[number];

type KindDuplicate = (typeof surveyKindFacts)[SurveyKind]["duplicates"][number];
type DuplicatePoliciesMatch = [KindDuplicate] extends [SurveyDuplicatePolicy]
  ? [SurveyDuplicatePolicy] extends [KindDuplicate] ? true : never
  : never;
const duplicatePoliciesMatch: DuplicatePoliciesMatch = true;
void duplicatePoliciesMatch;

const identityBlockedDuplicates = {
  member: ["guest"],
  guest: ["member"],
  any: [],
  anonymous: ["member", "guest"],
} as const satisfies Record<SurveyIdentityPolicy, readonly SurveyDuplicatePolicy[]>;

export function surveyIdentityBlocksDuplicate(identity: SurveyIdentityPolicy, duplicate: string) {
  return (identityBlockedDuplicates[identity] as readonly string[]).includes(duplicate);
}

export const surveyRespondentKinds = ["member", "guest", "anonymous"] as const;
export type SurveyRespondentKind = (typeof surveyRespondentKinds)[number];

const respondentAccountFacts = {
  member: { memberAccount: true, guestAccount: false, listed: true, firstAccount: "member" },
  guest: { memberAccount: false, guestAccount: true, listed: true, firstAccount: "guest" },
  anonymous: { memberAccount: false, guestAccount: false, listed: false, firstAccount: "member" },
} as const satisfies Record<SurveyRespondentKind, {
  memberAccount: boolean;
  guestAccount: boolean;
  listed: boolean;
  firstAccount: "member" | "guest";
}>;

export function surveyRespondentAccountFact(kind: SurveyRespondentKind) {
  return respondentAccountFacts[kind];
}

export const surveyListedRespondentKinds = ["member", "guest"] as const;
export type SurveyListedRespondentKind = (typeof surveyListedRespondentKinds)[number];
type ListedRespondent = {
  [Kind in SurveyRespondentKind]: (typeof respondentAccountFacts)[Kind]["listed"] extends true ? Kind : never
}[SurveyRespondentKind];
type ListedRespondentsMatch = [ListedRespondent] extends [(typeof surveyListedRespondentKinds)[number]]
  ? [(typeof surveyListedRespondentKinds)[number]] extends [ListedRespondent] ? true : never
  : never;
const listedRespondentsMatch: ListedRespondentsMatch = true;
void listedRespondentsMatch;

export const surveyRemarkFilters = ["present", "absent"] as const;
export type SurveyRemarkFilter = (typeof surveyRemarkFilters)[number];

export const surveyMarks = ["pending", "useful", "spam"] as const;
export type SurveyMark = (typeof surveyMarks)[number];

export const surveySessionStatuses = ["submitted"] as const;
export type SurveySessionStatus = (typeof surveySessionStatuses)[number];

export const surveySessionStatus = {
  submitted: "submitted",
} as const satisfies Record<SurveySessionStatus, SurveySessionStatus>;

export const surveyDeliveryChannels = ["submitter_email", "admin_email", "admin_inbox"] as const;
export type SurveyDeliveryChannel = (typeof surveyDeliveryChannels)[number];

export const surveyDeliveryStatuses = ["pending", "sent", "failed"] as const;
export type SurveyDeliveryStatus = (typeof surveyDeliveryStatuses)[number];

type DefinitionStatusesAreUnique = UniqueStringList<typeof surveyDefinitionStatuses> extends true ? true : never;
type IdentityPoliciesAreUnique = UniqueStringList<typeof surveyIdentityPolicies> extends true ? true : never;
type DuplicatePoliciesAreUnique = UniqueStringList<typeof surveyDuplicatePolicies> extends true ? true : never;
type RespondentKindsAreUnique = UniqueStringList<typeof surveyRespondentKinds> extends true ? true : never;
type MarksAreUnique = UniqueStringList<typeof surveyMarks> extends true ? true : never;
type RemarkFiltersAreUnique = UniqueStringList<typeof surveyRemarkFilters> extends true ? true : never;
type SessionStatusesAreUnique = UniqueStringList<typeof surveySessionStatuses> extends true ? true : never;
type DeliveryChannelsAreUnique = UniqueStringList<typeof surveyDeliveryChannels> extends true ? true : never;
type DeliveryStatusesAreUnique = UniqueStringList<typeof surveyDeliveryStatuses> extends true ? true : never;
const surveyRecordNamesAreUnique: DefinitionStatusesAreUnique & IdentityPoliciesAreUnique & DuplicatePoliciesAreUnique & RespondentKindsAreUnique & MarksAreUnique & RemarkFiltersAreUnique & SessionStatusesAreUnique & DeliveryChannelsAreUnique & DeliveryStatusesAreUnique = true;
void surveyRecordNamesAreUnique;
