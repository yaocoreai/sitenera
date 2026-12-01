import { imageSummaryTypes, manifestPropertyTypeNames, textSummaryTypes } from "@service/features/cms/contract/manifest-rules.ts";
import { cmsLocalizableValueTypeNames, isCmsLocalizableValueType } from "@service/features/cms/contract/localizable-types.ts";
import { cmsFieldOperatorsFor } from "@service/features/cms/contract/field-operators.ts";
import { cmsValueTypeSortable } from "@service/features/cms/contract/field-sortable.ts";
import { cmsFieldStorage, cmsFieldValueKind } from "@service/features/cms/contract/field-storage.ts";
import { parseCmsReference } from "@service/features/cms/contract/resource-ref.ts";
import { cmsValueTypeTranslation } from "@service/features/cms/contract/translation-projection.ts";
import { cmsValueTypeShape } from "@service/features/cms/contract/value-resource.ts";
import { cmsValueTypeNames, isCmsValueTypeName } from "@service/features/cms/contract/value-type.ts";
import type { CmsTypeCatalog, CmsRefResolver } from "./page/ref-type.ts";
import { installCmsCatalog, installCmsValues, resetCmsInstallation } from "./type-registry.ts";
import type { CmsDefinedValue, CmsTypeDeclaration } from "./type-declaration.ts";
import { cmsEmbedListsValues } from "./value/behavior.ts";
import type { CmsResourceDescriptor } from "./value/resources.ts";

export type CmsConfig = Readonly<{
  types: CmsTypeCatalog;
  registrations: readonly CmsTypeDeclaration[];
}>;

export function resetCmsAssembly() {
  resetCmsInstallation();
}

export function defineCms(input: Readonly<{
  registrations: readonly CmsTypeDeclaration[];
}>): CmsConfig {
  const keys = new Set<string>();
  const values = new Map<string, CmsTypeDeclaration["values"][number]>();
  const empties = input.registrations.filter((registration) => registration.kind === "empty");
  if (empties.length !== 1) throw new Error("CMS needs one empty resolver");
  for (const registration of input.registrations) {
    if (keys.has(registration.key)) throw new Error(`CMS registration ${registration.key} is listed twice`);
    keys.add(registration.key);
    for (const value of registration.values) {
      if (values.has(value.spec.name)) throw new Error(`CMS value type ${value.spec.name} is listed twice`);
      values.set(value.spec.name, value);
    }
  }
  assertManifest(input.registrations);
  const resources = input.registrations.flatMap((registration) => registration.resource ? [registration.resource] : []);
  installCmsValues({ values, resources });
  assertSharedContract(values);
  assertResourceParses(resources);
  const catalog = buildCatalog(input.registrations);
  installCmsCatalog(catalog);
  return { types: catalog, registrations: input.registrations };
}

function assertSharedContract(values: ReadonlyMap<string, CmsDefinedValue>) {
  const localizable: string[] = [];
  for (const value of values.values()) {
    if (value.spec.localizable && isCmsValueTypeName(value.spec.name)) localizable.push(value.spec.name);
  }
  if (localizable.length !== cmsLocalizableValueTypeNames.length || localizable.some((type, index) => type !== cmsLocalizableValueTypeNames[index])) {
    throw new Error("CMS localizable value types do not match the shared contract");
  }
  for (const type of cmsValueTypeNames) {
    const spec = values.get(type)?.spec;
    if (!spec) throw new Error(`CMS value type ${type} is missing from the installed modules`);
    const shape = cmsValueTypeShape(type);
    if (spec.resource !== shape.resource || spec.many !== shape.many || spec.item !== shape.item || spec.walk !== shape.walk) {
      throw new Error(`CMS value type ${type} shape does not match the shared contract`);
    }
    if (spec.translation !== cmsValueTypeTranslation(type)) throw new Error(`CMS value type ${type} translation does not match the shared contract`);
    if (spec.storage !== cmsFieldStorage(type) || spec.valueKind !== cmsFieldValueKind(type)) throw new Error(`CMS value type ${type} storage does not match the shared contract`);
    const operators = cmsFieldOperatorsFor(type);
    if (spec.operators.length !== operators.length || spec.operators.some((operator, index) => operator !== operators[index])) {
      throw new Error(`CMS value type ${type} query operators do not match the shared contract`);
    }
    if (spec.sortable !== cmsValueTypeSortable(type) || spec.localizable !== isCmsLocalizableValueType(type)) {
      throw new Error(`CMS value type ${type} flags do not match the shared contract`);
    }
    if (spec.summaries.includes("title") !== textSummaryTypes.has(type) || spec.summaries.includes("image") !== imageSummaryTypes.has(type)) {
      throw new Error(`CMS value type ${type} summaries do not match the shared contract`);
    }
  }
}

