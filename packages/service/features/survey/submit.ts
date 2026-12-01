import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { cmsConfigFrom, cmsEntryExists, cmsSiteOwnerId, readConsentRecord } from "../cms/service.ts";
import type { RawFile } from "@platform/schema/types.ts";
import type { AppContext } from "../../common/app/context.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import { ChallengeTicketError } from "../../common/challenge/service.ts";
import { isDatabaseConstraintError } from "../../common/database/error.ts";
import { emailPurposes } from "../../common/email/contracts.ts";
import { createStorageCatalog } from "../../common/storage/service.ts";
import { guestAccessCookieName, readGuestAccess } from "../guest/service.ts";
import { memberAccessCookieName, readMemberAccess } from "../member/service.ts";
import { analyticsCollectAllowed, analyticsConsentCookieName, analyticsCountry, analyticsDayNumber, localDay, localHour, normalizeAnalyticsRegion, readAnalyticsSettings, siteTrafficDataset } from "../analytics/service.ts";
import { analyticsVisitorCookie, scopedAnalyticsVisitorCookie } from "@platform/http/analytics-visitor-cookie.ts";
import { surveyQuestionFact } from "@service/features/survey/survey-question.ts";
import type { SurveyRespondentKind } from "@service/features/survey/survey-record.ts";
import { parseCopy, parseStructure, type SurveyCopy, type SurveyQuestion } from "./document.ts";
import { SurveyConflictError, SurveyNotFoundError, SurveyValidationError } from "./errors.ts";
import { applyNoticeTemplate, readSurveySettings } from "./settings.ts";
import { surveyDefinitionSource, type DefinitionRow } from "./rows.ts";

const surveySubmitChallenge = { scene: "survey-submit", method: "slider" } as const;

type AnswerInput = {
  key: string;
  text?: string;
  number?: number;
  option?: string;
  options?: readonly string[];
};

