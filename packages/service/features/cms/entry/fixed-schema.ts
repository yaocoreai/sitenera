import { compileModelFields, type ManifestModule, type ModelFields } from "./model-fields.ts";
export type { ManifestModule } from "./model-fields.ts";

export type FixedOwnerSchema = ModelFields;
export type FixedModuleSchema = Readonly<{ key: string; module: ModelFields; entry: ModelFields }>;

export function moduleFieldDefinition(schema: FixedModuleSchema) {
  return {
    key: schema.key,
    moduleProperties: schema.module.fields.map(field => field.definition),
    entryProperties: schema.entry.fields.map(field => field.definition),
  };
}

export function compileFixedSchemas(modules: readonly ManifestModule[]): FixedModuleSchema[] {
  const keys = new Set<string>();
  return modules.map(module => {
    if (keys.has(module.key)) throw new Error(`Duplicate CMS module key: ${module.key}`);
    keys.add(module.key);
    return {
      key: module.key,
      module: compileModelFields(module.key, module.moduleProperties ?? []),
      entry: compileModelFields(module.key, module.entryProperties ?? []),
    };
  });
}
