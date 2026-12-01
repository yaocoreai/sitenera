# Admin Agent

External agents discover guides through Admin's `/llms.txt` and call management APIs on the public Service origin. Signed-in users can open the floating assistant to work with live state and actions in the current Admin page. Both paths share the guide catalog.

| Concern | Owner |
| --- | --- |
| Guide, index entry, and API contract groups | Feature `agent.ts` and `agent/` |
| Route, page loading, and Agent loading | `config/routes.ts` |
| Guide binding, subviews, allowed parameters, and optional live context | Feature `agent.ts` |
| Current scope, selection, actions, and validation | Feature `agent/context.ts` |
| Chat, guide fetch, model execution, and browser results | AdminShell and Service `admin.assistant` |

## Feature guides

Use English for built-in instructions, guide text, and tool descriptions. Page data and user input are passed through as reference material. The assistant normally answers in the user's language.

Use `defineAgentModule` and `defineAgentGuide` to declare a slug, title, summary, relative Markdown source, and API contract groups. Slugs contain lowercase letters, digits, and hyphens. `index` is reserved. Import the feature in `config/agent.ts`. A guide should cover prerequisites, scope, actions, keys in the response, and verification. The generator appends applicable pages and API requests, responses, and errors. Use the live schema for action parameters.

Register `path`, `loadPage`, and `loadAgent` in `config/routes.ts`. `defineAgentPage` binds the guide, feature, and subviews to a route-derived page ID. Shell and the guide generator share that mapping. Use the guide's `instructions` or `summary` for the page workflow, or supply page and subview-specific instructions. The browser loads the business page independently of optional Agent code. Guide discovery can work without a live action module. A failed business chunk can trigger one automatic retry at the intended URL.

| Path | Authentication |
| --- | --- |
| `GET /llms.txt` and `GET /llms/<slug>.txt` | Bearer Agent token on every deployed request. Direct reads are allowed in Admin development |
| `GET /llms/assistant/index.txt` and `GET /llms/assistant/<slug>.txt` | Service-issued 30-second ticket bound to the origin and slug, including in development |

The Node generator reads Markdown outside the client static directory. On the development server, restart after changes to document routing, registration, or Service origin. Registered Markdown and snapshots are reread on demand.

Copy `ADMIN_DOCS_URL` from credentials. Deployed guide reads use `Authorization: Bearer <AGENT_TOKEN>`. Admin validates through the Service profile endpoint and returns empty 404 when the key is missing, invalid, revoked, or unverifiable. Responses use `Cache-Control: private, no-store`. Management APIs have their own authentication rules. The operation skill uses `.env` for production and `.env.local` for development. [Operation skill](../.agents/skills/operation/SKILL.md)

Service finds the Admin origin from the chat request. It must appear at position two or later in Service's `SERVICE_ORIGINS`. The first entry is the Service origin and binds internal tickets. Admin validates tickets with its configured Service. [Environment variables](environment.md)

## Page integration

Export `agent(state)` from the feature context module. Set `loadContext` in the page declaration and publish committed state through `usePageAgent((page) => state)`. Check business scope such as the site and module. The hook unregisters on unmount.

```ts
export const entriesAgent = defineAgentPage(entriesGuide, "cms.entries", {
  params: ["moduleId"],
  loadContext: () => import("./agent/context.ts").then((module) => module.agent),
})
```

- Return relevant JSON context such as IDs, counts, targets, and stages. Distinguish an empty selection from an unavailable one. Omit credentials, whole forms, and unrelated data.
- Use `definePageAction({ description, input, run })` with a stable name, Zod input, and optional output schema. The same definition produces `inputSchema` and validates the call. Use a selection revision when the action depends on current selection.
- Set `readOnly: true` for reads and `interfaceOnly: true` for actions that only change controls. Activity records distinguish a request from an action that actually started. Actions still follow current permissions.
- `run(args, signal)` reuses the existing page workflow. Check cancellation before requests and UI commits. Return JSON outcomes. Save, publish, and delete keep their existing permissions, confirmation, and validation.
- `openEditor` accepts `entryId` in the current site and module. `openBatchUpdate` accepts the latest `selectionVersion`. An opened panel confirms the UI action. Use the business receipt for persistence. [CMS entry integration](../apps/admin/src/features/cms/modules/agent/context.ts)

## Shared component tools

