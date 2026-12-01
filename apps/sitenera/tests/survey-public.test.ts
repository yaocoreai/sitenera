import { installEntityFixture } from "./cms-entity-fixture.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { RawFile } from "@platform/schema/types.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import { documentGenerationKey } from "@platform/http/cache-control.ts";
import type { AppContext } from "@service/common/app/context.ts";
import type { CryptoService } from "@service/common/crypto/contracts.ts";
import { createCryptoService } from "@service/common/crypto/service.ts";
import { ChallengeTicketError } from "@service/common/challenge/errors.ts";
import { challengeTables } from "@service/common/challenge/tables.ts";
import { configTables } from "@service/common/config/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { Storage } from "@service/common/storage/contracts.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { createCmsDomainService } from "@service/features/cms/domain/service.ts";
import { sitemapScanCacheKey } from "@service/features/cms/page/service.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createSurveyDefinitionService, forgetSurveyPublication } from "@service/features/survey/definition-service.ts";
import { SurveyDocumentError, mergeDefinition, parseCopy, publicQuestions, splitDefinition } from "@service/features/survey/document.ts";
import { SurveyConflictError, SurveyNotFoundError, SurveyValidationError } from "@service/features/survey/errors.ts";
import { createSubmissionFileUrl, deleteSubmission, listRespondents, listSubmissions, markSubmission, readSubmission, remarkSubmission } from "@service/features/survey/inbox.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";
import { reconcileSurveyTranslations } from "@service/features/survey/background.ts";
import { applySurveyPublication } from "@service/features/survey/publication.ts";
import { surveyCopyKey, syncSurveyCopy } from "@service/features/survey/translation.ts";
import { translationTables } from "@service/common/translation/tables.ts";
import { createTranslationService } from "@service/common/translation/service.ts";
import { surveyRef } from "@service/features/survey/public-ref.ts";
import { defaultSurveySettings, surveySettingsKey } from "@service/features/survey/settings.ts";
import { surveyPublicRoutes } from "@service/features/survey/route.ts";
import { deleteSurvey, updateSettings } from "@service/features/survey/controller.ts";
import { readSurveyActivity } from "@service/features/survey/report.ts";
import { submitPublicSurvey } from "@service/features/survey/submit.ts";

it("retries edited and closed survey publications with the latest committed definition", async () => {
  const { database, close } = await openDatabase();
  try {
    const cache = memoryCache();
    const translation = createTranslationService({ database, cache });
    await translation.setGroupLocales({ groupKey: "site", sourceLocale: "en", locales: ["ja"] });
    const definitions = createSurveyDefinitionService(database);
    const definition = { fields: [{ key: "name", type: "text", label: "Name" }] };
    const survey = await definitions.create(undefined, { key: "copy-recovery", remark: "Old title", definition });
    const key = surveyCopyKey(survey.id);
    await definitions.publish(undefined, survey.id);
    assert.equal(await reconcileSurveyTranslations(database, translation, cache), 1);
    const original = await translation.readSource(key);
    assert.ok(original);

    await database.prepare("create trigger reject_survey_publication before insert on survey_publication_pending begin select raise(abort, 'Publication intent unavailable'); end").run();
    await assert.rejects(definitions.update(undefined, survey.id, { remark: "Uncommitted title", definition }), /Publication intent unavailable/);
    assert.equal((await definitions.get(undefined, survey.id))?.remark, "Old title");
    await database.prepare("drop trigger reject_survey_publication").run();

    await definitions.update(undefined, survey.id, { remark: "Latest title", definition });
    await assert.rejects(applySurveyPublication(database, () => ({
      ...translation,
      async submit() { throw new Error("Translation unavailable"); },
    }), cache, survey.id), /Translation unavailable/);
    assert.deepEqual(await translation.readSource(key), original);
    await assert.rejects(reconcileSurveyTranslations(database, translation, {
      ...cache,
      async delete() { throw new Error("Publication cache unavailable"); },
    }), /Publication cache unavailable/);
    const updated = await translation.readSource(key);
    assert.equal(updated?.version, original.version + 1);
    assert.deepEqual(updated?.source, { ...original.source as object, title: "Latest title" });
    assert.equal(await reconcileSurveyTranslations(database, translation, cache), 1);
    assert.deepEqual(await translation.readSource(key), updated);

    await definitions.update(undefined, survey.id, { remark: "Before close", definition });
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const editing = applySurveyPublication(database, () => ({
      ...translation,
      async submit(...args) {
        entered.resolve();
        await resume.promise;
        await translation.submit(...args);
      },
    }), cache, survey.id);
    await Promise.race([entered.promise, editing.then(() => { throw new Error("Expected pending survey edit"); })]);
    try {
      await definitions.close(undefined, survey.id);
      assert.equal(await reconcileSurveyTranslations(database, translation, cache), 0);
    } finally {
      resume.resolve();
      await editing;
    }
    await assert.rejects(reconcileSurveyTranslations(database, {
      ...translation,
      async clear() { throw new Error("Translation cleanup unavailable"); },
    }, cache), /Translation cleanup unavailable/);
    assert.ok(await translation.readSource(key));
    await reconcileSurveyTranslations(database, translation, cache);
    assert.equal(await translation.readSource(key), undefined);
    assert.equal(await database.prepare("select survey_id from survey_publication_pending where survey_id = ?").bind(survey.id).first(), null);
  } finally {
    await close();
  }
});

it("ignores a published survey cached by a request that finished after closing", async () => {
  const { database, close } = await openDatabase();
  try {
    const cache = memoryCache();
    const translation = createTranslationService({ database, cache });
    await translation.setGroupLocales({ groupKey: "site", sourceLocale: "en", locales: [] });
    const definitions = createSurveyDefinitionService(database);
    const survey = await definitions.create(undefined, {
      key: "closing-race", remark: "Published title", definition: { fields: [{ key: "name", type: "text", label: "Name" }] },
    });
    await definitions.publish(undefined, survey.id);
    await reconcileSurveyTranslations(database, translation, cache);
    const refs = [{ reference: "survey", id: survey.id }];
    const ready = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const context = { ...refContext(database, "site"), cache };
    const old = surveyRef.resolve({
      ...context,
      async writeCache(key, value) {
        ready.resolve();
        await resume.promise;
        await cache.put(key, JSON.stringify(value));
      },
    }, refs);
    await Promise.race([ready.promise, old.then(() => { throw new Error("Expected a pending published survey cache write"); })]);
    try {
      await definitions.close(undefined, survey.id);
      await reconcileSurveyTranslations(database, translation, cache);
    } finally {
      resume.resolve();
      assert.equal((await old).length, 1);
    }
    assert.deepEqual(await surveyRef.resolve(context, refs), []);
  } finally {
    await close();
  }
});

it("loads survey cache generations within the cache bridge batch limit", async () => {
  const { database, close } = await openDatabase();
  try {
    const batches: number[] = [];
    const cache: Cache = {
      ...memoryCache(),
      async getMany(keys) {
        batches.push(keys.length);
        assert.ok(keys.length <= 100);
        return keys.map(() => null);
      },
    };
    const refs = Array.from({ length: 101 }, () => ({ reference: "survey", id: crypto.randomUUID() }));
    assert.deepEqual(await surveyRef.resolve({ ...refContext(database, "site"), cache }, refs), []);
    assert.equal(batches.reduce((sum, size) => sum + size, 0), 202);
  } finally {
    await close();
  }
});
import { surveyTables } from "@service/features/survey/tables.ts";
import { openFailure, readSurveyReceipt, rememberUnconfirmedDraft, requestPlace, sameSurveyDraft, surveyAttemptAfterSubmit, surveySuccessPresentation } from "@platform/theme/survey/survey.client.ts";
import { answerError, fileInputAccept, surveyView } from "@platform/theme/survey/survey.ts";
import { duplicatePoliciesForKind, emptySurveyValues, fieldTypesForKind, surveyNoticeBlock, surveyNotifyEmail, surveySaveIssues, submissionChoices, submissionDetailFields, submissionDetailItems, submissionEntries, submissionLines, toBuilderValues, toDefinitionPayload } from "@admin/features/survey/lib/survey.ts";
import { guestTables } from "@service/features/guest/tables.ts";
import { memberTables } from "@service/features/member/tables.ts";
import { storageTables } from "@service/common/storage/tables.ts";

