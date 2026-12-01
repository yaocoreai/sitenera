---
name: operation
description: Inspect and manage Sitenera site content and Admin resources using available browser tools, Admin page Agent actions, or Service management APIs.
---

# Sitenera operations

Choose the user's requested method when specified. Otherwise use the available browser UI tools, Admin page Agent actions, or Agent-key Service APIs as suited to the task; combine them when useful. The browser UI can operate visible controls, the page Agent exposes structured actions in the active page, and the Service API provides documented resource operations independent of the page. The page Agent and API are optional capabilities, not prerequisites for ordinary browser operation. Report the method actually used.

Consult the sections below when their capabilities are needed. Do not require an Agent key, CLI, or additional browser integration for a task that can be completed with the available browser UI. When using the bundled CLI and OpenAPI catalog, run commands from this directory or pass the absolute path to `scripts/api.mjs`; the CLI requires Node.js 22.22 or newer.

For entry creation, see [Create and verify a CMS entry](references/cms-entries.md) for the steps and checks for each method.

## Choose an environment for Agent credentials

- Use `prod` and `.env` for the live site. If the file is missing, create it from [the production template](.env.example) and fill in your own `AGENT_TOKEN`.
- Use `dev` and `.env.local` only for explicitly requested local development. If the file is missing, create it from [the development template](.env.local.example).

Create a missing configuration file exclusively with owner-only permissions where supported. Keep existing configuration files when installing an update.

`ADMIN_DOCS_URL` is the Admin `/llms.txt` URL. `SITENERA_ORIGIN` is the paired public Service origin, with no path or trailing slash. Use the matching pair from the Admin Agent credentials panel when changing sites. The tool reads each environment separately. Development guides do not need an Agent token. Production guides and Service management requests need the selected environment's token.

Keep the token in the selected local environment file. If it is missing or rejected, ask the operator to configure it locally. To issue a new key, have the administrator confirm their current password in the Admin credentials panel. Omit credentials and session data from replies and logs.

## Find and call a Service API operation

1. Run `node scripts/api.mjs guide prod` and choose the relevant slug. Run `node scripts/api.mjs guide prod <slug>` for the current workflow and verification steps.
2. Run `node scripts/api.mjs list <search>` to look up Admin operations in the [bundled OpenAPI catalog](generated/admin-openapi.json). Run `node scripts/api.mjs describe <operation-id>` for request and response schemas. Omit the search term to list all operations. If the deployed manual and bundled catalog disagree, ask for a matching catalog or a confirmed contract before proceeding.
3. Call `node scripts/api.mjs call prod <operation-id> [request.json|-] [output-file]`. The exact quoted `METHOD /_/admin/path` also works. The server applies authorization and validates the request.

Pass `-` to read a JSON request from stdin. Set `query`, `body`, and documented `headers` as needed. Query arrays become repeated parameters. For a binary or multipart request explicitly supported by its contract, use `rawFile` or `multipart` with `fields` and `files`. Each file specifies `field` and a local `path`. For downloads, supply a new output filename. Requests default to a 60-second deadline. Set `timeoutMs` in the request file for a longer operation, for example `120000` for two minutes.

For AI streams documented by the operation, set `headers.Accept` to `application/x-ndjson`. A successful exit requires a complete `done` event. On an `error` event, incomplete result, or missing completion event, the tool exits with an error and keeps the fully received transcript for inspection.

Read the business result from `data` in a JSON response. Use the response format for text, files, streams, redirects, and empty bodies. The CLI reports redirect status and Location without following it. Use a documented signed URL with its returned method and headers. Never send the Agent token to a signed URL.

Before writing, inspect the resource and confirm the target, scope, and current revision. Confirm production changes, paid operations, and destructive operations with the user. Verify changes through the relevant interface or read API. When a write has an uncertain result, check current state before repeating it.

## Use tools on an open Admin page

Select a supported page Agent transport using the [browser transport guide](references/browser-transports.md). For the direct browser flow below, use a browser tool that can execute the required page JavaScript in a signed-in Admin tab for the selected environment. Check `window.CMSAgent?.version === 2`. A read-only browser evaluator cannot execute this flow.

1. In the target tab, run `window.CMSAgent.createChallenge({ op: "list" })` to list tools, or `window.CMSAgent.createChallenge({ op: "call", name, args })` to authorize an exact tool call.
2. In the local terminal, send the returned challenge ID. Use the Agent key issued by the same Admin account as the tab.

   ```sh
   printf '%s\n' '{"body":{"challenge":"CHALLENGE_ID"}}' | node scripts/api.mjs ticket prod -
   ```

3. Read `data.ticket` and immediately run `window.CMSAgent.listTools(ticket)` or `window.CMSAgent.callTool({ name, args, ticket })` in the original tab. Reuse the same arguments and keep their object fields in the same order. Each ticket works once and expires within 30 seconds. Start from a fresh challenge for another invocation or after navigation or expiry. If a mutation has an uncertain result, verify the current page or record first.

Pass only the short-lived ticket to the browser. Keep the Agent key in the local environment file. The ticket command exits with an error on redirects, invalid ticket responses, or Service errors. If the issuing key has been revoked, configure a valid key for the same account and start with a fresh challenge. The direct Service API workflow remains available through `api.mjs call`.

Use the [Admin page tool protocol](references/page-tools.md) to discover and execute Form, Data, Table, and Report actions.

Use the [Admin user interaction protocol](references/user-interaction.md) for confirmations, text submissions, and password verification.

## Handle failures

- For an Admin guide `404`, verify the selected Admin address, slug, and token. If needed, distinguish document access from Service authentication using `node scripts/api.mjs call prod get_admin_admin-profile_read`.
- For a Service error, use the HTTP status, `error.code`, `error.message`, and any `error.details`. Preserve `meta.requestId` when reporting failures. A `401` requires checking the selected token. A `403` requires checking the operation's permissions.
- For `400 invalid_input`, correct the parameters using the guide and error details. For a revision conflict, read the record again before deciding whether to retry.
- For a route or method mismatch, verify the URL, method, and request shape against the deployed guide and the matching catalog. Report any unverified contract detail. Do not invent endpoints or report a result that the server did not confirm.
