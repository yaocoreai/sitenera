# Admin UI

Use the existing shells, shared components, and theme tokens in `apps/admin`. The actual components and theme CSS define appearance and interaction. See [Admin design](../apps/admin/DESIGN.md) and [Admin architecture](architecture-admin.md).

## Page layout

- `AdminShell` supplies the signed-in sidebar, top bar, and separately scrolling content area. Put breadcrumbs and global tools in the top bar and page titles and descriptions in `PageHeader`. Sign-in uses a centered form.
- Management pages usually use `flex flex-col gap-5`. Put page-level actions in the header and list actions in its toolbar. Use at most one `default` primary action per page.
- Use `p-3 sm:p-4 md:p-6` for content. On narrow screens the sidebar uses a drawer, header actions can wrap, and tables scroll inside their containers.

## Components

| Use | Component |
| --- | --- |
| Basic controls | `@admin/common/ui`. Use `outline` or `secondary` for routine secondary actions, `ghost` for inline tools, and `destructive` for destructive actions |
| Management lists and selectors | `AppDataView` with `table` for `AppTable` or `content` for custom layouts |
| Create and edit records | `AppForm` in a `PageSheet` with the appropriate `form`, `editor`, or `browser` variant. Use `SheetView` for shared state handling |
| Short standalone tasks and confirmation | `PageDialog` and `useConfirm()`. Explain the action and its consequences and use `destructive` for irreversible confirmation |

`PageSheet` occupies the available width below `sm`. At and above `sm`, the shared width caps are 420px for forms, 720px for editors, and 960px for browsers. See [Data views](admin-data.md), [Tables](admin-table.md), and [Forms](admin-form.md).

## Appearance, accessibility, and feedback

Use semantic tokens such as `background`, `card`, `popover`, `border`, and `primary` in both color modes. Pair status colors with text or icons. Use Geist Sans for interface copy, Geist Mono for identifiers and payloads, and `tabular-nums` for metrics. Standard Lucide icons are 16px. Top-bar icon buttons use `outline` and `icon-sm`.

Retain focus styles and give icon-only controls accessible names. Use tooltips when useful. Associate field labels, help, and errors with their controls and give dialogs task-specific titles.

Show initial loading, empty results, and errors separately with shared loading and `Empty` states. Use `EmptyMedia variant="error"` for failures. Show submit progress, prevent duplicate operations, and show field-level errors where possible. Notify about save or delete results and refresh affected queries. Write fixed UI copy in English and mark it with `t()`, `msg()`, or `<T>`. See [Admin localization](admin-i18n.md).

Use shared `Spinner` for loading and `EmptyContent` for a relevant next action. Add `Tooltip` where an icon's purpose needs clarification, and always provide an accessible name.

## Code entry points

- [AdminShell](../apps/admin/src/common/shell/admin-shell.tsx), [PageHeader](../apps/admin/src/common/shell/page-header.tsx), and [dialog sizes](../apps/admin/src/common/ui/dialog-sizes.ts)
- [Theme tokens](../apps/admin/src/app/styles/theme.css) and [palette](../apps/admin/src/app/styles/theme-palette.css)
- [Redirect management](../apps/admin/src/features/cms/redirects/pages/redirect-management-page.tsx) and [edit sheet](../apps/admin/src/features/cms/redirects/components/redirect-edit-sheet.tsx)