Data, Table, Form, and Report use `definePageAction` and advertise `read`, `interface`, `draft`, `commit`, or `unclassified` effects. The Shell discovers mounted instances. Names have the form `<component>.<instance ID>.<action>`. Components in the same data view share `dataView.id` and optional English `agentLabel`. A component inside stacked panels reports `sheetPath`. Match it to `activeModal.path`. Background actions become read-only under a modal, and an open confirmation blocks new mutations. Re-discover after changing panels.

The browser looks up the current instance and rechecks the scope, arguments, contract, and cancellation before execution. Rediscover after `action_contract_changed`. For a large catalog, call `readActionCatalog({ prefix })` using the original scope and feed back `nextCursor` as `cursor`. Restart the same prefix on `invalid_cursor`. Older clients may use `nextAfter` and `after`. Use `readActions({ calls: [{ action, args }] })` for at most six listed read-only actions in one scope. Oversized items report `batch_item_output_too_large` independently. Wait for navigation to settle on `page_navigation_pending`.

| Tool | Parameters and results |
| --- | --- |
| `inspect` | Accepts `{}`. Table offsets include `rowOffset`, `selectedOffset`, and `columnOffset`. Form offsets include `fieldOffset` and `groupOffset`. Limits are up to 50 items, and null offsets mark the end |
| `setFiltersVisible`, `readFilters` | Set `visible` or read fields, options, applied values, draft values, validation errors, and buttons. Use `field`, `offset`, `limit`, and `optionOffset` to narrow or paginate |
| `goToPage`, `movePage`, `setPageSize` | Request a page, previous or next cursor, or supported size. Reread to confirm the resulting page |
| `readBatchActions` | Read live selection and batch operations, including disabled state and requirements. Use offsets and a limit of up to 25 |
| `readRows`, `readRowActions` | Read rendered visible row text or actions. Pass explicit `rowKeys` or use the tool's default selection. The row text limit is up to 10. Use returned offsets to continue |
| `setRowSelected`, `setRowExpanded` | Pass the row key and boolean. Expanding a tree row follows the UI's lazy branch loading |
| `sort`, `selectGroup`, `setDateRange` | Use the column ID and direction, group name, or ISO start and end dates. Reread applied state |

Tables expose rendered text, including selected rows that are mounted, and identify unavailable off-page rows. Use `meta.agentText: false` to omit cells. Action columns expose accessible buttons, links, and shared dropdown items even when menus are closed. Set `meta.agentActions` to include or exclude other columns. Use stable keys from the same table. Long keys can be returned as opaque short references. Positional keys marked `stableRowKey: false` belong only to the current view. Table locks remove actions such as sorting, paging, or selecting. Already selected entries may be deselected at a selection limit.

Filter reads are available with the panel closed. Hidden, password, `agentHidden`, and local-only fields are omitted. Valid resource references expose only `id` and `reference`. Searchable controls advertise availability without searching. With the panel open, `submitting` and field errors reflect the current form. With it closed, a button's disabled state may be null. Apply or reset through the existing UI or a feature action.

A `requested*` value confirms dispatch to the control. Read again for the applied result. A declared same-page query navigation can yield a fresh read-only scope in the same turn. Other scope changes invalidate the old actions. The theme editor shares these contracts and adds draft navigation, canvas, insertion, and section catalog tools. See the `cms-themes` Agent guide on the Admin instance.

The floating assistant stays open across business panels and confirmation. The icon can be dragged and snaps to the nearest side. Window size and direction adapt to available space. Its open state persists in the tab's `sessionStorage`; Esc and back navigation still apply to the active business panel. During IME composition, Esc leaves that panel open.

Data and table responses pair through `dataView.id` and `dataView.label`. A locked pager exposes `paging.disabled` and rejects late paging calls. Table action metadata can include `actionOffset`, `selectableRowKeys`, and `selectionMode`. Filters report `appliedValue` and `draftValue` separately. Read-only work from a superseded page or panel returns `page_changed`. Successful same-page navigation can provide a new read-only scope for the same turn.

## Form drafts and business receipts

Register tabs with `useTabsAgent`, use `selectTab`, then rediscover the active form. Disable mounted inactive forms with `agent.enabled` or mark hidden tab fields with `agentHidden`. Hidden, password, and read-only fields keep their restrictions.

