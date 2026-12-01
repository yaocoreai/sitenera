import { cmsApi } from "@admin/api/modules/cms";
import { msg } from "@admin/common/i18n";

export type EditorPageDocument = {
  contentJson: string;
  entryId?: string;
  revision: number;
};

const pending = new Map<string, Promise<EditorPageDocument>>();

export function loadEditorPageDocument(pageId: string, locale: string) {
  const key = `${pageId}\0${locale}`;
  const current = pending.get(key);
  if (current) return current;
  const request = readEditorPageDocument(pageId, locale).finally(() => {
    if (pending.get(key) === request) pending.delete(key);
  });
  pending.set(key, request);
  return request;
}

async function readEditorPageDocument(pageId: string, locale: string): Promise<EditorPageDocument> {
  if (locale) {
    const document = await cmsApi.theme.pageLocaleRead({ pageId, locale }) as { contentJson?: unknown; revision?: unknown };
    if (typeof document.contentJson !== "string") throw new Error(msg("Page content is missing"));
    if (!Number.isInteger(document.revision) || Number(document.revision) < 1) throw new Error(msg("Page revision is missing"));
    return { contentJson: document.contentJson, revision: Number(document.revision) };
  }
  const document = await cmsApi.theme.pageRead({ pageId }) as { contentJson?: unknown; entryId?: unknown; revision?: unknown };
  if (!document || typeof document.contentJson !== "string") throw new Error(msg("Page content is missing"));
  if (typeof document.entryId !== "string" || !Number.isInteger(document.revision) || Number(document.revision) < 1) throw new Error(msg("Page revision is missing"));
  return { contentJson: document.contentJson, entryId: document.entryId, revision: Number(document.revision) };
}