export async function submitPublicSurvey(app: AppContext, input: {
  surveyId: string;
  clientToken: string;
  ticket: string;
  pagePath: string;
  locale: string;
  blockId?: string;
  entryId?: string;
  answers: readonly AnswerInput[];
  files?: readonly RawFile[];
  cookies: { get(name: string): string | undefined };
  country?: string;
  euCountry?: boolean;
  region?: string;
}) {
  const database = await app.database();
  const form = await publishedSurvey(database, input.surveyId);
  const db = orm(database);
  const existing = await db
    .table("survey_sessions")
    .select("id", "public_code")
    .where("survey_id", form.id)
    .where("client_token", input.clientToken)
    .first<{ id: string; public_code: string }>();
  if (existing) {
    return { id: existing.id, reference: existing.public_code, status: "submitted" as const, replayed: true };
  }
  const structure = parseStructure(form.structure_json);
  const copy = parseCopy(form.copy_json);
  const identity = await resolveIdentity(app, form, input);
  const dedupeKey = dedupeOf(form, identity, input.entryId);
  const settings = await readSurveySettings(await app.config());
  const prepared = prepareAnswers(structure.questions, input.answers, input.files ?? [], settings.maxFileSize, settings.fileExtensions);
  const challenge = await app.challenge();
  let challengeId = "";
  try {
    challengeId = (await challenge.readTicket(surveySubmitChallenge, input.ticket)).challengeId;
  } catch (error) {
    if (error instanceof ChallengeTicketError) throw new SurveyValidationError("Complete the challenge before submitting");
    throw error;
  }
  if (!(await sliderMatchesClient(database, challengeId, input.clientToken))) {
    throw new SurveyValidationError("Complete the challenge before submitting");
  }
  const storedFiles = await storeFiles(app, form.id, prepared);
  try {
    await challenge.consumeTicket(surveySubmitChallenge, input.ticket);
  } catch (error) {
    await discardStoredFiles(app, storedFiles);
    if (error instanceof ChallengeTicketError) throw new SurveyValidationError("Complete the challenge before submitting");
    throw error;
  }
  const now = new Date().toISOString();
  const sessionId = crypto.randomUUID();
  const publicCode = createPublicCode();
  const statements = [db
    .table("survey_sessions")
    .insertValues(
      [
        "id",
        "survey_kind",
        "survey_id",
        "status",
        "respondent_kind",
        "member_account_id",
        "guest_account_id",
        "visitor_hash",
        "dedupe_key",
        "client_token",
        "public_code",
        "locale",
        "page_path",
        "block_id",
        "entry_id",
        "submitted_at",
        "created_at",
        "updated_at",
      ],
      "(?,?,?,'submitted',?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      sessionId,
      form.kind,
      form.id,
      identity.kind,
      identity.memberId,
      identity.guestId,
      identity.visitorHash,
      dedupeKey,
      input.clientToken,
      publicCode,
      clip(input.locale, 35) || "und",
      clip(input.pagePath, 686) || "/",
      input.blockId ? clip(input.blockId, 64) : null,
      input.entryId ?? null,
      now,
      now,
      now,
    )
    .statement()];
  for (const answer of prepared) {
    if (surveyQuestionFact(answer.type)?.answer === "display") continue;
    const answerId = crypto.randomUUID();
    const db = orm(database);
    statements.push(db
      .table("survey_answers")
      .insert({
        id: answerId,
        session_id: sessionId,
        question_key: answer.key,
        question_type: answer.type,
        shown: 1,
        value_text: answer.text,
        value_number: answer.number,
        value_option: answer.option,
        created_at: now,
        updated_at: now,
      })
      .statement());
    for (let index = 0; index < answer.options.length; index += 1) {
      const db = orm(database);
      statements.push(db
        .table("survey_answer_options")
        .insert({
          id: crypto.randomUUID(),
          answer_id: answerId,
          option_key: answer.options[index],
          sort_order: index,
          created_at: now,
          updated_at: now,
        })
        .statement());
    }
    for (const file of storedFiles.get(answer.key) ?? []) {
      const db = orm(database);
      statements.push(db
        .table("survey_answer_files")
        .insert({
          id: file.id,
          answer_id: answerId,
          object_key: file.objectKey,
          content_type: file.contentType,
          byte_size: file.byteSize,
          logical_path: file.logicalPath,
          created_at: now,
          updated_at: now,
        })
        .statement());
    }
  }
  try {
    await database.batch(statements);
  } catch (error) {
    await discardStoredFiles(app, storedFiles);
    if (!isDatabaseConstraintError(error, "unique")) throw error;
    const db = orm(database);
    const raced = await db
      .table("survey_sessions")
      .select("id", "public_code")
      .where("survey_id", form.id)
      .where("client_token", input.clientToken)
      .first<{ id: string; public_code: string }>();
    if (raced) return { id: raced.id, reference: raced.public_code, status: "submitted" as const, replayed: true };
    throw new SurveyConflictError("This response was already submitted");
  }
  try {
    await deliverNotices(app, form, sessionId, publicCode, prepared, structure.questions, copy);
  } catch {
    /* Delivery failure does not roll back the submission or block conversion. */
  }
  await writeConversion(app, form, identity.visitorHash, input);
  return { id: sessionId, reference: publicCode, status: "submitted" as const, replayed: false };
}

async function sliderMatchesClient(database: Database, challengeId: string, clientToken: string) {
  const seen = new Set<string>();
  let current = challengeId;
  while (current && !seen.has(current)) {
    seen.add(current);
    const db = orm(database);
    const row = await db
      .table("challenge_slider")
      .select("operation_id")
      .where("id", current)
      .where("scene", surveySubmitChallenge.scene)
      .where("method", surveySubmitChallenge.method)
      .first<{ operation_id: string }>();
    if (!row) return false;
    if (row.operation_id === clientToken) return true;
    const previous = await db
      .table("challenge_slider")
      .select("id")
      .where("replacement_id", current)
      .where("scene", surveySubmitChallenge.scene)
      .where("method", surveySubmitChallenge.method)
      .first<{ id: string }>();
    current = previous?.id ?? "";
  }
  return false;
}

async function resolveIdentity(app: AppContext, form: DefinitionRow, input: { cookies: { get(name: string): string | undefined }; country?: string; euCountry?: boolean; region?: string }) {
  const cookies = input.cookies;
  const appName = app.platform.appName;
  const member = await readMemberAccess(app, cookies.get(memberAccessCookieName(appName)));
  const guest = await readGuestAccess(app, cookies.get(guestAccessCookieName(appName)));
  let kind: SurveyRespondentKind = member ? "member" : guest ? "guest" : "anonymous";
  let memberId = member?.accountId ?? null;
  let guestId = kind === "guest" ? guest?.accountId ?? null : null;
  if (form.identity_policy === "anonymous") {
    kind = "anonymous";
    memberId = null;
    guestId = null;
  }
  if (form.identity_policy === "member" && !memberId) throw new SurveyValidationError("Sign in to submit this survey");
  if (form.identity_policy === "guest" && kind === "anonymous") throw new SurveyValidationError("A guest session is required");
  if (form.identity_policy === "guest" && kind === "member") {
    kind = "guest";
    memberId = null;
    guestId = guest?.accountId ?? null;
    if (!guestId) throw new SurveyValidationError("A guest session is required");
  }
  const visitorHash = await visitorHashOf(app, input);
  return { kind, memberId, guestId, visitorHash };
}