- Enable draft actions with `AppForm.agent`. `setValues` uses the current instance's `draftRevision` and writable field catalog. Change controlling fields first and rediscover dependent fields. Bounds and schemas are checked before a batch write. Expose `validate` only if it has no persistence, email, or confirmation side effect.
- `inspect` exposes nested definitions through `props.fields`. Use offsets, field paths, and the same revision for continued reads. Restart after `draft_changed`. Paths allow up to 32 segments of at most 200 characters each. An editor can provide a new root for a deeper path. Results may report `form_inspection_too_large` or `childrenUnavailable: "field_path_limit"`.
- `readNestedValues` pages through visible editable values. Array paths use zero-based storage indexes and tree paths use `children`. Non-scalar values may be omitted. `setNestedValues` accepts up to 50 changes and validates all paths and values before modifying the draft. Change drivers in a separate call. Open nested forms to reach inactive groups or bypass traversal limits.
- Use `listNestedItems` with `nextOffset` or a tree `parentRef`, then `openNestedEditor` with the current revision and `itemRef`. Rediscover the child form afterward. Targets can become stale, removed, locked, or hidden. Child edits write to the parent draft. Close the child before switching siblings.
- Use `readFieldValue` or `readNestedFieldValue` for text beyond the 320 UTF-16 code-unit preview. Use `readNestedOptions` and the returned offsets for more choices. Oversized individual options report `option_too_large`. Read back issues and values after a change.
- Controls can declare `agentValue` or field-level `agentInput` for draft input, `agentDescription` for guidance, or `agentCodec` for formatted content. `readControlValue` and `setControlValue` use a field path and a format such as HTML, Markdown, or JSON. `setNestedValues` also accepts formatted values. A codec can advertise dependencies with `writeDependencyKey`. Rediscover after changing a driver field.
- Common controls handle scalars, ranges, static option shapes, dates, colors, and bounds. Existing datetime seconds survive date or minute changes. Colors accept `#RRGGBB`, `#RRGGBBAA`, `transparent`, or an empty string. Slider values must align to the step from the minimum. Structured table codecs validate columns from the current draft. CMS HTML and Tiptap use their editors for changes. Clear reference controls with null or an empty array and use their picker to replace them.
- `panel.<id>.close` closes one panel. `closeAllPanels` takes the current `activeModalId` when applicable and stops on a confirmation, save, unsaved draft, or non-closable panel. Feature panels can supply `agentClose.blocked`. Rediscover after close.

`agent.operation.run` shares validation, locks, and business callbacks with the submit button. After asynchronous preparation or confirmation, check `control.isCurrent()` before sending the write. Use `control.report` to capture the API receipt separately from subsequent list refresh.

`readOperation({ operationId })` reads a receipt. Omit the ID to use the latest action on the page or use `recent: true` to list recent IDs. Receipts are scoped to the current account and page and can survive panel closure. Distinguish `requested`, `applied_to_draft`, and business outcomes such as accepted, saved, partial, or unknown. A partial receipt carries confirmed work. Verify unknown writes before retrying. Browser execution, Service delivery, and business outcome are recorded separately.

Child forms withdraw their tools when a parent is removed, disabled, hidden, or unmounted. If the target object itself is gone, inspection returns `draft_target_removed`. Child `issues` can include parent validation errors at the current item path. Reopening an editor gives it a fresh tool scope and reference. Use `fieldPath`, `nextFieldOffset`, and the original `draftRevision` for paged inspection. Codec metadata appears under `controlValue` and can advertise dynamic format guidance and write dependencies.

## Resource pickers

Register a `defineResourcePickerAdapter` in form configuration. Bind the field with `FieldPickerAgent` and the selection UI with `ResourcePickerAgent`. Editor-only controls specify `editor`. Field controls resolve candidates and encode references in the owning feature.

1. Discover the correct field path and picker kind. Use `openPicker` for fields or `openAssetPicker` and `openLinkPicker` for editor insertion. The picker captures the target draft or current document selection.
2. In the topmost picker use `inspect`, `listCandidates`, `setSelection`, and `applySelection`. Use keys and selection revisions returned by the same picker. For large changes, use batches such as 25 keys, starting with replace and continuing with add or remove. One selection call accepts up to 200 keys within the payload limit. Module entries preserve selection across pages. Assets clear selection on page, search, directory, or source changes.
3. Read the returned `draftReadBack` and rediscover the parent form. `ok`, `mismatch`, and `unavailable` describe draft verification. Changed targets reject stale apply. The inner Link picker updates only the Link draft. Confirm the outer dialog to apply it. A rejected result can keep the picker open with `selection_not_applied`.
4. An existing asset uses `applySelection`. Use `registerAndApply` for storage files requiring registration and follow Admin confirmation. Read `readOperation` for per-item results, `registered`, `alreadyRegistered`, `unconfirmedRegistrations`, and `applied`. Read additional items with `nextResourceOffset` as `resourceOffset`. On partial registration the prior draft stays in place. Verify registrations before any retry. `applied: null` means the draft result is unknown.

