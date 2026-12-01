export function layoutDetailBase(siteId: string, themeId: string) {
  return `cms.layout.${siteId}.${themeId}`;
}

export function templateDetailBase(siteId: string, themeId: string, templateId: string) {
  return `cms.template.${siteId}.${themeId}.${templateId}`;
}

export function pageDetailBase(siteId: string, moduleId: string, entryId: string) {
  return `cms.module.${siteId}.${moduleId}.page.${entryId}`;
}