describe("public survey resolution and submission", () => {
  it("requires a valid submission receipt before reporting success", async () => {
    assert.deepEqual(await readSurveyReceipt(new Response("<html>Temporary error</html>")), {});
    assert.deepEqual(await readSurveyReceipt(Response.json({ data: { replayed: false } })), {});
    assert.deepEqual(await readSurveyReceipt(Response.json({
      data: { status: "submitted", replayed: true, reference: "DEMO-1" },
    })), { data: { replayed: true, reference: "DEMO-1" } });
    const error = { error: { code: "survey_invalid", message: "Invalid survey submission" } };
    assert.deepEqual(await readSurveyReceipt(Response.json(error, { status: 400 })), {
      rejected: true,
      message: "Invalid survey submission",
    });
    assert.equal((await readSurveyReceipt(Response.json(error, { status: 502 }))).rejected, false);
  });

  it("publishes only live surveys, keeps a started session, stores files, and emails the pinned version", async () => {
    assert.throws(
      () => splitDefinition({ fields: [{ type: "radio", key: "topic", label: "Topic", enumKey: "country" }] }, "Topic"),
      SurveyDocumentError,
    );
    assert.throws(
      () => splitDefinition({
        fields: [{ type: "radio", key: "topic", label: "Topic", options: [{ label: "A", value: "a" }, { label: "B", value: "a" }] }],
      }, "Topic"),
      SurveyDocumentError,
    );
    const readable = splitDefinition({
      fields: [{ type: "radio", key: "topic", label: "Topic", options: [{ label: "Yes", value: "Yes" }, { label: "No thanks", value: "No thanks" }] }],
    }, "Topic");
    assert.deepEqual(readable.structure.questions[0]?.options, [{ value: "yes" }, { value: "no_thanks" }]);
    assert.equal(publicQuestions(readable.structure, readable.copy)[0]?.options?.[1]?.label, "No thanks");
    assert.deepEqual(submissionLines({
      labels: readable.copy.questions,
      values: { topic: ["yes", "no_thanks"] },
    }), [{ key: "topic", label: "Topic", value: "Yes, No thanks" }]);
    assert.deepEqual(submissionLines({
      labels: readable.copy.questions,
      values: { topic: "yes,no_thanks" },
    }), [{ key: "topic", label: "Topic", value: "Yes, No thanks" }]);
    assert.deepEqual(submissionLines({
      labels: readable.copy.questions,
      values: { topic: "yes,other" },
    }), [{ key: "topic", label: "Topic", value: "yes,other" }]);
    const topicOptions = readable.copy.questions.topic?.options;
    assert.deepEqual(submissionChoices(["yes", "no_thanks"], topicOptions), ["Yes", "No thanks"]);
    assert.deepEqual(submissionChoices("yes,no_thanks", topicOptions), ["Yes", "No thanks"]);
    assert.deepEqual(submissionChoices("yes", topicOptions), []);
    assert.deepEqual(submissionChoices("yes,other", topicOptions), []);
    assert.throws(
      () => splitDefinition({ fields: [{ type: "file", key: "resume", label: "Resume", maxFiles: 20 }] }, "Resume"),
      (error: unknown) => error instanceof SurveyDocumentError && error.message === "Invalid file count",
    );
    const files = splitDefinition({ fields: [{ type: "file", key: "resume", label: "Resume", maxFiles: 3 }] }, "Resume");
    assert.equal(publicQuestions(files.structure, files.copy)[0]?.maxFiles, 3);
    assert.deepEqual(submissionEntries({
      labels: files.copy.questions,
      values: {},
      files: [{ fieldKey: "resume", logicalPath: "surveys/cv.pdf" }],
    }), [{ key: "resume", label: "Resume", value: "cv.pdf" }]);
    const labeled = splitDefinition({
      fields: [{ type: "radio", key: "topic", label: "Topic", options: [{ label: "\u6ee1\u610f", value: "\u6ee1\u610f" }, { label: "\u4e00\u822c", value: "\u4e00\u822c" }] }],
    }, "Topic");
    assert.deepEqual(labeled.structure.questions[0]?.options, [{ value: "option_1" }, { value: "option_2" }]);
    assert.equal(publicQuestions(labeled.structure, labeled.copy)[0]?.options?.[0]?.label, "\u6ee1\u610f");
    assert.throws(
      () => splitDefinition({ fields: [{ type: "text", key: "name", label: "Name", minLength: 20, maxLength: 4 }] }, "Name"),
      (error: unknown) => error instanceof SurveyDocumentError && error.message === "Invalid text length",
    );
    assert.throws(
      () => splitDefinition({ fields: [{ type: "number", key: "age", label: "Age", min: 10, max: 2 }] }, "Age"),
      (error: unknown) => error instanceof SurveyDocumentError && error.message === "Invalid number range",
    );
    assert.throws(
      () => splitDefinition({ fields: [{ type: "number", key: "age", label: "Age", min: "nope" }] }, "Age"),
      (error: unknown) => error instanceof SurveyDocumentError && error.message === "Invalid number range",
    );
    assert.throws(
      () => splitDefinition({ fields: [{ type: "nps", key: "score", label: "Score", min: "nope" }] }, "Score"),
      (error: unknown) => error instanceof SurveyDocumentError && error.message === "Invalid scale",
    );
    assert.equal(splitDefinition({ fields: [{ type: "text", key: "name", label: "Name", minLength: 4, maxLength: 4 }] }, "Name").structure.questions[0]?.minLength, 4);
    assert.equal(openFailure({ message: "Sign in to submit this survey" }), "Sign in to submit this survey");
    const openedSession = { id: "session", status: "started", message: undefined };
    assert.equal(openFailure(openedSession), undefined);
    const noted = splitDefinition({ fields: [{ type: "textarea", key: "note", label: "Note", rows: 6 }] }, "Note");
    assert.equal(publicQuestions(noted.structure, noted.copy)[0]?.rows, 6);
    const blank = splitDefinition({
      fields: [{ type: "blank", key: "food", label: "Food", placeholder: "unused", template: "\u4e2d\u56fd\u4eba\u559c\u6b22${\u4ec0\u4e48\u98df\u7269}\uff0c\u662f\u56e0\u4e3a ${\u539f\u56e0}\uff0c\u6240\u4ee5\u624d\u7ecf\u5e38\u5403" }],
    }, "Food");
    assert.equal(blank.copy.questions.food?.template, "\u4e2d\u56fd\u4eba\u559c\u6b22${\u4ec0\u4e48\u98df\u7269}\uff0c\u662f\u56e0\u4e3a ${\u539f\u56e0}\uff0c\u6240\u4ee5\u624d\u7ecf\u5e38\u5403");
    assert.equal(blank.copy.questions.food?.placeholder, undefined);
    assert.equal(publicQuestions(blank.structure, blank.copy)[0]?.template, "\u4e2d\u56fd\u4eba\u559c\u6b22${\u4ec0\u4e48\u98df\u7269}\uff0c\u662f\u56e0\u4e3a ${\u539f\u56e0}\uff0c\u6240\u4ee5\u624d\u7ecf\u5e38\u5403");
    assert.equal(mergeDefinition(blank.structure, blank.copy).fields[0]?.template, "\u4e2d\u56fd\u4eba\u559c\u6b22${\u4ec0\u4e48\u98df\u7269}\uff0c\u662f\u56e0\u4e3a ${\u539f\u56e0}\uff0c\u6240\u4ee5\u624d\u7ecf\u5e38\u5403");
    const named = splitDefinition({ fields: [{ type: "text", key: "name", label: "Name", required: true, minLength: 4, maxLength: 20 }] }, "Name");
    const nameQuestion = publicQuestions(named.structure, named.copy)[0];
    assert.equal(nameQuestion?.minLength, 4);
    assert.equal(nameQuestion?.maxLength, 20);
    const nameView = surveyView({
      id: "form",
      key: "contact",
      title: "Contact",
      kind: "collection",
      identityPolicy: "any",
      duplicatePolicy: "unlimited",
      questions: nameQuestion ? [nameQuestion] : [],
    }).questions;
    assert.equal(answerError(nameView, [{ key: "name", text: "Al" }]), "Answer Name");
    assert.equal(answerError(nameView, [{ key: "name", text: "Alex" }]), undefined);
    const note = [{ key: "note", type: "textarea", label: "Note", required: false, width: 2 as const, placeholder: "", options: [] }];
    assert.equal(answerError(note, [{ key: "note", text: "a".repeat(10_001) }]), "Answer Note");
    assert.equal(answerError(note, [{ key: "note", text: "a".repeat(10_000) }]), undefined);
    const many = Array.from({ length: 41 }, (_, index) => ({ label: `Option ${index}`, value: `option_${index}` }));
    assert.throws(
      () => splitDefinition({ fields: [{ type: "checkbox", key: "topic", label: "Topic", options: many }] }, "Topic"),
      (error: unknown) => error instanceof SurveyDocumentError && error.message === "Too many options",
    );
    const picked = Array.from({ length: 41 }, (_, index) => `option_${index}`);
    assert.equal(answerError(
      [{ key: "topic", type: "checkbox", label: "Topic", required: false, width: 2, placeholder: "", options: many.map((option) => ({ value: option.value, label: option.label })) }],
      [{ key: "topic", options: picked }],
    ), "Answer Topic");
    assert.deepEqual(requestPlace(`/${"a".repeat(800)}`, "zh-CN-x-very-long-locale-code-that-exceeds-limit"), {
      pagePath: `/${"a".repeat(685)}`,
      locale: "zh-CN-x-very-long-locale-code-that-",
    });
    assert.deepEqual(requestPlace("   ", "x"), { pagePath: "/", locale: "und" });
    assert.equal(answerError(
      [{ key: "resume", type: "file", label: "Resume", required: true, width: 2, placeholder: "", options: [], accept: "application/pdf", maxFiles: 1 }],
      [{ key: "resume" }],
      [{ key: "resume", size: 3, type: "text/plain", name: "a.txt" }],
    ), "Answer Resume");
    const builder = emptySurveyValues();
    builder.fields[0] = { ...builder.fields[0], type: "select", optionsText: "" };
    const defined = toDefinitionPayload(builder);
    assert.equal(defined.notifications.submitterEmail.enabled, false);
    assert.equal(defined.notifications.adminEmail.enabled, false);
    assert.equal("subject" in defined.notifications.submitterEmail, false);
    assert.equal("subject" in defined.notifications.adminEmail, false);
    const customNotice = emptySurveyValues();
    customNotice.submitterNotice = "on";
    customNotice.submitterTemplate = "on";
    customNotice.submitterSubject = "Hi {{reference}}";
    customNotice.submitterText = "Ref {{reference}}";
    customNotice.submitterHtml = "<p>{{reference}}</p>";
    const customPayload = toDefinitionPayload(customNotice);
    assert.equal(customPayload.notifications.submitterEmail.subject, "Hi {{reference}}");
    const stored = splitDefinition({ fields: customPayload.fields, notifications: customPayload.notifications }, "Untitled");
    const reopened = toBuilderValues({
      key: "resume",
      remark: "Resume",
      kind: "collection",
      notifications: parseCopy(JSON.stringify(stored.copy)).notifications,
      definition: { fields: customPayload.fields },
    });
    assert.equal(reopened.submitterNotice, "on");
    assert.equal(reopened.submitterTemplate, "on");
    assert.equal(reopened.submitterSubject, "Hi {{reference}}");
    assert.equal(reopened.submitterText, "Ref {{reference}}");
    assert.equal(reopened.submitterHtml, "<p>{{reference}}</p>");
    assert.equal(reopened.adminNotice, "off");
    assert.equal(reopened.adminTemplate, "off");
    assert.equal(toDefinitionPayload(reopened).notifications.submitterEmail.subject, "Hi {{reference}}");
    customNotice.submitterTemplate = "off";
    assert.equal("subject" in toDefinitionPayload(customNotice).notifications.submitterEmail, false);
    assert.equal(toDefinitionPayload(customNotice).notifications.submitterEmail.enabled, true);
    assert.equal("enumKey" in defined.fields[0], false);
    assert.equal(defined.fields[0].options?.[0]?.value, "option");
    assert.equal(fieldTypesForKind("survey").includes("file"), false);
    assert.equal(fieldTypesForKind("collection").includes("radio"), false);
    assert.equal(duplicatePoliciesForKind("survey").includes("unlimited"), false);
    assert.equal(duplicatePoliciesForKind("collection").includes("visitor"), false);
    const view = surveyView({
      id: "form",
      key: "resume",
      title: "Resume",
      kind: "collection",
      identityPolicy: "any",
      duplicatePolicy: "unlimited",
      questions: [{ key: "resume", type: "file", label: "Resume", required: true, accept: "application/pdf", maxFiles: 2 }],
    });
    assert.equal(view.duplicatePolicy, "unlimited");
    assert.equal(surveyAttemptAfterSubmit(view.duplicatePolicy, false), "clear");
    assert.equal(surveyAttemptAfterSubmit(view.duplicatePolicy, true), "keep");
    assert.equal(surveyAttemptAfterSubmit("visitor", false), "done");
    const file = new File(["first"], "note.txt");
    const submitted = { answers: [{ key: "note", text: "Original" }], uploads: [{ key: "file", file }] };
    const revised = { ...submitted, answers: [{ key: "note", text: "Revised" }] };
    assert.equal(sameSurveyDraft(submitted, { answers: [...submitted.answers], uploads: [{ key: "file", file }] }), true);
    assert.equal(sameSurveyDraft(submitted, revised), false);
    assert.equal(sameSurveyDraft(submitted, { ...submitted, uploads: [{ key: "file", file: new File(["second"], "note.txt") }] }), false);
    assert.equal(rememberUnconfirmedDraft(undefined, submitted), submitted);
    assert.equal(rememberUnconfirmedDraft(submitted, revised), null);
    assert.equal(rememberUnconfirmedDraft(null, submitted), null);
    assert.deepEqual(surveySuccessPresentation("Your message has been sent successfully.", "DEMO-1"), { text: "Your message has been sent successfully.", toast: true });
    assert.deepEqual(surveySuccessPresentation("  ", "DEMO-1"), { text: "DEMO-1", toast: false });
    assert.deepEqual(surveySuccessPresentation(undefined, undefined), { text: "", toast: false });
    assert.equal(view.questions[0]?.type, "file");
    assert.equal(view.questions[0]?.accept, "application/pdf");
    assert.equal(view.questions[0]?.maxFiles, 2);
    const noteView = surveyView({
      id: "form",
      key: "note",
      title: "Note",
      kind: "collection",
      identityPolicy: "any",
      duplicatePolicy: "unlimited",
      questions: [{ key: "note", type: "textarea", label: "Note", required: false, rows: 6 }],
    });
    assert.equal(noteView.questions[0]?.rows, 6);
    const { database, close } = await openDatabase();
    const sent: string[] = [];
    const subjects: string[] = [];
    const conversions: { event?: string; action?: string; entryId?: string }[] = [];
    const digests: string[] = [];
    let tickets = 0;
    const app = stubApp(database, sent, subjects, conversions, digests, () => {
      tickets += 1;
    });
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
      });
      const definitions = createSurveyDefinitionService(database);
      await assert.rejects(
        () => definitions.create(site.id, {
          key: "impossible",
          remark: "Impossible",
          identityPolicy: "anonymous",
          duplicatePolicy: "member",
          definition: { fields: [{ type: "text", key: "name", label: "Name", required: true }] },
        }),
        SurveyValidationError,
      );
      assert.deepEqual(duplicatePoliciesForKind("collection", "anonymous"), ["unlimited", "context"]);
      const draft = await definitions.create(site.id, {
        key: "draft-form",
        remark: "Draft",
        definition: { fields: [{ type: "text", key: "name", label: "Name", required: true }] },
      });
      let form = await definitions.create(site.id, {
        key: "contact",
        remark: "Contact",
        kind: "collection",
        identityPolicy: "any",
        duplicatePolicy: "unlimited",
        definition: {
          fields: [
            { type: "text", key: "name", label: "Name", required: true, minLength: 4, maxLength: 20 },
            { type: "number", key: "age", label: "Age", min: 1, max: 120 },
          ],
        },
      });
      form = await definitions.publish(site.id, form.id);
      form = await definitions.update(site.id, form.id, {
        remark: "Contact",
        definition: {
          fields: [
            { type: "heading", key: "intro", label: "Intro" },
            { type: "text", key: "name", label: "Full name", required: true, minLength: 4, maxLength: 20 },
            { type: "number", key: "age", label: "Age", min: 1, max: 120 },
          ],
        },
      });
      form = await definitions.publish(site.id, form.id);
      const copy = await database.prepare("select copy_json from survey_collection_definitions where id=?").bind(form.id).first<{ copy_json: string }>();
      assert.match(copy?.copy_json ?? "", /Full name/);
      const resolved = await definitions.resolve(site.id, [form.id, draft.id, crypto.randomUUID()]);
      assert.deepEqual(resolved.map((item) => item.id), [form.id, draft.id]);
      assert.equal(resolved[0]?.remark, "Contact");
      assert.equal(resolved[0]?.kind, "collection");
      assert.equal(resolved[0]?.status, "published");
      assert.equal("definition" in (resolved[0] ?? {}), false);
      await assert.rejects(() => definitions.resolve(site.id, []), SurveyValidationError);

      const hidden = await surveyRef.resolve(refContext(database, site.id), [{ reference: "survey", id: draft.id }]);
      assert.equal(hidden.length, 0);
      const live = await surveyRef.resolve(refContext(database, site.id), [{ reference: "survey", id: form.id }]);
      assert.equal(live.length, 1);
      const record = live[0]?.record as { id?: string; questions?: { key?: string }[] };
      assert.equal(record.id, form.id);
      assert.equal(record.questions?.some((question) => question.key === "name"), true);
      assert.equal("answers" in (live[0]?.record as object), false);

      const translation = createTranslationService({ database, cache: memoryCache() });
      await translation.setGroupLocales({ groupKey: "site", sourceLocale: "en", locales: [] });
      assert.equal(await reconcileSurveyTranslations(database, translation, memoryCache()), 1);
      const first = await translation.readSource(surveyCopyKey(form.id));
      assert.ok(first);
      assert.equal(await translation.readSource(surveyCopyKey(draft.id)), undefined);
      assert.equal(await reconcileSurveyTranslations(database, translation, memoryCache()), 0);
      assert.equal((await translation.readSource(first.key))?.version, first.version);
      const task = live[0]!.translations[0]!;
      assert.deepEqual(first.source, task.source);
      assert.equal(task.key, "survey.copy." + form.id);
      const localized = structuredClone(task.source) as { title: string; questions: Record<string, { label: string }> };
      localized.title = "\u304a\u554f\u3044\u5408\u308f\u305b";
      localized.questions.name!.label = "\u304a\u540d\u524d";
      task.apply(localized);
      assert.equal((record as { title?: string }).title, localized.title);
      const name = record.questions?.find((field) => field.key === "name") as { label: string; minLength: number };
      assert.equal(name.label, "\u304a\u540d\u524d");
      assert.equal(name.minLength, 4);
      const token = crypto.randomUUID();
      await assert.rejects(
        () => submitPublicSurvey(app, submission(form.id, token, [{ key: "name", text: "Al" }, { key: "age", number: 30 }])),
        SurveyValidationError,
      );
      await assert.rejects(
        () => submitPublicSurvey(app, submission(form.id, token, [{ key: "name", text: "Alex" }, { key: "age", number: 200 }])),
        SurveyValidationError,
      );
      assert.equal(tickets, 0);
      const saved = await submitPublicSurvey(app, {
        ...submission(form.id, token, [{ key: "name", text: "Alex" }, { key: "age", number: 30 }]),
        ...requestPlace("/ja-jp/contact", "ja-jp"),
      });
      assert.equal(saved.status, "submitted");
      assert.equal(tickets, 1);
      const inbox = await listSubmissions(database, site.id, form.id, 0, 20);
      assert.equal(inbox.items.find((item) => item.id === saved.id)?.ownerType, "anonymous");
      const all = await listSubmissions(database, site.id, undefined, 0, 20);
      assert.equal(all.items.find((item) => item.id === saved.id)?.surveyTitle, "Contact");
      const listed = inbox.items.find((item) => item.id === saved.id);
      assert.equal(listed?.values.name, "Alex");
      assert.equal(listed?.values.age, 30);
      assert.equal(listed?.pagePath, "/ja-jp/contact");
      assert.equal(listed?.locale, "ja-jp");
      const counts = await definitions.list(site.id);
      assert.equal(counts.find((item) => item.id === form.id)?.submissions, 1);
      assert.equal(counts.filter((item) => item.id !== form.id).every((item) => item.submissions === 0), true);
      assert.equal(listed?.labels.name?.label, "Full name");
      assert.deepEqual(inbox.fields, [
        { key: "name", label: "Full name" },
        { key: "age", label: "Age" },
      ]);
      assert.equal(all.fields, undefined);
      assert.equal(all.items.find((item) => item.id === saved.id)?.values.name, "Alex");
      assert.equal(inbox.items.find((item) => item.id === saved.id)?.mark, "pending");
      assert.equal(inbox.items.find((item) => item.id === saved.id)?.remark, "");
      assert.deepEqual(inbox.marks, { pending: 1, useful: 0, spam: 0 });
      assert.deepEqual(await markSubmission(database, site.id, saved.id, "spam"), { id: saved.id, mark: "spam" });
      const spam = await listSubmissions(database, site.id, form.id, 0, 20, undefined, "spam");
      assert.equal(spam.total, 1);
      assert.equal(spam.items[0]?.id, saved.id);
      assert.deepEqual(spam.marks, { pending: 0, useful: 0, spam: 1 });
      assert.equal((await listSubmissions(database, site.id, form.id, 0, 20, undefined, "pending")).total, 0);
      const read = await readSubmission(database, site.id, saved.id);
      assert.equal(read.mark, "spam");
      assert.equal(read.remark, "");
      assert.equal(read.pagePath, "/ja-jp/contact");
      assert.equal(read.locale, "ja-jp");
      assert.equal(read.surveyTitle, "Contact");
      assert.deepEqual(await remarkSubmission(database, site.id, saved.id, "  Follow up "), { id: saved.id, remark: "Follow up" });
      const noted = await listSubmissions(database, site.id, form.id, 0, 20, "follow");
      assert.equal(noted.total, 1);
      assert.equal(noted.items[0]?.id, saved.id);
      assert.equal(noted.items[0]?.remark, "Follow up");
      const withRemark = await listSubmissions(database, site.id, form.id, 0, 20, undefined, undefined, undefined, undefined, "present");
      assert.equal(withRemark.total, 1);
      assert.equal(withRemark.items[0]?.id, saved.id);
      assert.deepEqual(withRemark.marks, { pending: 0, useful: 0, spam: 1 });
      assert.equal((await listSubmissions(database, site.id, form.id, 0, 20, "alex", undefined, undefined, undefined, "absent")).total, 0);
      assert.equal((await readSubmission(database, site.id, saved.id)).remark, "Follow up");
      assert.deepEqual(await remarkSubmission(database, site.id, saved.id, "   "), { id: saved.id, remark: "" });
      assert.equal((await listSubmissions(database, site.id, form.id, 0, 20, "follow")).total, 0);
      assert.equal((await listSubmissions(database, site.id, form.id, 0, 20, undefined, undefined, undefined, undefined, "present")).total, 0);
      assert.equal((await listSubmissions(database, site.id, form.id, 0, 20, "alex", undefined, undefined, undefined, "absent")).total, 1);
      await assert.rejects(() => remarkSubmission(database, site.id, crypto.randomUUID(), "Later"), SurveyNotFoundError);
      const reference = inbox.items.find((item) => item.id === saved.id)?.reference ?? "";
      const byAnswer = await listSubmissions(database, site.id, form.id, 0, 20, "alex");
      assert.equal(byAnswer.total, 1);
      assert.equal(byAnswer.items[0]?.id, saved.id);
      const matched = await listSubmissions(database, site.id, form.id, 0, 20, reference.slice(0, 4).toUpperCase());
      assert.equal(matched.total, 1);
      assert.equal(matched.items[0]?.id, saved.id);
      const missed = await listSubmissions(database, site.id, form.id, 0, 20, "zzzzzzzz");
      assert.equal(missed.total, 0);
      const wildcard = await listSubmissions(database, site.id, form.id, 0, 20, "%");
      assert.equal(wildcard.total, 0);
      assert.deepEqual(conversions, [{ event: "conversion", action: "contact", entryId: "" }]);
      const now = "2026-01-01T00:00:00.000Z";
      const moduleId = crypto.randomUUID();
      const storedEntryId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_modules (id, key, name, group_key, type, visibility, route_prefix, sort_order, status, revision, created_at, updated_at) values (?, 'hours', 'Hours', 'content', 'model', 'public', '', 0, 'active', 1, ?, ?)",
      ).bind(moduleId, now, now).run();
      await installEntityFixture(database, moduleId, { key: "hours" });
      await database.prepare(
        "insert into cms_entry_hours (id, module_id, sort_order, status, revision, created_at, updated_at) values (?, ?, 0, 'active', 1, ?, ?)",
      ).bind(storedEntryId, moduleId, now, now).run();
      await submitPublicSurvey(app, { ...submission(form.id, crypto.randomUUID(), [{ key: "name", text: "Alex" }, { key: "age", number: 30 }]), entryId: storedEntryId });
      assert.equal(conversions.at(-1)?.entryId, storedEntryId);
      await submitPublicSurvey(app, { ...submission(form.id, crypto.randomUUID(), [{ key: "name", text: "Alex" }, { key: "age", number: 30 }]), entryId: crypto.randomUUID() });
      assert.equal(conversions.at(-1)?.entryId, "");
      const sessions = await database.prepare("select count(*) as total from survey_sessions where survey_id=? and status='submitted'").bind(form.id).first<{ total: number }>();
      assert.equal(sessions?.total, 3);
      const replay = await submitPublicSurvey(app, submission(form.id, token, [{ key: "name", text: "Alex" }, { key: "age", number: 30 }]));
      assert.equal(replay.replayed, true);
      assert.equal(replay.id, saved.id);
      const replayWithoutAnswers = await submitPublicSurvey(app, { ...submission(form.id, token, []), ticket: "bad" });
      assert.equal(replayWithoutAnswers.replayed, true);
      assert.equal(replayWithoutAnswers.id, saved.id);
      assert.equal(replayWithoutAnswers.reference, saved.reference);
      assert.equal(tickets, 3);
      assert.equal(conversions.length, 3);
      const later = await submitPublicSurvey(app, submission(form.id, crypto.randomUUID(), [{ key: "name", text: "Blair" }, { key: "age", number: 4 }]));
      assert.equal(later.replayed, false);
      assert.notEqual(later.id, saved.id);
      assert.equal((await readSubmission(database, site.id, saved.id)).values.name, "Alex");
      assert.equal((await readSubmission(database, site.id, later.id)).values.name, "Blair");
      let choices = await definitions.create(site.id, {
        key: "choices",
        remark: "Choices",
        kind: "collection",
        definition: {
          fields: [{
            type: "checkbox",
            key: "topics",
            label: "Topics",
            required: true,
            options: [
              { label: "Product", value: "product" },
              { label: "Pricing", value: "pricing" },
            ],
          }],
        },
      });
      choices = await definitions.publish(site.id, choices.id);
      const choiceToken = crypto.randomUUID();
      const choiceSaved = await submitPublicSurvey(app, {
        ...submission(choices.id, choiceToken, []),
        answers: [{ key: "topics", options: ["product", "pricing"] }],
      });
      const choiceRead = await readSubmission(database, site.id, choiceSaved.id);
      assert.deepEqual(choiceRead.values.topics, ["product", "pricing"]);
      const choiceList = await listSubmissions(database, site.id, choices.id, 0, 20);
      const choiceItem = choiceList.items.find((item) => item.id === choiceSaved.id);
      assert.deepEqual(choiceItem?.values.topics, ["product", "pricing"]);
      assert.equal(choiceItem?.labels.topics?.options?.product, "Product");
      assert.deepEqual(choiceList.fields, [{ key: "topics", label: "Topics" }]);
      const choiceAnswerIds = (await database.prepare("select id from survey_answers where session_id=?").bind(choiceSaved.id).all<{ id: string }>()).results.map((row) => row.id);
      assert.equal(choiceAnswerIds.length, 1);
      assert.equal((await database.prepare("select count(*) as total from survey_answer_options where answer_id=?").bind(choiceAnswerIds[0]).first<{ total: number }>())?.total, 2);
      assert.deepEqual(await deleteSubmission(app, site.id, choiceSaved.id), { id: choiceSaved.id, deleted: true });
      assert.equal((await database.prepare("select count(*) as total from survey_answers where session_id=?").bind(choiceSaved.id).first<{ total: number }>())?.total, 0);
      assert.equal((await database.prepare("select count(*) as total from survey_answer_options where answer_id=?").bind(choiceAnswerIds[0]).first<{ total: number }>())?.total, 0);
      await assert.rejects(() => readSubmission(database, site.id, choiceSaved.id), SurveyNotFoundError);
      await assert.rejects(() => deleteSubmission(app, site.id, choiceSaved.id), SurveyNotFoundError);
      assert.equal((await listSubmissions(database, site.id, choices.id, 0, 20)).items.some((item) => item.id === choiceSaved.id), false);
      assert.equal(tickets, 5);
      const choiceNow = new Date().toISOString();
      const choiceSession = crypto.randomUUID();
      const choiceAnswer = crypto.randomUUID();
      const multiAnswer = crypto.randomUUID();
      await database.prepare(
        `insert into survey_sessions (
          id, survey_kind, survey_id, status, respondent_kind, member_account_id, guest_account_id, visitor_hash,
          dedupe_key, client_token, public_code, locale, page_path, block_id, entry_id, submitted_at, created_at, updated_at
        ) values (?,'collection',?,'submitted','anonymous',null,null,null,null,?,?,?,'/',null,null,?,?,?)`,
      ).bind(choiceSession, form.id, crypto.randomUUID(), "choicecode000001", "en", choiceNow, choiceNow, choiceNow).run();
      await database.prepare(
        `insert into survey_answers (id, session_id, question_key, question_type, shown, value_text, value_number, value_option, created_at, updated_at)
         values (?,?,'topic','select',1,null,null,'chosen',?,?)`,
      ).bind(choiceAnswer, choiceSession, choiceNow, choiceNow).run();
      await database.prepare(
        `insert into survey_answers (id, session_id, question_key, question_type, shown, value_text, value_number, value_option, created_at, updated_at)
         values (?,?,'topics','checkbox',1,null,null,null,?,?)`,
      ).bind(multiAnswer, choiceSession, choiceNow, choiceNow).run();
      await database.prepare(
        "insert into survey_answer_options (id, answer_id, option_key, sort_order, created_at, updated_at) values (?,?,?,?,?,?)",
      ).bind(crypto.randomUUID(), multiAnswer, "picked", 0, choiceNow, choiceNow).run();
      const byChoice = await listSubmissions(database, site.id, form.id, 0, 20, "chosen");
      assert.equal(byChoice.items.some((item) => item.id === choiceSession), true);
      const listedChoice = byChoice.items.find((item) => item.id === choiceSession);
      assert.equal(listedChoice?.values.topic, "chosen");
      assert.deepEqual(listedChoice?.values.topics, ["picked"]);
      await database.prepare(
        "update survey_collection_definitions set copy_json=? where id=?",
      ).bind(JSON.stringify({ title: "Contact", questions: { topic: { label: "Topic", options: { ...Object.fromEntries(Array.from({ length: 39 }, (_, index) => [`choice${index}`, `Selected ${index}`])), chosen: "Selected choice" } } } }), form.id).run();
      const byLabel = await listSubmissions(withD1ParameterLimit(database), site.id, form.id, 0, 20, "selected");
      assert.equal(byLabel.items.some((item) => item.id === choiceSession), true);
      const byMulti = await listSubmissions(database, site.id, form.id, 0, 20, "picked");
      assert.equal(byMulti.items.some((item) => item.id === choiceSession), true);

      let mail = await definitions.create(site.id, {
        key: "mail",
        remark: "Mail",
        definition: { fields: [{ type: "email", key: "email", label: "Email", required: true }] },
      });
      mail = await definitions.publish(site.id, mail.id);
      await submitPublicSurvey(app, submission(mail.id, crypto.randomUUID(), [{ key: "email", text: "person@example.com" }]));
      assert.deepEqual(sent, ["person@example.com"]);
      const ranked = emptySurveyValues();
      ranked.kind = "survey";
      ranked.key = "ranked";
      ranked.remark = "Ranked";
      ranked.duplicatePolicy = "context";
      ranked.adminNotice = "on";
      ranked.notifyEmail = "ops@example.com";
      ranked.adminTemplate = "on";
      ranked.adminSubject = "Order {{fields.order}} {{reference}}";
      ranked.adminText = "Order {{fields.order}}";
      ranked.adminHtml = "<p>{{reference}}</p>";
      ranked.fields = [{
        ...ranked.fields[0],
        type: "rank",
        key: "order",
        label: "Order",
        required: true,
        optionsText: "First|first\nTop pick|top_pick",
      }];
      let rankedForm = await definitions.create(site.id, {
        key: ranked.key,
        remark: ranked.remark,
        kind: "survey",
        identityPolicy: "any",
        duplicatePolicy: "context",
        notifyEmail: surveyNotifyEmail(ranked),
        definition: toDefinitionPayload(ranked),
      });
      rankedForm = await definitions.publish(site.id, rankedForm.id);
      const rankedSaved = await submitPublicSurvey(app, {
        ...submission(rankedForm.id, crypto.randomUUID(), []),
        entryId: crypto.randomUUID(),
        answers: [{ key: "order", text: "top_pick,first" }],
      });
      assert.match(subjects.at(-1) ?? "", /^Order Top pick, First /);
      const byRankLabel = await listSubmissions(database, site.id, rankedForm.id, 0, 20, "Top pick");
      assert.equal(byRankLabel.items.some((item) => item.id === rankedSaved.id), true);
      assert.equal((await listSubmissions(database, site.id, rankedForm.id, 0, 20, "zzzzzzzz")).total, 0);
      await definitions.update(site.id, mail.id, {
        remark: "Mail",
        definition: { fields: [{ type: "text", key: "name", label: "Name", required: true }] },
      });

      let resume = await definitions.create(site.id, {
        key: "resume",
        remark: "Resume",
        definition: { fields: [{ type: "file", key: "resume", label: "Resume", required: true, accept: "application/pdf" }] },
      });
      resume = await definitions.publish(site.id, resume.id);
      const file: RawFile = { field: "file:resume", bytes: new Uint8Array([1, 2, 3]), contentType: "application/pdf", filename: "cv.pdf" };
      await assert.rejects(
        () => submitPublicSurvey(app, { ...submission(resume.id, crypto.randomUUID(), []), files: [{ ...file, contentType: "image/png" }] }),
        SurveyValidationError,
      );
      const uploaded = await submitPublicSurvey(app, { ...submission(resume.id, crypto.randomUUID(), []), files: [file] });
      const stored = await database.prepare(
        `select file.id, file.object_key, file.logical_path, file.byte_size from survey_answer_files file
         join survey_answers answer on answer.id=file.answer_id
         join survey_sessions session on session.id=answer.session_id
         where session.id=?`,
      ).bind(uploaded.id).first<{ id: string; object_key: string; logical_path: string; byte_size: number }>();
      assert.equal(stored?.byte_size, 3);
      assert.match(stored?.object_key ?? "", /^default\//);
      assert.match(stored?.logical_path ?? "", /^surveys\//);
      const resumeList = await listSubmissions(database, site.id, resume.id, 0, 20);
      const resumeItem = resumeList.items.find((item) => item.id === uploaded.id);
      assert.equal(resumeItem?.files[0]?.fieldKey, "resume");
      assert.equal(resumeItem?.files[0]?.logicalPath, stored?.logical_path);
      assert.deepEqual(resumeList.fields, [{ key: "resume", label: "Resume" }]);
      const preview = await createSubmissionFileUrl(app, site.id, stored?.id ?? "");
      assert.match(preview.url, /^\/_\/public\/storage\/read\?/);
      assert.deepEqual(await deleteSubmission(app, site.id, uploaded.id), { id: uploaded.id, deleted: true });
      const removedFile = await database.prepare(
        "select count(*) as total from storage_entries where deleted_at is null and logical_path=?",
      ).bind(stored?.logical_path ?? "").first<{ total: number }>();
      assert.equal(removedFile?.total, 0);
      assert.equal((await database.prepare("select count(*) as total from survey_answer_files where id=?").bind(stored?.id ?? "").first<{ total: number }>())?.total, 0);
      await assert.rejects(() => createSubmissionFileUrl(app, site.id, stored?.id ?? ""), SurveyNotFoundError);
      let blockStore = true;
      const flakyStorage = {
        ...app,
        async storage() {
          return {
            ...await app.storage(),
            async put() {
              if (blockStore) throw new Error("store down");
              return { etag: "etag" };
            },
            async delete() {},
          };
        },
      } as typeof app;
      const heldToken = crypto.randomUUID();
      const ticketsBeforeHold = tickets;
      await assert.rejects(
        () => submitPublicSurvey(flakyStorage, { ...submission(resume.id, heldToken, []), files: [file] }),
        (error: unknown) => error instanceof Error && error.message === "store down",
      );
      assert.equal(tickets, ticketsBeforeHold);
      const held = await database.prepare("select count(*) as total from survey_sessions where client_token=?").bind(heldToken).first<{ total: number }>();
      assert.equal(held?.total, 0);
      blockStore = false;
      const heldSubmit = await submitPublicSurvey(flakyStorage, { ...submission(resume.id, heldToken, []), files: [file] });
      assert.equal(typeof heldSubmit.reference, "string");
      assert.equal(tickets, ticketsBeforeHold + 1);
      const limited = {
        ...app,
        async config() {
          return { ...await app.config(), async get() { return { key: "survey.settings", encoding: "json-row", visibility: "private", version: 1, updatedAt: "", value: { ...defaultSurveySettings, fileExtensions: [".pdf"] } }; } };
        },
      } as typeof app;
      await assert.rejects(
        () => submitPublicSurvey(limited, { ...submission(resume.id, crypto.randomUUID(), []), files: [{ ...file, filename: "notes.txt" }] }),
        SurveyValidationError,
      );
      const namedPdf = await submitPublicSurvey(limited, { ...submission(resume.id, crypto.randomUUID(), []), files: [{ ...file, filename: "CV.PDF" }] });
      assert.equal(namedPdf.status, "submitted");
      const resumeRecord = await surveyRef.resolve(refContext(database, site.id), [{ reference: "survey", id: resume.id }]);
      const resumeQuestion = surveyView(resumeRecord[0]?.record as never).questions[0];
      assert.equal(resumeQuestion?.maxFileSize, 5 * 1024 * 1024);
      assert.equal(answerError(
        resumeQuestion ? [resumeQuestion] : [],
        [{ key: "resume" }],
        [{ key: "resume", size: 5 * 1024 * 1024 + 1, type: "application/pdf", name: "cv.pdf" }],
      ), "Answer Resume");
      const nowCap = new Date().toISOString();
      await database.prepare(
        `insert into config_records (id, key, value_raw, encoding, visibility, version, created_at, updated_at)
         values (?,?,?,'json-row','private',1,?,?)`,
      ).bind(crypto.randomUUID(), surveySettingsKey(site.id), JSON.stringify({ maxFileSize: 1024, fileExtensions: [".pdf"] }), nowCap, nowCap).run();
      const capped = await surveyRef.resolve(refContext(database, site.id), [{ reference: "survey", id: resume.id }]);
      const cappedQuestion = surveyView(capped[0]?.record as never).questions[0];
      assert.equal(cappedQuestion?.maxFileSize, 1024);
      assert.equal(cappedQuestion?.accept, "application/pdf");
      assert.equal(cappedQuestion?.fileExtensions, ".pdf");
      assert.equal(fileInputAccept(cappedQuestion ?? {}), ".pdf");
      assert.equal(fileInputAccept({ accept: ".doc", fileExtensions: ".pdf" }), ".pdf");
      assert.equal(fileInputAccept({ accept: ".pdf", fileExtensions: "*" }), ".pdf");
      assert.equal(fileInputAccept({ fileExtensions: "*" }), undefined);
      assert.equal(answerError(
        [{ key: "resume", type: "file", label: "Resume", required: false, width: 2, placeholder: "", options: [], fileExtensions: "*" }],
        [],
        [{ key: "resume", size: 3, type: "text/plain", name: "notes.txt" }],
      ), undefined);
      assert.equal(answerError(
        [{ key: "resume", type: "file", label: "Resume", required: false, width: 2, placeholder: "", options: [], accept: ".doc", fileExtensions: ".pdf" }],
        [],
        [{ key: "resume", size: 3, type: "application/pdf", name: "cv.pdf" }],
      ), "Answer Resume");
      assert.equal(answerError(
        cappedQuestion ? [cappedQuestion] : [],
        [{ key: "resume" }],
        [{ key: "resume", size: 3, type: "application/pdf", name: "notes.txt" }],
      ), "Answer Resume");
      assert.equal(answerError(
        cappedQuestion ? [cappedQuestion] : [],
        [{ key: "resume" }],
        [{ key: "resume", size: 3, type: "application/pdf", name: "cv.pdf" }],
      ), undefined);
      await createCmsDomainService(database).create(site.id, { host: "files.example", canonicalPolicy: "independent" });
      const cleared: string[] = [];
      const published = new Map<string, string>();
      await updateSettings({
        body: { siteId: site.id, ...defaultSurveySettings, maxFileSize: 2048 },
        parse: (_schema: unknown, value: unknown) => value,
        json: (data: unknown) => data,
        fail() { throw new Error("settings failed"); },
        app: {
          async config() {
            return { async set(_key: string, input: { value: unknown }) { return { value: input.value }; } };
          },
          async database() { return database; },
          async cache() {
            return {
              async list() { return ["page-document:files.example/resume", "page-document:other.example/resume"]; },
              async delete(key: string) { cleared.push(key); },
              async put(key: string, value: string) { published.set(key, value); },
            };
          },
        },
      } as never);
      assert.deepEqual(cleared, [sitemapScanCacheKey(site.id), "page-document:files.example/resume"]);
      assert.ok(published.get(documentGenerationKey));

      let notice = await definitions.create(site.id, {
        key: "notice",
        remark: "Notice",
        notifyEmail: "admin@example.com",
        definition: { fields: [{ type: "text", key: "name", label: "Name", required: true }] },
      });
      notice = await definitions.publish(site.id, notice.id);
      const before = conversions.length;
      const noticed = await submitPublicSurvey(app, submission(notice.id, crypto.randomUUID(), [{ key: "name", text: "Ada" }]));
      const delivery = await database.prepare(
        "select status, last_error from survey_deliveries where session_id=?",
      ).bind(noticed.id).first<{ status: string; last_error: string | null }>();
      assert.equal(delivery?.status, "failed");
      assert.match(delivery?.last_error ?? "", /smtp down/);
      const keptSession = await database.prepare("select status from survey_sessions where id=?").bind(noticed.id).first<{ status: string }>();
      assert.equal(keptSession?.status, "submitted");
      assert.equal(conversions.length, before + 1);
      assert.equal(conversions.at(-1)?.action, "notice");
      const quietDefined = toDefinitionPayload(emptySurveyValues());
      let quiet = await definitions.create(site.id, {
        key: "quiet",
        remark: "Quiet",
        notifyEmail: "admin@example.com",
        definition: {
          fields: [{ type: "email", key: "email", label: "Email", required: true }],
          notifications: quietDefined.notifications,
        },
      });
      quiet = await definitions.publish(site.id, quiet.id);
      const sentBeforeQuiet = sent.length;
      const quietSubmission = await submitPublicSurvey(app, submission(quiet.id, crypto.randomUUID(), [{ key: "email", text: "quiet@example.com" }]));
      const quietDeliveries = await database.prepare("select count(*) as total from survey_deliveries where session_id=?").bind(quietSubmission.id).first<{ total: number }>();
      assert.equal(quietDeliveries?.total, 0);
      assert.equal(sent.length, sentBeforeQuiet);
      const voicedValues = emptySurveyValues();
      voicedValues.submitterNotice = "on";
      voicedValues.submitterTemplate = "on";
      voicedValues.submitterSubject = "Hello {{reference}}";
      voicedValues.submitterText = "Body {{reference}}";
      voicedValues.submitterHtml = "<p>{{reference}}</p>";
      const voicedDefined = toDefinitionPayload(voicedValues);
      let voiced = await definitions.create(site.id, {
        key: "voiced",
        remark: "Voiced",
        definition: {
          fields: [{ type: "email", key: "email", label: "Email", required: true }],
          notifications: voicedDefined.notifications,
        },
      });
      voiced = await definitions.publish(site.id, voiced.id);
      const voicedSubmission = await submitPublicSurvey(app, submission(voiced.id, crypto.randomUUID(), [{ key: "email", text: "voiced@example.com" }]));
      const voicedDelivery = await database.prepare("select status from survey_deliveries where session_id=?").bind(voicedSubmission.id).first<{ status: string }>();
      assert.equal(voicedDelivery?.status, "sent");
      assert.equal(subjects.at(-1), `Hello ${voicedSubmission.reference}`);
      const hiddenEmail = emptySurveyValues();
      hiddenEmail.adminNotice = "off";
      hiddenEmail.notifyEmail = "not-an-email";
      assert.equal(surveyNotifyEmail(hiddenEmail), null);
      hiddenEmail.adminNotice = "on";
      assert.equal(surveyNotifyEmail(hiddenEmail), "not-an-email");
      hiddenEmail.notifyEmail = " ops@example.com ";
      assert.equal(surveyNotifyEmail(hiddenEmail), "ops@example.com");
      const deskValues = emptySurveyValues();
      deskValues.submitterNotice = "off";
      deskValues.adminNotice = "on";
      deskValues.adminTemplate = "on";
      deskValues.adminSubject = "Desk {{reference}}";
      deskValues.adminText = "Queue {{reference}}";
      deskValues.adminHtml = "<p>{{reference}}</p>";
      const deskDefined = toDefinitionPayload(deskValues);
      let desk = await definitions.create(site.id, {
        key: "desk",
        remark: "Desk",
        notifyEmail: "ops@example.com",
        definition: {
          fields: [{ type: "text", key: "name", label: "Name", required: true }],
          notifications: deskDefined.notifications,
        },
      });
      desk = await definitions.publish(site.id, desk.id);
      const deskSubmission = await submitPublicSurvey(app, submission(desk.id, crypto.randomUUID(), [{ key: "name", text: "Ada" }]));
      assert.equal(subjects.at(-1), `Desk ${deskSubmission.reference}`);
      const plainValues = emptySurveyValues();
      plainValues.submitterNotice = "on";
      plainValues.submitterTemplate = "off";
      plainValues.submitterSubject = "Ignored {{reference}}";
      plainValues.submitterText = "Ignored {{reference}}";
      plainValues.submitterHtml = "<p>Ignored {{reference}}</p>";
      const plainDefined = toDefinitionPayload(plainValues);
      let plain = await definitions.create(site.id, {
        key: "plain",
        remark: "Plain",
        definition: {
          fields: [{ type: "email", key: "email", label: "Email", required: true }],
          notifications: plainDefined.notifications,
        },
      });
      plain = await definitions.publish(site.id, plain.id);
      const plainSubmission = await submitPublicSurvey(app, submission(plain.id, crypto.randomUUID(), [{ key: "email", text: "plain@example.com" }]));
      assert.equal(subjects.at(-1), `We received ${plainSubmission.reference}`);
      const surveyNotice = emptySurveyValues();
      surveyNotice.kind = "survey";
      surveyNotice.submitterNotice = "on";
      surveyNotice.submitterTemplate = "on";
      surveyNotice.submitterSubject = "Hi {{reference}}";
      surveyNotice.submitterText = "Hi {{reference}}";
      surveyNotice.submitterHtml = "<p>{{reference}}</p>";
      assert.equal(toDefinitionPayload(surveyNotice).notifications.submitterEmail.enabled, true);
      assert.equal(toDefinitionPayload(surveyNotice).notifications.submitterEmail.subject, "Hi {{reference}}");
      assert.equal(surveyNoticeBlock(surveyNotice), undefined);
      const reopenedSurvey = toBuilderValues({
        key: "pulse",
        remark: "Pulse",
        kind: "survey",
        notifications: {
          submitterEmail: { enabled: true, notice: { subject: "Hi {{reference}}", text: "Hi {{reference}}", html: "<p>{{reference}}</p>" } },
          adminEmail: { enabled: false },
        },
        definition: { fields: [{ type: "radio", key: "score", label: "Score", required: true, width: 1, options: [{ value: "a", label: "A" }] }] },
      });
      assert.equal(reopenedSurvey.submitterNotice, "on");
      assert.equal(reopenedSurvey.submitterTemplate, "on");
      surveyNotice.remark = "Notice";
      surveyNotice.key = "notice-survey";
      surveyNotice.duplicatePolicy = "visitor";
      surveyNotice.adminNotice = "on";
      surveyNotice.notifyEmail = "ops@example.com";
      const storedNotice = await definitions.create(site.id, {
        key: surveyNotice.key,
        remark: surveyNotice.remark,
        kind: "survey",
        identityPolicy: "any",
        duplicatePolicy: "visitor",
        notifyEmail: surveyNotifyEmail(surveyNotice),
        definition: toDefinitionPayload(surveyNotice),
      });
      const reloadedNotice = toBuilderValues((await definitions.get(site.id, storedNotice.id))!);
      assert.equal(reloadedNotice.kind, "survey");
      assert.equal(reloadedNotice.submitterNotice, "on");
      assert.equal(reloadedNotice.submitterTemplate, "on");
      assert.equal(reloadedNotice.submitterSubject, "Hi {{reference}}");
      assert.equal(reloadedNotice.adminNotice, "on");
      assert.equal(reloadedNotice.notifyEmail, "ops@example.com");
      const collectionNotice = emptySurveyValues();
      collectionNotice.remark = "Notice collection";
      collectionNotice.key = "notice-collection";
      collectionNotice.submitterNotice = "on";
      collectionNotice.adminNotice = "on";
      collectionNotice.notifyEmail = "desk@example.com";
      const storedCollection = await definitions.create(site.id, {
        key: collectionNotice.key,
        remark: collectionNotice.remark,
        kind: "collection",
        notifyEmail: surveyNotifyEmail(collectionNotice),
        definition: toDefinitionPayload(collectionNotice),
      });
      const reloadedCollection = toBuilderValues((await definitions.get(site.id, storedCollection.id))!);
      assert.equal(reloadedCollection.kind, "collection");
      assert.equal(reloadedCollection.submitterNotice, "on");
      assert.equal(reloadedCollection.adminNotice, "on");
      assert.equal(reloadedCollection.notifyEmail, "desk@example.com");
      const incomplete = emptySurveyValues();
      incomplete.remark = "Hello";
      incomplete.submitterNotice = "on";
      incomplete.submitterTemplate = "on";
      assert.equal(surveyNoticeBlock(incomplete), "Submitter email needs a subject, text, and HTML, including {{reference}}.");
      assert.ok(surveySaveIssues(incomplete).some(issue => issue.tab === "submitter"));

      assert.deepEqual(
        surveyPublicRoutes.routes.map((route) => route.mate.name),
        ["public.survey.submit"],
      );
      const kept = await database.prepare("select status from survey_sessions where id=?").bind(saved.id).first<{ status: string }>();
      assert.equal(kept?.status, "submitted");

      const mismatchToken = crypto.randomUUID();
      await assert.rejects(
        () => submitPublicSurvey(app, {
          ...submission(form.id, mismatchToken, [{ key: "name", text: "Alex" }, { key: "age", number: 30 }]),
          ticket: `op:${crypto.randomUUID()}`,
        }),
        SurveyValidationError,
      );
      const mismatched = await database.prepare("select count(*) as total from survey_sessions where client_token=?").bind(mismatchToken).first<{ total: number }>();
      assert.equal(mismatched?.total, 0);

      let survey = await definitions.create(site.id, {
        key: "pulse",
        remark: "Pulse",
        kind: "survey",
        identityPolicy: "any",
        duplicatePolicy: "visitor",
        definition: { fields: [{ type: "nps", key: "score", label: "Score", required: true, min: 0, max: 10, nps: true }] },
      });
      survey = await definitions.publish(site.id, survey.id);
      const visitorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const digestsBefore = digests.length;
      const bareCookies = { get(name: string) { return name === "wu_a" ? visitorId : undefined; } };
      await assert.rejects(
        () => submitPublicSurvey(app, { ...submission(survey.id, crypto.randomUUID(), [{ key: "score", number: 8 }]), cookies: bareCookies }),
        SurveyValidationError,
      );
      assert.equal(digests.length, digestsBefore);
      const seenCookies = { get(name: string) { return name === "wu_a" ? `${visitorId}.1` : undefined; } };
      const scored = await submitPublicSurvey(app, { ...submission(survey.id, crypto.randomUUID(), [{ key: "score", number: 8 }]), cookies: seenCookies });
      assert.equal(scored.status, "submitted");
      assert.equal(digests.at(-1), visitorId);
      const migratedCookies = { get(name: string) {
        if (name === "wu_a_public") return `${visitorId}.1`;
        return name === "wu_a" ? "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.1" : undefined;
      } };
      await assert.rejects(
        () => submitPublicSurvey(app, { ...submission(survey.id, crypto.randomUUID(), [{ key: "score", number: 8 }]), cookies: migratedCookies }),
        SurveyConflictError,
      );
      assert.equal(digests.at(-1), visitorId);
      const conversionsBeforeEu = conversions.length;
      const digestsBeforeEu = digests.length;
      await assert.rejects(
        () => submitPublicSurvey(app, { ...submission(survey.id, crypto.randomUUID(), [{ key: "score", number: 8 }]), cookies: seenCookies, country: "DE" }),
        SurveyValidationError,
      );
      assert.equal(conversions.length, conversionsBeforeEu);
      assert.equal(digests.length, digestsBeforeEu);
      const scoredRow = await database.prepare("select visitor_hash, dedupe_key from survey_sessions where id=?").bind(scored.id).first<{ visitor_hash: string | null; dedupe_key: string | null }>();
      assert.equal(scoredRow?.visitor_hash, "visitor-hash");
      assert.equal(scoredRow?.dedupe_key, "visitor:visitor-hash");

      let mood = await definitions.create(site.id, {
        key: "mood",
        remark: "Mood",
        kind: "survey",
        duplicatePolicy: "context",
        definition: { fields: [{ type: "nps", key: "mood", label: "Mood", required: false, min: 1, max: 5 }] },
      });
      mood = await definitions.publish(site.id, mood.id);
      const untouched = await submitPublicSurvey(app, { ...submission(mood.id, crypto.randomUUID(), [{ key: "mood" }]), entryId: crypto.randomUUID() });
      const moodAnswer = await database.prepare(
        "select value_number from survey_answers where session_id=? and question_key='mood'",
      ).bind(untouched.id).first<{ value_number: number | null }>();
      assert.equal(moodAnswer?.value_number, null);
      const scoredMood = await submitPublicSurvey(app, { ...submission(mood.id, crypto.randomUUID(), [{ key: "mood", number: 4 }]), entryId: crypto.randomUUID() });
      const scoredAnswer = await database.prepare(
        "select value_number from survey_answers where session_id=? and question_key='mood'",
      ).bind(scoredMood.id).first<{ value_number: number | null }>();
      assert.equal(scoredAnswer?.value_number, 4);
      const guestId = crypto.randomUUID();
      const guestNow = new Date().toISOString();
      await database.prepare("insert into guest_accounts (id, created_at, updated_at) values (?,?,?)").bind(guestId, guestNow, guestNow).run();
      await database.prepare(
        `insert into survey_sessions (
          id, survey_kind, survey_id, status, respondent_kind, member_account_id, guest_account_id, visitor_hash,
          dedupe_key, client_token, public_code, locale, page_path, block_id, entry_id, submitted_at, created_at, updated_at
        ) values (?,'survey',?,'submitted','guest',null,?,null,null,?,?,?,'/survey',null,null,?,?,?)`,
      ).bind(
        crypto.randomUUID(), mood.id, guestId,
        crypto.randomUUID(), crypto.randomUUID().replaceAll("-", "").slice(0, 16), "en",
        guestNow, guestNow, guestNow,
      ).run();
      const respondents = await listRespondents(database, site.id);
      assert.equal(respondents.length, 1);
      assert.equal(respondents[0]?.kind, "guest");
      assert.equal(respondents[0]?.accountId, guestId);
      assert.deepEqual(respondents[0]?.surveys.map((item) => item.remark), ["Mood"]);
      assert.equal(respondents[0]?.surveys[0]?.submissions, 1);
      assert.equal(respondents[0]?.submissions, 1);
      const guestInbox = await listSubmissions(database, site.id, mood.id, 0, 20, undefined, undefined, guestId, "guest");
      assert.equal(guestInbox.total, 1);
      assert.equal(guestInbox.items[0]?.ownerKey, guestId);
      assert.equal((await listSubmissions(database, site.id, mood.id, 0, 20, undefined, undefined, guestId, "member")).total, 0);
      assert.ok((await listSubmissions(database, site.id, mood.id, 0, 20)).total > guestInbox.total);
      const memberId = crypto.randomUUID();
      await database.prepare(
        "insert into member_accounts (id, account, name, password_hash, status, created_at, updated_at) values (?,?,?,?, 'active',?,?)",
      ).bind(memberId, `member-${memberId.slice(0, 8)}`, "Member", "hash", guestNow, guestNow).run();
      await database.prepare(
        `insert into survey_sessions (
          id, survey_kind, survey_id, status, respondent_kind, member_account_id, guest_account_id, visitor_hash,
          dedupe_key, client_token, public_code, locale, page_path, block_id, entry_id, submitted_at, created_at, updated_at
        ) values (?,'survey',?,'submitted','member',?,null,null,null,?,?,?,'/survey',null,null,?,?,?)`,
      ).bind(
        crypto.randomUUID(), mood.id, memberId,
        crypto.randomUUID(), crypto.randomUUID().replaceAll("-", "").slice(0, 16), "en",
        guestNow, guestNow, guestNow,
      ).run();
      const memberInbox = await listSubmissions(database, site.id, undefined, 0, 20, undefined, undefined, memberId, "member");
      assert.equal(memberInbox.total, 1);
      assert.equal(memberInbox.items[0]?.ownerType, "customer");
      assert.equal(memberInbox.items[0]?.ownerKey, memberId);
      assert.equal((await listSubmissions(database, site.id, undefined, 0, 20, undefined, undefined, memberId, "guest")).total, 0);

      let placed = await definitions.create(site.id, {
        key: "placed",
        remark: "Placed",
        kind: "collection",
        duplicatePolicy: "context",
        definition: { fields: [{ type: "text", key: "note", label: "Note", required: false }] },
      });
      placed = await definitions.publish(site.id, placed.id);
      const entryId = crypto.randomUUID();
      const ticketsAtContext = tickets;
      await assert.rejects(
        () => submitPublicSurvey(app, submission(placed.id, crypto.randomUUID(), [{ key: "note", text: "hi" }])),
        SurveyValidationError,
      );
      assert.equal(tickets, ticketsAtContext);
      const placedToken = crypto.randomUUID();
      const placedEarly = await database.prepare("select count(*) as total from survey_sessions where survey_id=?").bind(placed.id).first<{ total: number }>();
      assert.equal(placedEarly?.total, 0);
      const placedSubmit = await submitPublicSurvey(app, {
        ...submission(placed.id, placedToken, [{ key: "note", text: "hi" }]),
        entryId,
      });
      const placedRow = await database.prepare("select entry_id, dedupe_key from survey_sessions where id=?").bind(placedSubmit.id).first<{ entry_id: string | null; dedupe_key: string | null }>();
      assert.equal(placedRow?.entry_id, entryId);
      assert.equal(placedRow?.dedupe_key, `context:${entryId}:anonymous`);

      const badToken = crypto.randomUUID();
      const ticketsBefore = tickets;
      await assert.rejects(
        () => submitPublicSurvey(app, { ...submission(form.id, badToken, [{ key: "name", text: "Alex" }, { key: "age", number: 30 }]), ticket: "bad" }),
        SurveyValidationError,
      );
      const missing = await database.prepare("select count(*) as total from survey_sessions where client_token=?").bind(badToken).first<{ total: number }>();
      assert.equal(missing?.total, 0);
      assert.equal(tickets, ticketsBefore);

      const replacedToken = crypto.randomUUID();
      const replacedApp = {
        ...app,
        async challenge() {
          const challenge = await app.challenge();
          return {
            ...challenge,
            async readTicket(scene: Parameters<typeof challenge.readTicket>[0], ticket: string) {
              const receipt = await challenge.readTicket(scene, ticket);
              const now = new Date().toISOString();
              await database.prepare("update challenge_slider set operation_id=? where id=?").bind(crypto.randomUUID(), receipt.challengeId).run();
              await database.prepare(
                `insert into challenge_slider (id, operation_id, scene, method, payload_ciphertext, status, attempt_count, replacement_id, expires_at, created_at)
                 values (?,?,?,?,?,?,?,?,?,?)`,
              ).bind(crypto.randomUUID(), replacedToken, "survey-submit", "slider", "x", "superseded", 1, receipt.challengeId, now, now).run();
              return receipt;
            },
            consumeTicket: (scene: Parameters<typeof challenge.consumeTicket>[0], ticket: string) => challenge.consumeTicket(scene, ticket),
          };
        },
      };
      const replaced = await submitPublicSurvey(replacedApp, submission(form.id, replacedToken, [{ key: "name", text: "Alex" }, { key: "age", number: 30 }]));
      assert.equal(typeof replaced.reference, "string");
      const foreignToken = crypto.randomUUID();
      const foreignApp = {
        ...app,
        async challenge() {
          const challenge = await app.challenge();
          return {
            ...challenge,
            async readTicket(scene: Parameters<typeof challenge.readTicket>[0], ticket: string) {
              const receipt = await challenge.readTicket(scene, ticket);
              const now = new Date().toISOString();
              await database.prepare("update challenge_slider set operation_id=? where id=?").bind(crypto.randomUUID(), receipt.challengeId).run();
              await database.prepare(
                `insert into challenge_slider (id, operation_id, scene, method, payload_ciphertext, status, attempt_count, replacement_id, expires_at, created_at)
                 values (?,?,?,?,?,?,?,?,?,?)`,
              ).bind(crypto.randomUUID(), crypto.randomUUID(), "survey-submit", "slider", "x", "superseded", 1, receipt.challengeId, now, now).run();
              return receipt;
            },
            consumeTicket: (scene: Parameters<typeof challenge.consumeTicket>[0], ticket: string) => challenge.consumeTicket(scene, ticket),
          };
        },
      };
      await assert.rejects(
        () => submitPublicSurvey(foreignApp, submission(form.id, foreignToken, [{ key: "name", text: "Alex" }, { key: "age", number: 30 }])),
        SurveyValidationError,
      );
      const foreignRow = await database.prepare("select count(*) as total from survey_sessions where client_token=?").bind(foreignToken).first<{ total: number }>();
      assert.equal(foreignRow?.total, 0);

      let anonymous = await definitions.create(site.id, {
        key: "anon-only",
        remark: "Anonymous",
        kind: "collection",
        identityPolicy: "anonymous",
        duplicatePolicy: "unlimited",
        definition: { fields: [{ type: "text", key: "name", label: "Name", required: true }] },
      });
      anonymous = await definitions.publish(site.id, anonymous.id);
      const anonymousToken = crypto.randomUUID();
      const anonymousSaved = await submitPublicSurvey(app, submission(anonymous.id, anonymousToken, [{ key: "name", text: "Ada" }]));
      const anonymousRow = await database.prepare("select respondent_kind from survey_sessions where id=?").bind(anonymousSaved.id).first<{ respondent_kind: string }>();
      assert.equal(anonymousRow?.respondent_kind, "anonymous");

      let retired = await definitions.create(site.id, {
        key: "retired",
        remark: "Retired",
        kind: "collection",
        duplicatePolicy: "unlimited",
        definition: { fields: [{ type: "text", key: "old", label: "Old question", required: true }] },
      });
      retired = await definitions.publish(site.id, retired.id);
      await submitPublicSurvey(app, submission(retired.id, crypto.randomUUID(), [{ key: "old", text: "kept" }]));
      retired = await definitions.update(site.id, retired.id, {
        remark: "Retired",
        definition: { fields: [{ type: "text", key: "fresh", label: "Fresh", required: false }] },
      });
      retired = await definitions.publish(site.id, retired.id);
      const keptAnswer = await database.prepare(
        "select count(*) as total from survey_answers answer join survey_sessions session on session.id=answer.session_id where session.survey_id=? and answer.question_key='old'",
      ).bind(retired.id).first<{ total: number }>();
      assert.equal(keptAnswer?.total, 1);

      let doomed = await definitions.create(site.id, {
        key: "doomed",
        remark: "Doomed",
        definition: { fields: [{ type: "text", key: "note", label: "Note", required: false }] },
      });
      doomed = await definitions.publish(site.id, doomed.id);
      await definitions.delete(site.id, doomed.id);
      const doomedRow = await database.prepare("select id from survey_collection_definitions where id=?").bind(doomed.id).first<{ id: string }>();
      assert.equal(doomedRow, null);

      await assert.rejects(
        () => definitions.create(site.id, {
          key: "contact",
          remark: "Again",
          definition: { fields: [{ type: "text", key: "note", label: "Note", required: false }] },
        }),
        SurveyConflictError,
      );
      await assert.rejects(
        () => submitPublicSurvey(app, { ...submission(survey.id, crypto.randomUUID(), [{ key: "score", number: 1 }]), cookies: seenCookies }),
        SurveyConflictError,
      );
      const keptScore = await database.prepare(
        "select value_number from survey_answers where session_id=? and question_key='score'",
      ).bind(scored.id).first<{ value_number: number | null }>();
      assert.equal(keptScore?.value_number, 8);
      const scoreCount = await database.prepare("select count(*) as total from survey_sessions where survey_id=?").bind(survey.id).first<{ total: number }>();
      assert.equal(scoreCount?.total, 1);
      await assert.rejects(
        () => submitPublicSurvey(app, { ...submission(placed.id, crypto.randomUUID(), [{ key: "note", text: "changed" }]), entryId }),
        SurveyConflictError,
      );
      const keptNote = await database.prepare(
        "select value_text from survey_answers where session_id=? and question_key='note'",
      ).bind(placedSubmit.id).first<{ value_text: string | null }>();
      assert.equal(keptNote?.value_text, "hi");
      let repeatFile = await definitions.create(site.id, {
        key: "repeat-file",
        remark: "Repeat file",
        kind: "collection",
        duplicatePolicy: "context",
        definition: { fields: [{ type: "file", key: "resume", label: "Resume", required: true, accept: "application/pdf" }] },
      });
      repeatFile = await definitions.publish(site.id, repeatFile.id);
      const repeatEntry = crypto.randomUUID();
      const repeatBytes: RawFile = { field: "file:resume", bytes: new Uint8Array([4, 5, 6]), contentType: "application/pdf", filename: "first.pdf" };
      const repeatSaved = await submitPublicSurvey(app, {
        ...submission(repeatFile.id, crypto.randomUUID(), []),
        entryId: repeatEntry,
        files: [repeatBytes],
      });
      const repeatStored = await database.prepare(
        "select count(*) as total from storage_entries where deleted_at is null and logical_path like ?",
      ).bind(`surveys/${repeatFile.id}/%`).first<{ total: number }>();
      assert.equal(repeatStored?.total, 1);
      await assert.rejects(
        () => submitPublicSurvey(app, {
          ...submission(repeatFile.id, crypto.randomUUID(), []),
          entryId: repeatEntry,
          files: [{ ...repeatBytes, filename: "second.pdf", bytes: new Uint8Array([7]) }],
        }),
        SurveyConflictError,
      );
      const repeatAfter = await database.prepare(
        "select count(*) as total from storage_entries where deleted_at is null and logical_path like ?",
      ).bind(`surveys/${repeatFile.id}/%`).first<{ total: number }>();
      assert.equal(repeatAfter?.total, 1);
      const repeatAnswer = await database.prepare(
        "select count(*) as total from survey_answer_files file join survey_answers answer on answer.id=file.answer_id where answer.session_id=?",
      ).bind(repeatSaved.id).first<{ total: number }>();
      assert.equal(repeatAnswer?.total, 1);
      await deleteSurvey({
        body: { siteId: site.id, surveyId: repeatFile.id },
        parse: (_schema: unknown, value: unknown) => value,
        json: (data: unknown) => data,
        fail(_status: number, _code: string, message: string) {
          throw new Error(message);
        },
        app: {
          ...app,
          async translation() { return translation; },
          async cache() {
            return {
              async get() { return null; },
              async put() {},
              async delete() {},
              async getMany(keys: readonly string[]) { return keys.map(() => null); },
              async list() { return []; },
            };
          },
        },
      } as never);
      assert.equal((await database.prepare(
        "select count(*) as total from storage_entries where deleted_at is null and logical_path like ?",
      ).bind(`surveys/${repeatFile.id}/%`).first<{ total: number }>())?.total, 0);
      assert.equal((await database.prepare("select id from survey_collection_definitions where id=?").bind(repeatFile.id).first<{ id: string }>()), null);
      let droppedFile = await definitions.create(site.id, {
        key: "dropped-file",
        remark: "Dropped file",
        kind: "collection",
        duplicatePolicy: "unlimited",
        definition: { fields: [{ type: "file", key: "resume", label: "Resume", required: true, accept: "application/pdf", maxFiles: 2 }] },
      });
      droppedFile = await definitions.publish(site.id, droppedFile.id);
      const droppedBytes: RawFile = { field: "file:resume", bytes: new Uint8Array([8, 9]), contentType: "application/pdf", filename: "one.pdf" };
      const ticketDown = {
        ...app,
        async challenge() {
          const challenge = await app.challenge();
          return {
            ...challenge,
            readTicket: (scene: Parameters<typeof challenge.readTicket>[0], ticket: string) => challenge.readTicket(scene, ticket),
            async consumeTicket() {
              throw new Error("ticket down");
            },
          };
        },
      } as typeof app;
      await assert.rejects(
        () => submitPublicSurvey(ticketDown, { ...submission(droppedFile.id, crypto.randomUUID(), []), files: [droppedBytes] }),
        (error: unknown) => error instanceof Error && error.message === "ticket down",
      );
      const droppedStored = await database.prepare(
        "select count(*) as total from storage_entries where deleted_at is null and logical_path like ?",
      ).bind(`surveys/${droppedFile.id}/%`).first<{ total: number }>();
      assert.equal(droppedStored?.total, 0);
      let puts = 0;
      const partialStore = {
        ...app,
        async storage() {
          return {
            ...await app.storage(),
            async put() {
              puts += 1;
              if (puts > 1) throw new Error("second down");
              return { etag: "etag" };
            },
            async delete() {},
          };
        },
      } as typeof app;
      await assert.rejects(
        () => submitPublicSurvey(partialStore, {
          ...submission(droppedFile.id, crypto.randomUUID(), []),
          files: [droppedBytes, { ...droppedBytes, filename: "two.pdf", bytes: new Uint8Array([3]) }],
        }),
        (error: unknown) => error instanceof Error && error.message === "second down",
      );
      const partialStored = await database.prepare(
        "select count(*) as total from storage_entries where deleted_at is null and logical_path like ?",
      ).bind(`surveys/${droppedFile.id}/%`).first<{ total: number }>();
      assert.equal(partialStored?.total, 0);
      const removed = await definitions.close(site.id, form.id);
      const deleted: string[] = [];
      await forgetSurveyPublication(database, {
        async get() { return null; },
        async put() {},
        async delete(key: string) { deleted.push(key); },
        async getMany(keys: readonly string[]) { return keys.map(() => null); },
        async list() { return []; },
      }, site.id, form.id);
      assert.deepEqual(deleted, [`survey:${site.id}:${form.id}`]);
      await syncSurveyCopy(database, translation, removed.id);
      assert.equal(await translation.readSource(surveyCopyKey(removed.id)), undefined);
      const closed = await surveyRef.resolve(refContext(database, site.id), [{ reference: "survey", id: removed.id }]);
      assert.equal(closed.length, 0);
      const republished = await definitions.publish(site.id, removed.id);
      const reopened = await surveyRef.resolve(refContext(database, site.id), [{ reference: "survey", id: republished.id }]);
      assert.equal(reopened.length, 1);
    } finally {
      await close();
    }
  });

  it("orders submission detail by structure and keeps files off the answer text", () => {
    const labels = {
      second: { label: "Second", options: { a: "A", b: "B" } },
      rank: { label: "Rank", options: { x: "X", y: "Y" } },
      note: { label: "Note" },
      resume: { label: "Resume" },
    };
    const fields = [
      { key: "resume", label: "Resume" },
      { key: "rank", label: "Rank" },
      { key: "second", label: "Second" },
      { key: "note", label: "Note" },
    ];
    const items = submissionDetailItems({
      labels,
      values: { second: ["b", "a"], rank: "x,y", note: "hello, world", extra: "tail" },
      files: [{ id: "f1", fieldKey: "resume", logicalPath: "surveys/cv.pdf" }],
    }, fields);
    assert.deepEqual(items.map((item) => item.key), ["resume", "rank", "second", "note", "extra"]);
    assert.equal(items[0]?.value, "");
    assert.equal(items[0]?.files[0]?.logicalPath, "surveys/cv.pdf");
    assert.deepEqual(items[1]?.choices, ["X", "Y"]);
    assert.deepEqual(items[2]?.choices, ["B", "A"]);
    assert.equal(items[2]?.value, "B, A");
    assert.deepEqual(items[3]?.choices, []);
    assert.equal(items[3]?.value, "hello, world");
    assert.equal(items[4]?.value, "tail");
  });

  it("keeps structure fields on the submission's own survey", () => {
    const fields = [{ key: "rank", label: "Rank" }, { key: "note", label: "Note" }];
    assert.equal(submissionDetailFields("survey-a", "survey-a", fields), fields);
    assert.equal(submissionDetailFields("survey-b", "survey-a", fields), undefined);
    assert.equal(submissionDetailFields("", "survey-a", fields), undefined);
    assert.equal(submissionDetailFields("survey-a", "survey-a", []), undefined);
  });

  it("shows the selected option image from the survey copy", () => {
    const items = submissionDetailItems({
      labels: {
        layout: {
          label: "Layout",
          options: { light: "Light", dark: "Dark" },
          images: { light: "https://example.com/light.png" },
        },
        topics: {
          label: "Topics",
          options: { a: "Alpha", b: "Beta" },
          images: { b: "https://example.com/beta.png" },
        },
      },
      values: { layout: "light", topics: ["b", "a"] },
    });
    assert.equal(items[0]?.value, "Light");
    assert.deepEqual(items[0]?.choices, []);
    assert.deepEqual(items[0]?.images, ["https://example.com/light.png"]);
    assert.deepEqual(items[1]?.choices, ["Beta", "Alpha"]);
    assert.deepEqual(items[1]?.images, ["https://example.com/beta.png", ""]);
    const retired = submissionDetailItems({
      labels: { topics: { label: "Topics", options: { b: "Beta" }, images: { b: "https://example.com/beta.png" } } },
      values: { topics: ["retired", "b"] },
    });
    assert.deepEqual(retired[0]?.choices, ["retired", "Beta"]);
    assert.deepEqual(retired[0]?.images, ["", "https://example.com/beta.png"]);
  });

  it("keeps a submission when the analytics identity key is missing", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
      });
      const definitions = createSurveyDefinitionService(database);
      let form = await definitions.create(site.id, {
        key: "contact",
        remark: "Contact",
        kind: "collection",
        identityPolicy: "any",
        duplicatePolicy: "unlimited",
        definition: { fields: [{ type: "text", key: "name", label: "Name", required: true }] },
      });
      form = await definitions.publish(site.id, form.id);
      const missingCrypto = createCryptoService({ appKey: "form-test-app-key-0123456789abcdef" });
      const missingKey = stubApp(database, [], [], [], [], () => {}, (value, purpose) => missingCrypto.digest(value, purpose));
      const visitorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const cookies = { get(name: string) { return name === "wu_a" ? `${visitorId}.1` : undefined; } };
      const saved = await submitPublicSurvey(missingKey, {
        ...submission(form.id, crypto.randomUUID(), [{ key: "name", text: "Alex" }]),
        cookies,
      });
      assert.equal(saved.status, "submitted");
      const row = await database.prepare("select visitor_hash from survey_sessions where id=?").bind(saved.id).first<{ visitor_hash: string | null }>();
      assert.equal(row?.visitor_hash, null);

      let survey = await definitions.create(site.id, {
        key: "pulse",
        remark: "Pulse",
        kind: "survey",
        identityPolicy: "any",
        duplicatePolicy: "visitor",
        definition: { fields: [{ type: "nps", key: "score", label: "Score", required: true, min: 0, max: 10 }] },
      });
      survey = await definitions.publish(site.id, survey.id);
      const token = crypto.randomUUID();
      await assert.rejects(
        () => submitPublicSurvey(missingKey, {
          ...submission(survey.id, token, [{ key: "score", number: 8 }]),
          cookies,
        }),
        SurveyValidationError,
      );
      const blocked = await database.prepare("select count(*) as total from survey_sessions where client_token=?").bind(token).first<{ total: number }>();
      assert.equal(blocked?.total, 0);

      const broken = stubApp(database, [], [], [], [], () => {}, async () => {
        throw new Error("digest unavailable");
      });
      await assert.rejects(
        () => submitPublicSurvey(broken, {
          ...submission(form.id, crypto.randomUUID(), [{ key: "name", text: "Ada" }]),
          cookies,
        }),
        (error: unknown) => error instanceof Error && error.message === "digest unavailable",
      );
    } finally {
      await close();
    }
  });

  it("counts submissions on the UTC day", async () => {
    const { database, close } = await openDatabase();
    const app = stubApp(database, [], [], [], [], () => {});
    try {
      await assert.rejects(() => readSurveyActivity(database, { from: "2026-11-03", to: "2026-11-03" }), SurveyNotFoundError);
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
      });
      const definitions = createSurveyDefinitionService(database);
      let alpha = await definitions.create(site.id, {
        key: "alpha",
        remark: "Alpha",
        kind: "collection",
        identityPolicy: "any",
        duplicatePolicy: "unlimited",
        definition: { fields: [{ type: "text", key: "name", label: "Name", required: true }] },
      });
      alpha = await definitions.publish(site.id, alpha.id);
      let beta = await definitions.create(site.id, {
        key: "beta",
        remark: "Beta",
        kind: "collection",
        identityPolicy: "any",
        duplicatePolicy: "unlimited",
        definition: { fields: [{ type: "text", key: "name", label: "Name", required: true }] },
      });
      beta = await definitions.publish(site.id, beta.id);
      const first = await submitPublicSurvey(app, submission(alpha.id, crypto.randomUUID(), [{ key: "name", text: "Ada" }]));
      const second = await submitPublicSurvey(app, submission(beta.id, crypto.randomUUID(), [{ key: "name", text: "Bea" }]));
      const outside = await submitPublicSurvey(app, submission(alpha.id, crypto.randomUUID(), [{ key: "name", text: "Cy" }]));
      await database.prepare("update survey_sessions set submitted_at=? where id=?").bind("2026-11-02T16:30:00.000Z", first.id).run();
      await database.prepare("update survey_sessions set submitted_at=?, survey_kind='survey', page_path=?, locale=? where id=?")
        .bind("2026-11-03T15:59:00.000Z", "/pricing", "zh", second.id).run();
      await database.prepare("update survey_sessions set submitted_at=? where id=?").bind("2026-11-04T00:00:00.000Z", outside.id).run();
      await markSubmission(database, site.id, first.id, "spam");

      const report = await readSurveyActivity(database, { from: "2026-11-02", to: "2026-11-03" });
      assert.equal(report.timezone, "UTC");
      assert.deepEqual(report.totals, { submissions: 2, definitions: 2, collections: 1, surveys: 1 });
      assert.deepEqual(report.marks, { pending: 1, useful: 0, spam: 1 });
      assert.deepEqual(report.identities, { member: 0, guest: 0, anonymous: 2 });
      assert.deepEqual(report.series.map((row) => ({ day: row.day, submissions: row.submissions, collections: row.collections, surveys: row.surveys })), [
        { day: "2026-11-02", submissions: 1, collections: 1, surveys: 0 },
        { day: "2026-11-03", submissions: 1, collections: 0, surveys: 1 },
      ]);
      assert.deepEqual(report.definitions.map((row) => ({ label: row.label, count: row.count })), [
        { label: "Alpha", count: 1 },
        { label: "Beta", count: 1 },
      ]);
      assert.deepEqual(report.pages.map((row) => ({ label: row.label, count: row.count })), [
        { label: "/contact", count: 1 },
        { label: "/pricing", count: 1 },
      ]);
      assert.deepEqual(report.locales.map((row) => row.key), ["en", "zh"]);
      await assert.rejects(() => readSurveyActivity(database, { from: "2026-11-04", to: "2026-11-03" }), SurveyValidationError);
      await assert.rejects(() => readSurveyActivity(database, { from: "2000-01-01", to: "2026-11-03" }), SurveyValidationError);
    } finally {
      await close();
    }
  });
});

