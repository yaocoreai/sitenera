import { listAllSiteModules } from "../../modules/lib/site-modules";
import { isCmsModuleKind, cmsModuleKindHasPages, type CmsModuleKind } from "../../contract/module-kind.ts";
import { isRevisionConflict } from "@admin/api/http/error-details";
import { t, msg } from "@admin/common/i18n";
import { cmsApi } from "@admin/api/modules/cms";
import type { CmsEntry } from "@admin/api/modules/cms-entry";
import { SERVICE_ORIGIN } from "@admin/api/http/origin";
import { getWebEditorTicket } from "./editor-ticket";

export type EditorTheme = {
  id: string;
  siteId: string;
  name: string;
  contentJson: string;
  revision: number;
};

export type EditorModule = {
  id: string;
  key: string;
  name: string;
  type: CmsModuleKind;
  routePrefix: string;
  defaultTemplateKey: string | null;
};

export type EditorPage = {
  id: string;
  pageId: string;
  title: string;
  path: string;
  remark: string | null;
  templateKey: string;
  createdAt: string;
  sortOrder: number;
};

export type TemplateInstance = {
  id: string;
  siteId: string;
  themeId: string;
  key: string;
  name: string;
  definitionKey: string;
  contentJson: string;
  revision: number;
};

const pageSize = 9999;
const entryPageSize = 100;

export async function loadEditorInit(siteId: string, themeId: string) {
  const [theme, templates, modules] = await Promise.all([
    readTheme(themeId),
    listThemeTemplates(themeId),
    listEditorModules(siteId),
    getWebEditorTicket(SERVICE_ORIGIN),
  ]);
  if (theme.siteId !== siteId || templates.some((item) => item.siteId !== siteId || item.themeId !== themeId)) {
    throw new Error(msg("Theme does not belong to the active Site"));
  }
  return { theme, templates, modules };
}

export async function listTemplateInstances(siteId: string, themeId: string) {
  return (await loadEditorInit(siteId, themeId)).templates;
}

export async function renameTemplateInstance(template: Pick<TemplateInstance, "id" | "revision">, name: string) {
  return readTemplate(await cmsApi.template.update({
    templateId: template.id,
    expectedRevision: template.revision,
    name,
  }));
}

export async function copyTemplateInstance(themeId: string, input: { baseTemplateKey: string; name: string; sourceTemplateId: string; contentJson?: string }) {
  return readTemplate(await cmsApi.template.create({
    themeId,
    ...input,
  }));
}

export async function deleteTemplateInstance(template: Pick<TemplateInstance, "id" | "revision">) {
  return cmsApi.template.delete({
    templateId: template.id,
    expectedRevision: template.revision,
  }) as Promise<{ id: string; siteId: string; themeId: string; key: string; deleted: true }>;
}

async function listEditorModules(siteId: string) {
  const items = await listAllSiteModules(siteId);
  if (!Array.isArray(items)) throw new Error(msg("Invalid modules"));
  return items.flatMap((item) => {
    if (typeof item.id !== "string" || typeof item.key !== "string" || typeof item.name !== "string" || typeof item.type !== "string") {
      throw new Error(msg("Invalid modules"));
    }
    return readEditorModule(item);
  });
}

export async function listModulePages(moduleId: string) {
  const first = await cmsApi.entry.list({ moduleId, page: 1, pageSize: entryPageSize });
  if (!Array.isArray(first.items) || !Number.isInteger(first.total) || first.total < 0) throw new Error(msg("Invalid pages"));
  const totalPages = Math.ceil(first.total / entryPageSize);
  const remaining = totalPages > 1
    ? await Promise.all(Array.from({ length: totalPages - 1 }, (_, index) => cmsApi.entry.list({
      moduleId,
      page: index + 2,
      pageSize: entryPageSize,
    })))
    : [];
  return [first.items, ...remaining.map((page) => listedItems<typeof first.items[number]>(page, t("pages")))].flat().flatMap(readEditorPage);
}

export async function retryRevisionConflict<T>(write: () => Promise<T>, retry: () => Promise<T>) {
  try {
    return await write();
  } catch (error) {
    if (!isRevisionConflict(error)) throw error;
    return retry();
  }
}

export async function saveTemplateContent(template: TemplateInstance, contentJson: string, translationJson: string) {
  const update = async (revision: number) => readTemplate(await cmsApi.template.update({
    templateId: template.id,
    expectedRevision: revision,
    contentJson,
    translationJson,
  }));
  return retryRevisionConflict(
    () => update(template.revision),
    async () => update(readTemplate(await cmsApi.template.read({ templateId: template.id })).revision),
  );
}

