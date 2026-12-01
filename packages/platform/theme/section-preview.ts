import type { SettingDefinition } from "./define.ts";
import type { PagePayload } from "./payload.ts";

export function sectionPreviewSetting(settings: readonly SettingDefinition[]) {
  return Object.fromEntries(settings.flatMap((setting) => !setting.id || setting.default === undefined ? [] : [[setting.id, setting.default]]));
}

export function sectionPreviewPayload(origin: string, example = true): PagePayload {
  const base = new URL(origin);
  const emptyDocument = () => ({ id: "", setting: {}, settingBinds: {}, messages: {}, slots: {} });
  return {
    kind: "page",
    status: 200,
    preview: true,
    ...(example ? { sectionExample: true as const } : {}),
    site: { id: "", fields: {} },
    domain: { id: "", host: base.host },
    locale: { code: "", og: "", prefixed: false },
    route: { baseUrl: base.origin, path: "/", url: `${base.origin}/` },
    module: { id: "", key: "", name: "", routePrefix: "", fields: {} },
    entry: { id: "", fields: {} },
    modules: [],
    childList: null,
    parentModule: null,
    parentEntry: null,
    page: { id: "", routePath: "/", templateKey: "", instanceKey: "" },
    theme: emptyDocument(),
    template: { ...emptyDocument(), key: "", instanceKey: "" },
    refs: {},
    seo: {},
    consent: null,
    analytics: { enabled: false, consent: "required" },
    injections: [],
    cache: { mode: "no-store", tags: [] },
  };
}
