---
name: operation
description: Operate Sitenera site content, structure, forms, and other Admin resources using available browser tools, Admin page Agent actions, or Service management APIs. Use when the user wants to inspect or change site data such as pages, SEO, entries, uploads, forms, or comments; use the corresponding skill for code or deployment.
---

# Site operations

First follow the [shared working rules](../shared.md).

Do not proactively modify code under this skill. Operate site information through available Admin interfaces, page Agent actions, or admin-audience Service APIs, according to the task and the user’s instructions. Content and uploaded files are written to the database, Cache, and object storage, not Git. Do not create `src/content` or write page content into the theme directory. Also use development for changes to code, builds, or documentation, and deployment for operations and deployment. Do not change `.version` or make a release commit.

## Choose an approach

Use the user's requested method when specified. Otherwise choose among the available browser UI tools, Admin page Agent actions, and Agent-key Service APIs based on the task, available capabilities, and verification needs; combine them when useful. A browser UI can navigate and operate visible controls. Page Agent actions can inspect and operate the active page's structured context. Service APIs are useful for documented resource operations independent of the page. The latter two are optional capabilities, not prerequisites for ordinary browser operation. Do not claim a method was used unless it actually was.

Read the relevant instructions below when using the corresponding capability. Only request credentials, configuration, or additional tools when the selected approach needs them. Respect browser and tool restrictions, and do not bypass them.

For entry creation, see [Create and verify a CMS entry](references/cms-entries.md) for the steps and checks for each method.

## Credentials

Choose the environment before sending any HTTP request.

- Production uses `.agents/skills/operation/.env`. See the [production example](.env.example).
- Local debugging uses `.agents/skills/operation/.env.local`. See the [local example](.env.local.example). Use this file when the task explicitly targets local development or debugging. When the task does not specify local, use the production file and follow the existing production authorization rules.

Read settings from the selected file. Treat the files as separate configurations. A missing file or value stays missing for the selected environment. Ignore blank lines and lines starting with `#`. Values are the literal text after the first `=`, trimmed of leading and trailing whitespace.

- `SITENERA_ORIGIN`: an absolute origin with scheme, no path, and no trailing slash. This is the public site hosting `/_/*`. In development, the public site and Admin use different ports; see `docs/deployment.md`.
- `ADMIN_DOCS_URL`: the absolute URL of the Admin `/llms.txt` index, with no query or fragment. Copy it from the same Agent credentials panel. Local Admin development normally serves it at `http://localhost:3001/llms.txt`.
- `AGENT_TOKEN`: begins with `agt-`. Issued by `packages/service/features/admin/agent`; its plaintext appears only in the immediate response to `POST admin.admin-agent.create`. Ask the administrator to use the credentials page in the Admin account menu and confirm their current password there.

Require settings at the point of use. Reading local Admin documents requires `ADMIN_DOCS_URL` only. Reading production Admin documents requires `ADMIN_DOCS_URL` and `AGENT_TOKEN`. Calling a Service management API in either environment requires `SITENERA_ORIGIN` and `AGENT_TOKEN`.

If the selected file or a setting required for the next step is missing or invalid, ask only for the missing or invalid settings for that environment. For `ADMIN_DOCS_URL`, use the address from the Admin instance for the selected Service. If a token is needed, explain that the Agent tab issues it and shows it only once. Write supplied values to the selected file. Git ignores both credential files. Keep the token in its selected file and out of replies.

Service management API calls use the Agent token; do not substitute cookies, account passwords, or `POST internal.bridge.exec` for API authentication. A separately authorized Admin UI workflow uses the signed-in browser session.

## Discover the operation

Run these commands from the repository root.

```sh
node .agents/skills/operation/scripts/api.mjs guide dev
node .agents/skills/operation/scripts/api.mjs guide prod cms-files
node .agents/skills/operation/scripts/api.mjs list cms-file
node .agents/skills/operation/scripts/api.mjs describe get_admin_cms-file_list
```

Use the guide index to choose a slug, then read the selected guide for workflow order, scope, and verification. The guide command reads the configured Admin address. It omits the bearer header in development and sends the selected environment's token in production. The OpenAPI document provides concrete methods, parameter schemas, and response types from the matching checkout.

Generate or refresh the Admin OpenAPI document at `generated/admin-openapi.json` after changing Service routes or when the generated file is absent. The Git-ignored document contains the Admin routes from the project's OpenAPI generator.

```sh
node --import ./apps/sitenera/tests/register-alias.mjs .agents/skills/operation/scripts/export-api.mjs
```

