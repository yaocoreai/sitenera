# Themes, templates, and page composition

Use `/cms/themes` to manage themes and `/cms/themes/:themeId/edit` to edit themes and pages. Identify the `themeId`, template key, page ID, and locale. Theme status determines which settings apply to the public site.

- List or read themes and copy an existing theme as the editing target. Update layout and global configuration through the theme update endpoint. Read the revision or document first to avoid overwriting concurrent edits.
- List templates and identify the instance by theme and key before creating, updating, or deleting. Verify template bindings and check referencing modules and pages.
- Read or write a page by page ID. Use `page-locale-*` for separate locale compositions. Create a locale override before saving. Deletion falls back to the source-language composition. Pass `expectedTemplateKey` to detect changes in the binding when saving a locale draft.
- Issue the appropriate preview ticket and use the returned preview entry point. Editor and visitor preview tickets serve different entry points. Verify preview before publishing.
- Publishing affects the site's live layout, templates, and rendering. Check theme status, representative pages, locale pages, and cache refresh afterward. Check the target and references before deleting a theme.

## Assistant tools in the editor

Read the current context first. Use `listItems` to page through modules, pages in the current module, templates, viewports, slots, and sections. Use returned IDs with `selectItem` and use `openPanel` for published properties panels. Reread context after changing module or selection. Use `surfaces` to switch between editor and canvas while retaining the canvas. Use `canvasBlocks` to inspect page blocks. Query global `sectionTypes` without `slotId` on the canvas or while a page draft loads. A supplied `slotId` requires a ready draft and filters results by slot type, current viewport, and capacity.

Use `layout`, `templates`, and `sectionTypes` in `listItems` to explore site structure, installed instances, and available sections. `agentDescription` describes structure and use cases. Queries split on whitespace or commas and require every term to match a name, description, key, or other catalog data. `rendersLayoutSlots` indicates use of shared layout slots and can differ between instances of one definition. After selecting a template, reread slots and query sections with `slotId`. Prefer page slots for a single page. Template and layout slots affect every page that shares them. `selectedTemplateKey` identifies the preview template, while `pageTemplateKey` identifies the saved binding. Preview still works when these differ. Use page property `setValues` to put `templateKey` in the draft. The user saves page properties before saving the page document.

In edit view, `addSection` takes the last observed draft revision, slot ID, and section type ID. Inherited template blocks count toward slot capacity. Use `sections` to find inherited blocks with IDs. Missing IDs are assigned on first write to that slot. A write copies inherited content and hidden state for the edited slot into the page draft. Settings, copy, page properties, entry fields, and SEO use the shared tabs and form tools. Unsubmitted drafts prevent switching panels through the assistant. The locale panel lists and switches existing page locales. On mobile, tools follow the current drawer panel. The user reviews and performs save and publish in the existing UI.

For nested section settings, use `readNestedValues` in the Theme settings form to page through editable fields. Apply updates with `setNestedValues` using the returned paths and draft revision. Reread and verify the section draft. If the batch tools are unavailable, inspect recursive definitions, find array items or tree nodes with `listNestedItems`, and open them with `openNestedEditor`.

For rich-text fields with `controlValue`, use its stated format with `readControlValue` and `setControlValue`, then reread the draft. A root field path contains just its name, such as `["description"]`. CMS rich text uses HTML. Reuse existing `data-cms-ref` keys from the current document.

## Editor reads and rendering

Send these requests to `SITENERA_ORIGIN`. Use `POST /_/admin/cms-theme/editor-ticket-issue` to obtain a ticket bound to the target `webOrigin`. The response includes `ticket`, `webOrigin`, `permissions`, `issuedAt`, and `expiresAt`.

| Request | Parameters and response | Purpose |
| --- | --- | --- |
| `GET /_setting_` | Send `Authorization: Bearer <editorTicket>`. JSON `data` includes the theme catalog, manifest, `templates`, and `templateSeeds`. | Read the deployed theme definition. |
| `POST /_setting_` | Use the same header and JSON `{type, key, content}`, with type `layout`, `template`, or `section`. JSON `data` is the normalized document. | Normalize a document. Use the management API to persist it. |
| `GET /_preview_` | Send `ticket` in the query. Use `type=section&key=<sectionKey>` or `type=template&key=page&path=<sitePath>`. Returns HTML. | The first page canvas GET returns a container. Section previews return rendered content. |
| `POST /_preview_` | Use the same preview URL and optional JSON `{revision?, path?, layout?, template?, page?, templateKey?, activeSection?}`. Returns preview HTML. | Preview the draft. Use management APIs to save or publish. |

Issue visitor preview tickets separately with `preview-ticket-issue`. Use the returned `url` and `expiresAt` to verify pages in the specified theme.