Use candidate paths or remarks to distinguish CMS entries with the same name. Survey candidates are published forms of the supported type for the current site. A picker may expose `goToPage`, browsing, search, and other capabilities. Use the live contract.

Picker fields use `usePickerDraftReadBack` to resolve the original form and field after application. A valid receipt can outlive the closed picker. If a Service registration response does not match the requested origin or item, the registration remains unconfirmed and the parent draft stays unchanged. A batch with zero new registrations and a confirmed backfill can report `no_changes` with `applied: true`.

## Shared reports

Use `AppReport` or `useReportAgent` from `common/report`. A feature maps its actual API scope, metrics, and state to one `ReportData` instance. Charts, cards, and tables reference it by ID. Use stable English metric IDs with units, ordered trend rows, explicit comparison windows, and stable row keys. Preserve true zeroes and nullable unavailable values. Monetary values retain minor units and currency. Breakdowns declare denominator and coverage.

- `inspect` returns scope, status, summary, comparisons, dataset metadata, and `revision`. Use that revision with `readDataset({ datasetId, revision, limit })`. Continue with `nextOffset` and the same revision. Rediscover and restart on `report_changed`. Loading or error can return `report_not_ready`. A failed refresh can expose the previous cached result as `stale`.
- Dataset pages accept 1 to 50 rows with adaptive limits. Read until `nextOffset: null`. Report `rowLimit`, label truncation, or rows omitted with `dataset_row_too_large`. If metadata alone exceeds the budget, the error is `dataset_metadata_too_large`. Large inspection results also page metrics, comparisons, datasets, and notes with their own offsets. Metadata includes dimension, units, and coverage on every dataset page.
- Use the actual filter scope. Queue, event delivery, and scheduling lists expose `records-by-status` across all matches, independent of table pagination. Their detail tools use `openDetails` and `inspect`. Queue and event details also expose versioned `readAttempts`. Payment lists expose `readRecord` and `setFilters` for the current scope. Payment notification dialogs expose versioned `readDeliveries`.
- Traffic totals can incorporate daily archives while raw dimensions cover a smaller window. Honor `breakdown.coverage`, unavailable detail, comparison windows, and sampling notes. Future placeholders after `scope.receivedOn` use null for empty daily metrics. Treat telemetry failures and possible zero-filled buckets as uncertain. Return the API's reason when retention is unavailable. The visit-gap dataset counts intervals and one visitor can contribute several.
- Date actions appear only for reports with a `dateControl`. Check `dateRangeMaxDays`. Analytics, dashboard traffic, and member statistics limit inclusive ranges to 3,660 days. Invalid requests preserve the current range. Read again after `change: "requested"`; `unchanged` means the range already matched.

Report summaries use the business-provided totals and `metricIds` for single or multiple metrics. Counts can use `categoryCountDataset` with an English definition of the denominator and selection. `rowCount` describes readable rows, and matching `rowLimit` does not prove coverage of the entire source. A truncated label retains its row key and metrics where possible. Inspection continuation offsets include `nextMetricOffset`, `nextComparisonOffset`, `nextDatasetOffset`, and `nextNoteOffset`. Use the original revision. Payment queries and maintenance reports describe actual filters, such as `inspect.scope.filters`, while cursor and page size only constrain table details.

## Management API tools

Use `admin_assistant_api_describe` to discover registered read-only operations by guide slug, or omit the slug for all exposed operations. Use `admin_assistant_api_call` with the `operationId` and declared `query` or `body`. Examples include site file resolution and search drop or landing diagnostics. [Analytics](service-analytics.md)

Service reuses the initiating administrator session and original route authorization and validation. Credentials are kept out of model input. A different session returns `auth_session_changed`. Oversized responses return a `jsonChunk`. Continue with original arguments, `responseRevision`, and `nextResponseOffset` as `responseOffset`. A null next offset ends the result. Start over on `api_response_changed`. Register new read-only exposure in [API operations](../packages/service/features/admin/assistant/api-operations.ts) and regenerate snapshots.

## Browser tool protocol

A signed-in Admin tab exposes `window.CMSAgent` version 2.

