# Operations console DESIGN.md

This file constrains `apps/admin` only. The public-site Theme does not read it.

Colors, radii, focus rings, and component states follow `app/styles/theme.css` and `common/ui`. When this file disagrees with the code, update this file. Import components from `@admin/common/ui`. Do not invent a second set of buttons, inputs, tables, or sidebars.

The look is shadcn/ui New York, zinc neutrals, and Geist. Density is close to a Linear-style admin surface. Type and the black-and-white relationship are close to Vercel. Do not import those brands' marketing pages: no full-bleed images, giant headlines, brand gradients, or pill primary buttons.

## 1. Visual theme and atmosphere

Dense, restrained, and scannable. Information is separated by borders, neutral surfaces, and type weight, not by shadows or decorative color.

- The primary action is a near-black solid (near-white in dark mode). There is no brand-colored button.
- The sidebar and content area are separated by a light gray surface. Content itself is white (near-black in dark mode).
- Identifiers, keys, origin addresses, and payloads use Geist Mono. The rest of the interface uses Geist Sans.
- Icons are Lucide, `size-4` by default. Status uses Badge and semantic color, not large illustrated color blocks.

## 2. Palette and roles

Colors are HSL components on `:root` and `.dark`. Tailwind uses them through `hsl(var(--token))`. Hex values in the table are approximations of the light theme. Change HSL when changing color.

| Token | Light HSL | Approx. | Role |
| --- | --- | --- | --- |
| `background` / `card` / `popover` | `0 0% 100%` | `#FFFFFF` | Content, cards, popovers |
| `foreground` | `240 10% 3.9%` | `#09090B` | Body and headings |
| `primary` | `240 5.9% 10%` | `#18181B` | Primary button, selection, default Badge |
| `primary-foreground` | `0 0% 98%` | `#FAFAFA` | Text on primary |
| `secondary` / `muted` / `accent` | `240 4.8% 95.9%` | `#F4F4F5` | Secondary button, hover, table header surface |
| `muted-foreground` | `240 3.8% 46.1%` | `#71717A` | Descriptions, placeholders, secondary metadata |
| `border` / `input` | `240 5.9% 90%` | `#E4E4E7` | Borders and inputs |
| `ring` | `240 10% 3.9%` | `#09090B` | Light-theme focus ring |
| `destructive` | `0 84.2% 60.2%` | `#EF4444` | Delete, failure, invalid input |
| `success` | `142.1 70.6% 45.3%` | `#22C55E` | Success |
| `warning` | `47.9 95.8% 53.1%` | `#EAB308` | Warning |
| `info` | `214.3 94.6% 72.7%` | `#7CB2FB` | Info |
| `sidebar-background` | `0 0% 98%` | `#FAFAFA` | Sidebar surface |
| `sidebar-foreground` | `240 5.3% 26.1%` | `#3F3F46` | Sidebar text |
| `sidebar-primary` | `240 5.9% 10%` | `#18181B` | Current item in the light sidebar |
| `sidebar-border` | `220 13% 91%` | `#E5E7EB` | Sidebar divider |
| `sidebar-ring` | `217.2 91.2% 59.8%` | `#3B82F6` | Sidebar focus. Not a page accent |

Dark mode flips surfaces to `240 10% 3.9%` (about `#09090B`) and primary to near-white. Secondary surfaces, borders, and inputs are `240 3.7% 15.9%` (about `#27272A`). The dark sidebar surface is `240 5.9% 10%`. The current item in the dark sidebar uses `224.3 76.3% 48%` (about `#1D4ED8`) on its own. That token already exists. Do not add the same blue to the light interface.

Semantic colors stay in both modes. Success, warning, and info are for status only, not for primary buttons or navigation.

The outer sidebar surface is `bg-muted/40`. Popover overlays are `bg-black/50`.

## 3. Type

`app/styles/fonts.css` loads variable weights locally.

| Role | Font | Use |
| --- | --- | --- |
| Interface | Geist Sans | Headings, body, buttons, tables |
| Monospace | Geist Mono | Identifiers, keys, addresses, payloads, and machine text other than numbers |

