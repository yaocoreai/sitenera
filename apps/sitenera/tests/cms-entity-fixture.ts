import { cmsConfigFrom, cmsSiteFieldsConfigKey } from "@service/features/cms/site/document.ts";
import { compileModelFields, type ManifestField } from "@service/features/cms/entry/model-fields.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { compileFixedSchemas, moduleFieldDefinition, type ManifestModule } from "@service/features/cms/entry/fixed-schema.ts";
import { compileEntityLayout, createEntitySql } from "@service/features/cms/entry/entity-layout.ts";
import { splitSql } from "../scripts/db/run.ts";

export async function installEntityFixture(database: Database, id: string, definition: ManifestModule) {
  const schema = compileFixedSchemas([definition])[0]!;
  const layout = compileEntityLayout(schema);
  await database.batch([
    ...splitSql(createEntitySql(layout), definition.key).map(sql => database.prepare(sql)),
    database.prepare("update cms_modules set fixed_schema_json=? where id=?").bind(JSON.stringify(moduleFieldDefinition(schema)), id),
  ]);
  return layout;
}

export async function installSiteFieldsFixture(database: Database, properties: readonly ManifestField[]) {
  return cmsConfigFrom(database).set(cmsSiteFieldsConfigKey, {
    visibility: "private",
    value: { version: 1, schema: compileModelFields("site", properties), fields: {} },
  });
}

export async function installResetFixture(database: Database) {
  if (!await cmsConfigFrom(database).get(cmsSiteFieldsConfigKey)) await installSiteFieldsFixture(database, []);
}