function submission(surveyId: string, clientToken: string, answers: { key: string; text?: string; number?: number }[]) {
  return {
    surveyId,
    clientToken,
    ticket: `op:${clientToken}`,
    pagePath: "/contact",
    locale: "en",
    answers,
    cookies: emptyCookies,
    country: "US",
  };
}

const emptyCookies = { get() { return undefined; } };

function refContext(database: Awaited<ReturnType<typeof openDatabase>>["database"], siteId: string) {
  return {
    database,
    siteId,
    locale: "en",
    host: { siteId, defaultLocale: "en", supportedLocales: ["en"] },
    embeds: new Set<string>(),
    matches: () => true,
    async readCache() { return undefined; },
    async writeCache() {},
  };
}

function stubApp(
  database: Awaited<ReturnType<typeof openDatabase>>["database"],
  sent: string[],
  subjects: string[],
  conversions: { event?: string; action?: string; entryId?: string }[],
  digests: string[],
  consume: () => void,
  digest: CryptoService["digest"] = async (value) => {
    digests.push(value);
    return "visitor-hash";
  },
) {
  const cache = memoryCache();
  return {
    platform: { appName: "sitenera" },
    async database() { return database; },
    async cache() { return cache; },
    async auth() { return { async readAccess() { return null; } }; },
    async config() { return { async get() { return undefined; } }; },
    async crypto() {
      return { digest };
    },
    async challenge() {
      const receipts = new Map<string, { challengeId: string; scene: "survey-submit"; method: "slider"; expiresAt: string }>();
      const readTicket = async (_scene: unknown, ticket: string) => {
        const saved = receipts.get(ticket);
        if (saved) return saved;
        if (ticket === "bad") throw new ChallengeTicketError("bad ticket");
        const operationId = ticket.startsWith("op:") ? ticket.slice(3) : "";
        if (!/^[0-9a-f-]{36}$/i.test(operationId)) throw new ChallengeTicketError("bad ticket");
        const existing = await database.prepare(
          "select id, expires_at from challenge_slider where operation_id=? and scene=? and method=?",
        ).bind(operationId, "survey-submit", "slider").first<{ id: string; expires_at: string }>();
        if (existing) {
          const receipt = { challengeId: existing.id, scene: "survey-submit" as const, method: "slider" as const, expiresAt: existing.expires_at };
          receipts.set(ticket, receipt);
          return receipt;
        }
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        await database.prepare(
          `insert into challenge_slider (id, operation_id, scene, method, payload_ciphertext, status, attempt_count, expires_at, created_at)
           values (?,?,?,?,?,?,?,?,?)`,
        ).bind(id, operationId, "survey-submit", "slider", "x", "consumed", 1, now, now).run();
        const receipt = { challengeId: id, scene: "survey-submit" as const, method: "slider" as const, expiresAt: now };
        receipts.set(ticket, receipt);
        return receipt;
      };
      return {
        readTicket,
        async consumeTicket(scene: unknown, ticket: string) {
          const receipt = await readTicket(scene, ticket);
          consume();
          return receipt;
        },
      };
    },
    async email() {
      return {
        async send(message: { to: { email: string }; subject: string }) {
          if (message.to.email === "admin@example.com") throw new Error("smtp down");
          sent.push(message.to.email);
          subjects.push(message.subject);
          return { id: crypto.randomUUID() };
        },
      };
    },
    async telemetry() {
      return {
        async write(_dataset: unknown, rows: { strings?: { event?: string; action?: string; entryId?: string } }[]) {
          for (const row of rows) conversions.push({ event: row.strings?.event, action: row.strings?.action, entryId: row.strings?.entryId });
        },
      };
    },
    async storage() {
      return {
        async put() { return { etag: "etag" }; },
        async delete() {},
      } as unknown as Storage;
    },
  } as unknown as AppContext;
}

function memoryCache(): Cache {
  const values = new Map<string, string>();
  return {
    async get(key) { return values.get(key) ?? null; },
    async getMany(keys) { return Promise.all(keys.map((key) => this.get(key))); },
    async put(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); },
    async list() { return [...values.keys()]; },
  };
}

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-form-public-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "form.sqlite"), Sqlite);
  database.execute(renderSqlSchema([
    ...cmsTables,
    ...configTables,
    ...guestTables,
    ...memberTables,
    ...surveyTables,
    ...translationTables,
    ...storageTables,
    ...analyticsTables,
    ...challengeTables,
  ]));
  return {
    database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