| Level | Class | Use |
| --- | --- | --- |
| Page title | `text-2xl font-bold tracking-tight` | `PageHeader` |
| Page description | `text-muted-foreground` | One line under the title |
| Card title | `font-semibold leading-none` | `CardTitle`; inline summaries may drop to `text-sm` |
| Card description | `text-sm text-muted-foreground` | `CardDescription` |
| Metric number | `text-2xl font-semibold tabular-nums`, wide cards `@[250px]/card:text-3xl` | Dashboard metrics only |
| Body and tables | `text-sm` | Tables, forms, dense lists |
| Table header | `h-10 px-2 text-sm font-medium` | `TableHead` |
| Badge | `text-xs font-medium` | `Badge` |
| Count mark | `text-[10px] leading-4` | Counts on header tools |

Tracking tightens on page titles only. Do not use all-caps display type, serif headlines, or sizes above `text-3xl`.

## 4. Components

Implementations live in `common/ui`. New pages compose existing components. Do not copy classes to build another one.

### Buttons

`rounded-md text-sm font-medium`. Focus is `border-ring` plus `ring-[3px] ring-ring/50`. Disabled is `opacity-50`.

| Variant | Use |
| --- | --- |
| `default` | The only primary action on the page |
| `outline` | Secondary actions and header icon buttons |
| `secondary` | Beside the primary action, at lower priority |
| `ghost` | Inline edit and tool icons |
| `destructive` | Irreversible delete or failure actions |
| `link` | Inline text links |

Heights: `xs` 24px, `sm` 32px, default 36px, `lg` 40px. Icon buttons map to `icon-xs` through `icon-lg`. Header tools use `outline` + `icon-sm`. Icons inside buttons are 16px by default, 12px at `xs`.

### Inputs

Height 36px, `rounded-md border-input bg-transparent px-3 shadow-xs`. Dark mode surface is `bg-input/30`. Placeholders use `text-muted-foreground`. `aria-invalid` switches the border and ring to `destructive`. Type is `text-base` on small screens and `text-sm` from `md` up.

### Cards

`rounded-xl border bg-card py-6`, inner `gap-6`, title and content horizontally `px-6`. No shadow by default. Primary metric cards on the dashboard and analytics pages use `py-4 gap-3`. Secondary metrics share one `py-0 gap-0` Card, separated by borders, with `p-4` cells. Site content count cards are focusable `p-4` links with an arrow at the top right. Metrics do not add decorative icons or trend badges.

### Badges

`rounded-full px-2 py-0.5 text-xs`. The default is a solid primary fill. Status prefers `outline` or `secondary`. `destructive` means failure or danger only.

### Tables

`text-sm`, with horizontal scroll on the container. Rows use a bottom border, hover `bg-muted/50`, and selected `bg-muted`. A cut row uses the same `bg-muted` fill, with a slight blur on the middle cells; the checkbox and action cells stay sharp. Cells are `p-2` and may wrap. Headers do not wrap.

### Status blocks

Missing data and failed loads use `Empty`. A neutral mark is `EmptyMedia variant="icon"`. A failure or a missing page is `variant="error"`: `bg-destructive/10 text-destructive`. The title stays `text-lg font-medium`. The next action goes in `EmptyContent`.

### Sidebar and header

`AdminShell`: `Sidebar` is `variant="inset"` and `collapsible="icon"`. Desktop width is `16rem`, the icon rail is `3rem`, and the mobile drawer is `18rem`. Groups use `SidebarGroupLabel`. The current item uses sidebar tokens. Do not add an extra color bar. When installation status reports `ops`, the site icon carries a destructive `OPS` mark at its bottom-right corner: danger background, white text. The mark's top-right and bottom-left corners are square.

The header left side is breadcrumbs and the sidebar trigger. The right side is the language menu, the font-size menu, the theme toggle, and `outline` icon tools. The Admin assistant uses one circular launcher at the bottom-right of the viewport. A drag docks it to the nearest side at the chosen height for the current tab session. The launcher opens the same conversation above the main page and its overlays. Opening or closing a sheet or dialog leaves the chat open until the user closes it. The window follows the launcher as it moves and opens above or below it according to the available space. It uses rounded corners, a primary header, a scrollable transcript, and the existing message composer. The launcher stays visible as the close button while the window is open. Use the size button next to New chat to switch between compact and expanded views. Both fit within the visible viewport. Standard business sheets and dialogs use `PageSheet` and `PageDialog`. Counts are primary dots, not marketing badges.

### Page header

Management pages use `PageHeader`: title and description on the left, actions on the right with `gap-2`. One primary button per page.

### Sheets and dialogs

Editing opens in a right-side `PageSheet` (`common/shell/page-sheet.tsx`), the same kind of shared layout as `PageHeader`. Do not open a new full page unless the flow is a page of its own. Widths come from `common/ui/dialog-sizes.ts`:

