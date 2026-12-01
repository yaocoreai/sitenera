export const themeDocumentScopes = ["layout", "template", "page"] as const;
export type ThemeDocumentScope = (typeof themeDocumentScopes)[number];
