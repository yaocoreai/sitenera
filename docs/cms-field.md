# CMS Model Fields

The theme declares site, module, and entry fields in `packages/theme-lite/manifest.ts`. The registry in `packages/service/app/cms.ts` supplies field types and their storage, query, translation, and reference behavior. Theme sync creates or rebuilds entity tables from the current `/_setting_` declaration. A change to the site field definition clears the saved site field values, their translations, the site reference-index rows, and the site field cache. A change to a model's field definition discards that model's saved entries and module property values, and removes the translations and reference-index rows for those entries, module properties, and page content, along with the related page and entry caches. Reference-index rows that point at a discarded entry are removed as well. Both changes remove every link cache entry, every asset cache entry, and the rendered page documents for that site's hosts.

| Owner | Definitions and values |
| --- | --- |
| Site | The `cms.site.fields` Config record stores the field schema and values and supports cached reads. |
| Module | `cms_modules.fixed_schema_json` stores module and entry declarations. The module's own values live in `properties_json`. |
| Entry | Each top-level field has one column in `cms_entry_{module_key}`. The field type encodes objects, arrays, and trees inside that column. |

Link fields accept `{ reference, id, target }` or `{ href, target }`. Direct links support fragments, absolute site paths, and HTTPS URLs where supported by the field. Targets are `_self` and `_blank`. Direct links do not add reference index entries. Creating `asset.link` through the resource picker requires HTTPS.

## Value types

The closed list is `cmsValueTypeNames`. A theme manifest may declare the same set. The survey module also registers `survey` and `surveys`; they are not manifest property types. A paragraph key looks like `__paragraph_N`. It is an editor note and is dropped when settings are saved.

Each top-level field occupies one column. Table creation and queries read the column facts derived for that type and do not branch on the type name. A repeatable column is `TEXT`. `number` and `slider` are `REAL`. `switch` and `price` are `INTEGER`. Every other scalar column is `TEXT`. A read returns the domain value. Site and module properties are encoded and then decoded, so their JSON records hold the domain value and do not add an entity column.

Color, date, time, and datetime are reduced to the spelling in the table below on both write and filter. Surrounding spaces are removed. `text` and `textarea` are stored as entered. Colors, times, and datetimes nested in an object, array, or tree use that same spelling. A nested price stays a decimal and is not multiplied by 100. A nested scalar cannot be filtered or sorted on its own.

References at any depth are rows in `cms_index_references`. `path` starts with `$["field key"]` and continues with the location inside the value. A contains filter on a repeatable reference uses this index. When the target module is the current module's parent, contains instead means category membership: the parent entry is the selected category or one of its active descendants, or the reverse index hits that branch. The filter value may be an entry ID or `{ id }`.

| Type | Value read back | Entry column |
| --- | --- | --- |
| `text`, `textarea` | String | The entered text |
| `markdown`, `html`, `rich` | Editor document | JSON for the whole document |
| `code` | `{ language, content }` | JSON. Filters compare `content` |
| `number` | Number | `REAL` |
| `slider` | A finite number. An omitted range is 0 to 100 with step 1. The value must sit inside the range and land on a step counted from the minimum. The maximum itself must land on a step. `unit` is shown beside the slider and is not stored in the value | `REAL` |
| `point` | `{ x, y }`, with each axis a number from 0 to 100, including decimals | JSON |
| `points` | An ordered `{ x, y }[]` sharing one area ratio | JSON |
| `switch` | Boolean | `0` or `1` |
| `select` | Option value | JSON |
| `color` | Lowercase color | A 6-digit or 8-digit hex color, `transparent`, or a balanced `linear-gradient(...)` |
| `date` | Calendar date | `YYYY-MM-DD` |
| `time` | Time of day | `HH:mm:ss`. Omitted seconds become `:00` |
| `datetime` | UTC date and time | `YYYY-MM-DDTHH:mm:ssZ`. Input may use a space or `T`. Seconds and a trailing `Z` may be omitted. A lowercase `z` is rejected |
| `object`, `array`, `tree` | Nested value | One JSON value. Inner fields are not filtered on their own |
| `table` | A grid of strings | JSON |
| `json` | Any JSON value | JSON. The column is not filterable |
| `price` | A number with at most 2 decimal places | The amount multiplied by 100, stored as an integer. `12.34` is stored as `1234` and read back as `12.34`. The currency is the site `defaultCurrency` and is not stored on the value |
| `file`, `image`, `audio`, `video`, `module` | `{ reference, id }` | The column stores the id |
| `files`, `images`, `audios`, `videos` | An array of references | The full array |
| `modules` | An array of references | An id list when the field declares its target module |
| `link` | One link | JSON |
| `links` | An array of links | The full array |

Both `point` and `points` fields require an aspect ratio string in their definitions, such as `area: "12:7"` or `area: "12 / 7"`. Both parts are finite positive numbers. The admin picker uses this ratio. A `points` picker displays all points together. Use the add button beside the field label to create a point. Drag a marker to move it. Each list card shows the point number and X and Y inputs, with a delete button and a reorder handle on the right. The upper-left corner is `{ x: 0, y: 0 }` and the lower-right corner is `{ x: 100, y: 100 }`. A `points` field supports `minItems` and `maxItems`. A required list contains at least one point. Removing the last point saves an empty array when the field allows one. For an optional `point`, clear either coordinate and leave its input to remove the point. Coordinates are rounded to two decimal places when saved. Admin displays them with two decimal places and omits the percent sign. Each saved point contains only `{ x, y }`, which a theme can use directly as CSS `left` and `top` percentages. Layout, template, and section settings use the same definition.

The admin endpoint `/_/admin/cms-field/list` lists field definitions. Use `read` to read values and `save` to save them by field key with an expected revision. Field translation records use `cms.field.owner.{ownerType}.{ownerId}` and store translated values by field key. The owner type is `site`, `siteModule`, or `siteModuleEntry`. Public reads use the source value and mark the translation incomplete when a translation for the current source version is missing.

Public pages, entry queries, and resolved references exclude private fields. A reference retains its `{ reference, id }` value. Resolved records are grouped by resource type in `refs`. See [CMS Entries](cms-entry.md) and [Public Payload](cms-payload.md).
