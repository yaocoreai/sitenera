import { isPointArea } from "../../contract/point.ts";
import { includesPointField } from "../../contract/point-field.ts";
import { SERVICE_ORIGIN } from "@admin/api/http/origin";
import { isCmsModuleKind, type CmsModuleKind } from "../../contract/module-kind.ts";
import { isCmsVisibility, type CmsVisibility } from "../../contract/visibility.ts";
import { type CmsSummaryRole, isCmsSummaryRole } from "../../contract/summary-role.ts";
import { t } from "@admin/common/i18n";
import type { ThemeInstallDefinition, ThemeInstallProperty, ThemeInstallValueSchema } from "@admin/api/modules/cms-sync";

type InstallSummaryMatches = [CmsSummaryRole] extends [NonNullable<ThemeInstallProperty["summary"]>]
  ? [NonNullable<ThemeInstallProperty["summary"]>] extends [CmsSummaryRole] ? true : never
  : never;
const installSummaryMatches: InstallSummaryMatches = true;
void installSummaryMatches;

type InstallModuleKind = NonNullable<NonNullable<ThemeInstallDefinition["modules"]>[number]["kind"]>;
type InstallKindMatches = [CmsModuleKind] extends [InstallModuleKind]
  ? [InstallModuleKind] extends [CmsModuleKind] ? true : never
  : never;
const installKindMatches: InstallKindMatches = true;
void installKindMatches;

export type ThemePackageInstall = Readonly<{
  locale: string;
  currency: string;
  host: string;
  account: string;
  name: string;
  password: string;
  email?: string;
}>;

export type ThemePackage = Readonly<{
  key: string;
  name: string;
  version: string;
  description?: string;
  install?: ThemePackageInstall;
}>;

export async function readThemeInstallDefinition(ticket: string): Promise<ThemeInstallDefinition> {
  return parseThemeInstallDefinition(await readThemeSettingData(ticket));
}

export async function readThemePackage(ticket: string): Promise<ThemePackage | undefined> {
  return themePackage(await readThemeSettingData(ticket));
}

async function readThemeSettingData(ticket: string): Promise<unknown> {
  const response = await fetch(new URL("/_setting_", SERVICE_ORIGIN), {
    method: "GET",
    headers: { authorization: `Bearer ${ticket}` },
  });
  if (!response.ok) throw new Error(t("Unable to read the Theme settings ({status})", { status: response.status }));
  const body = await response.json() as unknown;
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.hasOwn(body, "data")) {
    throw new Error(t("Invalid Theme settings response."));
  }
  return (body as { data: unknown }).data;
}

function themePackage(value: unknown): ThemePackage | undefined {
  const packageRecord = asRecord(asRecord(value)?.package);
  const key = text(packageRecord?.key);
  const name = text(packageRecord?.name);
  const version = text(packageRecord?.version);
  if (!key || !name || !version) return undefined;
  const description = text(packageRecord?.description);
  const install = themePackageInstall(packageRecord?.install);
  return { key, name, version, ...(description ? { description } : {}), ...(install ? { install } : {}) };
}

function themePackageInstall(value: unknown): ThemePackageInstall | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const locale = text(record.locale).toLowerCase();
  const currency = text(record.currency).toLowerCase();
  const host = text(record.host);
  const account = text(record.account);
  const name = text(record.name);
  const password = typeof record.password === "string" ? record.password : "";
  if (!locale || !currency || !host || !account || !name || !password) return undefined;
  const email = text(record.email);
  return { locale, currency, host, account, name, password, ...(email ? { email } : {}) };
}

export function parseThemeInstallDefinition(value: unknown): ThemeInstallDefinition {
  const record = asRecord(value);
  const site = asRecord(record?.site);
  return {
    site: { properties: properties(site?.properties) },
    templates: arrays(record?.templateSeeds).flatMap((item) => {
      const template = asRecord(item);
      const key = text(template?.key);
      const instanceKey = text(template?.instanceKey);
      const label = text(template?.label);
      return key && instanceKey && label ? [{ key, instanceKey, label }] : [];
    }),
    modules: arrays(record?.modules).flatMap((item) => {
      const module = asRecord(item);
      const key = text(module?.key);
      const name = text(module?.name);
      if (!key || !name) return [];
      const kind = typeof module?.kind === "string" && isCmsModuleKind(module.kind) ? module.kind : undefined;
      const visibility = moduleVisibility(module?.visibility, key);
      return [{
        key,
        name,
        ...(kind ? { kind } : {}),
        ...(visibility ? { visibility } : {}),
        ...(typeof module?.sitemap === "boolean" ? { sitemap: module.sitemap } : {}),
        ...(module?.view === "tree" || module?.view === "table" ? { view: module.view } : {}),
        ...(module?.listCreatedAt === "desc" ? { listCreatedAt: "desc" as const } : {}),
        ...(Array.isArray(module?.categoryLists) ? {
          categoryLists: module.categoryLists.map((value) => {
            const list = asRecord(value);
            return {
              key: text(list?.key),
              field: text(list?.field),
              ...(typeof list?.includePrimaryParent === "boolean" ? { includePrimaryParent: list.includePrimaryParent } : {}),
              ...(typeof list?.includeDescendants === "boolean" ? { includeDescendants: list.includeDescendants } : {}),
            };
          }),
        } : {}),
        ...(text(module?.parentKey) ? { parentKey: text(module?.parentKey) } : {}),
        ...(typeof module?.routePrefix === "string" ? { routePrefix: module.routePrefix } : {}),
        ...(text(module?.templateKey) ? { templateKey: text(module?.templateKey) } : {}),
        moduleProperties: properties(module?.moduleProperties),
        entryProperties: properties(module?.entryProperties),
      }];
    }),
  };
}