A document `404` can mean an unknown path, rejected token, or unavailable verification. Verify the configured Admin URL and chosen index link. In production, if needed, use the read-only `GET {SITENERA_ORIGIN}/_/admin/admin-profile/read` with the same token to distinguish Service authentication from an Admin documentation issue. When the documents are unavailable or incomplete, inspect the Service route and schema in the matching checkout when available. Ask for the correct Admin address if the required contract remains unverified.

## Calls

The API tool accepts every registered Admin operation in the generated catalog and uses the selected environment's Agent token. Either pass the operation ID or quote the exact HTTP method and path. Service applies the operation's authorization and parameter validators. Follow the Writes section when authorizing a change.

```sh
node .agents/skills/operation/scripts/api.mjs call dev get_admin_cms-file_list
printf '%s\n' '{"body":{"ids":["00000000-0000-4000-8000-000000000001"]}}' |
  node .agents/skills/operation/scripts/api.mjs call dev post_admin_cms-file_resolve -
```

Pass an optional JSON input file or `-` to read it from stdin. Use `query`, `headers`, and `body` for the parts declared by the operation. Use `multipart` with `fields` and `files` (each file has `field` and local `path`) for multipart calls, or `rawFile` for an octet-stream request. Provide a new output path for a file download. The tool reserves the path before making a request and removes incomplete downloads. Error bodies go to stdout with a failing exit status. Redirects report the status and Location without following them. Use `headers.Accept` for response negotiation. For an AI operation that supports streaming, set it to `application/x-ndjson`. The tool requires a complete `done` event for a successful exit. On an `error` event, incomplete result, or missing completion event, it exits with an error and keeps the fully received transcript for inspection. Requests default to a 60-second deadline. Set `timeoutMs` in the request file for longer operations, for example `120000` for two minutes. Use the documented transport for signed URLs.

Modules are registered in `packages/service/app/route-modules.ts`. Route names are in `defineRoute` in the imported files. `packages/service/app/middlewares.ts` attaches `agent-auth` to the `admin` audience, so operation requests use routes beginning with `admin.` in those `defineRoute` calls.

The first argument of `defineRoute` is `METHOD route.name`. Split the route name on `.`: the first segment is the audience, the last is the action, and the middle segments are joined with `/`. The HTTP path is `{SITENERA_ORIGIN}/_/{audience}/{middle-path}/{action}`. For example, `GET admin.survey-definition.list` is `GET {SITENERA_ORIGIN}/_/admin/survey-definition/list`.

Multiple methods may be registered at the same path. Use the method specified by the relevant `defineRoute`. Both `GET admin.chat.settings` and `PATCH admin.chat.settings` use `/_/admin/chat/settings`.

Send `Authorization: Bearer {AGENT_TOKEN}`. Do not send `Origin`: `packages/service/common/route/http.ts` returns 403 `origin_forbidden` when an `Origin` is present and not allowed, and continues when it is absent.

Put parameters where the handler's `ctx.parse` specifies:

- Third argument `"query"`: use the query string. Each name arrives at the server as an array of strings; repeated parameters are collected in occurrence order. `s.single` requires exactly one item. Query values are strings; `s.coerce.integer` converts decimal strings to integers. Other conversions follow the field's schema.
- Third argument `"body"`: use `Content-Type: application/json` and send the object as the body. Preserve boolean, number, and array JSON types.
- Handler reads `ctx.files` or schema uses `s.files`: use `multipart/form-data`, with fields specified by that handler.

A successful `ctx.json` body is `{ data, error: null, meta }`; use `data` as the result. `ctx.file`, `ctx.text`, `ctx.stream`, `ctx.ndjson`, `ctx.empty`, and `ctx.redirect` do not use this envelope; read them according to the handler's return type.

Failure bodies are `{ data: null, error: { code, message, details? }, meta: { requestId } }`. The HTTP status is the status passed to `ctx.fail`.

For `upload.url` in a response, or each `url` in `upload.parts`, request that URL directly using its sibling `method` and `headers`; do not wrap it in `/_/*`. For other tickets, first read the issuing handler, then find the registered route receiving the value; do not attach the agent token when its audience is not `admin`.

## Use tools on an open Admin page

Use the [browser transport guide](references/browser-transports.md) to select a supported way to call the page Agent in a signed-in Admin tab. A browser UI tool or read-only JavaScript evaluator alone cannot invoke the Agent. Check `window.CMSAgent?.version === 2` when using a browser tool that supports the required page JavaScript. For direct Service operations, continue to use the CLI.

