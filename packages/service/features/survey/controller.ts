import type { RequestContext } from "../../common/route/controller.ts";
import { log } from "@platform/log/index.ts";
import { SurveyConflictError, SurveyNotFoundError, SurveyValidationError } from "./errors.ts";
import { forgetSitePageDocuments } from "../cms/service.ts";
import { createSurveyDefinitionService } from "./definition-service.ts";
import { createSubmissionFileUrl, deleteStoredObjects, deleteSubmission, listRespondents, listSubmissions, listSurveyObjectKeys, markSubmission, readSubmission, remarkSubmission } from "./inbox.ts";
import { readSurveyActivity } from "./report.ts";
import { readSurveySettings, writeSurveySettings } from "./settings.ts";
import { submitPublicSurvey } from "./submit.ts";
import { applySurveyPublication } from "./publication.ts";
import { surveyValidator } from "./validator.ts";

export async function listSurveys(ctx: RequestContext) {
  const query = ctx.parse(surveyValidator.list, ctx.query, "query");
  return ctx.json(await run(ctx, (definitions) => definitions.list(query.siteId, query.kind)));
}

export async function resolveSurveys(ctx: RequestContext) {
  const body = ctx.parse(surveyValidator.resolve, ctx.body ?? {}, "body");
  return ctx.json(await run(ctx, (definitions) => definitions.resolve(body.siteId, body.ids)));
}

export async function readSurvey(ctx: RequestContext) {
  const query = ctx.parse(surveyValidator.read, ctx.query, "query");
  return ctx.json(await run(ctx, async (definitions) => {
    const form = await definitions.get(query.siteId, query.surveyId);
    if (!form) throw new SurveyNotFoundError("Survey not found");
    return form;
  }));
}

export async function createSurvey(ctx: RequestContext) {
  const body = ctx.parse(surveyValidator.create, ctx.body ?? {}, "body");
  return ctx.json(await run(ctx, (definitions) => definitions.create(body.siteId, body)));
}

export async function updateSurvey(ctx: RequestContext) {
  const body = ctx.parse(surveyValidator.update, ctx.body ?? {}, "body");
  const saved = await run(ctx, (definitions) => definitions.update(body.siteId, body.surveyId, body));
  await publishCopy(ctx, body.surveyId);
  return ctx.json(saved);
}

export async function publishSurvey(ctx: RequestContext) {
  const body = ctx.parse(surveyValidator.identity, ctx.body ?? {}, "body");
  const saved = await run(ctx, (definitions) => definitions.publish(body.siteId, body.surveyId));
  await publishCopy(ctx, body.surveyId);
  return ctx.json(saved);
}

export async function unpublishSurvey(ctx: RequestContext) {
  const body = ctx.parse(surveyValidator.identity, ctx.body ?? {}, "body");
  const saved = await run(ctx, (definitions) => definitions.close(body.siteId, body.surveyId));
  await publishCopy(ctx, body.surveyId);
  return ctx.json(saved);
}

export async function deleteSurvey(ctx: RequestContext) {
  const body = ctx.parse(surveyValidator.identity, ctx.body ?? {}, "body");
  try {
    const database = await ctx.app.database();
    const keys = await listSurveyObjectKeys(database, body.surveyId);
    const saved = await createSurveyDefinitionService(database).delete(body.siteId, body.surveyId);
    await publishCopy(ctx, body.surveyId);
    await deleteStoredObjects(ctx.app, keys);
    return ctx.json(saved);
  } catch (error) {
    fail(ctx, error);
  }
}

export async function readSettings(ctx: RequestContext) {
  const query = ctx.parse(surveyValidator.settingsRead, ctx.query, "query");
  return ctx.json(await readSurveySettings(await ctx.app.config(), query.siteId));
}

export async function updateSettings(ctx: RequestContext) {
  const body = ctx.parse(surveyValidator.settingsUpdate, ctx.body ?? {}, "body");
  try {
    const { siteId, ...value } = body;
    const saved = await writeSurveySettings(await ctx.app.config(), siteId, value);
    await forgetSitePageDocuments(await ctx.app.database(), await ctx.app.cache(), siteId, undefined, { payloadChanged: true, publicFilesChanged: false });
    return ctx.json(saved);
  } catch (error) {
    ctx.fail(400, "survey_invalid", error instanceof Error ? error.message : "Invalid survey settings");
  }
}

