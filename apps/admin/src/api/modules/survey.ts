import { requestService } from "../http/function";

export type SurveyActivityRank = { key: string; label: string; count: number };
export type SurveyActivityMarks = { pending: number; useful: number; spam: number };

export type SurveyActivityReport = {
  from: string;
  to: string;
  timezone: string;
  totals: { submissions: number; definitions: number; collections: number; surveys: number };
  series: { day: string; submissions: number; collections: number; surveys: number }[];
  marks: SurveyActivityMarks;
  identities: { member: number; guest: number; anonymous: number };
  definitions: SurveyActivityRank[];
  pages: SurveyActivityRank[];
  locales: SurveyActivityRank[];
};

export type SurveyResolveItem = Readonly<{
  id: string;
  key: string;
  remark: string;
  kind: string;
  status: string;
}>;

export const surveyApi = Object.freeze({
  activity: (input: Readonly<{ siteId: string; from: string; to: string }>) =>
    requestService<SurveyActivityReport>("GET", "admin/survey-activity/read", input),
  definition: Object.freeze({
    resolve: (input: Readonly<{ siteId?: string; ids: readonly string[] }>) =>
      requestService<readonly SurveyResolveItem[]>("POST", "admin/survey-definition/resolve", input),
    create: (input: any) => requestService<any>("POST", "admin/survey-definition/create", input),
    delete: (input: any) => requestService<any>("DELETE", "admin/survey-definition/delete", input),
    list: (input: any) => requestService<any>("GET", "admin/survey-definition/list", input),
    publish: (input: any) => requestService<any>("POST", "admin/survey-definition/publish", input),
    read: (input: any) => requestService<any>("GET", "admin/survey-definition/read", input),
    unpublish: (input: any) => requestService<any>("POST", "admin/survey-definition/unpublish", input),
    update: (input: any) => requestService<any>("PATCH", "admin/survey-definition/update", input),
  }),
  settings: Object.freeze({
    read: (input: any) => requestService<any>("GET", "admin/survey-settings/read", input),
    update: (input: any) => requestService<any>("PATCH", "admin/survey-settings/update", input),
  }),
  respondent: Object.freeze({
    list: (input: any) => requestService<any>("GET", "admin/survey-respondent/list", input),
  }),
  submission: Object.freeze({
    list: (input: any) => requestService<any>("GET", "admin/survey-submission/list", input),
    read: (input: any) => requestService<any>("GET", "admin/survey-submission/read", input),
    mark: (input: any) => requestService<any>("PATCH", "admin/survey-submission/mark", input),
    remark: (input: any) => requestService<any>("PATCH", "admin/survey-submission/remark", input),
    delete: (input: any) => requestService<any>("DELETE", "admin/survey-submission/delete", input),
    "file-url": Object.freeze({
      create: (input: any) => requestService<any>("POST", "admin/survey-submission-file-url/create", input),
    }),
  }),
});
