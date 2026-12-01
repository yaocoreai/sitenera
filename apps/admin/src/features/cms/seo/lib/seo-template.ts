import type { CmsFieldDefinition } from '@admin/api/modules/cms-field';
import { msg } from "@admin/common/i18n";

export const SEO_TEMPLATE_MENU_NODE_KEY = 'seo-management';
export const SEO_TEMPLATE_UPDATE_ACTION = 'site.seo.update';

export type SeoTemplateContent = Record<string, unknown> & { title: string };
export type SeoFieldDefinitionRow = CmsFieldDefinition;

export const stringifySeoContent = (value: unknown) => JSON.stringify(value, null, 2);

export function parseSeoContent(value: string): SeoTemplateContent {
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(msg('Template content must be a JSON object.'));
  }
  const content = parsed as Record<string, unknown>;
  if (typeof content.title !== 'string' || !content.title.trim() || content.title.length > 512) {
    throw new Error(msg('Template content requires a non-empty title of at most 512 characters.'));
  }
  return content as SeoTemplateContent;
}

const seoBuiltinGroupOrder = ['site', 'domain', 'module', 'entry', 'page', 'route', 'locale', 'seo', 'pagination', 'list'] as const;

const seoBuiltinGroupLabels: Record<(typeof seoBuiltinGroupOrder)[number], string> = {
  site: 'Site',
  domain: 'Domain',
  module: 'Module',
  entry: 'Entry',
  page: 'Page',
  route: msg('Route'),
  locale: 'Locale',
  seo: 'SEO',
  pagination: 'Pagination',
  list: msg('List'),
};

export function buildSeoBaseVariables(variables: readonly string[]) {
  return [...new Set(variables.filter((variable) => !variable.includes('*')))].sort();
}

export function groupSeoBuiltinVariables(variables: readonly string[]) {
  const grouped = new Map<string, string[]>();
  for (const variable of buildSeoBaseVariables(variables)) {
    const key = variable.split('.')[0] ?? '';
    grouped.set(key, [...(grouped.get(key) ?? []), variable]);
  }
  return seoBuiltinGroupOrder.flatMap((key) => {
    const items = grouped.get(key);
    return items?.length ? [{ label: seoBuiltinGroupLabels[key], variables: items }] : [];
  });
}

const seoDefinitionPrefixes = {
  site: 'site',
  siteModule: 'module',
  siteModuleEntry: 'entry',
} satisfies Record<'site' | 'siteModule' | 'siteModuleEntry', string>;

export function buildSeoDefinitionVariables(definitions: readonly SeoFieldDefinitionRow[], targetType: 'site' | 'siteModule' | 'siteModuleEntry') {
  const prefix = seoDefinitionPrefixes[targetType];
  return [...new Set(definitions.filter((definition) => definition.targetType === targetType).map((definition) => `${prefix}.fields.${definition.key}`))].sort();
}