export async function saveThemeContent(theme: EditorTheme, contentJson: string, translationJson: string) {
  const update = async (revision: number) => readThemeRecord(await cmsApi.theme.update({
    themeId: theme.id,
    expectedRevision: revision,
    contentJson,
    translationJson,
  }));
  return retryRevisionConflict(
    () => update(theme.revision),
    async () => update((await readTheme(theme.id)).revision),
  );
}

async function readTheme(themeId: string): Promise<EditorTheme> {
  return readThemeRecord(await cmsApi.theme.read({ themeId }));
}

function readThemeRecord(value: unknown): EditorTheme {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(msg("Invalid theme"));
  const theme = value as { id?: unknown; siteId?: unknown; name?: unknown; contentJson?: unknown; revision?: unknown };
  if (typeof theme.id !== "string" || typeof theme.siteId !== "string" || typeof theme.name !== "string" || typeof theme.contentJson !== "string" || !Number.isInteger(theme.revision) || Number(theme.revision) < 1) {
    throw new Error(msg("Invalid theme"));
  }
  return { id: theme.id, siteId: theme.siteId, name: theme.name, contentJson: theme.contentJson, revision: Number(theme.revision) };
}

async function listThemeTemplates(themeId: string) {
  const first = await cmsApi.template.list({ themeId, page: 1, pageSize }) as { items?: unknown; total?: unknown };
  if (!Array.isArray(first.items) || !Number.isInteger(first.total) || Number(first.total) < 0) throw new Error(msg("Invalid theme templates"));
  const totalPages = Math.ceil(Number(first.total) / pageSize);
  const remaining = totalPages > 1
    ? await Promise.all(Array.from({ length: totalPages - 1 }, (_, index) => cmsApi.template.list({
      themeId,
      page: index + 2,
      pageSize,
    })))
    : [];
  return [first.items, ...remaining.map((page) => listedItems(page, t("theme templates")))].flat().map((item) => readTemplate(item));
}

function readEditorModule(module: { id: string; key: string; name: string; type: string; routePrefix?: unknown; defaultTemplateKey?: string | null }): EditorModule[] {
  if (!isCmsModuleKind(module.type)) return [];
  if (typeof module.routePrefix !== "string") throw new Error(msg("Invalid modules"));
  return [{
    id: module.id,
    key: module.key,
    name: module.name,
    type: module.type,
    routePrefix: module.routePrefix,
    defaultTemplateKey: cmsModuleKindHasPages(module.type) && typeof module.defaultTemplateKey === "string" ? module.defaultTemplateKey : null,
  }];
}

function readEditorPage(value: CmsEntry): EditorPage[] {
  const page = value.page;
  if (!page || typeof page !== "object" || Array.isArray(page)) return [];
  const record = page as { fullPath?: unknown; id?: unknown; remark?: unknown; templateKey?: unknown };
  const path = record.fullPath;
  const pageId = record.id;
  const templateKey = record.templateKey;
  if (typeof value.id !== "string" || typeof pageId !== "string" || !pageId || typeof path !== "string" || !path || typeof templateKey !== "string" || !templateKey) return [];
  const title = typeof value.display === "string" && value.display.trim() ? value.display : path;
  const remark = typeof record.remark === "string" && record.remark.trim() ? record.remark.trim() : null;
  return [{ id: value.id, pageId, title, path, remark, templateKey, createdAt: value.createdAt, sortOrder: value.sortOrder }];
}

function listedItems<T = unknown>(page: { items?: unknown }, label: string): T[] {
  if (!page || typeof page !== "object" || !Array.isArray(page.items)) throw new Error(t("Invalid {label}", { label }));
  return page.items as T[];
}

function readTemplate(value: unknown): TemplateInstance {
  if (!value || typeof value !== "object") throw new Error(msg("Invalid theme template"));
  const template = value as {
    id?: unknown;
    siteId?: unknown;
    themeId?: unknown;
    key?: unknown;
    name?: unknown;
    definitionKey?: unknown;
    contentJson?: unknown;
    revision?: unknown;
  };
  if (
    typeof template.id !== "string"
    || typeof template.siteId !== "string"
    || typeof template.themeId !== "string"
    || typeof template.key !== "string"
    || typeof template.name !== "string"
    || typeof template.contentJson !== "string"
    || !Number.isInteger(template.revision)
    || Number(template.revision) < 1
  ) {
    throw new Error(msg("Invalid theme template"));
  }
  const dot = template.key.lastIndexOf(".");
  const definitionKey = typeof template.definitionKey === "string" && template.definitionKey
    ? template.definitionKey
    : dot > 0 ? template.key.slice(0, dot) : template.key;
  return {
    id: template.id,
    siteId: template.siteId,
    themeId: template.themeId,
    key: template.key,
    name: template.name,
    definitionKey,
    contentJson: template.contentJson,
    revision: Number(template.revision),
  };
}