function dedupeOf(form: DefinitionRow, identity: { kind: string; memberId: string | null; guestId: string | null; visitorHash: string | null }, entryId?: string) {
  if (form.duplicate_policy === "unlimited") return null;
  if (form.duplicate_policy === "member") {
    if (!identity.memberId) throw new SurveyValidationError("Sign in to submit this survey");
    return `member:${identity.memberId}`;
  }
  if (form.duplicate_policy === "guest") {
    if (!identity.guestId) throw new SurveyValidationError("A guest session is required");
    return `guest:${identity.guestId}`;
  }
  if (form.duplicate_policy === "visitor") {
    if (!identity.visitorHash) throw new SurveyValidationError("Visitor identity is required for this survey");
    return `visitor:${identity.visitorHash}`;
  }
  if (!entryId) throw new SurveyValidationError("This survey must be submitted from a page entry");
  const who = identity.memberId ? `member:${identity.memberId}` : identity.guestId ? `guest:${identity.guestId}` : identity.visitorHash ? `visitor:${identity.visitorHash}` : "anonymous";
  return `context:${entryId}:${who}`.slice(0, 160);
}

type PreparedFile = { name: string; contentType: string; bytes: Uint8Array };
type PreparedAnswer = {
  key: string;
  type: string;
  text: string | null;
  number: number | null;
  option: string | null;
  options: string[];
  files: PreparedFile[];
};

