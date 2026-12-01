# Admin forms

Use `AppForm<TValues>` for business forms. `AppDataView.filterForm` reuses it for filters. The feature maps read results to initial values and validated drafts to API inputs, then refreshes affected queries. Service enforces business constraints and persists writes. See [Admin architecture](architecture-admin.md).

## Fields and layout

Declare `fields` as `FormFieldSchema<TValues>[]`. Use value paths such as `address.city`, registered control types, labels, options, and control-specific `props`. Use `onSearch` with controls that support asynchronous search. Match control value contracts when building defaults, such as `undefined` for an empty numeric input.

Use `heading`, `divider`, `alert`, and `display` for presentation and `hidden` for values that stay in the draft. `visibleWhen` supports paths, `all`, `any`, and functions of current values. Visibility and disabled status control the interface. The draft and API mapper determine the request.

Use `layout.columns`, `columnSpan`, `align`, and `maxWidth`. With `fillRow` and no explicit spans, columns define the maximum items per row and fields share each row's width. Use `size="sm"` in compact areas. Nested forms inherit size. Use `PageSheet` and shared controls for record edits. Associate labels, descriptions, and errors with their inputs. See [Admin UI](admin-ui.md).

## Validation and saving

1. Use a Zod `schema` or a custom `resolver`. The resolver takes precedence when both are supplied. Put required constraints in validation and use `required` for the indicator. Use `onValidate` for cross-field or context-dependent checks. Return issues with `path` and `message`. Use `root` or omit the path for form-level errors.
2. `onSubmit` receives the validated draft snapshot. Map it to the API contract and wait for the write before closing or changing saved state. Let errors propagate and map applicable errors to fields through `onSubmitError`. Validation and saving block duplicate submits.
3. Declare `submit`, `reset`, or plain `button` actions. Action context exposes `validate()`, `submit()`, and `reset()`. Reset restores the current defaults. Ordinary forms reset when defaults change. Use a React `key` to start a new form for a different record.

## Groups and nested editing

Use `tab-group`, `step-group`, or `tag-group` and associate fields and actions through `group`. Validation focuses on the visible active group and relevant paths, while submission merges declared drafts across groups into the confirmed snapshot. The write API validates whole-record constraints. New initial values are merged with still-addressable unsaved group edits. Reset restores the confirmed values and default group. A snapshot change during asynchronous validation aborts submission.

For `object`, `array`, and `tree`, declare inner fields through `props.fields`. Nested editors write to the parent draft and locate targets from its latest value. The outer submit persists the changes. Pair `readItem` with `writeItem` when converting between stored scalars and editable objects.

Provide `defaultValues` using the value shape expected by each control. Reuse `@admin/common/ui` for form controls. A CMS extension uses `defineAppFormRegistration` to register its controls, value mappings, and table cells together. `toCmsFormFields` maps CMS setting definitions into form fields. [CMS fixed fields](cms-field.md)

## Filtering and extensions

Routed filters store applied, serializable deviations from defaults in the `filters` query parameter. Configure `urlQuery` or disable it with `false`. Field-level `queryValue` handles custom values. Sensitive values can stay local with `queryValue: false`, and password controls stay local automatically. Reset removes the corresponding URL parameter. See [Data views](admin-data.md).

Inject form-specific control overrides through `AppForm.controls`. Register reused controls, CMS value types, and list renderers through `config/form.ts` and keep their implementation in the owning feature. Mark fixed English text using `t()`, `msg()`, or `<T>`. Use the runtime label path for CMS labels. See [Admin localization](admin-i18n.md) and [form configuration](../apps/admin/src/config/form.ts).

## Code entry points

- The [form contract](../apps/admin/src/common/form/types.ts) and [AppForm](../apps/admin/src/common/form/form.tsx) define fields, actions, drafts, and the submit lifecycle.
- [Form registrations](../apps/admin/src/config/form.ts) and [CMS field mapping](../apps/admin/src/features/cms/form/setting-fields.ts) connect stored value types to controls.
- The [composite field sheet](../apps/admin/src/common/form/composite-form-sheet.tsx) manages nested editing and draft synchronization.
- The [data view](../apps/admin/src/common/data/data-view.tsx) combines the filter form, URL restoration, and list display.
