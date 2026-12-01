import { cmsApi } from '@admin/api/modules/cms';

export async function listAllCmsTemplates(siteId: string) {
  const themes = await listPaged((page) =>
    cmsApi.theme.list({
      siteId,
      page,
      pageSize: 100,
      status: 'active',
    }),
  );
  const templates = (
    await Promise.all(
      themes.map((theme) =>
        listPaged((page) =>
          cmsApi.template.list({
            themeId: theme.id,
            page,
            pageSize: 100,
            status: 'active',
          }),
        ),
      ),
    )
  ).flat();
  return [
    ...new Map(templates.map((template) => [template.key, template])).values(),
  ].sort((left, right) => left.key.localeCompare(right.key));
}

async function listPaged(load: (page: number) => Promise<any>) {
  const first = await load(1);
  return collectPages<any>(first.items, first.total, async (page) => (await load(page)).items);
}

export async function collectPages<T>(first: readonly T[], total: number, load: (page: number) => Promise<readonly T[]>) {
  const items = [...first];
  for (let page = 2; items.length < total; page += 1) {
    const next = await load(page);
    if (next.length === 0) break;
    items.push(...next);
  }
  return items;
}