1. In that tab call `createChallenge({ op: "list" })` or `createChallenge({ op: "call", name, args })`.
2. Use the operation skill and the key issued by that administrator to exchange the challenge. Use `dev` for local development.

   ```sh
   printf '%s\n' '{"body":{"challenge":"CHALLENGE_ID"}}' | node scripts/api.mjs ticket prod -
   ```

3. In the original tab call `listTools(ticket)` or `callTool({ name, args, ticket })` using `data.ticket`. Each list or call needs a new ticket.

Challenges last two minutes. Tickets last at most 30 seconds, cannot outlive the challenge, and are atomically consumed. Before execution, Service checks the issuing token remains valid and binds the ticket to the administrator, session, Admin origin, page instance, operation, and argument field order. Rediscover after navigation or refresh. Keep the Agent key in the local environment file. A browser extension watching the page or debugging traffic could race to use an issued ticket.

Embedded chat uses the current session and the same action schema. Chat and external calls serialize mutations in the same tab. Ended sessions withdraw the browser entry point. Keep Service migrations current before deployment.

### MCP stdio

Run the local bridge with a dedicated, signed-in Chrome or Chromium profile and loopback remote debugging. Configure these variables in the MCP environment or a Node env file.

| Variable | Purpose |
| --- | --- |
| `SITENERA_ADMIN_TAB_URL` | Full target URL, unique among tabs at binding |
| `SITENERA_ADMIN_DEBUGGER_URL` | Debugger origin, default `http://127.0.0.1:9222` |
| `SITENERA_ORIGIN` | Public Service origin |
| `AGENT_TOKEN` | Key for the administrator signed into that tab |

```sh
node --env-file=/absolute/path/admin-mcp.env apps/sitenera/scripts/operation/admin-mcp.mjs
```

`admin_page_inspect` discovers the current scope; `admin_page_call` accepts `scope`, `action`, and `args` and returns structured content. Reinspect on scope changes. The bridge stays bound to its tab and rejects cross-origin execution. If the tab closes, reopen one matching the configured URL and inspect again. Cancellation propagates to the current call. Read a receipt or the stored result for writes already sent.

### User confirmation and input

Use `requestUserInteraction` on a live page. The dialog blocks new mutations. Embedded chat waits for the result. An external MCP caller receives `awaiting_confirmation` with an `interactionId` and can rediscover and poll `readUserInteraction({ interactionId })`.

| Kind | Result |
| --- | --- |
| `confirm` with a message | `confirmed` on confirmation |
| `text` with a message | `submitted` and up to 2,000 characters of user-entered content |
| `verify_password` | Fixed password dialog. Service validates through the Admin session. Result only reports verification |

Closing returns `cancelled`. A dialog expires after 120 seconds. Embedded Service waits up to 130 seconds, can send NDJSON keepalive lines every 15 seconds, and retries transient receipt delivery once within the same call ID. New chat, navigation, or session changes invalidate pending interaction. A confirmation or password result applies to that interaction. Business submissions continue through their own workflows.

## Embedded chat and live calls

Admin sends conversation, route, and an optional page snapshot to `POST /_/admin/ai/assistant-chat`. It attempts to load the index and current guide at the start of a turn. `admin_assistant_guide` can fetch a guide by slug or check the live page when omitted. It can return a snapshot fallback. Asking for `index` rereads the index. The activity log records guide errors or truncation.

| Context request | Contract |
| --- | --- |
| `{ op: "read" }` | Current `page`, `context`, `actions`, and `scope` when available |
| `{ op: "execute", scope, action, args }` | Validated live action with status and optional `output` |

Use live definitions before execution, and read again after a state change. Scope binds the current turn and page instance and changes when business or modal scope changes. `page_changed`, `action_scope_changed`, and `action_contract_changed` call for rediscovery. Other common outcomes are `ok`, `awaiting_confirmation`, `unavailable`, `invalid_args`, and `failed`.

The question snapshot is limited to 16,384 serialized characters and browser results to 32,768. Normal action arguments are limited to 8,192, with a 32,768 limit for `setValues`, `setNestedValues`, and `setControlValue`. Oversized action output yields `action_output_too_large`, preserving the state of an executed mutation. An oversized read can return `page_context_too_large` with the paginated catalog action and a compact modal scope.