1. In the target tab, call `window.CMSAgent.createChallenge({ op: "list" })` or `window.CMSAgent.createChallenge({ op: "call", name, args })`.
2. Send the challenge ID from the local terminal. Use the selected environment and the Agent key issued by the Admin account signed in to the tab.

   ```sh
   printf '%s\n' '{"body":{"challenge":"CHALLENGE_ID"}}' |
     node .agents/skills/operation/scripts/api.mjs ticket dev -
   ```

3. Pass the returned `data.ticket` to `window.CMSAgent.listTools(ticket)` or `window.CMSAgent.callTool({ name, args, ticket })` in the original tab. Reuse the same tool and arguments and keep object fields in the same order. Tickets expire within 30 seconds and are single use. After navigation or expiry, start from a fresh challenge. If a page change has an uncertain result, verify it before repeating the action.

Keep the Agent key in its local environment file. The browser receives only the temporary ticket. The ticket command exits with an error on redirects, invalid ticket responses, or Service errors. If the issuing key has been revoked, configure a valid key for the same account and start with a fresh challenge.

### Discover and call page actions

Use the [Admin page tool protocol](references/page-tools.md) to discover and execute Form, Data, Table, and Report actions.

A local MCP client can also start the standard stdio bridge from the repository root. Use a dedicated Chrome or Chromium profile with `--remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 --user-data-dir=/absolute/path/admin-debug-profile` and sign in to Admin in that browser. Set `SITENERA_ADMIN_TAB_URL` to the full URL of that tab and, if needed, `SITENERA_ADMIN_DEBUGGER_URL` to a loopback address. The default debugger address is `http://127.0.0.1:9222`. Supply these settings and the credentials for the same environment through the client or a separate local env file.

```sh
node --env-file=/absolute/path/admin-mcp.env apps/sitenera/scripts/operation/admin-mcp.mjs
```

Use `admin_page_inspect` to discover the scope and `admin_page_call` with `{ scope, action, args }` to invoke a listed action. Read the MCP result from `structuredContent`. On `page_changed` or `action_contract_changed`, inspect again. After closing the bound tab, open one tab matching the configured URL and inspect to bind it. A cancelled or timed-out call may have reached a write. Read the live state or operation receipt before retrying.

### Request user input or confirmation

Use the [Admin user interaction protocol](references/user-interaction.md) for confirmations, text submissions, and password verification.

## Verify ambiguous contracts

When a manual leaves a path, method, field, or side effect uncertain, verify it in the matching checkout before calling the operation:

1. Check `packages/service/app/route-modules.ts` for the module key and imported export.
2. Check `defineRoute` in the imported route file for method and route name.
3. Check the handler's `ctx.parse` for `query`, `body`, or `files`, and validator keys.
4. Check the schema referenced by the handler for fields.

Code prevails when documentation disagrees. Do not invent routes absent from code.

## Ask on failure

- If the connection fails, or a handler returning `ctx.json` / `ctx.fail` responds without the JSON envelope above, ask for the correct `SITENERA_ORIGIN`. Read files, text, streams, empty responses, and redirects according to the handler.
- For a direct Service CLI call, HTTP 401 with `error.code` `auth_session_invalid`, `auth_session_required`, or `auth_credentials_invalid` means to verify the selected environment and ask for a valid `AGENT_TOKEN`. If the browser-backed operation has lost its session, have the user sign in again and rediscover the tab's scope.
- HTTP 403 with `error.code` `origin_forbidden`: verify that the request had no `Origin` and retry once. If it still fails, ask for the correct access address.
- HTTP 403 with `error.code` `forbidden` or a handler-specific insufficient-permission error: read the handler, tell the user `error.code` and `error.message`, and ask. Do not retry this failure using `public`, `guest`, `member`, or a remote bridge.
- HTTP 400 `invalid_input`: correct the request using `error.details` and the schema. `details.part` is `query`, `body`, or `files`.
- HTTP 404 `route_not_found` or HTTP 405 `method_not_allowed`: correct the path or method using `route-modules.ts` and `defineRoute`. A 405 response's `error.details.allow` contains comma-separated methods; the transport layer adds `OPTIONS`, and adds `HEAD` when `GET` exists. Use the method registered by `defineRoute` for the business operation.
- HTTP 500: tell the user `error.code`, `error.message`, and `meta.requestId`, and read the corresponding handler first.

When the user supplies a new address or token, update the selected file and retry against the same environment.

## Writes

Before changes, inspect the target and current values using the chosen interface or an appropriate read API. Confirm production operations, paid resources, and destructive operations with the user first. After writing, verify the result using the chosen interface or an appropriate read API. When a write request has an uncertain result after dispatch, verify the current state before repeating it.
