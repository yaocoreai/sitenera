import { cmsApi } from '@admin/api/modules/cms';
import { retryRevisionConflict } from './template-instances';
import { msg } from "@admin/common/i18n";
export async function loadDiyInstances(input: { themeId: string; templateInstanceId: string; pageId: string }) {
  const [theme, template, page] = await Promise.all([
    cmsApi.theme.read({ themeId: input.themeId }),
    cmsApi.template.read({ templateId: input.templateInstanceId }),
    cmsApi.theme.pageRead({ pageId: input.pageId }),
  ]);
  if (!page.entryId || !page.entryRevision || !page.moduleId) throw new Error(msg('The selected CMS page is not attached to a page entry'));
  return { theme, template, page };
}

export async function saveDiyInstances(input: {
  themeId: string; themeRevision: number; templateInstanceId: string; templateRevision: number;
  pageId: string; pageEntryId: string; pageEntryRevision: number; themeContentJson: string; templateContentJson: string; pageContentJson: string;
}) {
  const [theme, template, page] = await Promise.all([
    retryRevisionConflict(
      () => cmsApi.theme.update({ themeId: input.themeId, expectedRevision: input.themeRevision, contentJson: input.themeContentJson }),
      async () => cmsApi.theme.update({ themeId: input.themeId, expectedRevision: revisionOf(await cmsApi.theme.read({ themeId: input.themeId })), contentJson: input.themeContentJson }),
    ),
    retryRevisionConflict(
      () => cmsApi.template.update({ templateId: input.templateInstanceId, expectedRevision: input.templateRevision, contentJson: input.templateContentJson }),
      async () => cmsApi.template.update({ templateId: input.templateInstanceId, expectedRevision: revisionOf(await cmsApi.template.read({ templateId: input.templateInstanceId })), contentJson: input.templateContentJson }),
    ),
    retryRevisionConflict(
      () => cmsApi.theme.pageUpdate({ pageId: input.pageId, entryId: input.pageEntryId, expectedRevision: input.pageEntryRevision, contentJson: input.pageContentJson }),
      async () => {
        const current = await cmsApi.theme.pageRead({ pageId: input.pageId });
        return cmsApi.theme.pageUpdate({ pageId: input.pageId, entryId: entryIdOf(current, input.pageEntryId), expectedRevision: revisionOf(current), contentJson: input.pageContentJson });
      },
    ),
  ]);
  return { theme, template, page };
}

function revisionOf(value: { revision?: unknown; entryRevision?: unknown }) {
  const revision = Number.isInteger(value.entryRevision) ? Number(value.entryRevision) : Number(value.revision);
  if (!Number.isInteger(revision) || revision < 1) throw new Error(msg('Revision is missing'));
  return revision;
}

function entryIdOf(value: { entryId?: unknown }, fallback: string) {
  return typeof value.entryId === 'string' && value.entryId ? value.entryId : fallback;
}
