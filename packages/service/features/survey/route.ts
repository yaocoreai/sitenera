import { defineRoute } from "../../common/route/definition.ts";
import { defineRouteModule } from "../../common/route/module.ts";
import {
  createSurvey,
  createSurveyFileUrl,
  deleteSurvey,
  deleteSurveySubmission,
  listSurveyRespondents,
  listSurveySubmissions,
  readAdminSurveyActivity,
  listSurveys,
  markSurveySubmission,
  resolveSurveys,
  remarkSurveySubmission,
  publishSurvey,
  readSurvey,
  readSurveySubmission,
  readSettings,
  submitSurvey,
  unpublishSurvey,
  updateSurvey,
  updateSettings,
} from "./controller.ts";

export const surveyDefinitionRoutes = defineRouteModule("survey-definition", {
  routes: [
    defineRoute("GET admin.survey-definition.list", { handler: listSurveys }),
    defineRoute("POST admin.survey-definition.resolve", { handler: resolveSurveys }),
    defineRoute("GET admin.survey-definition.read", { handler: readSurvey }),
    defineRoute("POST admin.survey-definition.create", { handler: createSurvey }),
    defineRoute("PATCH admin.survey-definition.update", { handler: updateSurvey }),
    defineRoute("POST admin.survey-definition.publish", { handler: publishSurvey }),
    defineRoute("POST admin.survey-definition.unpublish", { handler: unpublishSurvey }),
    defineRoute("DELETE admin.survey-definition.delete", { handler: deleteSurvey }),
  ],
});

export const surveySettingsRoutes = defineRouteModule("survey-settings", {
  routes: [
    defineRoute("GET admin.survey-settings.read", { handler: readSettings }),
    defineRoute("PATCH admin.survey-settings.update", { handler: updateSettings }),
  ],
});

export const surveySubmissionRoutes = defineRouteModule("survey-submission", {
  routes: [
    defineRoute("GET admin.survey-submission.list", { handler: listSurveySubmissions }),
    defineRoute("GET admin.survey-submission.read", { handler: readSurveySubmission }),
    defineRoute("PATCH admin.survey-submission.mark", { handler: markSurveySubmission }),
    defineRoute("PATCH admin.survey-submission.remark", { handler: remarkSurveySubmission }),
    defineRoute("DELETE admin.survey-submission.delete", { handler: deleteSurveySubmission }),
  ],
});

export const surveyFileUrlRoutes = defineRouteModule("survey-submission-file-url", {
  routes: [defineRoute("POST admin.survey-submission-file-url.create", { handler: createSurveyFileUrl })],
});

export const surveyActivityRoutes = defineRouteModule("survey-activity", {
  routes: [defineRoute("GET admin.survey-activity.read", { handler: readAdminSurveyActivity })],
});

export const surveyRespondentRoutes = defineRouteModule("survey-respondent", {
  routes: [defineRoute("GET admin.survey-respondent.list", { handler: listSurveyRespondents })],
});

export const surveyPublicRoutes = defineRouteModule("survey", {
  routes: [
    defineRoute("POST public.survey.submit", { handler: submitSurvey }),
  ],
});