function assertResourceParses(resources: readonly CmsResourceDescriptor[]) {
  for (const resource of resources) {
    for (const probe of [...resource.probes.hit, ...resource.probes.miss]) {
      if (JSON.stringify(resource.parse(probe)) !== JSON.stringify(parseCmsReference(probe))) {
        throw new Error(`CMS resource ${resource.name} parse of ${probe} does not match the shared contract`);
      }
    }
  }
}

function assertManifest(registrations: readonly CmsTypeDeclaration[]) {
  const names = new Set(registrations.filter((registration) => registration.manifest).flatMap((registration) => registration.values.map((value) => value.spec.name)));
  const expected = new Set<string>(manifestPropertyTypeNames);
  if (names.size !== expected.size || [...names].some((name) => !expected.has(name))) {
    throw new Error("CMS manifest value types do not match the installed manifest modules");
  }
}

function buildCatalog(types: readonly CmsTypeDeclaration[]): CmsTypeCatalog {
  const empty = types.find((type) => type.kind === "empty");
  if (!empty) throw new Error("CMS needs one empty resolver");
  const listed = new Map<string, string>();
  const emptyTypes = empty.values.map((value) => value.spec.name);
  const emptyEmbeds = empty.values.filter((value) => cmsEmbedListsValues(value.behavior.embed)).map((value) => value.spec.name);
  for (const type of emptyTypes) claim(listed, type, "empty");
  for (const type of emptyEmbeds) {
    if (listed.get(type) !== "empty") throw new Error(`CMS embed ${type} must belong to the empty resolver`);
  }
  for (const type of types) {
    if (type.kind !== "inline") continue;
    for (const value of type.values) claim(listed, value.spec.name, type.key);
  }
  const resolvers: CmsRefResolver[] = [];
  const names = new Set<string>(["empty"]);
  for (const type of types) {
    if (type.kind !== "public") continue;
    const resolver = type.resolver;
    if (!resolver) throw new Error(`CMS resolver ${type.key} is not connected`);
    if (names.has(resolver.name)) throw new Error(`CMS resolver ${resolver.name} is listed twice`);
    names.add(resolver.name);
    resolvers.push(resolver);
    const valueNames = type.values.map((value) => value.spec.name);
    if (resolver.types.length !== valueNames.length || resolver.types.some((name, index) => name !== valueNames[index])) {
      throw new Error(`CMS resolver ${type.key} types must match its values`);
    }
    for (const valueName of resolver.types) claim(listed, valueName, type.key);
  }
  for (const resolver of resolvers) {
    for (const probe of resolver.probes.hit) {
      const hits = resolvers.filter((item) => item.matches(probe));
      if (hits.length !== 1) throw new Error(`CMS reference ${probe} must match one resolver`);
    }
    for (const probe of resolver.probes.miss) {
      if (resolvers.some((item) => item.matches(probe))) throw new Error(`CMS reference ${probe} must not match a resolver`);
    }
  }
  for (const type of types) {
    for (const value of type.values) {
      if (!listed.has(value.spec.name)) throw new Error(`CMS meta ${value.spec.name} has no resolver`);
    }
  }
  return {
    empty: { name: "empty", types: emptyTypes, embeds: emptyEmbeds },
    resolvers,
    types: [...listed.keys()],
    embeds: new Set(emptyEmbeds),
    matches(reference) {
      return resolvers.some((resolver) => resolver.matches(reference));
    },
  };
}

function claim(listed: Map<string, string>, type: string, owner: string) {
  const current = listed.get(type);
  if (current) throw new Error(`CMS type ${type} is listed by ${current} and ${owner}`);
  listed.set(type, owner);
}
