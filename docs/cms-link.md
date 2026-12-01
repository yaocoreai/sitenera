# CMS Links

## Description

The `link` and `links` fields store a single link and a list of links, respectively. Links reference assets or module entries; public rendering resolves their target addresses and titles.

## How It Works

A link value contains a `reference`, target `id`, and `target` indicating how to open it. Targets include custom links, publicly accessible files or media assets, and entries in the module identified by `module.<key>`. Internal paths are resolved for the current language; embedded media uses its corresponding player address. Stored files without a public delivery address cannot be link targets.

Custom link titles can be translated; addresses and notes are not translated. `link` is an inline value, not a separately registered resource. When a referenced target is deleted, a single value is deleted and the matching item is removed from a list.

## Example

```json
{ "reference": "module.article", "id": "entry-id", "target": "_self" }
```

The `id` must identify an existing entry, and `module.article` must match its module key. `target` is `_self` or `_blank`.

## Entry Points

- `packages/service/features/cms/link/values.ts`: link value types and reference deletion behavior.
- `packages/service/features/cms/asset/providers.ts`: custom link and embed sources.
- `packages/service/features/cms/asset/service.ts`: asset validation and address resolution.
- `apps/admin/src/features/cms/form/link-control.tsx`: Admin link selection control.
