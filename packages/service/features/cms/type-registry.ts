import type { CmsDefinedValue } from "./type-declaration.ts";
import type { CmsTypeCatalog } from "./page/ref-type.ts";
import type { CmsResourceDescriptor } from "./value/resources.ts";

let values: ReadonlyMap<string, CmsDefinedValue> | undefined;
let resources: readonly CmsResourceDescriptor[] | undefined;
let catalog: CmsTypeCatalog | undefined;

export function resetCmsInstallation() {
  values = undefined;
  resources = undefined;
  catalog = undefined;
}

export function installCmsValues(input: Readonly<{
  values: ReadonlyMap<string, CmsDefinedValue>;
  resources: readonly CmsResourceDescriptor[];
}>) {
  if (values) throw new Error("CMS types are already installed");
  values = input.values;
  resources = input.resources;
}

export function installCmsCatalog(next: CmsTypeCatalog) {
  if (catalog) throw new Error("CMS type catalog is already installed");
  catalog = next;
}

function installedValues() {
  if (!values) throw new Error("CMS types are not installed");
  return values;
}

export function cmsInstalledValue(type: string): CmsDefinedValue | undefined {
  return installedValues().get(type);
}

export function cmsFieldType(type: string) {
  const provider = cmsInstalledValue(type);
  if (!provider) throw new Error(`CMS field type is not registered: ${type}`);
  return provider.spec;
}

export function cmsInstalledValueNames(): readonly string[] {
  return [...installedValues().keys()];
}

export function cmsInstalledValues(): readonly CmsDefinedValue[] {
  return [...installedValues().values()];
}

export function cmsInstalledResourceList(): readonly CmsResourceDescriptor[] {
  return resources ?? [];
}

export function cmsInstalledResources(): readonly CmsResourceDescriptor[] {
  if (!resources) throw new Error("CMS types are not installed");
  return resources;
}

export function hasCmsInstalledValue(type: string): boolean {
  return values?.has(type) === true;
}

export function cmsInstalledResource(name: string): CmsResourceDescriptor {
  const resource = cmsInstalledResources().find((item) => item.name === name);
  if (!resource) throw new Error(`CMS resource ${name} is not registered`);
  return resource;
}

export function cmsTypeCatalog(): CmsTypeCatalog {
  if (!catalog) throw new Error("CMS types are not installed");
  return catalog;
}