Send `Accept: application/x-ndjson` and `liveBrowserTools: true` for live calls. A `client-tool` event contains `callId`, request, and expiry. The browser posts to `/_/admin/admin-assistant/tool-result`. Service normally waits up to five seconds, delivering local results immediately and polling cross-instance results every 250 ms. The current baseline includes the tool-call storage. The default model limit is 16 steps, with minimum step budgets of six for live and three for snapshot. The final step answers from evidence already received. An output truncated with recoverable text includes `incomplete: true`.

Stored history is scoped by administrator, Service, and run mode in IndexedDB. It retains up to 20 completed turns and about one million UTF-16 code units. Requests include up to eight valid prior turns. In-progress output, page snapshots, and tool credentials stay in memory. Same-scope tabs synchronize saved history and keep independent drafts. A new chat changes its identity so late old replies cannot be saved under the new chat. The floating panel keeps its open state per tab.

If a reply stops or fails after a mutation starts, retain the observed browser, Service, and business results. Retry exposes read-only actions. `retry.pageActions` carries up to 16 recent started non-read-only actions and known statuses, without old arguments or output. Verify uncertain writes through the current scope or stored receipts. An expired scope falls back to the original snapshot with live tools disabled.

### Tool response and recovery details

- `admin_assistant_context` discovers or executes page tools. Use the first catalog result's `output.nextCursor` when a catalog page is incomplete. Oversized individual definitions can appear in `unavailableActions`. Requests may omit `siteId` while bootstrap is pending. Streamed activity associates concurrent tool calls through `toolCallId`; browser events include `expiresAt`.
- Result fields such as `requestedPage`, `requestedPageSize`, `requestedDirection`, `requestedSelected`, `requestedExpanded`, `requestedGroup`, `requestedFrom`, and `requestedTo` echo control dispatch. Use a new read to learn what applied. Declare `rowKeysArePositional` for keys based on array or tree position.
- `resourcePicker` indicates which mounted `resourceField` to discover. A nested draft can expose `inactiveGroups: true`; open the child and switch groups if permitted. Filter results omit `queryValue: false` and can return `error.code` and `error.message` for visible validation issues.
- The stdio `tools/list` exposes inspect and call. Calls return MCP `structuredContent`. Embedded browser results use `POST /_/admin/admin-assistant/tool-result`. Older release chains introduced durable browser call storage in `0032_admin_assistant_tool_calls`. Use the migration chain applicable to the target database.
- The question's `pageContext` is a snapshot. On retry, `browserStatus` and `serviceStatus` are independently optional and `omittedPageActionCount` reports older actions beyond the 16 retained. Delivery failure leaves the browser receipt available. Previous `localStorage` history is cleared only after being migrated successfully to IndexedDB. Retrying requires the original snapshot to still be in memory.

### Registration details

`AppDataView` groups the mounted data controls. `PageSheet`, `Sheet`, and `Dialog` identify modal scope. Shared `DropdownMenu` declarations provide row actions through `meta.agentActions: true`; ordinary draft controls register via `config/form.ts`. The editor at `/cms/themes/:themeId/edit` shares the same assistant contract. Nested editors can use `panel.close`, and report dates distinguish the selected `scope.range` from receipt time. The retention `visit-gaps` dataset uses `visitGaps` and can count several intervals for one visitor.

For a caller using `window.CMSAgent.version === 2`, use the same signed-in tab and Admin Origin for discovery and execution. Registered read-only API groups include `cms-files` and `cms-seo` in addition to analytics.

## Verification and code entry points

Regenerate guide and assistant API snapshots from the repository root. Append `--check` to verify both.

```bash
node --import ./apps/sitenera/tests/register-alias.mjs apps/sitenera/scripts/openapi/export-agent-contracts.ts
```

Cover action discovery, invalid arguments, selection changes, stale scope after navigation, and the distinction between opening a panel and completing a business write. [Guide tests](../apps/admin/tests/agent-documents.test.ts), [page action tests](../apps/admin/tests/assistant-page-agent.test.ts), [Service tool tests](../apps/sitenera/tests/ai-tools.test.ts)

- [Guide registration](../apps/admin/src/config/agent.ts), [routes](../apps/admin/src/config/routes.ts), and [page mapping](../apps/admin/src/common/agent/pages.ts)
- [Guide definitions](../apps/admin/src/common/agent/documents.ts), [guide generator](../apps/admin/src/features/admin/agent/documents.ts), and [page runtime](../apps/admin/src/common/agent/runtime.ts)
- [Service assistant tools](../packages/service/features/admin/assistant/tools.ts) and [browser result handling](../packages/service/features/admin/assistant/browser-tools.ts)
