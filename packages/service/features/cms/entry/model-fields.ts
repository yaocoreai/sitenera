import { moduleKeyPattern, propertyKeyPattern } from "../contract/manifest-rules.ts";
import type { CmsFieldStorageKind } from "../contract/field-storage.ts";
import { isCmsValueTypeName, type CmsValueTypeName } from "../contract/value-type.ts";
import { cmsFieldType } from "../type-registry.ts";

export type ManifestField = Readonly<{ key: string; type: string; label?: string; locale?: boolean; reference?: string; [key: string]: unknown }>;
export type ManifestModule = Readonly<{
  key: string;
  moduleProperties?: readonly ManifestField[];
  entryProperties?: readonly ManifestField[];
}>;

export type ModelField = Readonly<{
  key: string;
  column: string;
  type: CmsValueTypeName;
  storage: CmsFieldStorageKind;
  many: boolean;
  locale: boolean;
  reference?: string;
  definition: ManifestField;
}>;

export type ModelFields = Readonly<{ fields: readonly ModelField[] }>;

export function compileModelFields(moduleKey: string, properties: readonly ManifestField[]): ModelFields {
  if (typeof moduleKey !== "string" || moduleKey.length > 128 || !moduleKeyPattern.test(moduleKey)) throw new Error(`Invalid CMS module key: ${moduleKey}`);
  const seen = new Set<string>();
  const fields = properties.map((property): ModelField => {
    if (!property || typeof property.key !== "string" || property.key.length > 128 || !propertyKeyPattern.test(property.key) || seen.has(property.key)) {
      throw new Error(`Invalid or duplicate CMS field key: ${moduleKey}.${property?.key}`);
    }
    seen.add(property.key);
    if (!isCmsValueTypeName(property.type)) throw new Error(`Unknown CMS field type: ${moduleKey}.${property.key}`);
    if (property.reference !== undefined && (typeof property.reference !== "string" || property.reference.length > 128 || !moduleKeyPattern.test(property.reference))) {
      throw new Error(`Invalid CMS field reference: ${moduleKey}.${property.key}`);
    }
    const { storage, many } = cmsFieldType(property.type);
    return {
      key: property.key,
      column: `field_${property.key}`,
      type: property.type,
      storage,
      many,
      locale: property.locale === true,
      ...(property.reference ? { reference: property.reference } : {}),
      definition: property,
    };
  });
  return { fields };
}