| `PageSheet` size | Width |
| --- | --- |
| Default `SheetContent` | At most `24rem` from `sm` up |
| `form` | `420px` from `sm` up, for form and record editing |
| `editor` | At most `720px` from `sm` up, with `2rem` of margin |
| `browser` | At most `960px` from `sm` up, with `3rem` of margin |

Below `sm`, sheets are edge-to-edge and full width. Overlay is `bg-black/50`, the panel is `shadow-lg`, enter is about 500ms, and exit is about 300ms.

### Login

No sidebar. Centered in `min-h-svh`, form column `max-w-sm`, page padding `p-6`. The mark is the site icon image, `size-10`, `rounded-md`. The heading is the site name, `text-2xl font-bold`, and is Sitenera when the site has no name.

## 5. Layout

Spacing uses Tailwind's 4px scale.

- Content: `p-3`, `p-4` from `sm`, `p-6` from `md`, `bg-background`, scrolls on its own.
- Outside the sidebar: `bg-muted/40`.
- Management page rhythm: `flex flex-col gap-5`.
- Page header and actions: `gap-4`; action groups `gap-2`.
- Card padding: `px-6` / `py-6`. Dashboard grids use `gap-4`.

The content area fills the space to the right of the sidebar. It is not centered into a marketing column. Only the login column is limited to `max-w-sm`.

## 6. Hierarchy and elevation

Layers come from surface color and a 1px border.

| Layer | Treatment |
| --- | --- |
| Page | No shadow |
| Card | Border, no shadow |
| Inputs and outline buttons | `shadow-xs` |
| Popover menus | `shadow-md` |
| Sheets | `shadow-lg` plus a 50% black overlay |

Focus is uniformly 3px, `ring-ring/50`. Do not use colored glows, glass, or large gradients. Metric cards also use a flat `bg-card`, with no gradient.

## 7. Do and don't

Do:

- Reuse `@admin/common/ui`, `PageHeader`, `PageSheet`, `AdminShell`, and `dialog-sizes.ts`.
- One `default` primary button per page. Everything else uses `outline`, `secondary`, or `ghost`.
- Identifiers use `font-mono`. Metrics use `tabular-nums`.
- Dangerous actions use `destructive` and sit in a clear confirm or edit panel.
- Light and dark both use semantic tokens. Do not hard-code `#fff` / `#000`.

Don't:

- Do not switch to another brand palette, display font, or fully rounded primary button.
- Do not treat `sidebar-ring` or the dark sidebar blue as a site-wide accent.
- Do not add a hero, a full-bleed image, a serif headline, or a size above `text-3xl`.
- Do not invent `rounded-3xl`, gradient cards, or stacked shadows for management pages.
- Do not apply this file inside the public-site Theme.

## 8. Responsive

| Width | Behavior |
| --- | --- |
| `< md` | Sidebar becomes a drawer, `18rem` wide; content is `p-3` or `p-4` |
| `md+` | Sidebar is fixed and can collapse to a `3rem` icon rail; content is `p-6` |
| `< sm` | Sheets are full width and edge-to-edge |
| `sm+` | Sheets use the maximum widths in section 4 |

Tables scroll horizontally inside their container. Do not squeeze columns until they are unreadable. Header tools stay `icon-sm` (32px) or larger. Filters are a single column on narrow screens and split at the `md` breakpoint already used by the page.

## 9. Short note for agents

When changing the admin console, read this file and use the existing components. Keep zinc neutrals, Geist Sans / Geist Mono, the `0.5rem` radius system, outline-first controls, and right-side Sheet editing. Primary buttons are near-black solids only. Do not turn a page into a marketing landing page, and do not change the public-site Theme.

Entry points:

- Tokens: `apps/admin/src/app/styles/theme.css` maps names. Values are in `theme-palette.css`. The install-status page only includes `theme-palette-status.css`.
- Fonts: `apps/admin/src/app/styles/fonts.css`
- Component config: `apps/admin/components.json`
- Shell: `apps/admin/src/common/shell/admin-shell.tsx`
- Page header: `apps/admin/src/common/shell/page-header.tsx`
- Page sheet: `apps/admin/src/common/shell/page-sheet.tsx`
- Page dialog: `apps/admin/src/common/shell/page-dialog.tsx`
- Sheet widths: `apps/admin/src/common/ui/dialog-sizes.ts`