export async function listSurveySubmissions(ctx: RequestContext) {
  const query = ctx.parse(surveyValidator.submissions, ctx.query, "query");
  return ctx.json(await runInbox(ctx, (database) => listSubmissions(database, query.siteId, query.surveyId, (query.page - 1) * query.pageSize, query.pageSize, query.keyword, query.mark, query.accountId, query.kind, query.remark)));
}

export async function markSurveySubmission(ctx: RequestContext) {
  const body = ctx.parse(surveyValidator.submissionMark, ctx.body ?? {}, "body");
  return ctx.json(await runInbox(ctx, (database) => markSubmission(database, body.siteId, body.id, body.mark)));
}

export async function remarkSurveySubmission(ctx: RequestContext) {
  const body = ctx.parse(surveyValidator.submissionRemark, ctx.body ?? {}, "body");
  return ctx.json(await runInbox(ctx, (database) => remarkSubmission(database, body.siteId, body.id, body.remark)));
}

export async function deleteSurveySubmission(ctx: RequestContext) {
  const body = ctx.parse(surveyValidator.submissionDelete, ctx.body ?? {}, "body");
  try {
    return ctx.json(await deleteSubmission(ctx.app, body.siteId, body.id));
  } catch (error) {
    fail(ctx, error);
  }
}

export async function readSurveySubmission(ctx: RequestContext) {
  const query = ctx.parse(surveyValidator.submission, ctx.query, "query");
  return ctx.json(await runInbox(ctx, (database) => readSubmission(database, query.siteId, query.submissionId)));
}

export async function createSurveyFileUrl(ctx: RequestContext) {
  const body = ctx.parse(surveyValidator.fileUrl, ctx.body ?? {}, "body");
  try {
    return ctx.json(await createSubmissionFileUrl(ctx.app, body.siteId, body.claimId));
  } catch (error) {
    fail(ctx, error);
  }
}

export async function readAdminSurveyActivity(ctx: RequestContext) {
  const query = ctx.parse(surveyValidator.activity, ctx.query, "query");
  return ctx.json(await runInbox(ctx, (database) => readSurveyActivity(database, query)));
}

export async function listSurveyRespondents(ctx: RequestContext) {
  const query = ctx.parse(surveyValidator.respondents, ctx.query, "query");
  return ctx.json(await runInbox(ctx, (database) => listRespondents(database, query.siteId)));
}

export async function submitSurvey(ctx: RequestContext) {
  const body = ctx.parse(surveyValidator.submit, submitPayload(ctx), "body");
  const geo = await (await ctx.app.geo()).resolve(ctx);
  try {
    return ctx.json(await submitPublicSurvey(ctx.app, {
      ...body,
      files: ctx.files,
      cookies: ctx.cookie,
      country: geo.countryCode || "",
      euCountry: geo.isEuCountry === true,
      region: geo.regionCode || "",
    }));
  } catch (error) {
    fail(ctx, error);
  }
}

function submitPayload(ctx: RequestContext) {
  const body = ctx.body;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const payload = (body as { payload?: unknown }).payload;
    if (Array.isArray(payload) && typeof payload[0] === "string") {
      try {
        return JSON.parse(payload[0]) as unknown;
      } catch {
        ctx.fail(400, "survey_invalid", "Invalid survey submission");
      }
    }
  }
  return body ?? {};
}

async function run<T>(ctx: RequestContext, action: (definitions: ReturnType<typeof createSurveyDefinitionService>) => Promise<T>) {
  try {
    return await action(createSurveyDefinitionService(await ctx.app.database()));
  } catch (error) {
    fail(ctx, error);
  }
}

async function runInbox<T>(ctx: RequestContext, action: (database: Awaited<ReturnType<RequestContext["app"]["database"]>>) => Promise<T>) {
  try {
    return await action(await ctx.app.database());
  } catch (error) {
    fail(ctx, error);
  }
}

async function publishCopy(ctx: RequestContext, surveyId: string) {
  try {
    await applySurveyPublication(await ctx.app.database(), () => ctx.app.translation(), await ctx.app.cache(), surveyId);
  } catch (error) {
    log.warn({ module: "survey", feature: "publication", message: `Survey publication pending for ${surveyId}`, error });
  }
}

function fail(ctx: RequestContext, error: unknown): never {
  if (error instanceof SurveyNotFoundError) ctx.fail(404, "survey_not_found", error.message);
  if (error instanceof SurveyConflictError) ctx.fail(409, "survey_conflict", error.message);
  if (error instanceof SurveyValidationError) ctx.fail(400, "survey_invalid", error.message);
  throw error;
}