function prepareAnswers(questions: SurveyQuestion[], answers: readonly AnswerInput[], files: readonly RawFile[], maxFileSize: number, fileExtensions: readonly string[]): PreparedAnswer[] {
  const byKey = new Map(answers.map((answer) => [answer.key, answer]));
  return questions.map((question) => {
    const answer = byKey.get(question.key);
    const text = cleanText(answer?.text);
    const option = cleanKey(answer?.option);
    const options = [...new Set((answer?.options ?? []).map(cleanKey).filter(Boolean))];
    const number = answer?.number;
    const empty = { key: question.key, type: question.type, text: null as string | null, number: null as number | null, option: null as string | null, options: [] as string[], files: [] as PreparedFile[] };
    const fact = surveyQuestionFact(question.type);
    if (fact?.answer === "display") return { ...empty, type: question.type };
    if (fact?.answer === "rank") {
      const order = (text ?? "").split(",").map((item) => item.trim()).filter(Boolean);
      const allowed = new Set(question.options.map((item) => item.value));
      if (order.some((item) => !allowed.has(item)) || new Set(order).size !== order.length) throw new SurveyValidationError(`Answer ${question.key}`);
      if (question.required && order.length !== question.options.length) throw new SurveyValidationError(`Answer ${question.key}`);
      return { ...empty, text: order.join(",") || null };
    }
    if (fact?.answer === "text") {
      if (question.required && !text) throw new SurveyValidationError(`Answer ${question.key}`);
      if (text && question.minLength !== undefined && text.length < question.minLength) throw new SurveyValidationError(`Answer ${question.key}`);
      if (text && question.maxLength !== undefined && text.length > question.maxLength) throw new SurveyValidationError(`Answer ${question.key}`);
      if (text && fact.pattern === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw new SurveyValidationError(`Answer ${question.key}`);
      if (text && fact.pattern === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new SurveyValidationError(`Answer ${question.key}`);
      if (text && fact.pattern === "datetime" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) throw new SurveyValidationError(`Answer ${question.key}`);
      return { ...empty, text: text || null };
    }
    if (fact?.answer === "number") {
      const value = typeof number === "number" && Number.isFinite(number) ? number : undefined;
      if (question.required && value === undefined) throw new SurveyValidationError(`Answer ${question.key}`);
      if (value !== undefined && fact.numberRange && question.min !== undefined && value < question.min) throw new SurveyValidationError(`Answer ${question.key}`);
      if (value !== undefined && fact.numberRange && question.max !== undefined && value > question.max) throw new SurveyValidationError(`Answer ${question.key}`);
      if (value !== undefined && fact.scale && question.scale && (value < question.scale.min || value > question.scale.max)) throw new SurveyValidationError(`Answer ${question.key}`);
      return { ...empty, number: value ?? null };
    }
    if (fact?.multiWhenManyOptions && question.options.length > 1) {
      const allowed = new Set(question.options.map((item) => item.value));
      if (options.some((item) => !allowed.has(item))) throw new SurveyValidationError(`Answer ${question.key}`);
      if (options.length > 40) throw new SurveyValidationError(`Answer ${question.key}`);
      if (question.required && options.length < 1) throw new SurveyValidationError(`Answer ${question.key}`);
      return { ...empty, options };
    }
    if (fact?.file) {
      const uploaded = files.filter((file) => file.field === `file:${question.key}`);
      const limit = Math.min(question.maxFileSize ?? maxFileSize, maxFileSize);
      const maxFiles = question.maxFiles ?? 1;
      if (uploaded.length > maxFiles) throw new SurveyValidationError(`Answer ${question.key}`);
      if (question.required && uploaded.length < 1) throw new SurveyValidationError(`Answer ${question.key}`);
      return {
        ...empty,
        files: uploaded.map((file) => {
          if (file.bytes.byteLength < 1 || file.bytes.byteLength > limit) throw new SurveyValidationError(`Answer ${question.key}`);
          if (!acceptsFile(question.accept, file.contentType, file.filename)) throw new SurveyValidationError(`Answer ${question.key}`);
          if (!extensionAllowed(fileExtensions, file.filename)) throw new SurveyValidationError(`Answer ${question.key}`);
          return { name: safeFileName(file.filename), contentType: asciiType(file.contentType), bytes: file.bytes };
        }),
      };
    }
    const allowed = new Set(question.options.map((item) => item.value));
    if (option && allowed.size && !allowed.has(option)) throw new SurveyValidationError(`Answer ${question.key}`);
    if (question.required && !option) throw new SurveyValidationError(`Answer ${question.key}`);
    return { ...empty, option: option || null };
  });
}

async function discardStoredFiles(app: AppContext, storedFiles: ReadonlyMap<string, { objectKey: string }[]>) {
  const files = [...storedFiles.values()].flat();
  if (!files.length) return;
  const catalog = createStorageCatalog(await app.database(), await app.storage());
  for (const file of files) await catalog.deleteObject(undefined, file.objectKey);
}

async function storeFiles(app: AppContext, surveyId: string, prepared: PreparedAnswer[]) {
  const pending = prepared.filter((answer) => answer.files.length > 0);
  const stored = new Map<string, { id: string; objectKey: string; contentType: string; byteSize: number; logicalPath: string }[]>();
  if (!pending.length) return stored;
  const database = await app.database();
  const catalog = createStorageCatalog(database, await app.storage());
  const kept: { id: string; objectKey: string; contentType: string; byteSize: number; logicalPath: string }[] = [];
  try {
    for (const answer of pending) {
      const rows = [];
      for (const file of answer.files) {
        const id = crypto.randomUUID();
        const logicalPath = `surveys/${surveyId}/${id}/${file.name}`;
        const entry = await catalog.put({ logicalPath, visibility: "private", contentType: file.contentType, body: file.bytes });
        if (!entry?.objectKey) throw new SurveyValidationError(`Answer ${answer.key}`);
        const row = { id, objectKey: entry.objectKey, contentType: file.contentType, byteSize: file.bytes.byteLength, logicalPath };
        rows.push(row);
        kept.push(row);
      }
      stored.set(answer.key, rows);
    }
    return stored;
  } catch (error) {
    await discardStoredFiles(app, new Map([["stored", kept]]));
    throw error;
  }
}

async function deliverNotices(
  app: AppContext,
  form: DefinitionRow,
  sessionId: string,
  publicCode: string,
  answers: PreparedAnswer[],
  questions: SurveyQuestion[],
  copy: SurveyCopy,
) {
  const settings = await readSurveySettings(await app.config());
  const database = await app.database();
  const emailKey = questions.find((question) => surveyQuestionFact(question.type)?.pattern === "email")?.key;
  const submitter = emailKey ? answers.find((answer) => answer.key === emailKey)?.text : undefined;
  const admin = form.notify_email || settings.defaultAdminEmail;
  const jobs: { channel: "submitter_email" | "admin_email"; to: string; subject: string; text: string; html: string }[] = [];
  const rendered = (notice: { subject: string; text: string; html: string }) => fill(notice, publicCode, answers, copy);
  const submitterChannel = copy.notifications?.submitterEmail;
  const adminChannel = copy.notifications?.adminEmail;
  const submitterNotice = submitterChannel?.notice ?? settings.notifications.submitterEmail;
  const adminNotice = adminChannel?.notice ?? settings.notifications.adminEmail;
  if (submitter && submitterChannel?.enabled !== false) jobs.push({ channel: "submitter_email", to: submitter, ...rendered(submitterNotice) });
  if (admin && adminChannel?.enabled !== false) jobs.push({ channel: "admin_email", to: admin, ...rendered(adminNotice) });
  const now = new Date().toISOString();
  for (const job of jobs) {
    const id = crypto.randomUUID();
    const db = orm(database);
    await db
      .table("survey_deliveries")
      .insert({
        id,
        session_id: sessionId,
        channel: job.channel,
        status: "pending",
        attempt_count: 0,
        created_at: now,
        updated_at: now,
      })
      .run();
    try {
      const receipt = await (await app.email()).send({
        purpose: job.channel === "submitter_email" ? emailPurposes.surveySubmitter : emailPurposes.surveyAdmin,
        to: { email: job.to },
        subject: job.subject,
        text: job.text,
        html: job.html,
      });
      const db = orm(database);
      await db
        .table("survey_deliveries")
        .where("id", id)
        .update({
          status: "sent",
          attempt_count: 1,
          email_receipt_id: receipt.id,
          updated_at: new Date().toISOString(),
        })
        .run();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Email failed";
      const db = orm(database);
      await db
        .table("survey_deliveries")
        .where("id", id)
        .update({
          status: "failed",
          attempt_count: 1,
          last_error: message.slice(0, 500),
          updated_at: new Date().toISOString(),
        })
        .run();
    }
  }
}

function fill(notice: { subject: string; text: string; html: string }, code: string, answers: PreparedAnswer[], copy: SurveyCopy) {
  const fields = Object.fromEntries(answers.map((answer) => [answer.key, answerText(answer, copy)]));
  const values = { reference: code, fields };
  return {
    subject: applyNoticeTemplate(notice.subject, values, "subject").replace(/\s+/g, " ").trim(),
    text: applyNoticeTemplate(notice.text, values, "text"),
    html: applyNoticeTemplate(notice.html, values, "html"),
  };
}

function answerText(answer: PreparedAnswer, copy: SurveyCopy) {
  const labels = copy.questions[answer.key]?.options ?? {};
  const label = (value: string) => labels[value] || value;
  if (surveyQuestionFact(answer.type)?.answer === "rank" && answer.text) return answer.text.split(",").map((item) => item.trim()).filter(Boolean).map(label).join(", ");
  if (answer.text) return answer.text;
  if (typeof answer.number === "number") return String(answer.number);
  if (answer.option) return label(answer.option);
  if (answer.options.length) return answer.options.map(label).join(", ");
  if (answer.files.length) return answer.files.map((file) => file.name).filter(Boolean).join(", ");
  return "";
}

async function writeConversion(app: AppContext, form: DefinitionRow, visitorHash: string | null, input: { pagePath: string; locale: string; entryId?: string; cookies: { get(name: string): string | undefined }; country?: string; euCountry?: boolean; region?: string }) {
  const [database, cache] = await Promise.all([app.database(), app.cache()]);
  const [settings, consent] = await Promise.all([
    readAnalyticsSettings(database, cmsSiteOwnerId, cache),
    readConsentRecord(cmsConfigFrom(database, cache)),
  ]);
  const gate = consentGate(consent?.value);
  if (!analyticsCollectAllowed(consentPlace(input), gate.enabled, gate.version, input.cookies.get(analyticsConsentCookieName))) return;
  const receivedAt = new Date();
  const entryId = await recordedEntryId(database, cache, input.entryId);
  try {
    await (await app.telemetry()).write(siteTrafficDataset, [{
      timestamp: receivedAt,
      index: cmsSiteOwnerId,
      strings: {
        event: "conversion",
        visitorHash: visitorHash ?? "",
        sessionId: "",
        pageviewId: "",
        path: clip(input.pagePath, 686) || "/",
        entryId,
        source: "",
        medium: "",
        campaign: "",
        channel: "",
        device: "",
        browser: "",
        country: recordedCountry(input.country),
        region: normalizeAnalyticsRegion(input.region ?? "", analyticsCountry(input.country ?? "")),
        referrerHost: "",
        domainHost: "",
        locale: clip(input.locale, 35) || "unknown",
        os: "",
        action: form.key.slice(0, 100),
      },
      numbers: {
        engagementMs: 0,
        pageSequence: 0,
        newVisitor: 0,
        engaged: 0,
        sessionStartedAt: 0,
        hour: localHour(receivedAt, settings.timezone),
        screen: 0,
        metric: 0,
        day: analyticsDayNumber(localDay(receivedAt, settings.timezone)),
        sessionStartDay: 0,
      },
    }]);
  } catch {
    /* Conversion write failure does not roll back the submission. */
  }
}

async function recordedEntryId(database: Database, cache: Cache | undefined, value: string | undefined) {
  const id = value?.trim() ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return "";
  return await cmsEntryExists(database, cache, id) ? id : "";
}

function recordedCountry(country: string | undefined) {
  const code = country?.trim().toUpperCase() ?? "";
  return /^[A-Z]{2}$/.test(code) ? code : "unknown";
}

async function visitorHashOf(app: AppContext, input: { cookies: { get(name: string): string | undefined }; country?: string; euCountry?: boolean; region?: string }) {
  const id = [scopedAnalyticsVisitorCookie, analyticsVisitorCookie].map(cookie => input.cookies.get(cookie.name)?.split("."))
    .find(parts => parts?.[0] && parts[1] && /^[0-9a-f-]{36}$/i.test(parts[0]))?.[0];
  if (!id) return null;
  const database = await app.database();
  const consent = await readConsentRecord(cmsConfigFrom(database));
  const gate = consentGate(consent?.value);
  if (!analyticsCollectAllowed(consentPlace(input), gate.enabled, gate.version, input.cookies.get(analyticsConsentCookieName))) return null;
  try {
    return await (await app.crypto()).digest(id, { domain: "analytics-identity", purpose: "visitor" });
  } catch (error) {
    if (error instanceof Error && error.message === "Crypto digest domain is not configured: analytics-identity") return null;
    throw error;
  }
}

function consentPlace(input: { country?: string; euCountry?: boolean; region?: string }) {
  return {
    country: input.country,
    region: input.region,
    ...(input.euCountry ? { eu: true as const } : {}),
  };
}

function consentGate(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { enabled: false, version: 0 };
  const version = Number((value as { version?: number }).version) || 0;
  return { enabled: version > 0, version };
}

async function publishedSurvey(database: Awaited<ReturnType<AppContext["database"]>>, surveyId: string) {
  const db = orm(database);
  const form = await db
    .table(fromExpression(`(${surveyDefinitionSource}) form`))
    .selectRaw("*")
    .whereRaw("id=?")
    .statement(surveyId)
    .first<DefinitionRow>();
  if (!form || form.status !== "published") throw new SurveyNotFoundError("Survey is not published");
  return form;
}

function extensionAllowed(extensions: readonly string[], filename: string | undefined) {
  if (!extensions.length || extensions.includes("*")) return true;
  const extension = filename?.includes(".") ? `.${filename.split(".").pop()!.toLowerCase()}` : "";
  return extensions.includes(extension);
}

function acceptsFile(accept: string | undefined, contentType: string, filename: string | undefined) {
  if (!accept?.trim()) return true;
  const type = contentType.toLowerCase();
  const extension = filename?.includes(".") ? `.${filename.split(".").pop()!.toLowerCase()}` : "";
  return accept.split(",").some((token) => {
    const expected = token.trim().toLowerCase();
    if (!expected) return false;
    if (expected.startsWith(".")) return expected === extension;
    if (expected.endsWith("/*")) return type.startsWith(expected.slice(0, -1));
    return type === expected;
  });
}

function safeFileName(name: string | undefined) {
  const base = (name ?? "file").split(/[/\\]/).pop() ?? "file";
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, 80);
  return cleaned || "file";
}

function asciiType(value: string) {
  const type = value.split(";")[0]?.trim().toLowerCase() || "application/octet-stream";
  return /^[\x20-\x7e]+$/.test(type) ? type.slice(0, 255) : "application/octet-stream";
}

function createPublicCode() {
  return crypto.randomUUID().replaceAll("-", "").slice(0, 16);
}

function cleanText(value: string | undefined) {
  const text = value?.trim() ?? "";
  return text ? text.slice(0, 10_000) : "";
}

function cleanKey(value: string | undefined) {
  const text = value?.trim() ?? "";
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(text) ? text : "";
}

function clip(value: string, max: number) {
  return value.trim().slice(0, max);
}
