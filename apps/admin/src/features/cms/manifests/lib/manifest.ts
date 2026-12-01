import { t, msg } from "@admin/common/i18n";
import { isNotFound, isRevisionConflict } from "@admin/api/http/error-details";
import type { CmsManifest } from "@admin/api/modules/cms-manifest";
import type { CmsFieldDefinition } from "@admin/api/modules/cms-field";
import type { CmsSite } from "@admin/api/modules/cms-site";

export const MANIFEST_MENU_NODE_KEY = "manifest-management";
export const MANIFEST_CREATE_ACTION = "site.manifests.create";
export const MANIFEST_UPDATE_ACTION = "site.manifests.update";

export type ManifestRow = CmsManifest;
export type ManifestSiteRow = CmsSite;
export type ManifestFieldDefinitionRow = CmsFieldDefinition;

export type ManifestFormValues = {
  manifestJsonText: string;
};
type ManifestJson =
  any;

const standardManifestJson = {
  name: "{{site.fields.title}}",
  short_name: "{{site.fields.title}}",
  start_url: "/",
  scope: "/",
  display: "standalone",
  theme_color: "#ffffff",
  background_color: "#ffffff",
  icons: [
    {
      src: "{{site.fields.seo_favicon | image_url}}",
      sizes: "150x150",
    },
    {
      src: "{{site.fields.seo_favicon | image_url}}",
      sizes: "any",
    },
    {
      src: "{{site.fields.seo_apple_touch_icon | image_url}}",
      sizes: "180x180",
    },
  ],
};

export const manifestExamples = [
  {
    key: "standard-standalone",
    label: msg("Standard standalone app"),
    manifestJson: standardManifestJson,
  },
  {
    key: "minimal-browser",
    label: msg("Minimal browser app"),
    manifestJson: {
      name: "{{site.fields.title}}",
      start_url: "/",
      scope: "/",
      display: "browser",
    },
  },
  {
    key: "installable-pwa",
    label: msg("Installable PWA"),
    manifestJson: {
      id: "/",
      name: "{{site.fields.title}}",
      short_name: "{{site.fields.title | truncate: 24}}",
      description:
        "{{site.fields.description | plain_text | collapse_whitespace | truncate: 160}}",
      start_url: "/?source=pwa",
      scope: "/",
      display: "standalone",
      display_override: ["window-controls-overlay", "standalone"],
      orientation: "any",
      theme_color: "#ffffff",
      background_color: "#ffffff",
      lang: "{{locale.code}}",
      dir: "auto",
      icons: [
        {
          src: "{{site.fields.seo_favicon | image_url}}",
          sizes: "192x192",
          purpose: "any",
        },
        {
          src: "{{site.fields.seo_favicon | image_url}}",
          sizes: "512x512",
          purpose: "any maskable",
        },
      ],
    },
  },
] as const;

export const manifestBuiltInVariableGroups = [
  {
    label: "Site",
    variables: [
      "site.id",
      "site.defaultLocale",
      "site.supportedLocales",
      "site.defaultCurrency",
      "site.publishedThemeId",
    ],
  },
  {
    label: "Domain",
    variables: [
      "domain.id",
      "domain.host",
      "domain.defaultLocale",
      "domain.canonicalPolicy",
    ],
  },
  {
    label: "Route and locale",
    variables: [
      "route.baseUrl",
      "route.path",
      "route.canonical",
      "route.url",
      "locale.code",
      "locale.og",
    ],
  },
] as const;

export const stringifyManifestJson = (value: unknown) =>
  JSON.stringify(value, null, 2);

export function parseManifestJson(value: string): ManifestJson {
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(msg("Manifest JSON must be an object."));
  }
  return parsed as ManifestJson;
}

export function createEmptyManifestFormValues(): ManifestFormValues {
  return {
    manifestJsonText: stringifyManifestJson(standardManifestJson),
  };
}

export function buildManifestSiteFieldVariables(
  definitions: readonly ManifestFieldDefinitionRow[],
) {
  return [
    ...new Set(
      definitions
        .filter((definition) => definition.targetType === "site")
        .map((definition) => `site.fields.${definition.key}`),
    ),
  ].sort();
}

export function buildManifestFormValues(
  manifest: ManifestRow,
): ManifestFormValues {
  return {
    manifestJsonText: stringifyManifestJson(manifest.manifestJson),
  };
}

export function hasManifestFormChanges(manifest: ManifestRow, values: ManifestFormValues) {
  const next = buildManifestCreatePayload(values);
  return stringifyManifestJson(manifest.manifestJson) !== stringifyManifestJson(next.manifestJson);
}

export function buildManifestCreatePayload(
  values: ManifestFormValues,
): { manifestJson: ManifestJson } {
  return {
    manifestJson: parseManifestJson(values.manifestJsonText),
  };
}

export function buildManifestUpdatePayload(
  values: ManifestFormValues,
  expectedRevision: number,
): { manifestJson: ManifestJson; expectedRevision: number } {
  return {
    ...buildManifestCreatePayload(values),
    expectedRevision,
  };
}

export const toErrorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? t(error.message) : t(fallback);

export function toManifestErrorMessage(error: unknown, fallback: string) {
  if (isNotFound(error)) return t("This manifest is no longer available.");
  if (isRevisionConflict(error)) return t("This manifest was updated elsewhere.");
  if (error instanceof Error && /scope already exists/i.test(error.message)) {
    return t("A manifest already exists for this site.");
  }
  return toErrorMessage(error, fallback);
}