function knownThemeVisibility(value: unknown): CmsVisibility | undefined {
  return isCmsVisibility(value) ? value : undefined;
}

function moduleVisibility(value: unknown, key: string) {
  if (value === undefined) return undefined;
  const visibility = knownThemeVisibility(value);
  if (visibility) return visibility;
  throw new Error(t("Invalid module visibility: {key}", { key }));
}

function propertyVisibility(value: unknown, key: string) {
  if (value === undefined) return undefined;
  const visibility = knownThemeVisibility(value);
  if (visibility) return visibility;
  throw new Error(t("Invalid property visibility: {key}", { key }));
}

function properties(value: unknown): ThemeInstallProperty[] {
  return arrays(value).flatMap((item) => {
    const property = asRecord(item);
    const key = text(property?.key);
    const label = text(property?.label);
    const type = text(property?.type);
    if (!key || !label || !type) return [];
    const schema = { type, ...valueSchema(property) };
    const summary = isCmsSummaryRole(property?.summary) ? property.summary : undefined;
    const visibility = propertyVisibility(property?.visibility, key);
    return [{
      key,
      label,
      ...schema,
      ...(text(property?.description) ? { description: text(property?.description) } : {}),
      ...(typeof property?.searchable === "boolean" ? { searchable: property.searchable } : {}),
      ...(typeof property?.required === "boolean" ? { required: property.required } : {}),
      ...(property?.default !== undefined && includesPointField(schema) ? { default: property.default } : {}),
      ...(typeof property?.locale === "boolean" ? { locale: property.locale } : {}),
      ...(text(property?.reference) ? { reference: text(property?.reference) } : {}),
      ...(summary ? { summary } : {}),
      ...(visibility ? { visibility } : {}),
    }];
  });
}

function valueSchema(record: Record<string, unknown> | undefined): Omit<ThemeInstallValueSchema, "type"> {
  if (!record) return {};
  const sourceFields = record.fields;
  const fields = properties(sourceFields);
  const keepFields = fields.length > 0 || (Array.isArray(sourceFields) && sourceFields.length === 0);
  const items = asRecord(record.items);
  const itemType = text(items?.type);
  const options = arrays(record.options).flatMap<{ label: string; value: string | number }>((item) => {
    const option = asRecord(item);
    const label = text(option?.label);
    const value = option?.value;
    if (!label) return [];
    if (typeof value === "number" && Number.isFinite(value)) return [{ label, value }];
    const textValue = text(value);
    return textValue ? [{ label, value: textValue }] : [];
  });
  const columns = arrays(record.columns).flatMap((item) => {
    const column = text(item);
    return column ? [column] : [];
  });
  const columnForm = text(record.columnForm);
  const presentation = asRecord(record.presentation);
  const minItems = finite(record.minItems);
  const maxItems = finite(record.maxItems);
  const min = finite(record.min);
  const max = finite(record.max);
  const step = finite(record.step);
  const unit = text(record.unit);
  return {
    ...(keepFields ? { fields } : {}),
    ...(itemType ? {
      items: {
        type: itemType,
        ...(typeof items?.locale === "boolean" ? { locale: items.locale } : {}),
        ...(text(items?.reference) ? { reference: text(items?.reference) } : {}),
        ...valueSchema(items),
      },
    } : {}),
    ...(options.length ? { options } : {}),
    ...(columns.length ? { columns } : {}),
    ...(columnForm ? { columnForm } : {}),
    ...(minItems !== undefined ? { minItems } : {}),
    ...(maxItems !== undefined ? { maxItems } : {}),
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(step !== undefined ? { step } : {}),
    ...(unit ? { unit } : {}),
    ...(isPointArea(record.area) ? { area: record.area } : {}),
    ...(presentation?.stableId === true ? { presentation: { stableId: true as const } } : {}),
  };
}

function arrays(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function asRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function finite(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
